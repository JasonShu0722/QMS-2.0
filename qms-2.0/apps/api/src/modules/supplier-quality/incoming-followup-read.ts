import type { Prisma } from '../../generated/prisma/client.js';

export async function isInternalIncomingFollowup(tx: Prisma.TransactionClient, organizationId: string, problemId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ found: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM supplier_eight_d_controls control
    JOIN supplier_quality_problems supplier ON supplier.owner_organization_id = control.organization_id
      AND supplier.id = control.supplier_problem_id AND supplier.problem_index_id = control.problem_index_id
    WHERE control.organization_id = ${organizationId}::uuid AND control.problem_index_id = ${problemId}::uuid
      AND control.incoming_source_id IS NOT NULL AND supplier.reply_mode = 'INTERNAL' AND supplier.response_form = 'EIGHT_D'
  ) AS found`;
  return row?.found === true;
}

export async function hasPendingIncomingFollowupApproval(tx: Prisma.TransactionClient, organizationId: string, supplierProblemId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ pending: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM supplier_eight_d_deadline_requests
    WHERE organization_id = ${organizationId}::uuid AND supplier_problem_id = ${supplierProblemId}::uuid AND status IN ('MANAGER_PENDING', 'QUALITY_PENDING')
  ) AS pending`;
  return row?.pending === true;
}
