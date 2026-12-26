import { Prisma } from '../../generated/prisma/client.js';
import type { AdminActor } from '../../common/security/admin-mutation.service.js';
import { INTERNAL_EIGHT_D_DOMAINS } from '../../common/eight-d/internal-eight-d-domain.js';
import type { ProblemDomainRegistry } from '../problem-index/problem-domain-registry.js';
import type { MaterialDefectQueryDto } from './material-defects.dto.js';
import { isMaterialFilter, isSourceFilter, materialDefectFilterCondition, type LedgerFilter, type LedgerFilterGroup } from './material-defects-filters.js';

const sourceColumns = {
  source: Prisma.sql`row.source`, sourceNumber: Prisma.sql`row.source_number`, description: Prisma.sql`row.description`,
  problemDate: Prisma.sql`row.problem_date`, defectQuantity: Prisma.sql`row.defect_quantity`, status: Prisma.sql`row.status`,
  severity: Prisma.sql`row.severity`, traceCode: Prisma.sql`row.trace_code`, analysisCompletedOn: Prisma.sql`row.analysis_completed_on`,
};
const problemColumns = {
  reportNumber: Prisma.sql`eight_d.report_number`, title: Prisma.sql`eight_d.title`, severity: Prisma.sql`eight_d.severity`,
  stage: Prisma.sql`eight_d.stage`, ownerName: Prisma.sql`eight_d.owner_name`, eightDStatus: Prisma.sql`eight_d.status`,
  dueAt: Prisma.sql`(eight_d.due_at AT TIME ZONE 'Asia/Shanghai')::date::text`,
};

function sourceCondition(filter: LedgerFilter) {
  const column = isMaterialFilter(filter) ? Prisma.sql`material.data ->> ${filter.field}::text` : sourceColumns[filter.field as keyof typeof sourceColumns];
  return materialDefectFilterCondition(column, filter);
}

function materialConditions(group: readonly LedgerFilter[], join: ' AND ' | ' OR ') {
  if (!group.length) return undefined;
  return Prisma.sql`EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_array_length(row.materials) = 0 THEN '[{}]'::jsonb ELSE row.materials END) AS material(data)
    WHERE ${Prisma.join(group.map(sourceCondition), join)})`;
}

function sourceConditions(filters: readonly LedgerFilter[], join: ' AND ' | ' OR ') {
  const direct = filters.filter(filter => !isMaterialFilter(filter)).map(sourceCondition);
  const material = materialConditions(filters.filter(isMaterialFilter), join);
  return material ? [...direct, material] : direct;
}

function sourceSearch(search?: string) {
  if (!search?.trim()) return Prisma.sql`TRUE`;
  return Prisma.sql`(strpos(lower(concat_ws(' ', row.source_number, row.description, row.trace_code, row.project_code)), lower(${search.trim()})) > 0
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(row.materials) AS material(data)
      WHERE strpos(lower(concat_ws(' ', material.data ->> 'materialCode', material.data ->> 'materialName', material.data ->> 'materialBatch',
        material.data ->> 'supplierCode', material.data ->> 'supplierName', material.data ->> 'sqeName')), lower(${search.trim()})) > 0))`;
}

function problemSourceMatches(organizationId: string, relation: 'source_rows' | 'selected', canReadProjects: boolean) {
  const source = Prisma.raw(relation);
  return Prisma.sql`SELECT link.problem_index_id AS problem_id, row.source, row.id AS source_id
    FROM ${source} row JOIN domain_source_issue_links link ON link.organization_id = ${organizationId}::uuid
      AND link.removed_at IS NULL AND link.source_domain = row.source_domain AND link.source_type = row.source_type AND link.source_id = row.id
    UNION
    SELECT link.problem_index_id, row.source, row.id
    FROM ${source} row JOIN new_product_defect_selections selection ON selection.organization_id = ${organizationId}::uuid
      AND selection.defect_id = row.id AND row.source = 'PROCESS'
    JOIN domain_source_issue_links link ON link.organization_id = selection.organization_id AND link.removed_at IS NULL
      AND link.source_domain = 'new-product-quality' AND link.source_type = 'new-product-defect-selection' AND link.source_id = selection.id
    UNION
    SELECT p.id, row.source, row.id
    FROM ${source} row JOIN problem_indexes p ON p.organization_id = ${organizationId}::uuid
      AND p.domain_code = 'supplier-quality' AND p.source_type = 'supplier-quality'
      AND p.source_id IN (row.incoming_problem_id, row.incoming_legacy_problem_id) AND row.source = 'INCOMING'
    UNION
    SELECT p.id, row.source, row.id
    FROM supplier_copy_provenance provenance CROSS JOIN LATERAL jsonb_array_elements(provenance.sources) copied(value)
    JOIN ${source} row ON copied.value->>'sourceId' = row.id::text
      AND ((row.source = 'PROCESS' AND copied.value->>'kind' = 'PROCESS_LEDGER')
        OR (row.source = 'CUSTOMER' AND copied.value->>'kind' = 'CUSTOMER_LEDGER'))
    JOIN problem_indexes p ON p.organization_id = provenance.organization_id AND p.domain_code = 'supplier-quality'
      AND p.source_type = 'supplier-quality' AND p.source_id = provenance.supplier_problem_id
    WHERE provenance.organization_id = ${organizationId}::uuid
    ${canReadProjects ? Prisma.sql`
    UNION
    SELECT problem.id, row.source, row.id
    FROM supplier_copy_provenance provenance CROSS JOIN LATERAL jsonb_array_elements(provenance.sources) copied(value)
    JOIN new_product_defect_selections selection ON selection.organization_id = provenance.organization_id
      AND copied.value->>'kind' = 'NEW_PRODUCT_SELECTION' AND copied.value->>'sourceId' = selection.id::text
    JOIN ${source} row ON row.source = 'PROCESS' AND row.id = selection.defect_id
    JOIN problem_indexes problem ON problem.organization_id = provenance.organization_id AND problem.domain_code = 'supplier-quality'
      AND problem.source_type = 'supplier-quality' AND problem.source_id = provenance.supplier_problem_id
    WHERE provenance.organization_id = ${organizationId}::uuid` : Prisma.empty}`;
}

function readPage(eligible: Prisma.Sql, dtoQuery: MaterialDefectQueryDto, order: Prisma.Sql) {
  return Prisma.sql`eligible AS MATERIALIZED (${eligible}), selected AS MATERIALIZED (
      SELECT * FROM eligible ORDER BY ${order} LIMIT ${dtoQuery.pageSize} OFFSET ${(dtoQuery.page - 1) * dtoQuery.pageSize}
    )`;
}

function problemRef(alias: 'p' | 'eight_d') {
  const tableName = Prisma.raw(alias);
  return Prisma.sql`jsonb_build_object('id', ${tableName}.id, 'reportNumber', ${tableName}.report_number, 'domainCode', ${tableName}.domain_code,
    'sourceType', ${tableName}.source_type, 'sourceId', ${tableName}.source_id, 'status', ${tableName}.status)`;
}

function sourceRef() {
  return Prisma.sql`jsonb_build_object('id', row.id, 'source', row.source, 'sourceNumber', row.source_number)`;
}

export function ledgerPageQuery(organizationId: string, sourceRows: Prisma.Sql, problemVisibility: Prisma.Sql | undefined,
  query: MaterialDefectQueryDto, group: LedgerFilterGroup | undefined, canReadProjects: boolean) {
  const direction = query.sortDirection === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const sort = Prisma.sql`problem_date ${direction} NULLS LAST, source, id`;
  const join = group?.logic === 'ANY' ? ' OR ' : ' AND ';
  const conditions = sourceConditions(group?.items ?? [], join);
  const eligible = Prisma.sql`SELECT row.* FROM source_rows row WHERE ${sourceSearch(query.search)}
    ${conditions.length ? Prisma.sql`AND (${Prisma.join(conditions, join)})` : Prisma.empty}`;
  const related = problemVisibility ? Prisma.sql`COALESCE((SELECT jsonb_agg(${problemRef('p')} ORDER BY p.report_number, p.id)
    FROM problem_source_matches matches JOIN problem_indexes p ON p.id = matches.problem_id
    WHERE matches.source = row.source AND matches.source_id = row.id AND p.organization_id = ${organizationId}::uuid
      AND p.archived_at IS NULL AND p.status <> 'ARCHIVED' AND ${problemVisibility}), '[]'::jsonb)` : Prisma.sql`'[]'::jsonb`;
  return Prisma.sql`WITH source_rows AS (${sourceRows}), ${readPage(eligible, query, sort)}
    ${problemVisibility ? Prisma.sql`, problem_source_matches AS MATERIALIZED (${problemSourceMatches(organizationId, 'selected', canReadProjects)})` : Prisma.empty}
    SELECT (SELECT count(*)::int FROM eligible) AS total, COALESCE((SELECT jsonb_agg(${sourceRef()} || jsonb_build_object(
      'version', row.version, 'problemDate', row.problem_date, 'description', row.description, 'defectQuantity', row.defect_quantity,
      'status', row.status, 'severity', row.severity, 'traceCode', row.trace_code, 'analysisCompletedOn', row.analysis_completed_on,
      'updatedAt', row.updated_at, 'materials', row.materials, 'eightDs', ${related}) ORDER BY ${sort}) FROM selected row), '[]'::jsonb) AS items`;
}

function eightDReadModel(organizationId: string, visibility: Prisma.Sql, registry: ProblemDomainRegistry, actor: AdminActor, canReadProjects: boolean) {
  const problemFields = Prisma.sql`p.id, p.report_number, p.domain_code, p.source_type, p.source_id, p.status, p.severity, p.owner_id, p.updated_at, p.version`;
  const where = Prisma.sql`p.organization_id = ${organizationId}::uuid AND p.archived_at IS NULL AND p.status <> 'ARCHIVED' AND ${visibility}`;
  const internal = [INTERNAL_EIGHT_D_DOMAINS.PROCESS, INTERNAL_EIGHT_D_DOMAINS.CUSTOMER, INTERNAL_EIGHT_D_DOMAINS.NEW_PRODUCT].map(domain => {
    const { sql, predicate } = registry.followup(domain.domainCode, domain.sourceType, actor, organizationId);
    const projectJoin = canReadProjects && domain === INTERNAL_EIGHT_D_DOMAINS.NEW_PRODUCT;
    return Prisma.sql`SELECT ${problemFields}, (p.workflow_instance_id IS NOT NULL) AS deletion_eligible, ${sql.stage} AS stage, ${sql.dueAt} AS due_at, display.title, display.description,
      ${projectJoin ? Prisma.sql`report_project.code` : Prisma.sql`NULL::text`} AS project_code, ${sql.ownerName} AS owner_name
      FROM problem_indexes p ${sql.joins}
      ${projectJoin ? Prisma.sql`LEFT JOIN new_product_defect_selections report_selection ON report_selection.organization_id = p.organization_id
        AND report_selection.id = p.source_id
        LEFT JOIN new_product_projects report_project ON report_project.organization_id = p.organization_id
          AND report_project.id = report_selection.project_id` : Prisma.empty}
      WHERE ${where} AND ${predicate}`;
  });
  const supplier = Prisma.sql`SELECT ${problemFields}, (p.workflow_instance_id IS NOT NULL AND control.incoming_source_id IS NOT NULL
    AND supplier.reply_mode = 'INTERNAL' AND supplier.response_form = 'EIGHT_D') AS deletion_eligible, state.stage,
    CASE state.stage WHEN 'ANALYSIS' THEN COALESCE(control.analysis_due_at, p.due_at)
      WHEN 'SUBMISSION' THEN control.submission_due_at
      WHEN 'CLOSURE' THEN control.closure_due_at WHEN 'CLOSURE_REVIEW' THEN control.closure_due_at END AS due_at,
    supplier.title, supplier.defect_description AS description, NULL::text AS project_code, NULLIF(BTRIM(owner.full_name), '') AS owner_name
    FROM problem_indexes p JOIN supplier_quality_problems supplier ON supplier.owner_organization_id = p.organization_id
      AND supplier.id = p.source_id AND supplier.problem_index_id = p.id
    LEFT JOIN supplier_eight_d_controls control ON control.organization_id = p.organization_id AND control.problem_index_id = p.id
      AND control.supplier_problem_id = supplier.id
    LEFT JOIN users owner ON owner.organization_id = p.organization_id AND owner.id = p.owner_id
    LEFT JOIN workflow_instances instance ON instance.organization_id = p.organization_id AND instance.problem_index_id = p.id AND instance.id = p.workflow_instance_id
    LEFT JOIN workflow_nodes node ON node.organization_id = p.organization_id AND node.workflow_version_id = instance.workflow_version_id AND node.id = instance.current_node_id
    CROSS JOIN LATERAL (SELECT CASE
      WHEN control.closed_at IS NOT NULL OR p.closed_at IS NOT NULL OR p.status = 'CLOSED' THEN 'CLOSED'
      WHEN instance.status <> 'RUNNING' THEN instance.status::text
      WHEN node.config ? 'closureReview' THEN 'CLOSURE_REVIEW'
      WHEN control.submitted_revision_id IS NOT NULL THEN 'CLOSURE'
      WHEN control.analysis_completed_at IS NOT NULL THEN 'SUBMISSION' ELSE 'ANALYSIS' END AS stage) state
    WHERE ${where} AND p.domain_code = 'supplier-quality' AND p.source_type = 'supplier-quality'`;
  return Prisma.join([...internal, supplier], ' UNION ALL ');
}

export function eightDPageQuery(organizationId: string, sourceRows: Prisma.Sql, visibility: Prisma.Sql,
  query: MaterialDefectQueryDto, group: LedgerFilterGroup | undefined, registry: ProblemDomainRegistry, actor: AdminActor, canReadProjects: boolean) {
  const direction = query.sortDirection === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const sort = Prisma.sql`updated_at ${direction}, id`;
  const join = group?.logic === 'ANY' ? ' OR ' : ' AND ';
  const matchingSource = Prisma.sql`SELECT row.* FROM problem_source_matches matches
    JOIN source_rows row ON row.id = matches.source_id AND row.source = matches.source WHERE matches.problem_id = eight_d.id`;
  const sourceFilters = sourceConditions(group?.items.filter(isSourceFilter) ?? [], join);
  const problemFilters = group?.items.filter(filter => !isSourceFilter(filter)).map(filter =>
    materialDefectFilterCondition(problemColumns[filter.field as keyof typeof problemColumns], filter)) ?? [];
  if (sourceFilters.length) problemFilters.push(Prisma.sql`EXISTS (${matchingSource} AND (${Prisma.join(sourceFilters, join)}))`);
  const search = query.search?.trim();
  const eligible = Prisma.sql`SELECT eight_d.* FROM eight_d_rows eight_d WHERE EXISTS (${matchingSource})
    ${search ? Prisma.sql`AND (strpos(lower(concat_ws(' ', eight_d.report_number, eight_d.title, eight_d.description, eight_d.project_code)), lower(${search})) > 0
      OR EXISTS (${matchingSource} AND ${sourceSearch(search)}))` : Prisma.empty}
    ${problemFilters.length ? Prisma.sql`AND (${Prisma.join(problemFilters, join)})` : Prisma.empty}`;
  return Prisma.sql`WITH source_rows AS MATERIALIZED (${sourceRows}), problem_source_matches AS MATERIALIZED (${problemSourceMatches(organizationId, 'source_rows', canReadProjects)}),
    eight_d_rows AS (${eightDReadModel(organizationId, visibility, registry, actor, canReadProjects)}),
    ${readPage(eligible, query, sort)}
    SELECT (SELECT count(*)::int FROM eligible) AS total, COALESCE((SELECT jsonb_agg(${problemRef('eight_d')} || jsonb_build_object(
      'title', eight_d.title, 'version', eight_d.version, 'deletionEligible', eight_d.deletion_eligible,
      'severity', eight_d.severity, 'stage', eight_d.stage, 'ownerId', eight_d.owner_id, 'ownerName', eight_d.owner_name,
      'dueAt', eight_d.due_at, 'updatedAt', eight_d.updated_at, 'sources', matches.sources, 'materials', matches.materials) ORDER BY ${sort})
    FROM selected eight_d CROSS JOIN LATERAL (WITH matched AS (${matchingSource}) SELECT
      (SELECT jsonb_agg(${sourceRef()} ORDER BY row.source, row.id) FROM matched row) AS sources,
      COALESCE((SELECT jsonb_agg(item.value ORDER BY row.source, row.id, item.ord) FROM matched row
        CROSS JOIN LATERAL jsonb_array_elements(row.materials) WITH ORDINALITY item(value, ord)), '[]'::jsonb) AS materials) matches), '[]'::jsonb) AS items`;
}
