import { HttpException, Injectable } from '@nestjs/common';
import { Prisma, type ProblemIndex } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AdminMutationService, adminPermissions, assertAdminAccess, type AdminActor } from '../../common/security/admin-mutation.service.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { hasPendingIncomingFollowupApproval, isInternalIncomingFollowup } from '../supplier-quality/incoming-followup-read.js';
import { cancelOpenFollowupWork, hasPendingProblemApproval, lockFollowupInstance, lockOpenFollowupTasks } from '../workflow/workflow-followup-deletion.js';
import { ProblemDomainRegistry } from './problem-domain-registry.js';
import { ProblemIndexService } from './problem-index.service.js';
import { FOLLOWUP_DELETE_PERMISSION, type FollowupDeletionCommandDto, type FollowupDeletionPreviewItemDto, type FollowupDeletionSelectionDto } from './followup-deletion.dto.js';

const action = 'PROBLEM_FOLLOWUP_DELETED';
const supportedSources = new Set(['process-quality:process-defect', 'customer-quality:customer-complaint',
  'new-product-quality:new-product-defect-selection']);

@Injectable()
export class FollowupDeletionService {
  constructor(private readonly prisma: PrismaService, private readonly mutation: AdminMutationService,
    private readonly registry: ProblemDomainRegistry, private readonly problems: ProblemIndexService, private readonly audit: AuditLogService) {}

  capability(actor: AdminActor, organizationId: string) {
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor);
      const grants = actor.accountType === 'INTERNAL' ? await adminPermissions(tx, actor.id, organizationId) : [];
      return { organizationId, allowed: grants.includes(FOLLOWUP_DELETE_PERMISSION) };
    });
  }

  preview(actor: AdminActor, selection: FollowupDeletionSelectionDto) {
    this.assertInternal(actor);
    return this.prisma.$transaction(async tx => {
      await assertAdminAccess(tx, actor, selection.organizationId, FOLLOWUP_DELETE_PERMISSION);
      const { items, matched } = await this.inspect(tx, actor, selection, false);
      await assertActiveAuthentication(tx, actor, 'SHARE');
      await assertAdminAccess(tx, actor, selection.organizationId, FOLLOWUP_DELETE_PERMISSION);
      for (const record of matched) {
        const index = items.findIndex(item => item.id === record.id && item.reportNumber);
        if (index >= 0 && !await this.canRead(tx, actor, record)) items[index] = { id: record.id, blocker: 'NOT_AVAILABLE' };
      }
      return { allowed: items.every(item => !item.blocker), items };
    }, { isolationLevel: 'ReadCommitted' });
  }

  commit(actor: AdminActor, command: FollowupDeletionCommandDto, key: string | undefined, traceId: string) {
    this.assertInternal(actor);
    const { organizationId, reason } = command;
    let inspected: Awaited<ReturnType<FollowupDeletionService['inspect']>>;
    return this.mutation.run({ actor, organizationId, key, action, payload: command, traceId,
      permission: FOLLOWUP_DELETE_PERMISSION, isolationLevel: 'ReadCommitted', activeActorUserLock: 'SHARE',
      lockResourcesBeforeAuthentication: async tx => { inspected = await this.inspect(tx, actor, command, true); } }, async tx => {
      const { items, records } = inspected;
      if (items.some(item => item.blocker)) throw new HttpException({ code: 'FOLLOWUP_DELETION_BLOCKED' }, 409);
      for (const record of records) {
        if (!await this.canRead(tx, actor, record)) throw new HttpException({ code: 'FEATURE_PERMISSION_DENIED' }, 403);
      }
      for (const record of records) {
        await cancelOpenFollowupWork(tx, organizationId, record.workflowInstanceId!, actor.id);
        await this.problems.archive(tx, organizationId, record.id, record.version, actor.id);
        await this.audit.record({ organizationId, actorUserId: actor.id, action, resourceType: 'ProblemIndex', resourceId: record.id,
          outcome: 'SUCCESS', traceId, metadata: { status: 'ARCHIVED', resourceVersion: record.version + 1, deletionReason: reason } }, tx);
      }
      return { deletedIds: items.map(item => item.id) };
    }, undefined, async (tx, receipt) => {
      if (inspected.matched.length !== receipt.deletedIds.length) throw new HttpException({ code: 'PROBLEM_NOT_FOUND' }, 404);
      for (const record of inspected.matched) {
        if (!await this.canRead(tx, actor, record)) throw new HttpException({ code: 'FEATURE_PERMISSION_DENIED' }, 403);
      }
    });
  }

  private assertInternal(actor: AdminActor) {
    if (actor.accountType !== 'INTERNAL') throw new HttpException({ code: 'ORGANIZATION_SCOPE_DENIED' }, 403);
  }

  private async canRead(tx: Prisma.TransactionClient, actor: AdminActor, problem: ProblemIndex) {
    try {
      if (problem.domainCode === 'supplier-quality' && problem.sourceType === 'supplier-quality' && problem.problemType === 'EIGHT_D' && problem.sourceId) {
        await assertAdminAccess(tx, actor, problem.organizationId, ['supplier-incoming:defects:read', 'supplier-quality:issues:read']);
        return isInternalIncomingFollowup(tx, problem.organizationId, problem.id);
      }
      if (!supportedSources.has(`${problem.domainCode}:${problem.sourceType}`) || !problem.sourceId) return false;
      await assertAdminAccess(tx, actor, problem.organizationId, 'problem-index:read');
      const adapter = this.registry.forProblem(problem);
      const formalEightD = adapter.responseFormPredicate?.('EIGHT_D');
      if (!formalEightD) return false;
      const [record] = await tx.$queryRaw<{ id: string }[]>`SELECT p.id FROM problem_indexes p
        WHERE p.organization_id = ${problem.organizationId}::uuid AND p.id = ${problem.id}::uuid AND (${formalEightD})`;
      if (!record) return false;
      await adapter.authorizeRead(tx, { actor, problem, purpose: 'overview' });
      return true;
    } catch (error) {
      if (error instanceof HttpException && [403, 404].includes(error.getStatus())) return false;
      throw error;
    }
  }

  private async inspect(tx: Prisma.TransactionClient, actor: AdminActor, selection: FollowupDeletionSelectionDto, exclusive: boolean) {
    const organizationId = selection.organizationId;
    const ids = selection.items.map(item => item.id.toLowerCase());
    await tx.$queryRaw(Prisma.sql`SELECT id FROM problem_indexes WHERE organization_id = ${organizationId}::uuid
      AND id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id ${exclusive ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`);
    const records = await tx.problemIndex.findMany({ where: { organizationId, id: { in: ids } }, orderBy: { id: 'asc' } });
    const byId = new Map(records.map(record => [record.id, record]));
    const checks = new Map<string, FollowupDeletionPreviewItemDto>();
    const actionable: ProblemIndex[] = [];
    for (const item of selection.items) {
      const id = item.id.toLowerCase();
      const record = byId.get(id);
      if (!record || !await this.canRead(tx, actor, record)) checks.set(id, { id, blocker: 'NOT_AVAILABLE' });
      else if (record.archivedAt || record.status === 'ARCHIVED' || !record.workflowInstanceId) checks.set(id, { id, reportNumber: record.reportNumber, blocker: 'NOT_AVAILABLE' });
      else if (record.version !== item.expectedVersion) checks.set(id, { id, reportNumber: record.reportNumber, blocker: 'VERSION_CHANGED' });
    }
    for (const record of records) {
      const { id, reportNumber, workflowInstanceId } = record;
      if (checks.has(id)) continue;
      if (!workflowInstanceId || !await lockFollowupInstance(tx, organizationId, id, workflowInstanceId, exclusive)) {
        checks.set(id, { id, reportNumber, blocker: 'NOT_AVAILABLE' });
      } else if (await hasPendingProblemApproval(tx, organizationId, id)
        || (record.domainCode === 'supplier-quality' && await hasPendingIncomingFollowupApproval(tx, organizationId, record.sourceId!))) {
        checks.set(id, { id, reportNumber, blocker: 'PENDING_APPROVAL' });
      } else {
        checks.set(id, { id, reportNumber });
        actionable.push(record);
      }
    }
    if (exclusive) for (const record of actionable) await lockOpenFollowupTasks(tx, organizationId, record.workflowInstanceId!);
    return { matched: records, records: actionable, items: ids.map(id => checks.get(id)!) };
  }
}
