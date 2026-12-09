import { Prisma } from '../../generated/prisma/client.js';
import { INTERNAL_EIGHT_D_DOMAINS, internalEightDSql, type InternalEightDDomainDescriptor } from '../../common/eight-d/internal-eight-d-domain.js';
import type { ProblemDomainSummary, ProblemFollowupSql } from '../problem-index/problem-domain-registry.js';
import { isClosureReviewNode } from '../workflow/workflow-runtime-policy.js';
import { eightDError } from './process-eight-d-policy.js';
import type { ProcessEightDRecord } from './process-eight-d.types.js';

type FollowupFacts = {
  title?: string | null; description: string; ownerId: string | null; sectionId: string;
  analysisDueAt: string | null; submissionDueAt: string | null; closureDueAt: string | null;
  analysisCompletedAt: string | null; submittedAt: string | null;
};
type NameRow = { kind: 'owner' | 'section'; id: string; name: string };
const iso = (date: Date | null) => date?.toISOString() ?? null;

export function processEightDDisplayTitle(record: ProcessEightDRecord, document: Pick<FollowupFacts, 'title' | 'description'>): string {
  return Array.from(record.report.issueTitle?.trim() || document.title?.trim() || record.report.sourceTitle?.trim()
    || document.description?.trim() || record.problem.reportNumber).slice(0, 200).join('');
}

export function customerEightDSourceTitleSql(organizationId: Prisma.Sql, problemId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT NULLIF(BTRIM(history.source_snapshot #>> '{normalized,defectDescription}'), '')
    FROM domain_source_issue_link_history history
    WHERE history.organization_id = ${organizationId} AND history.problem_index_id = ${problemId}
      AND history.source_domain = 'customer-quality' AND history.source_type = 'customer-complaint'
      AND history.action IN ('PRIMARY_SELECTED', 'LINKED')
      AND NULLIF(BTRIM(history.source_snapshot #>> '{normalized,defectDescription}'), '') IS NOT NULL
    ORDER BY history.changed_at, history.action = 'PRIMARY_SELECTED' DESC, history.source_id, history.id LIMIT 1)`;
}

export function customerEightDSnapshotTitleSql(snapshot: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT NULLIF(BTRIM(source.value #>> '{sourceSnapshot,normalized,defectDescription}'), '')
    FROM jsonb_array_elements(COALESCE(${snapshot} -> 'sources', '[]'::jsonb)) WITH ORDINALITY AS source(value, ordinal)
    WHERE source.value ->> 'sourceDomain' = 'customer-quality'
      AND source.value ->> 'sourceType' = 'customer-complaint'
      AND NULLIF(BTRIM(source.value #>> '{sourceSnapshot,normalized,defectDescription}'), '') IS NOT NULL
    ORDER BY (source.value ->> 'sourceId' = ${snapshot} ->> 'primarySourceId') DESC NULLS LAST, source.ordinal LIMIT 1)`;
}

export function processEightDFollowupSql(domain: InternalEightDDomainDescriptor = INTERNAL_EIGHT_D_DOMAINS.PROCESS): Omit<ProblemFollowupSql, 'authorize'> {
  const tables = internalEightDSql(domain);
  const customer = domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER;
  const issueTitle = domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS || customer ? Prisma.sql`NULLIF(BTRIM(report.issue_title), ''),` : Prisma.empty;
  const sourceTitle = customer ? Prisma.sql`CASE WHEN revision.id IS NOT NULL THEN
    ${customerEightDSnapshotTitleSql(Prisma.sql`revision.snapshot`)}
    ELSE ${customerEightDSourceTitleSql(Prisma.sql`p.organization_id`, Prisma.sql`p.id`)} END,` : Prisma.empty;
  const sectionId = Prisma.sql`facts.section_id`;
  const stage = Prisma.sql`current_stage.code`;
  const sectionName = Prisma.sql`section.name`;
  const ownerName = Prisma.sql`COALESCE(NULLIF(BTRIM(owner.full_name), ''), owner.username)`;
  return {
    joins: Prisma.sql`
      JOIN ${tables.reports} report ON report.organization_id = p.organization_id AND report.problem_id = p.id
      JOIN workflow_instances instance ON instance.organization_id = p.organization_id AND instance.id = p.workflow_instance_id AND instance.problem_index_id = p.id
      JOIN workflow_nodes node ON node.organization_id = p.organization_id AND node.id = instance.current_node_id AND node.workflow_version_id = instance.workflow_version_id
      LEFT JOIN ${tables.revisions} revision ON revision.organization_id = p.organization_id AND revision.problem_id = p.id AND revision.id = report.closed_revision_id
      CROSS JOIN LATERAL (SELECT
        CASE WHEN revision.id IS NOT NULL THEN revision.snapshot -> 'document' ELSE report.document END AS document,
        CASE WHEN revision.id IS NOT NULL THEN (revision.snapshot ->> 'ownerUserId')::uuid ELSE p.owner_id END AS owner_id,
        COALESCE((revision.snapshot ->> 'responsibleSectionDepartmentId')::uuid, report.responsible_section_department_id) AS section_id
      ) facts
      CROSS JOIN LATERAL (SELECT
        COALESCE(facts.document ->> 'description', '') AS description,
        COALESCE(${customer ? Prisma.sql`NULLIF(BTRIM(revision.snapshot ->> 'issueTitle'), ''),` : Prisma.empty} ${issueTitle} NULLIF(BTRIM(facts.document ->> 'title'), ''), ${sourceTitle}
          NULLIF(BTRIM(facts.document ->> 'description'), ''), p.report_number) AS title
      ) display
      CROSS JOIN LATERAL (SELECT CASE
        WHEN p.status = 'ARCHIVED' OR p.archived_at IS NOT NULL THEN 'ARCHIVED'
        WHEN report.closed_revision_id IS NOT NULL OR p.closed_at IS NOT NULL OR p.status = 'CLOSED' THEN 'CLOSED'
        WHEN instance.status <> 'RUNNING' THEN instance.status::text
        WHEN jsonb_typeof(node.config) = 'object' AND node.config ? 'closureReview' THEN 'CLOSURE_REVIEW'
        WHEN report.submitted_at IS NOT NULL THEN 'CLOSURE'
        WHEN report.analysis_completed_at IS NOT NULL THEN 'SUBMISSION'
        ELSE 'ANALYSIS' END AS code
      ) current_stage
      LEFT JOIN departments section ON section.organization_id = p.organization_id AND section.id = ${sectionId}
      LEFT JOIN users owner ON owner.organization_id = p.organization_id AND owner.id = facts.owner_id`,
    stage,
    sectionId,
    sectionName,
    ownerName,
    dueAt: Prisma.sql`CASE ${stage}
      WHEN 'ANALYSIS' THEN report.analysis_due_at
      WHEN 'SUBMISSION' THEN report.submission_due_at
      WHEN 'CLOSURE' THEN report.closure_due_at
      WHEN 'CLOSURE_REVIEW' THEN report.closure_due_at END`,
    projection: Prisma.sql`LEFT(display.title, 200) AS title, display.description, ${sectionName} AS "sectionName", ${ownerName} AS "ownerName"`,
    search: (pattern) => Prisma.sql`display.title ILIKE ${pattern} OR display.description ILIKE ${pattern}`,
    summarize: ({ title, description, sectionName, ownerName }) => ({ title: title.slice(0, 200), description, domainUiKey: domain.resourceType, fields: [
      { key: 'responsibleSectionName', label: '责任科室', value: sectionName },
      { key: 'ownerName', label: '负责人', value: ownerName },
    ] }),
  };
}

function stage(record: ProcessEightDRecord, facts: FollowupFacts): string {
  if (record.problem.status === 'ARCHIVED' || record.problem.archivedAt) return '已归档';
  if (record.report.closedRevisionId || record.problem.closedAt || record.problem.status === 'CLOSED') return '已关闭';
  if (record.instance.status === 'CANCELLED') return '已取消';
  if (record.instance.status === 'SUSPENDED') return '已暂停';
  if (record.instance.status === 'FAILED') return '流程失败';
  if (record.instance.status === 'COMPLETED') return '流程已结束';
  if (isClosureReviewNode(record.node)) return '关闭审批中';
  if (facts.submittedAt) return '关闭阶段';
  return facts.analysisCompletedAt ? '完整提交阶段' : '分析阶段';
}

// Only already-authorized page records enter this read model; no directory or management permission is exposed.
export async function readProcessEightDFollowupSummaries(tx: Prisma.TransactionClient, records: readonly ProcessEightDRecord[], domain: InternalEightDDomainDescriptor = INTERNAL_EIGHT_D_DOMAINS.PROCESS): Promise<ReadonlyMap<string, ProblemDomainSummary>> {
  const tables = internalEightDSql(domain);
  const facts = new Map<string, FollowupFacts>();
  const organizations = new Map<string, ProcessEightDRecord[]>();
  for (const record of records) {
    const { problem, report } = record;
    let selected: FollowupFacts;
    if (report.closedRevisionId) {
      // Extract only list fields from the pinned revision, never sources, evidence or approval-round history.
      const [snapshot] = await tx.$queryRaw<FollowupFacts[]>(Prisma.sql`SELECT
        ${domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER ? Prisma.sql`
          COALESCE(snapshot ->> 'issueTitle', NULLIF(BTRIM(snapshot #>> '{document,title}'), ''), ${customerEightDSnapshotTitleSql(Prisma.sql`snapshot`)},
            NULLIF(BTRIM(snapshot #>> '{document,description}'), ''), ${problem.reportNumber}) AS title,` : Prisma.sql`snapshot #>> '{document,title}' AS title,`} COALESCE(snapshot #>> '{document,description}', '') AS description, snapshot ->> 'ownerUserId' AS "ownerId",
        snapshot ->> 'responsibleSectionDepartmentId' AS "sectionId",
        snapshot #>> '{deadlines,analysisDueAt}' AS "analysisDueAt", snapshot #>> '{deadlines,submissionDueAt}' AS "submissionDueAt",
        snapshot #>> '{deadlines,closureDueAt}' AS "closureDueAt", snapshot ->> 'analysisCompletedAt' AS "analysisCompletedAt",
        snapshot ->> 'submittedAt' AS "submittedAt"
        FROM ${tables.revisions} WHERE organization_id = ${problem.organizationId}::uuid
          AND problem_id = ${problem.id}::uuid AND id = ${report.closedRevisionId}::uuid`);
      if (!snapshot) eightDError('PROBLEM_REPORT_REVISION_NOT_FOUND', 404);
      selected = snapshot;
    } else {
      selected = { title: report.document.title, description: report.document.description, ownerId: problem.ownerId, sectionId: report.responsibleSectionDepartmentId,
        analysisDueAt: iso(report.analysisDueAt), submissionDueAt: iso(report.submissionDueAt), closureDueAt: iso(report.closureDueAt),
        analysisCompletedAt: iso(report.analysisCompletedAt), submittedAt: iso(report.submittedAt) };
    }
    facts.set(problem.id, selected);
    const group = organizations.get(problem.organizationId) ?? [];
    group.push(record); organizations.set(problem.organizationId, group);
  }

  const summaries = new Map<string, ProblemDomainSummary>();
  for (const [organizationId, group] of organizations) {
    const ownerIds = [...new Set(group.map(r => facts.get(r.problem.id)!.ownerId).filter((id): id is string => id !== null))];
    const sectionIds = [...new Set(group.map(r => facts.get(r.problem.id)!.sectionId))];
    const names = await tx.$queryRaw<NameRow[]>(Prisma.sql`
      SELECT 'owner' AS kind, id, COALESCE(NULLIF(BTRIM(full_name), ''), username) AS name FROM users
        WHERE organization_id = ${organizationId}::uuid AND ${ownerIds.length ? Prisma.sql`id IN (${Prisma.join(ownerIds.map(id => Prisma.sql`${id}::uuid`))})` : Prisma.sql`FALSE`}
      UNION ALL SELECT 'section' AS kind, id, name FROM departments
        WHERE organization_id = ${organizationId}::uuid AND id IN (${Prisma.join(sectionIds.map(id => Prisma.sql`${id}::uuid`))})`);
    const owners = new Map(names.filter(n => n.kind === 'owner').map(n => [n.id, n.name]));
    const sections = new Map(names.filter(n => n.kind === 'section').map(n => [n.id, n.name]));
    for (const record of group) {
      const selected = facts.get(record.problem.id)!;
      const title = domain === INTERNAL_EIGHT_D_DOMAINS.NEW_PRODUCT ? record.problem.reportNumber
        : domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER && record.report.closedRevisionId ? Array.from(selected.title!).slice(0, 200).join('')
        : processEightDDisplayTitle(record, selected);
      summaries.set(record.problem.id, { title, description: selected.description, domainUiKey: domain.resourceType, fields: [
        { key: 'responsibleSectionName', label: '责任科室', value: sections.get(selected.sectionId) ?? null },
        { key: 'ownerName', label: '负责人', value: selected.ownerId ? owners.get(selected.ownerId) ?? null : null },
        { key: 'stage', label: '当前阶段', value: stage(record, selected) },
        { key: 'analysisDueAt', label: '分析期限', value: selected.analysisDueAt },
        { key: 'submissionDueAt', label: '完整提交期限', value: selected.submissionDueAt },
        { key: 'closureDueAt', label: '关闭期限', value: selected.closureDueAt },
        { key: 'analysisCompletedAt', label: '分析完成时间', value: selected.analysisCompletedAt },
        { key: 'submittedAt', label: '完整提交时间', value: selected.submittedAt },
      ] });
    }
  }
  return summaries;
}
