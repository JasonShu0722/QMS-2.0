import { Prisma } from '../../generated/prisma/client.js';
import type { AuthorizedSessionUser } from '../authorization/authorization.service.js';
import { featurePredicate } from '../workflow/workflow-access-policy.js';
import type { SupplierEightDAnalysisSourceDto } from './supplier-eight-d.dto.js';

export async function readSupplierAnalysisSources(tx: Prisma.TransactionClient, actor: AuthorizedSessionUser, organizationId: string, supplierProblemId: string) {
  if (actor.accountType !== 'INTERNAL') return [];
  const organization = Prisma.sql`${organizationId}::uuid`;
  const user = Prisma.sql`${actor.id}::uuid`;
  const processRead = featurePredicate(user, organization, Prisma.sql`'process-quality:defects:read'`);
  const customerRead = featurePredicate(user, organization, Prisma.sql`'customer-quality:complaints:read'`);
  const projectRead = featurePredicate(user, organization, Prisma.sql`'new-product-quality:projects:read'`);
  return tx.$queryRaw<SupplierEightDAnalysisSourceDto[]>`
    WITH copy_sources AS (
      SELECT source.value->>'kind' AS kind, source.value->>'sourceId' AS id
      FROM supplier_copy_provenance copy CROSS JOIN LATERAL jsonb_array_elements(copy.sources) source(value)
      WHERE copy.organization_id = ${organization} AND copy.supplier_problem_id = ${supplierProblemId}::uuid
    ), process_ids AS (
      SELECT id FROM copy_sources WHERE kind = 'PROCESS_LEDGER'
      UNION
      SELECT selection.defect_id::text FROM new_product_defect_selections selection
      JOIN copy_sources ON copy_sources.kind = 'NEW_PRODUCT_SELECTION' AND copy_sources.id = selection.id::text
      WHERE selection.organization_id = ${organization} AND ${projectRead}
    )
    SELECT 'process-quality' AS "sourceDomain", 'process-defect' AS "sourceType", defect.id AS "sourceId"
    FROM process_ids JOIN process_defects defect ON defect.organization_id = ${organization} AND defect.id::text = process_ids.id
    WHERE defect.archived_at IS NULL AND defect.responsibility_category = 'MATERIAL' AND ${processRead}
    UNION
    SELECT 'customer-quality', 'customer-complaint', complaint.id
    FROM copy_sources JOIN customer_quality_complaints complaint
      ON complaint.organization_id = ${organization} AND complaint.id::text = copy_sources.id
    WHERE copy_sources.kind = 'CUSTOMER_LEDGER' AND complaint.deleted_at IS NULL AND complaint.archived_at IS NULL
      AND complaint.ledger_maintenance->>'responsibilityCategory' = 'MATERIAL' AND ${customerRead}
    ORDER BY "sourceDomain", "sourceId"`;
}
