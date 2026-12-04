import type { Prisma, ProblemIndex } from '../../generated/prisma/client.js';

export function readWorkflowProblem(transaction: Prisma.TransactionClient, organizationId: string, id: string, activeInstanceId?: string): Promise<ProblemIndex | null> {
  return transaction.problemIndex.findFirst({ where: { id, organizationId,
    ...(activeInstanceId === undefined ? {} : { workflowInstanceId: activeInstanceId, archivedAt: null }) } });
}
