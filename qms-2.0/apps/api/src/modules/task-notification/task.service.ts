import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { assertWorkflowFeature, featurePredicate, type WorkflowActor } from '../workflow/workflow-access-policy.js';
import { isDomainControlledNode, isControlledEightDVersion, workflowError } from '../workflow/workflow-runtime-policy.js';
import { briefReadPermissionSql, workflowTaskDenial, workflowTaskOwnerSql } from '../workflow/workflow-task-assignment.js';
import { readAssignedWorkflowTasks, taskScope } from '../workflow/workflow-task-inbox.read-model.js';
import { TaskDto, TaskPageDto, TaskQueryDto, TaskStatisticsDto } from './task-inbox.dto.js';

export function inboxPage(query: { pageSize?: number; offset?: number }) {
  const pageSize = query.pageSize ?? 25;
  const offset = query.offset ?? 0;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 || !Number.isInteger(offset) || offset < 0 || offset > 10000) throw new BadRequestException();
  return { pageSize, offset };
}

function taskSummaryFields(): Prisma.Sql {
  return Prisma.sql`task.id, task.version, task.workflow_instance_id AS "instanceId", task.workflow_version_id AS "fixedVersion",
    task.entry_instance_version AS "entryInstanceVersion", node.id AS "nodeId", node.name, node.type, problem.id AS "problemId", problem.report_number AS "reportNumber",
    task.due_at AS "dueAt", task.status`;
}

function taskFields(actor: WorkflowActor, organizationId: string): Prisma.Sql {
  const canClaim = featurePredicate(Prisma.sql`${actor.id}::uuid`, Prisma.sql`${organizationId}::uuid`, Prisma.sql`'task:claim'`);
  return Prisma.sql`${taskSummaryFields()}, ${workflowTaskOwnerSql} AS "claimedByUserId", task.claimed_at AS "claimedAt",
    (${workflowTaskOwnerSql} = ${actor.id}::uuid::text AND task.status <> 'FAILED') IS TRUE AS "canAct",
    false AS "canClaim", false AS "canRelease",
    (${canClaim} AND task.status = 'FAILED' AND ${workflowTaskOwnerSql} = ${actor.id}::uuid::text) IS TRUE AS "canRetry"`;
}

@Injectable()
export class TaskService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditLogService) {}

  async listAssignedToMe(actor: WorkflowActor, query: { pageSize?: number; offset?: number } = {}) {
    const { pageSize, offset } = inboxPage(query);
    return this.prisma.$transaction(async (tx) => {
      const { user } = await assertActiveAuthentication(tx, actor);
      if (user.accountType !== 'INTERNAL' || actor.accountType !== 'INTERNAL' || user.organizationId !== actor.organizationId) workflowError('ORGANIZATION_SCOPE_DENIED', 403);
      return readAssignedWorkflowTasks(tx, actor, pageSize, offset);
    }, { isolationLevel: 'ReadCommitted' });
  }

  async list(actor: WorkflowActor, query: TaskQueryDto): Promise<TaskPageDto> {
    const organizationId = query.organizationId ?? actor.organizationId;
    const { pageSize, offset } = inboxPage(query);
    const user = Prisma.sql`${actor.id}::uuid`;
    const organization = Prisma.sql`${organizationId}::uuid`;
    return this.prisma.$transaction(async (tx) => {
      await assertActiveAuthentication(tx, actor);
      await assertWorkflowFeature(tx, actor, organizationId, 'task:read');
      const statuses = query.status === 'FAILED' ? ['FAILED'] : ['PENDING', 'IN_PROGRESS', 'OVERDUE'];
      const status = query.status ? Prisma.sql`AND task.status::text = ${query.status}` : Prisma.empty;
      const claim = query.claim && query.claim !== 'MINE' ? Prisma.sql`AND FALSE` : Prisma.empty;
      const [page] = await tx.$queryRaw<TaskPageDto[]>(Prisma.sql`
        WITH eligible AS MATERIALIZED (SELECT ${taskFields(actor, organizationId)} ${taskScope(actor, organizationId, statuses)} ${status} ${claim}
          AND ${workflowTaskOwnerSql} = ${user}::text
          AND ${featurePredicate(user, organization, Prisma.sql`'task:read'`)}),
        selected AS (SELECT * FROM eligible ORDER BY "dueAt" ASC NULLS LAST, id ASC LIMIT ${pageSize} OFFSET ${offset})
        SELECT (SELECT count(*)::int FROM eligible) AS total, COALESCE((SELECT jsonb_agg(selected ORDER BY "dueAt" ASC NULLS LAST, id ASC) FROM selected), '[]'::jsonb) AS items`);
      return page!;
    }, { isolationLevel: 'ReadCommitted' });
  }

  async statistics(actor: WorkflowActor, query: { organizationId?: string } = {}): Promise<TaskStatisticsDto> {
    const organizationId = query.organizationId ?? actor.organizationId;
    return this.prisma.$transaction(async (tx) => {
      await assertActiveAuthentication(tx, actor);
      await assertWorkflowFeature(tx, actor, organizationId, 'task:read');
      const [row] = await tx.$queryRaw<TaskStatisticsDto[]>(Prisma.sql`
        WITH eligible AS (
          SELECT task.status::text AS status, ${workflowTaskOwnerSql} AS "claimedByUserId", task.due_at AS "dueAt"
          ${taskScope(actor, organizationId)}
          AND ${featurePredicate(Prisma.sql`${actor.id}::uuid`, Prisma.sql`${organizationId}::uuid`, Prisma.sql`'task:read'`)}
        ), failed AS (
          SELECT task.id
          ${taskScope(actor, organizationId, ['FAILED'])}
          AND ${featurePredicate(Prisma.sql`${actor.id}::uuid`, Prisma.sql`${organizationId}::uuid`, Prisma.sql`'task:read'`)}
        )
        SELECT
          count(*)::int AS total,
          count(*) FILTER (WHERE status = 'PENDING')::int AS pending,
          count(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS "inProgress",
          count(*) FILTER (WHERE status = 'OVERDUE' OR ("dueAt" IS NOT NULL AND "dueAt" < CURRENT_TIMESTAMP))::int AS overdue,
          count(*) FILTER (WHERE "claimedByUserId" IS NULL)::int AS unclaimed,
          count(*) FILTER (WHERE "claimedByUserId" = ${actor.id}::uuid::text)::int AS mine,
          count(*) FILTER (WHERE "dueAt" >= CURRENT_DATE AND "dueAt" < CURRENT_DATE + INTERVAL '1 day')::int AS "dueToday",
          count(*) FILTER (WHERE "dueAt" >= CURRENT_DATE AND "dueAt" < CURRENT_DATE + INTERVAL '7 days')::int AS "dueThisWeek",
          (SELECT count(*)::int FROM failed) AS failed
        FROM eligible`);
      return row ?? { total: 0, pending: 0, inProgress: 0, overdue: 0, unclaimed: 0, mine: 0, dueToday: 0, dueThisWeek: 0, failed: 0 };
    }, { isolationLevel: 'ReadCommitted' });
  }

  async retry(actor: WorkflowActor, id: string, organizationId: string, expectedVersion: number, traceId: string): Promise<TaskDto> {
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new BadRequestException();
    return this.prisma.$transaction(async (tx) => {
      const candidate = await tx.workflowTask.findFirst({ where: { id, organizationId } });
      if (!candidate) workflowError('TASK_NOT_FOUND', 404);
      await tx.$queryRaw`SELECT id FROM problem_indexes WHERE workflow_instance_id = ${candidate.workflowInstanceId}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM workflow_instances WHERE id = ${candidate.workflowInstanceId}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM workflow_tasks WHERE id = ${id}::uuid FOR UPDATE`;
      await assertActiveAuthentication(tx, actor);
      await assertWorkflowFeature(tx, actor, organizationId, 'task:claim');
      if (actor.accountType !== 'INTERNAL') workflowError('ORGANIZATION_SCOPE_DENIED', 403);
      const task = await tx.workflowTask.findUniqueOrThrow({ where: { id }, include: { workflowNode: true } });
      if (isDomainControlledNode(task.workflowNode) || await isControlledEightDVersion(tx, organizationId, task.workflowVersionId)) workflowError('TASK_NOT_FOUND', 404);
      const denial = workflowTaskDenial(actor, task, task.workflowNode.config);
      if (denial) workflowError(denial, 403);
      if (task.version !== expectedVersion) workflowError('CONCURRENCY_CONFLICT', 409);
      if (task.status !== 'FAILED') workflowError('TASK_RETRY_UNAVAILABLE', 409);
      const current = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT task.id ${taskScope(actor, organizationId, ['FAILED'])}
        AND task.id = ${id}::uuid AND (${briefReadPermissionSql} IS NULL OR ${featurePredicate(Prisma.sql`${actor.id}::uuid`, Prisma.sql`${organizationId}::uuid`, briefReadPermissionSql)})`);
      if (!current.length) workflowError('TASK_NOT_FOUND', 404);
      const nextStatus = task.dueAt && task.dueAt <= new Date() ? 'OVERDUE' : task.claimedByUserId ? 'IN_PROGRESS' : 'PENDING';
      await tx.workflowTask.update({ where: { id }, data: { completedAt: null, status: nextStatus, version: { increment: 1 }, updatedById: actor.id } });
      await this.audit.record({ organizationId, actorUserId: actor.id, action: 'TASK_RETRIED', resourceType: 'WorkflowTask', resourceId: id, outcome: 'SUCCESS', traceId,
        metadata: { status: nextStatus, resourceVersion: task.version + 1 } }, tx);
      const [result] = await tx.$queryRaw<{ item: TaskDto }[]>(Prisma.sql`SELECT to_jsonb(result) AS item FROM (SELECT ${taskFields(actor, organizationId)} ${taskScope(actor, organizationId)} AND task.id = ${id}::uuid) result`);
      return result!.item;
    }, { isolationLevel: 'ReadCommitted' });
  }

}
