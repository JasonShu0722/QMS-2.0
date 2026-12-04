import { Prisma, type ProblemIndex } from '../../generated/prisma/client.js';

export function readWorkflowProblem(transaction: Prisma.TransactionClient, organizationId: string, id: string, activeInstanceId?: string): Promise<ProblemIndex | null> {
  return transaction.problemIndex.findFirst({ where: { id, organizationId,
    ...(activeInstanceId === undefined ? {} : { workflowInstanceId: activeInstanceId, archivedAt: null }) } });
}

export function readOpenWorkflowProblems(transaction: Prisma.TransactionClient, scope: { organizationId: string; domainCode: string; sourceType: string }, ids: string[]) {
  return transaction.problemIndex.findMany({ where: { ...scope, id: { in: ids }, archivedAt: null,
    status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING'] }, workflowInstanceId: { not: null } } });
}

export function readWorkflowClosureProblem(transaction: Prisma.TransactionClient, organizationId: string, id: string) {
  return transaction.problemIndex.findFirstOrThrow({ where: { id, organizationId },
    select: { reportNumber: true, dueAt: true, domainCode: true, problemType: true, sourceType: true, sourceId: true } });
}

export function currentWorkflowProblemJoin(instanceId: Prisma.Sql, problemId: Prisma.Sql, organizationId: Prisma.Sql) {
  return Prisma.sql`JOIN problem_indexes problem ON problem.workflow_instance_id = ${instanceId} AND problem.id = ${problemId}
    AND problem.organization_id = ${organizationId} AND problem.archived_at IS NULL AND problem.status NOT IN ('CLOSED', 'ARCHIVED')`;
}
