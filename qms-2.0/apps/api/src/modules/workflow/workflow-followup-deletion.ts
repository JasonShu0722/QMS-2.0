import type { Prisma } from '../../generated/prisma/client.js';
import { workflowError } from './workflow-runtime-policy.js';

export async function lockFollowupInstance(tx: Prisma.TransactionClient, organizationId: string, problemId: string, instanceId: string, exclusive: boolean) {
  const query = exclusive ? tx.$queryRaw<{ id: string }[]>`SELECT id FROM workflow_instances
    WHERE organization_id = ${organizationId}::uuid AND problem_index_id = ${problemId}::uuid AND id = ${instanceId}::uuid FOR UPDATE`
    : tx.$queryRaw<{ id: string }[]>`SELECT id FROM workflow_instances
    WHERE organization_id = ${organizationId}::uuid AND problem_index_id = ${problemId}::uuid AND id = ${instanceId}::uuid FOR SHARE`;
  return (await query).length === 1;
}

export async function hasPendingProblemApproval(tx: Prisma.TransactionClient, organizationId: string, problemId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ pending: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM workflow_closure_rounds
    WHERE organization_id = ${organizationId}::uuid AND problem_id = ${problemId}::uuid AND status = 'PENDING'
  ) OR EXISTS (
    SELECT 1 FROM workflow_deadline_extensions
    WHERE organization_id = ${organizationId}::uuid AND problem_id = ${problemId}::uuid AND status IN ('LEADER_PENDING', 'QUALITY_PENDING')
  ) AS pending`;
  return row?.pending === true;
}

export async function cancelOpenFollowupWork(tx: Prisma.TransactionClient, organizationId: string, instanceId: string, actorId: string) {
  const instance = await tx.workflowInstance.findFirstOrThrow({ where: { organizationId, id: instanceId }, select: { version: true, status: true } });
  if (!['COMPLETED', 'CANCELLED'].includes(instance.status)) {
    if (instance.version >= 2147483647) workflowError('CONCURRENCY_CONFLICT', 409);
    await tx.workflowInstance.update({ where: { id: instanceId }, data: { status: 'CANCELLED', version: { increment: 1 }, updatedById: actorId } });
  }
  await tx.workflowTask.updateMany({ where: { organizationId, workflowInstanceId: instanceId,
    status: { in: ['PENDING', 'IN_PROGRESS', 'OVERDUE'] } },
  data: { status: 'CANCELLED', completedAt: new Date(), version: { increment: 1 } } });
}

export async function lockOpenFollowupTasks(tx: Prisma.TransactionClient, organizationId: string, instanceId: string) {
  await tx.$queryRaw`SELECT id FROM workflow_tasks WHERE organization_id = ${organizationId}::uuid
    AND workflow_instance_id = ${instanceId}::uuid AND status IN ('PENDING', 'IN_PROGRESS', 'OVERDUE') ORDER BY id FOR UPDATE`;
}
