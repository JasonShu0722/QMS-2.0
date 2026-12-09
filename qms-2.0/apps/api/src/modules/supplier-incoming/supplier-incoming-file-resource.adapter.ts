import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { isUUID } from 'class-validator';
import { assertProblemWorkflowPosition } from '../../common/problem-workflow/problem-workflow-access.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { FileResourceAccess, type FileActor, type FileResourceAccessAdapter, type FileResourceAction, type FileResourceGrant, type FileResourceRef } from '../file-management/file-resource-access.js';
import { assertWorkflowFeature } from '../workflow/workflow-access-policy.js';
import { workflowError } from '../workflow/workflow-runtime-policy.js';
import { DEFECT_READ, DEFECT_WRITE, KEY_CONFIGURE, KEY_INSPECT, KEY_READ, factTable, factTables, type FactResource } from './incoming-facts.store.js';

@Injectable()
export class SupplierIncomingFileResourceAdapter implements FileResourceAccessAdapter, OnModuleInit {
  readonly resourceType = 'supplier-incoming';
  constructor(private readonly resources: FileResourceAccess) {}
  onModuleInit() { this.resources.register(this); }
  async authorizeAndLock(tx: Prisma.TransactionClient, actor: FileActor, resource: FileResourceRef, action: FileResourceAction): Promise<FileResourceGrant> {
    if (resource.resourceType !== this.resourceType || !isUUID(resource.resourceId)) workflowError('FILE_RESOURCE_DENIED', 403);
    const rows = await tx.$queryRaw<{ id: string; owner_organization_id: string; version: number; status: string; deleted_at: Date | null }[]>`SELECT id, owner_organization_id, version, status, deleted_at FROM supplier_incoming_inspections WHERE id = ${resource.resourceId}::uuid FOR UPDATE`;
    const record = rows[0];
    if (!record || actor.accountType !== 'INTERNAL') workflowError('FILE_RESOURCE_DENIED', 403);
    await assertWorkflowFeature(tx, actor, record.owner_organization_id, action === 'read' ? 'supplier-incoming:inspections:read' : 'supplier-incoming:inspections:write');
    if (action !== 'read' && (record.deleted_at || record.status === 'CORRECTED')) workflowError('FILE_RESOURCE_DENIED', 403);
    const grant = { organizationId: record.owner_organization_id, version: record.version };
    if ((action === 'read' && !record.deleted_at) || (action !== 'read' && action !== 'delete')) return grant;
    const refs = await tx.$queryRaw<{ file_id: string }[]>`SELECT photo.file_id FROM supplier_incoming_photos photo
      WHERE photo.inspection_id = ${record.id}::uuid AND (
        EXISTS (SELECT 1 FROM supplier_incoming_problem_links link WHERE link.inspection_id = photo.inspection_id AND link.owner_organization_id = ${record.owner_organization_id}::uuid
          AND (link.source_snapshot->'evidenceFileIds') ? photo.file_id::text)
        OR EXISTS (SELECT 1 FROM supplier_incoming_fact_revisions revision WHERE revision.owner_organization_id = ${record.owner_organization_id}::uuid
          AND revision.resource_type = 'supplier-incoming-defect' AND revision.snapshot->'source'->>'type' = 'IQC'
          AND revision.snapshot->'source'->>'id' = photo.inspection_id::text
          AND (revision.snapshot->'source'->'evidenceFileIds') ? photo.file_id::text))`;
    if (action === 'read') return { ...grant, readableFileIds: refs.map(row => row.file_id) };
    return { ...grant, requiredEvidenceRows: refs.map(row => ({ path: 'evidenceFileIds', fileIds: [row.file_id] })) };
  }
}

@Injectable()
export class IncomingFactsFileResourceRegistry implements OnModuleInit {
  constructor(private readonly resources: FileResourceAccess) {}

  onModuleInit() {
    for (const resourceType of Object.keys(factTables) as FactResource[]) {
      this.resources.register({ resourceType, authorizeAndLock: (tx, actor, resource, action) => this.authorizeAndLock(tx, actor, resource, action, resourceType) });
    }
  }

  private async authorizeAndLock(tx: Prisma.TransactionClient, actor: FileActor, resource: FileResourceRef, action: FileResourceAction, resourceType: FactResource): Promise<FileResourceGrant> {
    if (!isUUID(resource.resourceId) || actor.accountType !== 'INTERNAL') workflowError('FILE_RESOURCE_DENIED', 403);
    const isDefect = resourceType === 'supplier-incoming-defect';
    const table = factTable(resourceType);
    if (isDefect) await assertActiveAuthentication(tx, actor);
    if (isDefect && action !== 'read') {
      const [record] = await tx.$queryRaw<{ owner_organization_id: string }[]>(Prisma.sql`SELECT owner_organization_id FROM ${table} WHERE id = ${resource.resourceId}::uuid AND deleted_at IS NULL`);
      if (!record) workflowError('FILE_RESOURCE_DENIED', 403);
      const organizationId = record.owner_organization_id;
      await assertWorkflowFeature(tx, actor, organizationId, DEFECT_WRITE);
      await assertProblemWorkflowPosition(tx, { ...actor, scopeOrganizationId: organizationId }, organizationId, 'INCOMING_LEDGER', 'REGISTRATION');
    }
    const [row] = await tx.$queryRaw<{ owner_organization_id: string; version: number; deleted_at: Date | null }[]>(Prisma.sql`SELECT owner_organization_id, version, deleted_at FROM ${table} WHERE id = ${resource.resourceId}::uuid FOR UPDATE`);
    if (!row || (row.deleted_at && action !== 'read')) workflowError('FILE_RESOURCE_DENIED', 403);
    const writePermission = isDefect ? DEFECT_WRITE : resourceType === 'supplier-key-material-requirement' ? KEY_CONFIGURE : KEY_INSPECT;
    await assertWorkflowFeature(tx, actor, row.owner_organization_id, action === 'read' ? (isDefect ? DEFECT_READ : KEY_READ) : writePermission);
    if (action === 'delete' || row.deleted_at) {
      const refs = await tx.$queryRaw<{ id: string }[]>`SELECT file.id FROM file_objects file WHERE file.resource_type = ${resourceType}
        AND file.resource_id = ${resource.resourceId} AND file.organization_id = ${row.owner_organization_id}::uuid
        AND EXISTS (SELECT 1 FROM supplier_incoming_fact_revisions revision WHERE revision.resource_type = ${resourceType}
          AND revision.resource_id = ${resource.resourceId}::uuid AND revision.owner_organization_id = ${row.owner_organization_id}::uuid
          AND jsonb_path_exists(revision.snapshot, '$.** ? (@ == $id)', jsonb_build_object('id', file.id::text)))`;
      if (row.deleted_at) return { organizationId: row.owner_organization_id, version: row.version, readableFileIds: refs.map(({ id }) => id) };
      return { organizationId: row.owner_organization_id, version: row.version, requiredEvidenceRows: refs.map(({ id }) => ({ path: 'evidenceFileIds', fileIds: [id] })) };
    }
    return { organizationId: row.owner_organization_id, version: row.version };
  }
}
