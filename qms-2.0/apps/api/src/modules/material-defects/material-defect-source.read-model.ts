import { Prisma } from '../../generated/prisma/client.js';
import type { MaterialDefectSource } from './material-defects.dto.js';

export const sourcePermissions: Readonly<Record<MaterialDefectSource, string>> = {
  PROCESS: 'process-quality:defects:read',
  CUSTOMER: 'customer-quality:complaints:read',
  INCOMING: 'supplier-incoming:defects:read',
};

const emptySource = Prisma.sql`SELECT NULL::uuid AS id, NULL::text AS source, NULL::text AS source_domain, NULL::text AS source_type,
  NULL::text AS source_number, NULL::int AS version, NULL::text AS problem_date, NULL::text AS description, NULL::int AS defect_quantity,
  NULL::text AS status, NULL::text AS severity, NULL::text AS trace_code, NULL::text AS project_code, NULL::text AS analysis_completed_on,
  NULL::timestamptz AS updated_at, NULL::jsonb AS materials, NULL::uuid AS incoming_problem_id, NULL::uuid AS incoming_legacy_problem_id
  WHERE FALSE`;

function material(id: Prisma.Sql, code: Prisma.Sql, name: Prisma.Sql, batch: Prisma.Sql, supplierName: Prisma.Sql, supplierCode: Prisma.Sql,
  sqeUserId: Prisma.Sql, sqeName: Prisma.Sql, verification: Prisma.Sql) {
  return Prisma.sql`jsonb_build_object('id', ${id}, 'materialCode', ${code}, 'materialName', ${name}, 'materialBatch', ${batch},
    'supplierName', ${supplierName}, 'supplierCode', ${supplierCode}, 'sqeUserId', ${sqeUserId}, 'sqeName', ${sqeName}, 'verification', ${verification})`;
}

function processSources(organizationId: string, readProfiles: boolean): Prisma.Sql {
  const supplier = readProfiles ? Prisma.sql`profile.display_name` : Prisma.sql`NULL::text`;
  const supplierCode = readProfiles ? Prisma.sql`profile.business_code` : Prisma.sql`NULL::text`;
  const item = material(Prisma.sql`item.id`, Prisma.sql`item.material_code`, Prisma.sql`item.material_name`, Prisma.sql`item.material_batch`,
    supplier, supplierCode, Prisma.sql`item.sqe_user_id`, Prisma.sql`NULLIF(BTRIM(sqe.full_name), '')`, Prisma.sql`item.verification`);
  return Prisma.sql`SELECT defect.id, 'PROCESS'::text AS source, 'process-quality'::text AS source_domain, 'process-defect'::text AS source_type,
    COALESCE(NULLIF(defect.external_record_key, ''), NULLIF(defect.work_order_code, '')) AS source_number, defect.version,
    (defect.occurred_at AT TIME ZONE 'Asia/Shanghai')::date::text AS problem_date,
    NULLIF(defect.description, '') AS description, defect.defect_quantity, defect.ledger_status::text AS status, NULL::text AS severity,
    defect.trace_code, COALESCE(NULLIF(defect.project_snapshot #>> '{project,code}', ''), NULLIF(defect.project_code, '')) AS project_code,
    NULL::text AS analysis_completed_on, defect.updated_at,
    COALESCE((SELECT jsonb_agg(${item} ORDER BY item.position, item.id)
      FROM process_defect_material_items item
      ${readProfiles ? Prisma.sql`LEFT JOIN supplier_business_profiles profile ON profile.owner_organization_id = item.organization_id
        AND (profile.id = item.supplier_profile_id OR (item.supplier_profile_id IS NULL AND profile.supplier_organization_id = item.supplier_organization_id))` : Prisma.empty}
      LEFT JOIN users sqe ON sqe.organization_id = item.organization_id AND sqe.id = item.sqe_user_id AND sqe.deleted_at IS NULL AND sqe.status = 'ACTIVE'
      WHERE item.organization_id = defect.organization_id AND item.defect_id = defect.id AND item.removed_at IS NULL), '[]'::jsonb) AS materials,
    NULL::uuid AS incoming_problem_id, NULL::uuid AS incoming_legacy_problem_id
    FROM process_defects defect WHERE defect.organization_id = ${organizationId}::uuid AND defect.archived_at IS NULL
      AND defect.responsibility_category = 'MATERIAL'`;
}

function customerSources(organizationId: string, readProfiles: boolean): Prisma.Sql {
  const item = material(Prisma.sql`NULL::uuid`, Prisma.sql`complaint.ledger_maintenance ->> 'materialCode'`, Prisma.sql`complaint.ledger_maintenance ->> 'materialName'`,
    Prisma.sql`NULL::text`,
    readProfiles ? Prisma.sql`COALESCE(profile.display_name, complaint.ledger_maintenance ->> 'supplierName')` : Prisma.sql`NULL::text`,
    readProfiles ? Prisma.sql`profile.business_code` : Prisma.sql`NULL::text`, Prisma.sql`NULL::uuid`, Prisma.sql`NULL::text`, Prisma.sql`NULL::text`);
  const detail = material(Prisma.sql`entry.value ->> 'id'`, Prisma.sql`entry.value ->> 'materialCode'`, Prisma.sql`entry.value ->> 'materialName'`,
    Prisma.sql`entry.value ->> 'materialBatch'`, readProfiles ? Prisma.sql`COALESCE(entry_profile.display_name, entry.value ->> 'supplierName')` : Prisma.sql`NULL::text`,
    readProfiles ? Prisma.sql`entry_profile.business_code` : Prisma.sql`NULL::text`, Prisma.sql`sqe.id`, Prisma.sql`NULLIF(BTRIM(sqe.full_name), '')`, Prisma.sql`NULL::text`);
  return Prisma.sql`SELECT complaint.id, 'CUSTOMER'::text AS source, 'customer-quality'::text AS source_domain, 'customer-complaint'::text AS source_type,
    complaint.complaint_number AS source_number, complaint.version,
    NULLIF(complaint.ledger_normalized ->> 'occurredOn', '') AS problem_date,
    COALESCE(NULLIF(complaint.ledger_normalized ->> 'defectDescription', ''), NULLIF(complaint.defect_description, '')) AS description,
    CASE WHEN jsonb_typeof(complaint.ledger_normalized -> 'quantity') = 'number' THEN (complaint.ledger_normalized ->> 'quantity')::integer END AS defect_quantity,
    COALESCE(complaint.ledger_status, CASE WHEN complaint.status = 'CLOSED' THEN 'CLOSED' ELSE 'FOLLOWING' END) AS status,
    complaint.severity, COALESCE(complaint.ledger_normalized ->> 'barcode', complaint.ledger_normalized #>> '{barcodes,0}') AS trace_code,
    COALESCE(mapped_project.code, entered_project.code) AS project_code,
    complaint.ledger_maintenance ->> 'analysisCompletedOn' AS analysis_completed_on, complaint.updated_at,
    CASE WHEN jsonb_typeof(complaint.ledger_maintenance -> 'materials') = 'array' THEN COALESCE((
      SELECT jsonb_agg(${detail} ORDER BY entry.position)
      FROM jsonb_array_elements(complaint.ledger_maintenance -> 'materials') WITH ORDINALITY AS entry(value, position)
      LEFT JOIN users sqe ON sqe.organization_id = complaint.organization_id AND sqe.id::text = entry.value ->> 'responsibleSqeId'
        AND sqe.status = 'ACTIVE' AND sqe.deleted_at IS NULL
      ${readProfiles ? Prisma.sql`LEFT JOIN supplier_business_profiles entry_profile ON entry_profile.owner_organization_id = complaint.organization_id
        AND entry_profile.id::text = entry.value ->> 'supplierProfileId'` : Prisma.empty}
    ), '[]'::jsonb)
    WHEN COALESCE(complaint.ledger_maintenance ->> 'materialCode', complaint.ledger_maintenance ->> 'supplierProfileId') IS NOT NULL
      THEN jsonb_build_array(${item}) ELSE '[]'::jsonb END AS materials,
    NULL::uuid AS incoming_problem_id, NULL::uuid AS incoming_legacy_problem_id
    FROM customer_quality_complaints complaint
    LEFT JOIN component_project_mappings mapping ON mapping.organization_id = complaint.organization_id AND mapping.status = 'ACTIVE'
      AND mapping.component_code = COALESCE(complaint.ledger_normalized ->> 'componentCode', complaint.product_code)
    LEFT JOIN component_project_records mapped_project ON mapped_project.organization_id = complaint.organization_id
      AND mapped_project.id = mapping.project_record_id AND mapped_project.status = 'ACTIVE'
    LEFT JOIN component_project_records entered_project ON entered_project.organization_id = complaint.organization_id
      AND entered_project.code = COALESCE(NULLIF(BTRIM(complaint.ledger_raw ->> 'projectCode'), ''), complaint.ledger_normalized ->> 'projectCode')
      AND entered_project.status = 'ACTIVE'
    ${readProfiles ? Prisma.sql`LEFT JOIN supplier_business_profiles profile ON profile.owner_organization_id = complaint.organization_id
      AND profile.id::text = complaint.ledger_maintenance ->> 'supplierProfileId'` : Prisma.empty}
    WHERE complaint.organization_id = ${organizationId}::uuid AND complaint.deleted_at IS NULL AND complaint.archived_at IS NULL
      AND complaint.ledger_maintenance ->> 'responsibilityCategory' = 'MATERIAL'`;
}

function incomingSources(organizationId: string): Prisma.Sql {
  const item = material(Prisma.sql`NULL::uuid`, Prisma.sql`defect.facts ->> 'materialCode'`, Prisma.sql`defect.facts ->> 'materialName'`,
    Prisma.sql`defect.facts ->> 'incomingBatch'`, Prisma.sql`defect.facts ->> 'supplierName'`, Prisma.sql`defect.facts ->> 'supplierBusinessCode'`,
    Prisma.sql`sqe.id`, Prisma.sql`NULLIF(BTRIM(sqe.full_name), '')`, Prisma.sql`NULL::text`);
  return Prisma.sql`SELECT defect.id, 'INCOMING'::text AS source, 'supplier-incoming'::text AS source_domain, 'supplier-incoming-defect'::text AS source_type,
    NULLIF(defect.facts ->> 'oaNumber', '') AS source_number, defect.version, (defect.created_at AT TIME ZONE 'Asia/Shanghai')::date::text AS problem_date,
    defect.facts ->> 'defectDescription' AS description,
    CASE WHEN jsonb_typeof(defect.facts -> 'defectQuantity') = 'number' THEN (defect.facts ->> 'defectQuantity')::integer END AS defect_quantity,
    CASE WHEN defect.status = 'DRAFT' THEN 'DRAFT' WHEN defect.facts ->> 'disposition' = 'CLOSED' THEN 'CLOSED' ELSE 'FOLLOWING' END AS status,
    defect.facts ->> 'severity' AS severity, defect.facts ->> 'reelCode' AS trace_code, NULL::text AS project_code, NULL::text AS analysis_completed_on, defect.updated_at,
    CASE WHEN COALESCE(defect.facts ->> 'materialCode', defect.facts ->> 'profileId', defect.facts ->> 'responsibleSqeId') IS NOT NULL
      THEN jsonb_build_array(${item}) ELSE '[]'::jsonb END AS materials,
    defect.problem_id AS incoming_problem_id, defect.legacy_problem_id AS incoming_legacy_problem_id
    FROM supplier_incoming_defects defect
    LEFT JOIN users sqe ON sqe.organization_id = defect.owner_organization_id AND sqe.id::text = defect.facts ->> 'responsibleSqeId'
      AND sqe.status = 'ACTIVE' AND sqe.deleted_at IS NULL
    WHERE defect.owner_organization_id = ${organizationId}::uuid AND defect.deleted_at IS NULL`;
}

export function sourceReadModel(organizationId: string, sources: readonly MaterialDefectSource[], readProfiles: boolean) {
  const projections: Prisma.Sql[] = [];
  if (sources.includes('PROCESS')) projections.push(processSources(organizationId, readProfiles));
  if (sources.includes('CUSTOMER')) projections.push(customerSources(organizationId, readProfiles));
  if (sources.includes('INCOMING')) projections.push(incomingSources(organizationId));
  return projections.length ? Prisma.join(projections, ' UNION ALL ') : emptySource;
}
