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
    const rows = await tx.$queryRaw<{ id: string; owner_organization_id: string; version: number; status: string }[]>`SELECT id, owner_organization_id, version, status FROM supplier_incoming_inspections WHERE id = ${resource.resourceId}::uuid FOR UPDATE`;
    const record = rows[0];
    if (!record || actor.accountType !== 'INTERNAL') workflowError('FILE_RESOURCE_DENIED', 403);
    await assertWorkflowFeature(tx, actor, record.owner_organization_id, action === 'read' ? 'supplier-incoming:inspections:read' : 'supplier-incoming:inspections:write');
    if (action !== 'read' && record.status === 'CORRECTED') workflowError('FILE_RESOURCE_DENIED', 403);
    return { organizationId: record.owner_organization_id, version: record.version };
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
      const [record] = await tx.$queryRaw<{ owner_organization_id: string }[]>(Prisma.sql`SELECT owner_organization_id FROM ${table} WHERE id = ${resource.resourceId}::uuid`);
      if (!record) workflowError('FILE_RESOURCE_DENIED', 403);
      const organizationId = record.owner_organization_id;
      await assertWorkflowFeature(tx, actor, organizationId, DEFECT_WRITE);
      await assertProblemWorkflowPosition(tx, { ...actor, scopeOrganizationId: organizationId }, organizationId, 'INCOMING_LEDGER', 'REGISTRATION');
    }
    const [row] = await tx.$queryRaw<{ owner_organization_id: string; version: number }[]>(Prisma.sql`SELECT owner_organization_id, version FROM ${table} WHERE id = ${resource.resourceId}::uuid FOR UPDATE`);
    if (!row) workflowError('FILE_RESOURCE_DENIED', 403);
    const writePermission = isDefect ? DEFECT_WRITE : resourceType === 'supplier-key-material-requirement' ? KEY_CONFIGURE : KEY_INSPECT;
    await assertWorkflowFeature(tx, actor, row.owner_organization_id, action === 'read' ? (isDefect ? DEFECT_READ : KEY_READ) : writePermission);
    if (action === 'delete') {
      const refs = await tx.$queryRaw<{ id: string }[]>`SELECT file.id FROM file_objects file WHERE file.resource_type = ${resourceType}
        AND file.resource_id = ${resource.resourceId} AND file.organization_id = ${row.owner_organization_id}::uuid
        AND EXISTS (SELECT 1 FROM supplier_incoming_fact_revisions revision WHERE revision.resource_type = ${resourceType}
          AND revision.resource_id = ${resource.resourceId}::uuid AND jsonb_path_exists(revision.snapshot, '$.** ? (@ == $id)', jsonb_build_object('id', file.id::text)))`;
      return { organizationId: row.owner_organization_id, version: row.version, requiredEvidenceRows: refs.map(({ id }) => ({ path: 'evidenceFileIds', fileIds: [id] })) };
    }
    return { organizationId: row.owner_organization_id, version: row.version };
  }
}
