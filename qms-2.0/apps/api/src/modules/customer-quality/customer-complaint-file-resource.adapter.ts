import { Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { Prisma } from '../../generated/prisma/client.js';
import { FileResourceAccess, type FileResourceChange, type FileActor, type FileResourceAccessAdapter, type FileResourceAction, type FileResourceGrant, type FileResourceRef } from '../file-management/file-resource-access.js';
import { assertWorkflowFeature } from '../workflow/workflow-access-policy.js';
import { workflowError } from '../workflow/workflow-runtime-policy.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { CustomerComplaintLedgerService } from './customer-complaint-ledger.service.js';
import { allowedProblemWorkflowStages, assertProblemWorkflowPosition, lockProblemWorkflow } from '../../common/problem-workflow/problem-workflow-access.js';
import { failureAnalysisResource } from './customer-ledger-maintenance.dto.js';

@Injectable()
export class CustomerComplaintFileResourceAdapter implements FileResourceAccessAdapter, OnModuleInit {
  readonly resourceType = 'CustomerComplaint';

  constructor(private readonly resources: FileResourceAccess, @Optional() private readonly ledger?: CustomerComplaintLedgerService) {}

  onModuleInit(): void { this.resources.register(this); }

  async recordChange(tx: Prisma.TransactionClient, change: FileResourceChange) {
    await this.ledger?.recordAttachment(tx, change);
  }

  async authorizeAndLock(tx: Prisma.TransactionClient, actor: FileActor, resource: FileResourceRef, action: FileResourceAction): Promise<FileResourceGrant> {
    if (resource.resourceType !== this.resourceType || !isUUID(resource.resourceId) || actor.accountType !== 'INTERNAL') workflowError('FILE_RESOURCE_DENIED', 403);
    await assertActiveAuthentication(tx, actor);
    const complaint = await tx.customerQualityComplaint.findUnique({ where: { id: resource.resourceId }, select: { id: true, organizationId: true } });
    if (!complaint) workflowError('FILE_RESOURCE_DENIED', 403);
    await assertWorkflowFeature(tx, actor, complaint.organizationId, action === 'read' ? 'customer-quality:complaints:read' : 'customer-quality:complaints:write');
    if (action !== 'read') await lockProblemWorkflow(tx, complaint.organizationId, 'CUSTOMER_LEDGER', true);
    const [visible] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM customer_quality_complaints WHERE id = ${complaint.id}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!visible) workflowError('FILE_RESOURCE_DENIED', 403);
    const current = await tx.customerQualityComplaint.findUniqueOrThrow({ where: { id: complaint.id }, select: { version: true, status: true, organizationId: true, ledgerStatus: true } });
    if (current.ledgerStatus !== null) {
      if (!this.ledger) workflowError('FILE_RESOURCE_DENIED', 403);
      const scoped = { ...actor, scopeOrganizationId: current.organizationId };
      const operation = action === 'read' ? 'read' : action === 'upload' || action === 'complete' ? 'source-upload' : 'update';
      if (action !== 'read' && !(await allowedProblemWorkflowStages(tx, scoped, current.organizationId, 'CUSTOMER_LEDGER', ['REGISTRATION'])).length) {
        workflowError('FEATURE_PERMISSION_DENIED', 403);
      }
      const source = await this.ledger.readCase(tx, scoped, complaint.id, operation);
      return { organizationId: source.organizationId, version: source.version };
    }
    if (action !== 'read' && ['CLOSED', 'ARCHIVED'].includes(current.status)) workflowError('FILE_RESOURCE_DENIED', 403);
    return { organizationId: current.organizationId, version: current.version };
  }
}

@Injectable()
export class CustomerComplaintFailureAnalysisFileAdapter implements FileResourceAccessAdapter, OnModuleInit {
  readonly resourceType = failureAnalysisResource;

  constructor(private readonly resources: FileResourceAccess, private readonly ledger: CustomerComplaintLedgerService) {}

  onModuleInit() { this.resources.register(this); }

  async recordChange(tx: Prisma.TransactionClient, change: FileResourceChange) {
    await this.ledger?.recordAttachment(tx, change);
  }

  async authorizeAndLock(tx: Prisma.TransactionClient, actor: FileActor, resource: FileResourceRef, action: FileResourceAction): Promise<FileResourceGrant> {
    if (resource.resourceType !== this.resourceType || !isUUID(resource.resourceId) || actor.accountType !== 'INTERNAL') workflowError('FILE_RESOURCE_DENIED', 403);
    await assertActiveAuthentication(tx, actor);
    const record = await tx.customerQualityComplaint.findUnique({ where: { id: resource.resourceId }, select: { organizationId: true } });
    if (!record) workflowError('FILE_RESOURCE_DENIED', 403);
    const scoped = { ...actor, scopeOrganizationId: record.organizationId };
    await assertWorkflowFeature(tx, actor, record.organizationId, action === 'read' ? 'customer-quality:complaints:read' : 'customer-quality:complaints:write');
    if (action !== 'read') {
      await assertProblemWorkflowPosition(tx, scoped, record.organizationId, 'CUSTOMER_LEDGER', 'ANALYSIS');
      const [current] = await tx.$queryRaw<{ archived_at: Date | null }[]>`SELECT archived_at FROM customer_quality_complaints
        WHERE id = ${resource.resourceId}::uuid AND organization_id = ${record.organizationId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      if (!current || current.archived_at) workflowError('FILE_RESOURCE_DENIED', 403);
    }
    const complaint = await this.ledger.assertReadCase(tx, scoped, resource.resourceId);
    if (action !== 'read' && complaint.status === 'CLOSED') workflowError('FILE_RESOURCE_DENIED', 403);
    return { organizationId: complaint.organizationId, version: 1 };
  }
}
