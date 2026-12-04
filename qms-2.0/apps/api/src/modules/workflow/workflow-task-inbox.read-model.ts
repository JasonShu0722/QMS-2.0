import { Prisma } from '../../generated/prisma/client.js';
import { currentWorkflowProblemJoin, readOpenWorkflowProblems } from '../problem-index/workflow-problem-read.js';
import { featurePredicate, workflowAccessPredicate, type WorkflowActor } from './workflow-access-policy.js';
import { workflowCapabilities } from './workflow-capabilities.js';
import { briefReadPermissionSql, isSupplierReplyNode, supplierReplyNodeSql, workflowTaskOwnerSql } from './workflow-task-assignment.js';

export { readWorkflowClosureProblem } from '../problem-index/workflow-problem-read.js';

type OpenTaskStatus = 'PENDING' | 'IN_PROGRESS' | 'OVERDUE';

export type AssignedTask = {
  id: string;
  name: string;
  reportNumber: string;
  dueAt: string | null;
  isBrief: boolean;
  supplierSourceId: string | null;
  retryVersion: number | null;
  status: OpenTaskStatus | 'FAILED';
};

export function taskScope(actor: WorkflowActor, organizationId: string, statuses: readonly string[] = ['PENDING', 'IN_PROGRESS', 'OVERDUE']): Prisma.Sql {
  const statusList = Prisma.join(statuses.map(status => Prisma.sql`${status}`));
  const organization = Prisma.sql`${organizationId}::uuid`;
  return Prisma.sql`FROM workflow_tasks task
    JOIN workflow_instances instance ON instance.id = task.workflow_instance_id AND instance.organization_id = task.organization_id AND instance.workflow_version_id = task.workflow_version_id
    JOIN workflow_definitions definition ON definition.id = instance.workflow_definition_id AND definition.organization_id = task.organization_id
    JOIN workflow_nodes node ON node.id = task.workflow_node_id AND node.organization_id = task.organization_id AND node.workflow_version_id = task.workflow_version_id
    ${currentWorkflowProblemJoin(Prisma.sql`instance.id`, Prisma.sql`instance.problem_index_id`, Prisma.sql`task.organization_id`)}
    WHERE task.organization_id = ${organization} AND task.status::text IN (${statusList})
      AND instance.status = 'RUNNING' AND instance.current_node_id = task.workflow_node_id AND instance.version = task.entry_instance_version
      AND NOT (node.config ? 'closureReview' OR node.config ? 'processEightD' OR node.config ? 'supplierEightD')
      AND NOT EXISTS (SELECT 1 FROM workflow_nodes controlled
        WHERE controlled.organization_id = task.organization_id AND controlled.workflow_version_id = task.workflow_version_id
          AND (controlled.config ? 'processEightD' OR controlled.config ? 'supplierEightD'))
      AND ${workflowAccessPredicate(Prisma.sql`${actor.id}::uuid`, organization, Prisma.sql`node.config->'assignment'`)}`;
}

export async function readAssignedWorkflowTasks(tx: Prisma.TransactionClient, actor: WorkflowActor, pageSize: number, offset: number) {
  const userId = Prisma.sql`${actor.id}::uuid`;
  const organization = Prisma.sql`${actor.organizationId}::uuid`;
  const supplier = Prisma.sql`(problem.domain_code = 'supplier-quality' AND problem.source_type = 'supplier-quality')`;
  const [page] = await tx.$queryRaw<{ total: number; items: AssignedTask[] }[]>(Prisma.sql`
    WITH eligible AS MATERIALIZED (SELECT task.id, node.name, problem.report_number AS "reportNumber", task.due_at AS "dueAt", task.status,
      (${briefReadPermissionSql} IS NOT NULL) AS "isBrief",
      CASE WHEN task.status = 'FAILED' AND ${featurePredicate(userId, organization, Prisma.sql`'task:claim'`)} THEN task.version ELSE NULL END AS "retryVersion",
      CASE WHEN ${supplier}
        AND ${featurePredicate(userId, organization, Prisma.sql`'supplier-quality:problems:read'`)}
        AND ${featurePredicate(userId, organization, Prisma.sql`'supplier-quality:problems:write'`)}
        THEN problem.source_id ELSE NULL END AS "supplierSourceId"
      ${taskScope(actor, actor.organizationId, ['PENDING', 'IN_PROGRESS', 'OVERDUE', 'FAILED'])}
      AND problem.source_type NOT IN ('audit-nc', 'supplier-pcn') AND NOT ${supplierReplyNodeSql}
      AND ${featurePredicate(userId, organization, Prisma.sql`CASE WHEN ${supplier} THEN 'supplier-quality:problems:read'
        ELSE COALESCE(${briefReadPermissionSql}, 'problem-index:read') END`)}
      AND ${workflowTaskOwnerSql} = ${userId}::text),
    selected AS (SELECT * FROM eligible ORDER BY "dueAt" ASC NULLS LAST, id ASC LIMIT ${pageSize} OFFSET ${offset})
    SELECT (SELECT count(*)::int FROM eligible) AS total, COALESCE((SELECT jsonb_agg(selected ORDER BY "dueAt" ASC NULLS LAST, id ASC) FROM selected), '[]'::jsonb) AS items`);
  return page!;
}

export async function readSupplierReplyTasks(tx: Prisma.TransactionClient, actor: WorkflowActor, sources: { id: string; problemIndexId: string }[]) {
  const indexes = await readOpenWorkflowProblems(tx, { organizationId: actor.organizationId, domainCode: 'supplier-quality', sourceType: 'supplier-quality' },
    sources.map(source => source.problemIndexId));
  const byInstance = new Map(indexes.map(problem => [problem.workflowInstanceId, problem]));
  const bySource = new Map(sources.map(source => [source.id, source.problemIndexId]));
  const projected = await tx.workflowTask.findMany({ where: { organizationId: actor.organizationId,
    workflowInstanceId: { in: indexes.map(problem => problem.workflowInstanceId!) }, status: { in: ['PENDING', 'IN_PROGRESS', 'OVERDUE'] },
    workflowInstance: { status: 'RUNNING' }, workflowNode: { type: 'ACTION' } }, include: { workflowNode: true, workflowInstance: true } });
  const items: { id: string; sourceId: string; reportNumber: string; name: string; dueAt: string | null; status: OpenTaskStatus }[] = [];
  for (const task of projected) {
    const problem = byInstance.get(task.workflowInstanceId);
    if (!problem?.sourceId || bySource.get(problem.sourceId) !== problem.id
      || task.workflowInstance.problemIndexId !== problem.id || task.workflowInstance.workflowVersionId !== task.workflowVersionId
      || task.workflowInstance.currentNodeId !== task.workflowNodeId || task.workflowInstance.version !== task.entryInstanceVersion
      || !isSupplierReplyNode(task.workflowNode)) continue;
    const capabilities = await workflowCapabilities(tx, actor, problem, task.workflowInstance);
    if (capabilities.taskId !== task.id || !capabilities.allowedActions.includes('SUBMIT')) continue;
    if (task.status === 'PENDING' || task.status === 'IN_PROGRESS' || task.status === 'OVERDUE') items.push({ id: task.id,
      sourceId: problem.sourceId, reportNumber: problem.reportNumber, name: task.workflowNode.name, dueAt: task.dueAt?.toISOString() ?? null, status: task.status });
  }
  return items;
}
