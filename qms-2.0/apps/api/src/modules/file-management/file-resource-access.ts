import { Inject, Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { Prisma } from '../../generated/prisma/client.js';
import type { WorkflowActor } from '../workflow/workflow-access-policy.js';
import { workflowError } from '../workflow/workflow-runtime-policy.js';

/** Resource readers hold their own organization and record access grants. */
export async function completedFileResourceIds(tx: Prisma.TransactionClient, organizationId: string, resourceType: string, resourceIds: string[]): Promise<Set<string>> {
  if (!resourceIds.length) return new Set();
  const files = await tx.fileObject.findMany({ where: { organizationId, resourceType, resourceId: { in: resourceIds },
    deletedAt: null, status: { not: 'DELETED' }, objectVersionId: { not: null } }, select: { resourceId: true }, distinct: ['resourceId'] });
  return new Set(files.flatMap(file => file.resourceId ? [file.resourceId] : []));
}

export type FileActor = WorkflowActor;
export interface FileResourceRef { resourceType: string; resourceId: string }
export type FileResourceAction = 'upload' | 'complete' | 'read' | 'delete' | 'attach';
export interface FileResourceGrant {
  organizationId: string;
  version: number;
  readonly readableFileIds?: readonly string[];
  readonly requiredEvidenceRows?: readonly { path: string; fileIds: readonly string[] }[];
  readonly relatedEvidenceScope?: { organizationId: string; resourceType: string };
}
export type FileResourceChange = { file?: { id: string; originalName: string }; resource: FileResourceRef; organizationId: string; actorUserId: string; action: 'added' | 'removed'; traceId: string };
export interface FileResourceAccessAdapter {
  readonly resourceType: string;
  validateUpload?(input: { contentType: string; sizeBytes: number }): void;
  quotaFilter?(transaction: Prisma.TransactionClient, actor: FileActor, resource: FileResourceRef): Promise<Prisma.FileObjectWhereInput>;
  recordChange?(transaction: Prisma.TransactionClient, change: FileResourceChange): Promise<void>;
  authorizeAndLock(transaction: Prisma.TransactionClient, actor: FileActor, resource: FileResourceRef, action: FileResourceAction): Promise<FileResourceGrant>;
}
export const FILE_RESOURCE_ADAPTERS = Symbol('FILE_RESOURCE_ADAPTERS');

@Injectable()
export class FileResourceAccess {
  private readonly adapters: FileResourceAccessAdapter[];

  constructor(@Inject(FILE_RESOURCE_ADAPTERS) adapters: readonly FileResourceAccessAdapter[]) {
    this.adapters = [...adapters];
    if (new Set(adapters.map((adapter) => adapter.resourceType)).size !== adapters.length) throw new Error('FILE_RESOURCE_ADAPTER_DUPLICATE');
  }

  register(adapter: FileResourceAccessAdapter): void {
    if (!adapter.resourceType || this.adapters.some((candidate) => candidate.resourceType === adapter.resourceType)) throw new Error('FILE_RESOURCE_ADAPTER_DUPLICATE');
    this.adapters.push(adapter);
  }

  async recordChange(transaction: Prisma.TransactionClient, change: FileResourceChange): Promise<void> {
    await this.adapters.find(adapter => adapter.resourceType === change.resource.resourceType)?.recordChange?.(transaction, change);
  }

  validateUpload(resource: FileResourceRef, input: { contentType: string; sizeBytes: number }): void {
    const adapter = this.adapters.find((candidate) => candidate.resourceType === resource.resourceType);
    if (!adapter) workflowError('FILE_RESOURCE_DENIED', 403);
    adapter.validateUpload?.(input);
  }

  async quotaFilter(transaction: Prisma.TransactionClient, actor: FileActor, resource: FileResourceRef): Promise<Prisma.FileObjectWhereInput> {
    const adapter = this.adapters.find((candidate) => candidate.resourceType === resource.resourceType);
    if (!adapter) workflowError('FILE_RESOURCE_DENIED', 403);
    return adapter.quotaFilter ? adapter.quotaFilter(transaction, actor, resource) : {};
  }

  async authorizeAndLock(transaction: Prisma.TransactionClient, actor: FileActor, resource: FileResourceRef, action: FileResourceAction): Promise<FileResourceGrant> {
    const current = await transaction.user.findUnique({ where: { id: actor.id }, select: { organizationId: true, accountType: true, status: true } });
    if (!current || current.status !== 'ACTIVE' || current.organizationId !== actor.organizationId || current.accountType !== actor.accountType) workflowError('FILE_RESOURCE_DENIED', 403);
    const adapter = this.adapters.find((candidate) => candidate.resourceType === resource.resourceType);
    if (!adapter) workflowError('FILE_RESOURCE_DENIED', 403);
    const grant = await adapter.authorizeAndLock(transaction, actor, resource, action);
    if (!grant || typeof grant.organizationId !== 'string' || !isUUID(grant.organizationId)
      || !Number.isSafeInteger(grant.version) || grant.version < 1) workflowError('FILE_RESOURCE_DENIED', 403);
    if (grant.readableFileIds !== undefined && (!Array.isArray(grant.readableFileIds)
      || Array.from(grant.readableFileIds).some(id => typeof id !== 'string' || !isUUID(id))
      || new Set(grant.readableFileIds).size !== grant.readableFileIds.length)) workflowError('FILE_RESOURCE_DENIED', 403);
    // Snapshot adapter-owned arrays: later mutation must not rewrite the initial grant.
    const snapshot = { ...grant, ...(grant.readableFileIds === undefined ? {} : { readableFileIds: [...grant.readableFileIds] }) };
    if (actor.accountType === 'SUPPLIER' && actor.organizationId !== snapshot.organizationId) workflowError('FILE_RESOURCE_DENIED', 403);
    const organization = await transaction.organization.findUnique({ where: { id: snapshot.organizationId } });
    if (organization?.status !== 'ACTIVE') workflowError('FILE_RESOURCE_DENIED', 403);
    return snapshot;
  }
}
