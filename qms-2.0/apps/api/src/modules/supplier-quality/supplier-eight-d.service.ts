import { readIncomingReportSources } from './incoming-followup-read.js';
import { readSupplierAnalysisSources } from './supplier-analysis-sources.read-model.js';
import { HttpException, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { isISO8601, isUUID } from 'class-validator';
import { Prisma, type WorkflowNode } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ControlledValidationException } from '../../common/contracts/controlled-validation.exception.js';
import { effectivePositionAssignmentWhere } from '../../common/security/effective-role-grants.js';
import { hasPlatformAdministrator } from '../../common/security/platform-administrator.js';
import type { AdministrativeLifecycleImpact } from '../../common/security/administrative-lifecycle.types.js';
import { assertActiveAuthentication, assertRecentAuthentication, isSecurityConcurrencyConflict, mfaPolicy } from '../../common/security/session-security.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { FileLifecycleService } from '../file-management/file-lifecycle.service.js';
import type { FileResourceAction } from '../file-management/file-resource-access.js';
import { OrganizationResponsibilityService } from '../organization/organization-responsibility.service.js';
import { readOrganizationMemberOptions, resolveOrganizationMemberSnapshots } from '../organization/organization-member-directory.read-model.js';
import { readDepartmentLabel } from '../organization/organization-runtime.read-model.js';
import { organizationAdministrativeAffectedAssignments } from '../organization/organization-administrative-impact.read-model.js';
import { ProblemIndexService } from '../problem-index/problem-index.service.js';
import { PROBLEM_STATUSES } from '../problem-index/problem.types.js';
import { PROCESS_FOLLOWUP_STAGES, type ProcessFollowupStage } from '../problem-index/problem-index.dto.js';
import { OutboxService } from '../task-notification/outbox.service.js';
import { assertBusinessWorkflowAct, assertWorkflowFeature, featurePredicate } from '../workflow/workflow-access-policy.js';
import { WorkflowClosureRoundService } from '../workflow/workflow-closure-round.service.js';
import type { WorkflowClosureRoundDto } from '../workflow/workflow-closure-round.dto.js';
import type { WorkflowClosureContext, WorkflowClosureOperation, WorkflowSupplierSubmissionInput } from '../workflow/workflow-closure-round.types.js';
import type { WorkflowAdministrativeInvalidationInput, WorkflowAdministrativeTarget } from '../workflow/workflow-administrative-invalidation.types.js';
import { canonical, isClosureReviewNode, jsonObject, matchesCondition } from '../workflow/workflow-runtime-policy.js';
import { WorkflowRuntimeService } from '../workflow/workflow-runtime.service.js';
import { createWorkflowStart, persistWorkflowMutation } from '../workflow/workflow-start.js';
import { analysisCompletionIssues, analysisPlan, completedD7EvidenceIssues, completedD7EvidenceRows, documentFileIds, emptyProcessEightDDocument, normalizeProcessEightDDocument, ProcessEightDDocumentError, submissionIssues } from '../process-quality/process-eight-d-document.js';
import type { EightDTeamOptionsQueryDto } from '../process-quality/process-eight-d-document-team.dto.js';
import { deadlineChange, flowChanges, readFlowChanges, storeFlowChanges, type FlowProjection } from '../process-quality/eight-d-flow-changes.js';
import type { ProcessEightDFlowRecordDto } from '../process-quality/process-eight-d.dto.js';
import { eightDError as fail, eightDRequestDigest } from '../process-quality/process-eight-d-policy.js';
import { SupplierWorkflowBindingService } from './supplier-workflow-binding.service.js';
import { WorkflowClosureTemplateService } from '../workflow/workflow-closure-template.service.js';
import type { IssueSupplierEightDDto, SaveSupplierEightDDto, SupplierEightDAnalysisCompleteDto, SupplierEightDCollaboratorsDto, SupplierEightDDeadlinesDto, SupplierEightDReportDto, SupplierEightDVersionDto, SupplierPortalEightDApprovalRoundDto } from './supplier-eight-d.dto.js';
import type { IncomingFollowupQuery, IncomingIssueReceipt, SupplierEightDActor, SupplierEightDControl, SupplierEightDDeadlineContext, SupplierEightDDisclosureContext, SupplierEightDIncomingIssueInput, SupplierEightDRecord } from './supplier-eight-d.types.js';
import type { SupplierEightDReportRead } from './supplier-eight-d-report.model.js';
import { supplierDeadlineReviewerEligible, type SupplierDeadlineStage } from './supplier-eight-d-deadline.policy.js';
import type { SupplierEightDTaskContext } from './supplier-eight-d-task.types.js';
import { assertAdminAccess } from '../../common/security/admin-mutation.service.js';
import type { SupplierEightDAdministrativeQueryDto, SupplierEightDAdministrativeReconfigureDto,
  SupplierEightDAdministrativePageDto, SupplierEightDAdministrativeResultDto } from './supplier-eight-d-administrative.dto.js';

const columns = Prisma.sql`supplier_problem_id AS "supplierProblemId", organization_id AS "organizationId", problem_index_id AS "problemIndexId",
  sqe_user_id AS "sqeUserId", sqe_assignment_id AS "sqeAssignmentId", responsible_section_department_id AS "responsibleSectionDepartmentId",
  row_version AS "rowVersion", analysis_due_at AS "analysisDueAt", analysis_completed_at AS "analysisCompletedAt", submission_due_at AS "submissionDueAt",
  closure_due_at AS "closureDueAt", submitted_revision_id AS "submittedRevisionId", approved_revision_id AS "approvedRevisionId", approved_snapshot AS "approvedSnapshot", closed_at AS "closedAt",
  incoming_source_id AS "incomingSourceId", professional_user_id AS "professionalUserId", collaborator_user_ids AS "collaboratorUserIds"`;
const iso = (date: Date | null) => date?.toISOString() ?? null;
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const readableName = (value: string | null | undefined) => value?.trim() && !isUUID(value.trim()) ? value.trim() : null;
const flowActions = {
  SUPPLIER_EIGHT_D_SAVE: '保存 8D 报告',
  SUPPLIER_EIGHT_D_ISSUE: '发起供应商 8D', SUPPLIER_EIGHT_D_INCOMING_AUTO_ISSUE: '自动发起来料 8D',
  SUPPLIER_EIGHT_D_INCOMING_MANUAL_ISSUE: '发起来料 8D', SUPPLIER_EIGHT_D_ANALYSIS_COMPLETE: '确认分析完成',
  SUPPLIER_EIGHT_D_SUBMIT: '提交关闭审核', SUPPLIER_EIGHT_D_RETURN: '退回处理', SUPPLIER_EIGHT_D_CLOSED: '关闭 8D',
  SUPPLIER_EIGHT_D_DEADLINES: '设置办理期限', SUPPLIER_EIGHT_D_COLLABORATOR_ADDED: '新增协作者',
  SUPPLIER_EIGHT_D_COLLABORATOR_REMOVED: '移除协作者', SUPPLIER_EIGHT_D_RECONFIGURED: '调整责任配置',
} as const;
const deadlineActions = {
  SUPPLIER_EIGHT_D_DEADLINE_REQUESTED: '申请延期', SUPPLIER_EIGHT_D_DEADLINE_MANAGER_PENDING: 'SQE 审核通过，待管理审核',
  SUPPLIER_EIGHT_D_DEADLINE_APPROVED: '延期已通过', SUPPLIER_EIGHT_D_DEADLINE_RETURNED: '延期已退回',
  SUPPLIER_EIGHT_D_DEADLINE_CANCELLED: '取消延期申请', SUPPLIER_EIGHT_D_DEADLINE_ADMINISTRATIVELY_CANCELLED: '取消延期申请',
} as const;
const deadlineStages: Record<SupplierDeadlineStage, string> = { ANALYSIS: '分析期限', SUBMISSION: '完整提交期限', CLOSURE: '关闭期限' };
type SupplierFlowEvent = FlowProjection & { occurredAt: string; userId?: string | null; person?: string; content: string };
type Receipt = { supplierProblemId: string; action: string; digest: string; response: Prisma.JsonValue };
type IncomingFollowupRow = IncomingIssueReceipt & {
  version: number;
  title: string; supplierName: string; materialCode: string; phase: string; stage: ProcessFollowupStage;
  ownerId: string; ownerName: string | null; analysisDueAt: Date | null; analysisCompletedAt: Date | null; effectiveDueAt: Date | null;
};

@Injectable()
export class SupplierEightDService {
  constructor(private readonly prisma: PrismaService, private readonly problems: ProblemIndexService,
    private readonly bindings: SupplierWorkflowBindingService, private readonly rounds: WorkflowClosureRoundService,
    private readonly responsibilities: OrganizationResponsibilityService, private readonly files: FileLifecycleService,
    private readonly audit: AuditLogService, private readonly outbox: OutboxService,
    private readonly runtime: WorkflowRuntimeService, private readonly templates: WorkflowClosureTemplateService) {}

  async listIncomingFollowup(actor: SupplierEightDActor, query: IncomingFollowupQuery) {
    if (actor.accountType !== 'INTERNAL') fail('ORGANIZATION_SCOPE_DENIED', 403);
    const { page = 1, pageSize = 20, status, stage, responsibleSqeId, dueFrom, dueTo } = query;
    if (!Number.isInteger(page) || page < 1 || page > 1000000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100
      || status !== undefined && !PROBLEM_STATUSES.includes(status) || stage !== undefined && !PROCESS_FOLLOWUP_STAGES.includes(stage)
      || query.search !== undefined && (typeof query.search !== 'string' || query.search.length > 160)) fail('SUPPLIER_INPUT_INVALID', 400);
    if (responsibleSqeId !== undefined) this.uuid(responsibleSqeId);
    const parseDate = (value: string | undefined) => {
      if (value === undefined) return undefined;
      if (typeof value !== 'string' || !isISO8601(value, { strict: true }) || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)) fail('SUPPLIER_INPUT_INVALID', 400);
      return new Date(value);
    };
    const from = parseDate(dueFrom), to = parseDate(dueTo);
    if (from && to && from > to) fail('SUPPLIER_INPUT_INVALID', 400);
    const search = query.search?.trim();
    return this.transaction(async tx => {
      const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
      this.uuid(organizationId);
      await assertActiveAuthentication(tx, actor, 'SHARE');
      await assertAdminAccess(tx, actor, organizationId, ['supplier-incoming:defects:read', 'supplier-quality:issues:read']);
      await this.responsibilities.assertWorkflowOrganizationActive(tx, organizationId);
      const [result] = await tx.$queryRaw<{ total: number; items: IncomingFollowupRow[] }[]>(Prisma.sql`
        WITH matching AS MATERIALIZED (
          SELECT supplier.id, problem.id AS "problemIndexId", problem.report_number AS "reportNumber", problem.version, supplier.title,
            profile.display_name AS "supplierName", supplier.material_code AS "materialCode", node.name AS phase, state.stage,
            control.sqe_user_id AS "ownerId", person.name AS "ownerName", control.analysis_due_at AS "analysisDueAt",
            control.analysis_completed_at AS "analysisCompletedAt", deadline.due_at AS "effectiveDueAt", problem.created_at AS "createdAt"
          FROM supplier_eight_d_controls control
          JOIN problem_indexes problem ON problem.organization_id = control.organization_id AND problem.id = control.problem_index_id
          JOIN supplier_quality_problems supplier ON supplier.owner_organization_id = control.organization_id AND supplier.id = control.supplier_problem_id
            AND supplier.problem_index_id = problem.id AND supplier.id = problem.source_id
          JOIN supplier_business_profiles profile ON profile.owner_organization_id = control.organization_id AND profile.id = supplier.profile_id
            AND profile.supplier_organization_id IS NOT DISTINCT FROM supplier.supplier_organization_id
          JOIN workflow_instances instance ON instance.organization_id = control.organization_id AND instance.id = problem.workflow_instance_id AND instance.problem_index_id = problem.id
          JOIN workflow_versions version ON version.organization_id = control.organization_id AND version.id = instance.workflow_version_id AND version.status = 'PUBLISHED'
          JOIN workflow_nodes node ON node.organization_id = control.organization_id AND node.workflow_version_id = version.id AND node.id = instance.current_node_id
          LEFT JOIN users owner ON owner.organization_id = control.organization_id AND owner.id = control.sqe_user_id
          CROSS JOIN LATERAL (SELECT NULLIF(BTRIM(owner.full_name), '') AS name) person
          CROSS JOIN LATERAL (SELECT CASE
            WHEN problem.archived_at IS NOT NULL OR problem.status = 'ARCHIVED' THEN 'ARCHIVED'
            WHEN control.closed_at IS NOT NULL OR problem.closed_at IS NOT NULL OR problem.status = 'CLOSED' THEN 'CLOSED'
            WHEN instance.status <> 'RUNNING' THEN instance.status::text
            WHEN node.config ? 'closureReview' THEN 'CLOSURE_REVIEW'
            WHEN control.submitted_revision_id IS NOT NULL THEN 'CLOSURE'
            WHEN control.analysis_completed_at IS NOT NULL THEN 'SUBMISSION'
            ELSE 'ANALYSIS' END AS stage) state
          CROSS JOIN LATERAL (SELECT CASE state.stage
            WHEN 'ANALYSIS' THEN control.analysis_due_at WHEN 'SUBMISSION' THEN control.submission_due_at
            WHEN 'CLOSURE_REVIEW' THEN control.closure_due_at WHEN 'CLOSURE' THEN control.closure_due_at END AS due_at) deadline
          WHERE control.organization_id = ${organizationId}::uuid AND control.incoming_source_id IS NOT NULL
            AND problem.domain_code = 'supplier-quality' AND problem.source_type = 'supplier-quality' AND problem.problem_type = 'EIGHT_D'
            AND supplier.response_form = 'EIGHT_D' AND supplier.reply_mode = 'INTERNAL' AND problem.owner_id = control.sqe_user_id
            ${status !== 'ARCHIVED' && stage !== 'ARCHIVED' ? Prisma.sql`AND problem.archived_at IS NULL AND problem.status <> 'ARCHIVED'` : Prisma.empty}
            ${status ? Prisma.sql`AND problem.status::text = ${status}` : Prisma.empty}
            ${stage ? Prisma.sql`AND state.stage = ${stage}` : Prisma.empty}
            ${responsibleSqeId ? Prisma.sql`AND control.sqe_user_id = ${responsibleSqeId}::uuid` : Prisma.empty}
            ${from ? Prisma.sql`AND deadline.due_at >= ${from}` : Prisma.empty}
            ${to ? Prisma.sql`AND deadline.due_at <= ${to}` : Prisma.empty}
            ${search ? Prisma.sql`AND strpos(lower(concat_ws(' ', problem.report_number, supplier.title, supplier.material_code,
              profile.display_name, profile.business_code, node.name, state.stage, person.name)), lower(${search})) > 0` : Prisma.empty}
        ), selected AS (SELECT * FROM matching ORDER BY "createdAt" DESC, id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize})
        SELECT (SELECT count(*)::int FROM matching) AS total,
          COALESCE((SELECT jsonb_agg(to_jsonb(selected) - 'createdAt' ORDER BY "createdAt" DESC, id DESC) FROM selected), '[]'::jsonb) AS items`);
      await assertAdminAccess(tx, actor, organizationId, ['supplier-incoming:defects:read', 'supplier-quality:issues:read']);
      const { items, total } = result!;
      const dateTime = (value: Date | null) => value === null ? null : new Date(value).toISOString();
      return { page, pageSize, total, items: items.map(row => ({ ...row, analysisDueAt: dateTime(row.analysisDueAt),
        analysisCompletedAt: dateTime(row.analysisCompletedAt), effectiveDueAt: dateTime(row.effectiveDueAt) })) };
    });
  }

  async readIncomingIssue(tx: Prisma.TransactionClient, organizationId: string, defectId: string, supplierProblemId: string): Promise<IncomingIssueReceipt> {
    for (const id of [organizationId, defectId, supplierProblemId]) this.uuid(id);
    const [receipt] = await tx.$queryRaw<IncomingIssueReceipt[]>`SELECT control.supplier_problem_id AS id,
        problem.id AS "problemIndexId", problem.report_number AS "reportNumber"
      FROM supplier_eight_d_controls control JOIN problem_indexes problem ON problem.organization_id = control.organization_id AND problem.id = control.problem_index_id
      WHERE control.organization_id = ${organizationId}::uuid AND control.incoming_source_id = ${defectId}::uuid
        AND control.supplier_problem_id = ${supplierProblemId}::uuid`;
    if (!receipt) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    return receipt;
  }

  async assertIncomingProfessional(tx: Prisma.TransactionClient, organizationId: string, userId: string): Promise<void> {
    this.uuid(organizationId); this.uuid(userId);
    await this.incomingProfessional(tx, organizationId, userId, true);
  }

  private async incomingProfessional(tx: Prisma.TransactionClient, organizationId: string, userId: string, lock: boolean) {
    if (!await this.responsibilities.workflowCurrentAssignment(tx, organizationId, { userId }, lock)) fail('SUPPLIER_WORKFLOW_CONFIGURATION_INVALID', 409);
    const [reviewer] = await tx.$queryRaw<{ allowed: boolean }[]>(Prisma.sql`SELECT ${supplierDeadlineReviewerEligible(Prisma.sql`${userId}::uuid`, Prisma.sql`${organizationId}::uuid`)} AS allowed`);
    if (!reviewer?.allowed) fail('SUPPLIER_WORKFLOW_CONFIGURATION_INVALID', 409);
  }

  async preflightIncomingIssue(tx: Prisma.TransactionClient, input: SupplierEightDIncomingIssueInput): Promise<void> {
    await this.incomingIssueFacts(tx, input, false);
  }

  private async incomingIssueFacts(tx: Prisma.TransactionClient, input: SupplierEightDIncomingIssueInput, lock: boolean) {
    const { organizationId, defectId, profileId, responsibleSqeId, professionalUserId, issuerId } = input;
    for (const id of [organizationId, defectId, profileId, responsibleSqeId, professionalUserId, ...(issuerId === undefined ? [] : [issuerId])]) this.uuid(id);
    this.positive(input.sourceVersion);
    this.date(input.analysisDueAt);
    if (!['STRUCTURE', 'ELECTRONIC'].includes(input.materialCategory) || !['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(input.severity)
      || !Number.isInteger(input.defectQuantity) || input.defectQuantity < 1 || input.defectQuantity > 2147483647
      || typeof input.materialCode !== 'string' || !input.materialCode.trim() || input.materialCode.trim().length > 100
      || typeof input.defectDescription !== 'string' || !input.defectDescription.trim() || input.defectDescription.trim().length > 10000) fail('SUPPLIER_INPUT_INVALID', 400);
    if (professionalUserId.toLowerCase() === responsibleSqeId.toLowerCase()) fail('SUPPLIER_WORKFLOW_CONFIGURATION_INVALID', 409);
    if (lock) {
      await this.lockUsers(tx, [responsibleSqeId, professionalUserId, ...(issuerId ? [issuerId] : [])]);
      await tx.$queryRaw`SELECT id FROM supplier_business_profiles WHERE id = ${profileId}::uuid AND owner_organization_id = ${organizationId}::uuid FOR SHARE`;
    }
    await this.responsibilities.assertWorkflowOrganizationActive(tx, organizationId);
    const profile = await tx.supplierBusinessProfile.findFirst({ where: { id: profileId, ownerOrganizationId: organizationId } });
    if (!profile) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    const sqe = await this.responsibilities.workflowCurrentAssignment(tx, organizationId, { userId: responsibleSqeId }, lock);
    if (!sqe) fail('SUPPLIER_EIGHT_D_SQE_ASSIGNMENT_INVALID', 403);
    await this.sqeAssignment(tx, organizationId, sqe.assignmentId);
    if (!await this.feature(tx, organizationId, sqe.userId, 'supplier-quality:responses:read')
      || !await this.feature(tx, organizationId, sqe.userId, 'supplier-quality:responses:write')) fail('SUPPLIER_EIGHT_D_SQE_ASSIGNMENT_INVALID', 403);
    await this.incomingProfessional(tx, organizationId, professionalUserId, lock);
    return { profile, sqe };
  }

  async issueFromIncoming(tx: Prisma.TransactionClient, input: SupplierEightDIncomingIssueInput): Promise<IncomingIssueReceipt> {
    const { organizationId, defectId, sourceVersion, profileId, materialCode, materialCategory, defectDescription, defectQuantity, severity,
      responsibleSqeId, professionalUserId, analysisDueAt, issuerId, recurrence, reason, traceId } = input;
    this.uuid(organizationId); this.uuid(defectId);
    if (issuerId !== undefined) this.uuid(issuerId);
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`supplier-eight-d-incoming:${organizationId}:${defectId}`}, 0))::text`;
    const [existing] = await tx.$queryRaw<IncomingIssueReceipt[]>`SELECT control.supplier_problem_id AS id,
        problem.id AS "problemIndexId", problem.report_number AS "reportNumber"
      FROM supplier_eight_d_controls control JOIN problem_indexes problem ON problem.organization_id = control.organization_id AND problem.id = control.problem_index_id
      WHERE control.organization_id = ${organizationId}::uuid AND control.incoming_source_id = ${defectId}::uuid`;
    if (existing) return existing;
    const { profile, sqe } = await this.incomingIssueFacts(tx, input, true);
    const issueTitle = input.issueTitle === undefined ? input.defectDescription.trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '') : typeof input.issueTitle === 'string' ? input.issueTitle.trim() : '';
    if (!issueTitle || issueTitle.length > 200) fail('SUPPLIER_INPUT_INVALID', 400);
    if (issuerId) {
      const issuer = await tx.user.findUnique({ where: { id: issuerId }, select: { organizationId: true, accountType: true, status: true } });
      if (issuer?.accountType !== 'INTERNAL' || issuer.status !== 'ACTIVE') fail('WORKFLOW_NODE_FORBIDDEN', 403);
    }
    const binding = await this.templates.ensureBuiltInEightD(tx, organizationId, 'supplier-quality', traceId);
    const { id: supplierProblemId } = await tx.supplierQualityProblem.create({ data: {
      ownerOrganizationId: organizationId, supplierOrganizationId: profile.supplierOrganizationId, profileId,
      title: issueTitle, materialCode: materialCode.trim(), materialCategory, defectDescription: defectDescription.trim(), defectQuantity,
      severity, responseForm: 'EIGHT_D', replyMode: 'INTERNAL', internalResponderId: responsibleSqeId, createdById: issuerId ?? null,
    }, select: { id: true } });
    const problem = await this.problems.createFromDomain(tx as never, {
      organizationId, domainCode: 'supplier-quality', problemType: 'EIGHT_D', sourceType: 'supplier-quality', sourceId: supplierProblemId,
      severity, responsibleParty: profile.supplierOrganizationId ?? undefined, ownerId: responsibleSqeId, createdById: issuerId, traceId,
      eightDClassification: materialCategory === 'STRUCTURE' ? 'IQ0' : 'IQ1',
    });
    const problemIndexId = String(problem.id);
    const actor = issuerId ? { id: issuerId } : null;
    const started = await createWorkflowStart(tx, { organizationId, actor, problemIndexId, expectedProblemVersion: Number(problem.version),
      workflowDefinitionId: binding.workflowDefinitionId, workflowVersionId: binding.workflowVersionId, instanceKey: supplierProblemId,
      idempotencyKey: `s8d-incoming:${defectId}:${sourceVersion}`, traceId }, eightDRequestDigest({ defectId, sourceVersion }),
      { problems: this.problems, audit: this.audit, outbox: this.outbox }, null, undefined, undefined, true);
    const supplier = await tx.supplierQualityProblem.update({ where: { id: supplierProblemId }, data: {
      problemIndexId, version: { increment: 1 },
    } });
    await tx.$executeRaw`INSERT INTO supplier_eight_d_controls
      (supplier_problem_id, organization_id, problem_index_id, sqe_user_id, sqe_assignment_id, responsible_section_department_id,
       analysis_due_at, updated_by, incoming_source_id, incoming_source_version, professional_user_id, incoming_recurrence, incoming_recurrence_reason)
      VALUES (${supplierProblemId}::uuid, ${organizationId}::uuid, ${problemIndexId}::uuid, ${responsibleSqeId}::uuid, ${sqe.assignmentId}::uuid,
        ${sqe.departmentId}::uuid, ${analysisDueAt}, ${issuerId ?? null}::uuid, ${defectId}::uuid, ${sourceVersion}, ${professionalUserId}::uuid, ${recurrence ?? null}, ${reason ?? null})`;
    await tx.supplierResponseDraft.create({ data: { problemId: supplierProblemId, content: json(emptyProcessEightDDocument()), updatedById: issuerId ?? null } });
    await this.audit.record({ organizationId, actorUserId: issuerId ?? null, action: issuerId ? 'SUPPLIER_EIGHT_D_INCOMING_MANUAL_ISSUE' : 'SUPPLIER_EIGHT_D_INCOMING_AUTO_ISSUE', resourceType: 'SupplierEightD',
      resourceId: supplierProblemId, outcome: 'SUCCESS', traceId, metadata: { sourceId: defectId, sourceVersion, targetUserId: responsibleSqeId, ...(recurrence ? { recurrence } : {}) } }, tx);
    const eventDigest = createHash('sha256').update(`${organizationId}:${defectId}:${sourceVersion}`).digest('hex');
    await this.outbox.enqueue({ eventKey: `supplier-eight-d:${supplierProblemId}:ISSUE:${eventDigest}`, eventType: 'SUPPLIER_EIGHT_D_CHANGED',
      aggregateType: 'SupplierEightD', aggregateId: supplierProblemId,
      payload: { schemaVersion: 1, organizationId, supplierProblemId, problemId: problemIndexId, rowVersion: 1,
        contentVersion: supplier.version, instanceVersion: started.version, action: 'ISSUE' } }, tx);
    return { id: supplierProblemId, problemIndexId, reportNumber: String(problem.reportNumber) };
  }

  async read(actor: SupplierEightDActor, id: string): Promise<SupplierEightDReportDto> {
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, id, true);
      await this.authorizeRead(tx, actor, record);
      const report = await this.model(tx, actor, record);
      await this.authorizeRead(tx, actor, record);
      return report;
    });
  }

  async closureCheck(actor: SupplierEightDActor, id: string, draft: unknown) {
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, id, true);
      await this.authorizeSave(tx, actor, record);
      this.editable(record);
      const document = this.normalizeDraft(draft);
      const ids = documentFileIds(document);
      const available = ids.length
        ? await this.files.reportEvidenceAvailableIds(tx, actor, { resourceType: 'supplier-quality', resourceId: record.supplier.id }, ids) : new Set<string>();
      const analysisCompletedAt = canonical(analysisPlan(document)) === canonical(analysisPlan(this.document(record))) ? record.control.analysisCompletedAt : null;
      return submissionIssues(document, { analysisCompletedAt, submissionDueAt: record.control.submissionDueAt }, available);
    });
  }

  async approvalHistory(actor: SupplierEightDActor, id: string): Promise<WorkflowClosureRoundDto[]> {
    if (actor.accountType !== 'INTERNAL') fail('ORGANIZATION_SCOPE_DENIED', 403);
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, id, true);
      const organizationId = record.control.organizationId;
      await this.authorizeRead(tx, actor, record);
      await this.authorize(tx, actor, organizationId, 'workflow:act');
      const rounds = await this.rounds.readHistoryProjection(tx, organizationId, record.problem.id);
      const userIds = [...new Set(rounds.flatMap(round => round.duties.map(duty => duty.userId)))];
      const users = userIds.length ? await tx.user.findMany({ where: { organizationId, id: { in: userIds } }, select: { id: true, fullName: true } }) : [];
      const names = new Map(users.map(user => [user.id, user.fullName?.trim() || null]));
      await this.authorizeRead(tx, actor, record);
      await this.authorize(tx, actor, organizationId, 'workflow:act');
      return rounds.map(({ id, problemId, instanceId, workflowVersionId, contentVersion, roundNumber, status, version, createdAt, updatedAt, duties }) => ({
        id, problemId, instanceId, workflowVersionId, contentVersion, roundNumber, status, version, createdAt, updatedAt,
        duties: duties.map(({ id, duty, status, userId, decidedBy, comment, decidedAt, version }) => ({
          id, duty, status, userId, decidedBy, comment, decidedAt, version, userDisplayName: names.get(userId) ?? null,
        })),
      }));
    });
  }

  async portalApprovalHistory(actor: SupplierEightDActor, id: string): Promise<SupplierPortalEightDApprovalRoundDto[]> {
    if (actor.accountType !== 'SUPPLIER') fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, id, true);
      await this.authorizeRead(tx, actor, record);
      const rounds = await this.rounds.readHistoryProjection(tx, record.control.organizationId, record.problem.id);
      return rounds.map(round => ({
        id: round.id, roundNumber: round.roundNumber, contentVersion: round.contentVersion,
        status: round.status, createdAt: round.createdAt, updatedAt: round.updatedAt,
        duties: round.duties.map(duty => ({ id: duty.id, duty: duty.duty, status: duty.status, decidedAt: duty.decidedAt })),
      }));
    });
  }

  async flowRecords(actor: SupplierEightDActor, id: string, audience: 'INTERNAL' | 'SUPPLIER'): Promise<ProcessEightDFlowRecordDto[]> {
    if (actor.accountType !== audience) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, id, true);
      await this.authorizeRead(tx, actor, record);
      const { organizationId, incomingSourceId } = record.control;
      const portal = audience === 'SUPPLIER';
      const showRoundDetails = !portal && await this.can(() => this.authorize(tx, actor, organizationId, 'workflow:act'));
      const events: SupplierFlowEvent[] = [];
      const scope = { organizationId, resourceId: id, resourceType: 'SupplierEightD' };
      const published = portal && record.control.approvedSnapshot
        ? normalizeProcessEightDDocument(jsonObject(record.control.approvedSnapshot).document) : this.document(record);
      const details = await readFlowChanges(tx, { ...scope, ...(portal ? { supplierOrganizationId: actor.organizationId } : {}) },
        documentFileIds(published), async ids => {
          const files = new Map<string, { originalName: string; downloadable: boolean; resourceType: string }>();
          const types = !portal && record.control.closedAt ? ['supplier-quality', 'supplier-eight-d-supplement'] : ['supplier-quality'];
          for (const resourceType of types) {
            const allowed = await this.files.readHistoryFiles(tx, actor, { resourceType, resourceId: id }, ids);
            for (const [fileId, file] of allowed) files.set(fileId, { ...file, resourceType });
          }
          return files;
        });
      const changes = await this.audit.readSuccessfulResourceEvents(tx, { ...scope,
        action: portal ? ['SUPPLIER_EIGHT_D_SAVE', 'SUPPLIER_EIGHT_D_ANALYSIS_COMPLETE'] : Object.keys(flowActions) });
      const detailsByVersion = new Map(changes.flatMap(change => {
        const version = jsonObject(change.metadata).resourceVersion;
        const detail = details.get(change.id);
        return change.action.startsWith('SUPPLIER_EIGHT_D_COLLABORATOR_') && typeof version === 'number' && detail ? [[version, detail] as const] : [];
      }));
      const collaboratorVersions = new Set<number>();
      for (const change of changes) {
        let detail = details.get(change.id);
        if (portal && (!detail || !record.supplier.releasedToSupplierAt || change.createdAt < record.supplier.releasedToSupplierAt)) continue;
        if (showRoundDetails && change.action === 'SUPPLIER_EIGHT_D_RETURN') continue;
        let content: string = flowActions[change.action as keyof typeof flowActions];
        if (change.action.startsWith('SUPPLIER_EIGHT_D_COLLABORATOR_')) {
          const version = jsonObject(change.metadata).resourceVersion;
          if (typeof version === 'number' && detailsByVersion.has(version)) {
            if (collaboratorVersions.has(version)) continue;
            collaboratorVersions.add(version);
            content = '维护协作者';
            detail = detailsByVersion.get(version);
          }
        }
        events.push({ occurredAt: change.createdAt.toISOString(), ...(portal ? { person: '供应商' } : { userId: change.actorUserId }), content, ...detail });
      }
      if (!portal) {
        const releases = await this.audit.readSuccessfulResourceEvents(tx, {
          organizationId, resourceId: id, resourceType: 'SupplierQualityProblem', action: 'SUPPLIER_EIGHT_D_RELEASED',
        });
        for (const release of releases) events.push({ occurredAt: release.createdAt.toISOString(), userId: release.actorUserId, content: '向供应商发布 8D' });
        const deadlines = await tx.$queryRaw<{ id: string; stage: SupplierDeadlineStage; reason: string; original: Date; requested: Date }[]>`SELECT id, stage, reason,
          original_due_at AS original, requested_due_at AS requested FROM supplier_eight_d_deadline_requests
          WHERE organization_id = ${organizationId}::uuid AND supplier_problem_id = ${id}::uuid`;
        for (const deadline of deadlines) {
          const changes = await this.audit.readSuccessfulResourceEvents(tx, { organizationId, resourceId: deadline.id,
            resourceType: 'SupplierEightDDeadline', action: Object.keys(deadlineActions) });
          for (const change of changes) {
            const detail = change.action === 'SUPPLIER_EIGHT_D_DEADLINE_REQUESTED' && deadline.reason.trim() ? `：${deadline.reason}` : '';
            events.push({ occurredAt: change.createdAt.toISOString(), userId: change.actorUserId,
              ...(change.action === 'SUPPLIER_EIGHT_D_DEADLINE_APPROVED' ? { details: [deadlineChange(deadlineStages[deadline.stage], deadline.original, deadline.requested)] } : {}),
              content: `${deadlineStages[deadline.stage] ?? '办理期限'} · ${deadlineActions[change.action as keyof typeof deadlineActions]}${detail}` });
          }
        }
      }
      if (portal || showRoundDetails) {
        const rounds = await this.rounds.readHistoryProjection(tx, organizationId, record.problem.id);
        for (const round of rounds) {
          if (portal) events.push({ occurredAt: round.createdAt, person: '供应商', content: '提交关闭审核' });
          for (const duty of round.duties) {
            if (!duty.decidedAt || duty.status !== 'APPROVED' && duty.status !== 'SKIPPED_SAME_PERSON') continue;
            const label = this.flowDutyLabel(duty.duty, !!incomingSourceId);
            const decision = duty.status === 'APPROVED' ? '通过' : '同人跳过';
            const comment = !portal && duty.comment ? `：${duty.comment}` : '';
            events.push({ occurredAt: duty.decidedAt, person: portal ? label : undefined, userId: portal ? undefined : duty.decidedBy,
              content: `${label}${decision}${comment}` });
          }
          if (round.status === 'RETURNED') {
            const { endedBy, endReason } = jsonObject(round.context);
            events.push({ occurredAt: round.updatedAt, userId: !portal && typeof endedBy === 'string' && isUUID(endedBy) ? endedBy : undefined,
              person: portal ? '审核人员' : undefined,
              content: !portal && typeof endReason === 'string' && endReason.trim() ? '审核退回：' + endReason : '审核退回' });
          }
          if (round.status === 'CANCELLED') events.push({ occurredAt: round.updatedAt, person: '系统', content: '取消本轮关闭审核' });
          if (portal && round.status === 'APPROVED') events.push({ occurredAt: round.updatedAt, person: '审核人员', content: '本轮关闭审核通过' });
        }
      }
      const names = portal ? new Map<string, string | null>() : await this.flowActorNames(tx, record, events);
      await this.authorizeRead(tx, actor, record);
      if (showRoundDetails) await this.authorize(tx, actor, organizationId, 'workflow:act');
      return events.sort((left, right) => right.occurredAt.localeCompare(left.occurredAt)).map(event => ({
        occurredAt: event.occurredAt, content: event.content, ...(event.details ? { details: event.details } : {}),
        ...(event.attachments ? { attachments: event.attachments } : {}), person: event.person ?? (event.userId ? names.get(event.userId) ?? '未记录' : '系统'),
      }));
    });
  }

  private flowDutyLabel(duty: string, incoming: boolean) {
    if (duty === 'PROFESSIONAL') return incoming ? '专业审核' : 'SQE 审核';
    if (duty === 'SECTION_MANAGER') return '科室经理审核';
    if (duty === 'MINISTER') return '分管部长审核';
    return '审核';
  }

  private async flowActorNames(tx: Prisma.TransactionClient, record: SupplierEightDRecord, events: SupplierFlowEvent[]) {
    const ids = [...new Set(events.flatMap(event => event.userId ? [event.userId] : []))];
    const users = ids.length ? await tx.user.findMany({ where: { id: { in: ids }, OR: [
      { organizationId: record.control.organizationId, accountType: 'INTERNAL' },
      ...(record.supplier.supplierOrganizationId ? [{ organizationId: record.supplier.supplierOrganizationId, accountType: 'SUPPLIER' as const }] : []),
    ] }, select: { id: true, fullName: true } }) : [];
    return new Map(users.map(user => [user.id, readableName(user.fullName)]));
  }

  async teamOptions(actor: SupplierEightDActor, id: string, query: EightDTeamOptionsQueryDto) {
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, id, true);
      await this.authorizeSave(tx, actor, record, false);
      if (!record.control.closedAt) this.editable(record);
      return readOrganizationMemberOptions(tx, actor.organizationId, actor.accountType, query, actor.id);
    });
  }

  async readReport(tx: Prisma.TransactionClient, actor: SupplierEightDActor, id: string, revision: string | null | undefined): Promise<SupplierEightDReportRead> {
    const record = await this.lockRecord(tx, actor, id, true);
    await this.authorizeRead(tx, actor, record);
    let selectedId: string | null = null, snapshot: Prisma.JsonValue;
    if (revision === undefined || revision === null && actor.accountType === 'SUPPLIER' && record.control.closedAt) {
      selectedId = record.control.approvedRevisionId;
      if (!selectedId || !record.control.approvedSnapshot) fail('SUPPLIER_EIGHT_D_REPORT_APPROVED_UNAVAILABLE', 409);
      snapshot = record.control.approvedSnapshot;
    } else if (revision !== null) {
      this.uuid(revision);
      const [origin] = await tx.$queryRaw<{ snapshot: Prisma.JsonValue }[]>`SELECT origin.snapshot FROM supplier_eight_d_submission_origins origin
        JOIN supplier_response_revisions revision ON revision.id = origin.revision_id AND revision.problem_id = origin.supplier_problem_id
        WHERE origin.organization_id = ${record.control.organizationId}::uuid AND origin.supplier_problem_id = ${id}::uuid AND origin.revision_id = ${revision}::uuid`;
      if (!origin) fail('SUPPLIER_EIGHT_D_REPORT_REVISION_NOT_FOUND', 404);
      selectedId = revision; snapshot = origin.snapshot;
    } else {
      const evidence = await this.evidence(tx, actor, record, documentFileIds(this.document(record)));
      const submitted = record.control.submittedRevisionId ? await tx.supplierResponseRevision.findFirst({ where: { id: record.control.submittedRevisionId, problemId: id }, select: { createdAt: true } }) : null;
      const rounds = await this.rounds.readHistoryProjection(tx, record.control.organizationId, record.problem.id);
      const facts = await this.reportFacts(tx, record);
      let supplement: { supplementUpdatedAt: string | null } | undefined;
      if (actor.accountType === 'INTERNAL' && record.control.closedAt) {
        const [latest] = await tx.$queryRaw<{ recordedAt: Date }[]>`SELECT recorded_at AS "recordedAt" FROM supplier_eight_d_supplements
          WHERE organization_id = ${record.control.organizationId}::uuid AND supplier_problem_id = ${id}::uuid ORDER BY content_version DESC LIMIT 1`;
        supplement = { supplementUpdatedAt: iso(latest?.recordedAt ?? null) };
      }
      snapshot = json({ ...facts, problem: { ...facts.problem, ...supplement }, evidence, submittedAt: submitted?.createdAt.toISOString() ?? null,
        approvalRounds: rounds.map(r => ({ id: r.id, roundNumber: r.roundNumber, status: r.status, contentVersion: r.contentVersion,
          version: r.version, createdAt: r.createdAt, updatedAt: r.updatedAt, duties: r.duties })) }) as Prisma.JsonValue;
    }
    if (selectedId && actor.accountType === 'INTERNAL' && Array.isArray(jsonObject(snapshot).sources) && !(jsonObject(snapshot).sources as unknown[]).length) {
      // Old reports omitted sources. Recover only immutable facts linked to the issue version.
      const sources = await readIncomingReportSources(tx, record.control.organizationId, id);
      if (sources.length) snapshot = json({ ...jsonObject(snapshot), sources }) as Prisma.JsonValue;
    }
    const raw = jsonObject(snapshot), problem = jsonObject(raw.problem), instance = jsonObject(raw.instance);
    // Pre-port development revisions cannot acquire present-day facts retroactively.
    if (!Number.isSafeInteger(raw.rowVersion) || Number(raw.rowVersion) < 1 || !Number.isSafeInteger(raw.contentVersion) || Number(raw.contentVersion) < 1
      || typeof problem.reportNumber !== 'string' || typeof problem.createdAt !== 'string' || !Number.isSafeInteger(instance.version)
      || !raw.document || !Array.isArray(raw.evidence) || !Array.isArray(raw.sources) || !Array.isArray(raw.collaboratorUserIds)
      || !raw.deadlines || typeof raw.professionalUserId !== 'string' || typeof raw.responsibleSectionDepartmentId !== 'string') fail('SUPPLIER_EIGHT_D_REPORT_SNAPSHOT_INVALID', 409);
    const approvedIds = new Set(record.control.approvedSnapshot ? documentFileIds(normalizeProcessEightDDocument(jsonObject(record.control.approvedSnapshot).document)) : []);
    const privateSupplementFileIds = !selectedId && record.control.closedAt
      ? documentFileIds(normalizeProcessEightDDocument(raw.document)).filter(fileId => !approvedIds.has(fileId)) : [];
    const user = await tx.user.findUniqueOrThrow({ where: { id: actor.id }, select: { id: true, organizationId: true, accountType: true, securityVersion: true, status: true } });
    const profile = await tx.supplierBusinessProfile.findUniqueOrThrow({ where: { id: record.supplier.profileId }, select: { version: true, supplierOrganizationId: true } });
    const versionFingerprint = eightDRequestDigest({ user, sessionId: actor.sessionId, authorization: (await mfaPolicy(tx, actor.id)).digest, profile,
      organizationId: record.control.organizationId, supplierProblemId: id, supplierOrganizationId: record.supplier.supplierOrganizationId,
      releasedToSupplierAt: record.supplier.releasedToSupplierAt, replyMode: record.supplier.replyMode, internalResponderId: record.supplier.internalResponderId,
      rowVersion: record.control.rowVersion, contentVersion: record.supplier.version, instance: record.instance, problem: record.problem,
      approvedRevisionId: record.control.approvedRevisionId, selectedId, snapshot, privateSupplementFileIds });
    return { record, revision: selectedId ? { id: selectedId } : null, snapshot, privateSupplementFileIds, versionFingerprint, inReview: isClosureReviewNode(record.node) };
  }

  private async reportFacts(tx: Prisma.TransactionClient, record: SupplierEightDRecord) {
    return { document: this.document(record), contentVersion: record.supplier.version, rowVersion: record.control.rowVersion,
      ...(record.control.incomingSourceId ? { issueTitle: record.supplier.title } : {}),
      problem: { id: record.problem.id, reportNumber: record.problem.reportNumber, severity: record.problem.severity, createdAt: record.problem.createdAt.toISOString(),
        closedAt: iso(record.problem.closedAt), title: record.supplier.title, materialCode: record.supplier.materialCode, materialCategory: record.supplier.materialCategory,
        defectDescription: record.supplier.defectDescription, defectQuantity: record.supplier.defectQuantity },
      instance: { id: record.instance.id, version: record.instance.version, status: record.instance.status },
      deadlines: { analysisDueAt: iso(record.control.analysisDueAt), submissionDueAt: iso(record.control.submissionDueAt), closureDueAt: iso(record.control.closureDueAt) },
      analysisCompletedAt: iso(record.control.analysisCompletedAt), submittedAt: null as string | null, ownerUserId: record.control.sqeUserId,
      professionalUserId: record.control.professionalUserId ?? record.control.sqeUserId, responsibleSectionDepartmentId: record.control.responsibleSectionDepartmentId,
      collaboratorUserIds: record.control.collaboratorUserIds, sources: await readIncomingReportSources(tx, record.control.organizationId, record.supplier.id) };
  }

  async deadlineContext(tx: Prisma.TransactionClient, actor: SupplierEightDActor, id: string, stage: SupplierDeadlineStage,
    operation: 'REQUEST' | 'DECIDE' | 'CANCEL' | 'READ'): Promise<SupplierEightDDeadlineContext> {
    if (!['REQUEST', 'DECIDE', 'CANCEL', 'READ'].includes(operation)) fail('SUPPLIER_INPUT_INVALID', 400);
    const record = await this.lockRecord(tx, actor, id, operation === 'READ');
    await this.authorizeRead(tx, actor, record);
    if (operation === 'REQUEST' || operation === 'CANCEL') await this.authorizeReply(tx, actor, record);
    if (operation === 'DECIDE') {
      this.local(actor);
      await this.authorize(tx, actor, record.control.organizationId, 'supplier-quality:issues:deadlines');
    }
    const context = await this.deadlineFacts(tx, record, stage, [actor.id], operation !== 'CANCEL');
    if (operation !== 'READ') await assertActiveAuthentication(tx, actor, 'SHARE');
    return context;
  }

  async deadlineNotificationContext(tx: Prisma.TransactionClient, organizationId: string, id: string, stage: SupplierDeadlineStage): Promise<SupplierEightDDeadlineContext | null> {
    this.uuid(organizationId); this.uuid(id);
    if (!['ANALYSIS', 'SUBMISSION', 'CLOSURE'].includes(stage)) fail('SUPPLIER_INPUT_INVALID', 400);
    try {
      const source = await tx.supplierQualityProblem.findFirst({ where: { id, ownerOrganizationId: organizationId }, select: { problemIndexId: true } });
      if (!source?.problemIndexId) return null;
      const record = await this.lockFacts(tx, organizationId, source.problemIndexId, true);
      if (!this.notificationActive(record) || record.node.type !== 'ACTION'
        || jsonObject(jsonObject(record.node.config).supplierEightD).schemaVersion !== 1 || record.control.submittedRevisionId
        || stage === 'ANALYSIS' && record.control.analysisCompletedAt) return null;
      const dueAt = stage === 'ANALYSIS' ? record.control.analysisDueAt : stage === 'SUBMISSION' ? record.control.submissionDueAt : record.control.closureDueAt;
      if (!dueAt) return null;
      if (record.supplier.replyMode === 'SUPPLIER' && !record.supplier.releasedToSupplierAt) return null;
      return await this.deadlineFacts(tx, record, stage);
    } catch (error) {
      if (error instanceof HttpException && ([403, 404].includes(error.getStatus())
        || jsonObject(error.getResponse()).code === 'SUPPLIER_WORKFLOW_CONFIGURATION_INVALID')) return null;
      throw error;
    }
  }

  private notificationActive(record: SupplierEightDRecord): boolean {
    return !record.control.closedAt && !record.problem.closedAt && !record.problem.archivedAt
      && !['CLOSED', 'ARCHIVED'].includes(record.problem.status) && record.instance.status === 'RUNNING';
  }

  async notificationContext(tx: Prisma.TransactionClient, organizationId: string, id: string): Promise<SupplierEightDTaskContext | null> {
    this.uuid(organizationId); this.uuid(id);
    try {
      const source = await tx.supplierQualityProblem.findFirst({ where: { id, ownerOrganizationId: organizationId }, select: { problemIndexId: true } });
      if (!source?.problemIndexId) return null;
      const record = await this.lockFacts(tx, organizationId, source.problemIndexId, true), c = record.control;
      if (!this.notificationActive(record)) return null;
      const profile = await tx.supplierBusinessProfile.findFirst({ where: { id: record.supplier.profileId, ownerOrganizationId: organizationId } });
      if (!profile || profile.supplierOrganizationId !== record.supplier.supplierOrganizationId) return null;
      if (record.supplier.replyMode === 'SUPPLIER' && (!record.supplier.supplierOrganizationId
        || !await tx.organization.findFirst({ where: { id: record.supplier.supplierOrganizationId, type: 'SUPPLIER', status: 'ACTIVE' } }))) return null;
      const startNodes = await tx.workflowNode.findMany({ where: { organizationId, workflowVersionId: record.instance.workflowVersionId, type: 'ACTION' } });
      const starts = startNodes.filter(n => jsonObject(n.config).isStart === true && jsonObject(jsonObject(n.config).supplierEightD).schemaVersion === 1);
      if (starts.length !== 1) return null;
      const config = jsonObject(jsonObject(starts[0]!.config).supplierEightD), interval = config.reminderEveryHours;
      if (interval !== null && (!Number.isSafeInteger(interval) || Number(interval) < 1 || Number(interval) > 8760)) return null;
      const candidates = record.supplier.replyMode === 'INTERNAL'
        ? record.supplier.internalResponderId ? [record.supplier.internalResponderId] : []
        : record.supplier.releasedToSupplierAt ? (await tx.user.findMany({ where: { organizationId: record.supplier.supplierOrganizationId!, accountType: 'SUPPLIER', status: 'ACTIVE', mustChangePassword: false }, select: { id: true }, orderBy: { id: 'asc' } })).map(user => user.id) : [];
      await this.lockUsers(tx, [...candidates, c.sqeUserId]);
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR SHARE`;
      if (record.supplier.supplierOrganizationId) await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${record.supplier.supplierOrganizationId}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM supplier_business_profiles WHERE id = ${record.supplier.profileId}::uuid FOR SHARE`;
      const sqe = await this.sqeAssignment(tx, organizationId, c.sqeAssignmentId);
      await tx.$queryRaw`SELECT id FROM departments WHERE id = ${sqe.position.departmentId}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM positions WHERE id = ${sqe.positionId}::uuid FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM user_positions WHERE id = ${c.sqeAssignmentId}::uuid FOR SHARE`;
      await this.sqeFingerprint(tx, record);
      const currentProfile = await tx.supplierBusinessProfile.findUnique({ where: { id: record.supplier.profileId } });
      if (!currentProfile || currentProfile.supplierOrganizationId !== record.supplier.supplierOrganizationId) return null;
      if (record.supplier.replyMode === 'SUPPLIER' && !await tx.organization.findFirst({ where: { id: record.supplier.supplierOrganizationId!, type: 'SUPPLIER', status: 'ACTIVE' } })) return null;
      const handling = record.node.id === starts[0]!.id && !c.submittedRevisionId;
      const context: SupplierEightDTaskContext = { organizationId, supplierProblemId: id, problemId: record.problem.id, reportNumber: record.problem.reportNumber,
        instanceId: record.instance.id, workflowVersionId: record.instance.workflowVersionId, rowVersion: c.rowVersion, contentVersion: record.supplier.version,
        instanceVersion: record.instance.version, handling, analysisDueAt: iso(c.analysisDueAt), analysisCompletedAt: iso(c.analysisCompletedAt),
        submissionDueAt: iso(c.submissionDueAt), closureDueAt: iso(c.closureDueAt), closedAt: iso(c.closedAt), submittedRevisionId: c.submittedRevisionId,
        reminderEveryHours: interval as number | null, replyMode: record.supplier.replyMode as 'SUPPLIER' | 'INTERNAL',
        supplierOrganizationId: record.supplier.supplierOrganizationId, releasedToSupplierAt: iso(record.supplier.releasedToSupplierAt), handlingUserIds: [] };
      if (handling) for (const userId of candidates) if (await this.taskRecipientFacts(tx, context, userId, 'HANDLING')) context.handlingUserIds.push(userId);
      return context;
    } catch (error) { if (error instanceof HttpException && [403, 404].includes(error.getStatus())) return null; throw error; }
  }

  async canTaskRecipient(tx: Prisma.TransactionClient, context: SupplierEightDTaskContext, userId: string, purpose: 'READ' | 'HANDLING' | 'NOTIFICATION'): Promise<boolean> {
    this.uuid(userId);
    if (!['READ', 'HANDLING', 'NOTIFICATION'].includes(purpose)) return false;
    const current = await this.notificationContext(tx, context.organizationId, context.supplierProblemId);
    if (!current || canonical(current) !== canonical(context)) return false;
    await this.lockUsers(tx, [userId]);
    return this.taskRecipientFacts(tx, current, userId, purpose);
  }

  private async taskRecipientFacts(tx: Prisma.TransactionClient, context: SupplierEightDTaskContext, userId: string, purpose: 'READ' | 'HANDLING' | 'NOTIFICATION') {
    const user = await tx.user.findFirst({ where: { id: userId, status: 'ACTIVE', mustChangePassword: false, organization: { status: 'ACTIVE' } } });
    if (!user) return false;
    const supplier = user.accountType === 'SUPPLIER';
    if (supplier ? context.replyMode !== 'SUPPLIER' || user.organizationId !== context.supplierOrganizationId || !context.releasedToSupplierAt : user.organizationId !== context.organizationId) return false;
    if (!await this.feature(tx, user.organizationId, userId, supplier ? 'supplier-quality:responses:read' : 'supplier-quality:issues:read')) return false;
    if (purpose === 'NOTIFICATION') return (supplier || await this.feature(tx, user.organizationId, userId, 'task:read'))
      && await this.feature(tx, user.organizationId, userId, 'notification:read');
    if (purpose !== 'HANDLING') return true;
    if (!context.handling || !await this.feature(tx, user.organizationId, userId, 'supplier-quality:responses:write')) return false;
    if (supplier) return this.feature(tx, user.organizationId, userId, 'workflow:act');
    const source = await tx.supplierQualityProblem.findUnique({ where: { id: context.supplierProblemId }, select: { internalResponderId: true } });
    if (context.replyMode !== 'INTERNAL' || source?.internalResponderId !== userId) return false;
    await this.internalResponder(tx, context.organizationId, userId);
    return true;
  }

  private async deadlineFacts(tx: Prisma.TransactionClient, record: SupplierEightDRecord, stage: SupplierDeadlineStage, users: string[] = [], checkReviewer = true): Promise<SupplierEightDDeadlineContext> {
    this.editable(record);
    if (!['ANALYSIS', 'SUBMISSION', 'CLOSURE'].includes(stage)) fail('SUPPLIER_INPUT_INVALID', 400);
    if (record.control.submittedRevisionId || stage === 'ANALYSIS' && record.control.analysisCompletedAt) fail('WORKFLOW_ACTION_INVALID', 409);
    const originalDueAt = stage === 'ANALYSIS' ? record.control.analysisDueAt : stage === 'SUBMISSION' ? record.control.submissionDueAt : record.control.closureDueAt;
    if (!originalDueAt) fail('SUPPLIER_EIGHT_D_DUE_AT_REQUIRED', 409);
    const organizationId = record.control.organizationId;
    const profile = await tx.supplierBusinessProfile.findFirst({ where: { id: record.supplier.profileId, ownerOrganizationId: organizationId } });
    if (!profile || profile.supplierOrganizationId !== record.supplier.supplierOrganizationId) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    if (record.supplier.replyMode === 'SUPPLIER' && (!record.supplier.supplierOrganizationId
      || !await tx.organization.findFirst({ where: { id: record.supplier.supplierOrganizationId, type: 'SUPPLIER', status: 'ACTIVE' } }))) fail('ORGANIZATION_DISABLED', 403);
    const severity = record.problem.severity as SupplierEightDDeadlineContext['severity'];
    if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(severity)) fail('WORKFLOW_ACTION_INVALID', 409);
    const incomingReviewerId = record.control.incomingSourceId ? record.control.professionalUserId ?? undefined : undefined;
    const participants = [...new Set([...users, record.control.sqeUserId, ...(incomingReviewerId ? [incomingReviewerId] : [])])];
    await this.lockUsers(tx, participants);
    const management = severity === 'HIGH' || severity === 'CRITICAL'
      ? await this.responsibilities.resolveManagementResponsibilities(tx, organizationId, record.control.responsibleSectionDepartmentId, undefined,
        participants, true) : null;
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR SHARE`;
    if (record.supplier.supplierOrganizationId) {
      await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${record.supplier.supplierOrganizationId}::uuid FOR SHARE`;
      if (!await tx.organization.findFirst({ where: { id: record.supplier.supplierOrganizationId, type: 'SUPPLIER', status: 'ACTIVE' } })) fail('ORGANIZATION_DISABLED', 403);
    }
    await tx.$queryRaw`SELECT id FROM departments WHERE id = ${record.control.responsibleSectionDepartmentId}::uuid AND organization_id = ${organizationId}::uuid FOR SHARE`;
    const sqe = await this.sqeAssignment(tx, organizationId, record.control.sqeAssignmentId);
    await tx.$queryRaw`SELECT id FROM positions WHERE id = ${sqe.positionId}::uuid AND organization_id = ${organizationId}::uuid FOR SHARE`;
    await tx.$queryRaw`SELECT id FROM user_positions WHERE id = ${sqe.id}::uuid AND organization_id = ${organizationId}::uuid FOR SHARE`;
    if (incomingReviewerId && checkReviewer) await this.incomingProfessional(tx, organizationId, incomingReviewerId, true);
    return { organizationId, supplierProblemId: record.supplier.id, problemId: record.problem.id, severity, stage, originalDueAt,
      rowVersion: record.control.rowVersion, contentVersion: record.supplier.version, instanceVersion: record.instance.version,
      sqeUserId: record.control.sqeUserId, sqeAssignmentId: record.control.sqeAssignmentId, responsibleSectionDepartmentId: record.control.responsibleSectionDepartmentId,
      sqeFingerprint: await this.sqeFingerprint(tx, record), management, incomingReviewerId };
  }

  private async sqeFingerprint(tx: Prisma.TransactionClient, record: SupplierEightDRecord) {
    const sqe = await this.sqeAssignment(tx, record.control.organizationId, record.control.sqeAssignmentId);
    if (sqe.userId !== record.control.sqeUserId || sqe.position.departmentId !== record.control.responsibleSectionDepartmentId) fail('SUPPLIER_EIGHT_D_SQE_ASSIGNMENT_INVALID', 403);
    const department = await tx.department.findUniqueOrThrow({ where: { id: sqe.position.departmentId } });
    const organization = await tx.organization.findUniqueOrThrow({ where: { id: record.control.organizationId } });
    const user = await tx.user.findUniqueOrThrow({ where: { id: sqe.userId }, select: { id: true, securityVersion: true, status: true } });
    return eightDRequestDigest({ sqe, department, organization, user, permission: (await mfaPolicy(tx, sqe.userId)).digest });
  }

  async applyDeadlineExtension(tx: Prisma.TransactionClient, actor: SupplierEightDActor, context: SupplierEightDDeadlineContext, requestedDueAt: Date, traceId: string): Promise<void> {
    this.date(requestedDueAt); this.local(actor);
    const record = await this.lockRecord(tx, actor, context.supplierProblemId);
    await this.authorizeRead(tx, actor, record);
    await this.authorize(tx, actor, context.organizationId, 'supplier-quality:issues:deadlines');
    this.editable(record);
    const old = context.stage === 'ANALYSIS' ? record.control.analysisDueAt : context.stage === 'SUBMISSION' ? record.control.submissionDueAt : context.stage === 'CLOSURE' ? record.control.closureDueAt : null;
    if (record.problem.id !== context.problemId || record.control.organizationId !== context.organizationId || record.control.rowVersion !== context.rowVersion
      || record.supplier.version !== context.contentVersion || record.instance.version !== context.instanceVersion || record.problem.severity !== context.severity
      || record.control.submittedRevisionId || context.stage === 'ANALYSIS' && record.control.analysisCompletedAt || !old
      || old.getTime() !== context.originalDueAt.getTime() || requestedDueAt <= old || await this.sqeFingerprint(tx, record) !== context.sqeFingerprint) fail('CONCURRENCY_CONFLICT', 409);
    if (context.severity === 'HIGH' || context.severity === 'CRITICAL') {
      if (!context.management || context.management.organizationId !== context.organizationId || context.management.sectionDepartmentId !== context.responsibleSectionDepartmentId) fail('CONCURRENCY_CONFLICT', 409);
      const valid = await this.responsibilities.revalidateLockedManagementResponsibilities(tx, context.management, new Date());
      if (!context.management.responsibilities.some(source => source.responsibility === 'SECTION_MANAGER' && source.userId === actor.id && valid.has(source.bindingId))) fail('WORKFLOW_NODE_FORBIDDEN', 403);
    } else if (actor.id !== (record.control.incomingSourceId ? record.control.professionalUserId : record.control.sqeUserId)) fail('WORKFLOW_NODE_FORBIDDEN', 403);
    if (record.control.incomingSourceId && actor.id === record.control.sqeUserId) fail('WORKFLOW_NODE_FORBIDDEN', 403);
    const column = context.stage === 'ANALYSIS' ? Prisma.sql`analysis_due_at` : context.stage === 'SUBMISSION' ? Prisma.sql`submission_due_at` : Prisma.sql`closure_due_at`;
    await this.bump(tx, actor, record, Prisma.sql`, ${column} = ${requestedDueAt}`);
    if (context.stage === 'CLOSURE') await this.problems.updateDomainSummary(tx as never, { organizationId: context.organizationId, id: context.problemId,
      expectedVersion: record.problem.version, dueAt: requestedDueAt, updatedById: actor.id, traceId });
    await this.changed(tx, actor, await this.lockRecord(tx, actor, context.supplierProblemId), 'DEADLINE_EXTENDED', traceId, randomUUID());
  }

  async disclosureContext(tx: Prisma.TransactionClient, actor: SupplierEightDActor, id: string, purpose: 'WRITE' | 'REPLAY' = 'WRITE'): Promise<SupplierEightDDisclosureContext> {
    const record = await this.lockRecord(tx, actor, id);
    await this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:issue');
    if (!['WRITE', 'REPLAY'].includes(purpose)) fail('WORKFLOW_ACTION_INVALID', 400);
    if (record.supplier.replyMode !== 'SUPPLIER') fail('WORKFLOW_ACTION_INVALID', 409);
    if (purpose === 'WRITE') { this.editable(record); if (record.control.submittedRevisionId) fail('WORKFLOW_ACTION_INVALID', 409); }
    return { organizationId: record.control.organizationId, supplierProblemId: record.supplier.id, problemId: record.problem.id, profileId: record.supplier.profileId,
      supplierOrganizationId: record.supplier.supplierOrganizationId, rowVersion: record.control.rowVersion, contentVersion: record.supplier.version, instanceVersion: record.instance.version,
      releasedToSupplierAt: record.supplier.releasedToSupplierAt,
      publicFacts: { title: record.supplier.title, materialCode: record.supplier.materialCode,
        ...(record.supplier.materialCategory ? { materialCategory: record.supplier.materialCategory } : {}),
        defectDescription: record.supplier.defectDescription, defectQuantity: record.supplier.defectQuantity, severity: record.problem.severity,
        reportNumber: record.problem.reportNumber } };
  }

  async issueDraft(actor: SupplierEightDActor, id: string, input: IssueSupplierEightDDto, traceId: string, key: string) {
    this.local(actor); this.uuid(id); this.uuid(input.sqeAssignmentId); this.key(key); this.positive(input.expectedVersion);
    if (input.analysisDueAt) this.date(input.analysisDueAt);
    if (input.closureDueAt) this.date(input.closureDueAt);
    const digest = eightDRequestDigest({ id, action: 'ISSUE', input });
    return this.transaction(async tx => {
      const before = await tx.supplierQualityProblem.findFirst({ where: { id, ownerOrganizationId: actor.organizationId } });
      if (!before) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
      if (before.problemIndexId) await this.lockRecord(tx, actor, id);
      else await tx.$queryRaw`SELECT id FROM supplier_quality_problems WHERE id = ${id}::uuid FOR UPDATE`;
      const supplier = await tx.supplierQualityProblem.findUniqueOrThrow({ where: { id } });
      const candidate = await tx.userPosition.findFirst({ where: { id: input.sqeAssignmentId, organizationId: actor.organizationId }, select: { userId: true } });
      await this.lockUsers(tx, [actor.id, ...(candidate ? [candidate.userId] : [])]);
      await assertActiveAuthentication(tx, actor, 'SHARE');
      await this.authorize(tx, actor, actor.organizationId, 'supplier-quality:issues:read');
      await this.authorize(tx, actor, actor.organizationId, 'supplier-quality:issues:issue');
      if (input.analysisDueAt || input.closureDueAt) {
        if (candidate?.userId !== actor.id) fail('WORKFLOW_NODE_FORBIDDEN', 403);
        await this.authorize(tx, actor, actor.organizationId, 'supplier-quality:issues:deadlines');
      }
      await this.receiptLock(tx, actor, actor.organizationId, key);
      const replay = await this.receipt(tx, actor, actor.organizationId, id, 'ISSUE', key, digest);
      if (replay) {
        await this.sqeAssignment(tx, actor.organizationId, input.sqeAssignmentId);
        await this.authorizeRead(tx, actor, await this.lockRecord(tx, actor, id));
        return replay as unknown as SupplierEightDReportDto;
      }
      if (supplier.problemIndexId || supplier.workflowBindingId || supplier.releasedToSupplierAt || supplier.version !== input.expectedVersion) fail('CONCURRENCY_CONFLICT', 409);
      if (supplier.responseForm !== 'EIGHT_D') fail('SUPPLIER_EIGHT_D_REQUIRED', 409);
      const assignment = await this.sqeAssignment(tx, actor.organizationId, input.sqeAssignmentId);
      if (assignment.userId !== candidate?.userId) fail('CONCURRENCY_CONFLICT', 409);
      const profile = await tx.supplierBusinessProfile.findFirst({ where: { id: supplier.profileId, ownerOrganizationId: actor.organizationId } });
      if (!profile || supplier.supplierOrganizationId && profile.supplierOrganizationId !== supplier.supplierOrganizationId) fail('CONCURRENCY_CONFLICT', 409);
      const supplierOrganizationId = supplier.supplierOrganizationId ?? profile.supplierOrganizationId;
      if (supplier.replyMode === 'SUPPLIER' && !supplierOrganizationId) fail('SUPPLIER_COLLABORATION_NOT_ENABLED', 409);
      if (supplierOrganizationId && !(await tx.organization.findFirst({ where: { id: supplierOrganizationId, status: 'ACTIVE', type: 'SUPPLIER' } }))) fail('ORGANIZATION_DISABLED', 403);
      if (supplier.replyMode === 'INTERNAL') await this.internalResponder(tx, supplier.ownerOrganizationId, supplier.internalResponderId);
      const binding = await this.bindings.resolve(tx, actor.organizationId, { severity: supplier.severity as never, responseForm: 'EIGHT_D', replyMode: supplier.replyMode as never });
      if (binding.controlledEightD !== true) fail('SUPPLIER_WORKFLOW_CONFIGURATION_INVALID', 409);
      const start = await tx.workflowNode.findFirst({ where: { id: binding.replyNodeId, organizationId: actor.organizationId, workflowVersionId: binding.workflowVersionId } });
      if (!start || jsonObject(jsonObject(start.config).supplierEightD).schemaVersion !== 1 || jsonObject(start.config).isStart !== true) fail('SUPPLIER_WORKFLOW_CONFIGURATION_INVALID', 409);
      const problem = await this.problems.createFromDomain(tx as never, { organizationId: actor.organizationId, domainCode: 'supplier-quality', sourceType: 'supplier-quality',
        sourceId: id, problemType: 'EIGHT_D', severity: supplier.severity, ownerId: assignment.userId,
        ...(supplierOrganizationId ? { responsibleParty: supplierOrganizationId } : {}), dueAt: input.closureDueAt, createdById: actor.id, traceId });
      await createWorkflowStart(tx, { organizationId: actor.organizationId, actor, problemIndexId: String(problem.id), expectedProblemVersion: Number(problem.version),
        workflowDefinitionId: binding.workflowDefinitionId, workflowVersionId: binding.workflowVersionId, instanceKey: id, idempotencyKey: `s8d-issue:${createHash('sha256').update(key).digest('hex')}`, traceId },
      digest, { problems: this.problems, audit: this.audit, outbox: this.outbox }, null, undefined, undefined, true);
      const changed = await tx.supplierQualityProblem.updateMany({ where: { id, version: input.expectedVersion, problemIndexId: null }, data: {
        supplierOrganizationId, problemIndexId: String(problem.id), workflowBindingId: binding.bindingId, workflowBindingVersion: binding.bindingVersion, version: { increment: 1 } } });
      if (changed.count !== 1) fail('CONCURRENCY_CONFLICT', 409);
      await tx.$executeRaw`INSERT INTO supplier_eight_d_controls (supplier_problem_id, organization_id, problem_index_id, sqe_user_id, sqe_assignment_id,
        responsible_section_department_id, analysis_due_at, closure_due_at, updated_by) VALUES (${id}::uuid, ${actor.organizationId}::uuid, ${String(problem.id)}::uuid,
        ${assignment.userId}::uuid, ${assignment.id}::uuid, ${assignment.position.departmentId}::uuid, ${input.analysisDueAt ?? null}, ${input.closureDueAt ?? null}, ${actor.id}::uuid)`;
      await tx.supplierResponseDraft.create({ data: { problemId: id, content: json(emptyProcessEightDDocument()), updatedById: actor.id } });
      const record = await this.lockRecord(tx, actor, id);
      const response = await this.model(tx, actor, record);
      await this.changed(tx, actor, record, 'ISSUE', traceId, key);
      await this.storeReceipt(tx, actor, record, 'ISSUE', key, digest, response);
      return response;
    });
  }

  private normalizeDraft(input: unknown) {
    try { return normalizeProcessEightDDocument(input); }
    catch (error) { if (error instanceof ProcessEightDDocumentError) throw new ControlledValidationException('SUPPLIER_EIGHT_D_DOCUMENT_INVALID', error.issues); throw error; }
  }

  async collaborators(actor: SupplierEightDActor, id: string, input: SupplierEightDCollaboratorsDto, traceId: string, key: string) {
    if (!Array.isArray(input.userIds) || input.userIds.length > 100) fail('SUPPLIER_INPUT_INVALID', 400);
    input.userIds.forEach(userId => this.uuid(userId));
    const userIds = input.userIds.map(userId => userId.toLowerCase()).sort();
    if (new Set(userIds).size !== userIds.length) fail('SUPPLIER_INPUT_INVALID', 400);
    return this.command(actor, id, { ...input, userIds }, 'COLLABORATORS', traceId, key, async (tx, record) => {
      if (!record.control.incomingSourceId) fail('WORKFLOW_ACTION_INVALID', 409);
      await this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:work');
      this.editable(record);
      const { organizationId, sqeUserId, professionalUserId, collaboratorUserIds } = record.control;
      for (const userId of userIds) {
        if (userId === sqeUserId || userId === professionalUserId || !await this.incomingCollaboratorEligible(tx, organizationId, userId)) fail('WORKFLOW_ACTION_INVALID', 409);
      }
      if (canonical(userIds) === canonical(collaboratorUserIds)) return;
      await this.bump(tx, actor, record, Prisma.sql`, collaborator_user_ids = ${userIds}::uuid[]`);
      const changes = [
        ...userIds.filter(userId => !collaboratorUserIds.includes(userId)).map(userId => ({ userId, action: 'SUPPLIER_EIGHT_D_COLLABORATOR_ADDED' })),
        ...collaboratorUserIds.filter(userId => !userIds.includes(userId)).map(userId => ({ userId, action: 'SUPPLIER_EIGHT_D_COLLABORATOR_REMOVED' })),
      ];
      const audits = changes.map(({ userId, action }) => ({ organizationId, actorUserId: actor.id, action,
        resourceType: 'SupplierEightD', resourceId: id, outcome: 'SUCCESS' as const, traceId,
        metadata: { resourceVersion: record.control.rowVersion + 1, targetUserId: userId } }));
      const event = await this.audit.record(audits[0]!, tx);
      if (audits.length > 1) await this.audit.recordMany(audits.slice(1), tx);
      const document = this.document(record);
      const previous = await this.responsibilityNames(tx, record.control);
      const next = await this.responsibilityNames(tx, { ...record.control, collaboratorUserIds: userIds });
      await storeFlowChanges(tx, { organizationId, resourceType: 'SupplierEightD', resourceId: id }, event,
        flowChanges({ document, ...previous }, { document, ...next }));
    }, undefined, userIds);
  }

  async save(actor: SupplierEightDActor, id: string, input: SaveSupplierEightDDto, traceId: string, key: string) {
    const document = this.normalizeDraft(input.document);
    return this.command(actor, id, input, 'SAVE', traceId, key, async (tx, record) => {
      await this.authorizeSave(tx, actor, record);
      if (!record.control.closedAt) this.editable(record);
      const previous = this.document(record);
      const teamIssues = await resolveOrganizationMemberSnapshots(tx, actor.organizationId, actor.accountType, document.team, previous.team);
      if (teamIssues.length) throw new ControlledValidationException('SUPPLIER_EIGHT_D_DOCUMENT_INVALID', teamIssues);
      const evidence = await this.evidence(tx, actor, record, documentFileIds(document), availableIds => {
        const issues = completedD7EvidenceIssues(document, availableIds, previous);
        if (issues.length) throw new ControlledValidationException('SUPPLIER_EIGHT_D_DOCUMENT_INVALID', issues);
      });
      if (canonical(previous) === canonical(document)) return;
      const analysisChanged = canonical(analysisPlan(previous)) !== canonical(analysisPlan(document));
      await tx.supplierResponseDraft.upsert({ where: { problemId: id }, create: { problemId: id, content: json(document), updatedById: actor.id }, update: { content: json(document), updatedById: actor.id } });
      await this.bump(tx, actor, record, record.control.closedAt ? Prisma.empty : Prisma.sql`, analysis_completed_at = ${analysisChanged ? null : record.control.analysisCompletedAt}::timestamptz`, true);
      if (record.control.closedAt) await tx.$executeRaw`INSERT INTO supplier_eight_d_supplements (id, organization_id, supplier_problem_id, approved_revision_id, content_version, document, evidence, updated_by)
        VALUES (${randomUUID()}::uuid, ${record.control.organizationId}::uuid, ${id}::uuid, ${record.control.approvedRevisionId}::uuid, ${record.supplier.version + 1},
        ${JSON.stringify(document)}::jsonb, ${JSON.stringify(evidence)}::jsonb, ${actor.id}::uuid)`;
    }, async (tx, record) => {
      if (!record.control.closedAt) return;
      const approved = new Set(documentFileIds(normalizeProcessEightDDocument(jsonObject(record.control.approvedSnapshot).document)));
      const added = documentFileIds(document).filter(id => !approved.has(id));
      if (added.length) await this.files.assertAttachable(tx, actor, { resourceType: 'supplier-eight-d-supplement', resourceId: id }, added);
    });
  }

  async analysisComplete(actor: SupplierEightDActor, id: string, input: SupplierEightDAnalysisCompleteDto, traceId: string, key: string) {
    this.date(input.submissionDueAt);
    return this.command(actor, id, input, 'ANALYSIS_COMPLETE', traceId, key, async (tx, record) => {
      await this.authorizeReply(tx, actor, record); this.editable(record);
      if (record.control.submissionDueAt && record.control.submissionDueAt.getTime() !== input.submissionDueAt.getTime()) fail('SUPPLIER_EIGHT_D_EXTENSION_REQUIRED', 409);
      const document = this.document(record), issues = analysisCompletionIssues(document);
      if (issues.length) throw new ControlledValidationException('SUPPLIER_EIGHT_D_ANALYSIS_INCOMPLETE', issues);
      await this.evidence(tx, actor, record, documentFileIds(document));
      if (!record.control.analysisCompletedAt) await this.bump(tx, actor, record, Prisma.sql`, analysis_completed_at = CURRENT_TIMESTAMP, submission_due_at = COALESCE(submission_due_at, ${input.submissionDueAt})`);
    });
  }

  async deadlines(actor: SupplierEightDActor, id: string, input: SupplierEightDDeadlinesDto, traceId: string, key: string) {
    if (!input.analysisDueAt && !input.closureDueAt) fail('SUPPLIER_EIGHT_D_DUE_AT_REQUIRED', 400);
    if (input.analysisDueAt) this.date(input.analysisDueAt);
    if (input.closureDueAt) this.date(input.closureDueAt);
    return this.command(actor, id, input, 'DEADLINES', traceId, key, async (tx, record) => {
      await this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:deadlines'); this.editable(record);
      if (input.analysisDueAt && (record.control.analysisDueAt || record.control.analysisCompletedAt) || input.closureDueAt && record.control.closureDueAt) fail('SUPPLIER_EIGHT_D_EXTENSION_REQUIRED', 409);
      await this.bump(tx, actor, record, Prisma.sql`, analysis_due_at = COALESCE(${input.analysisDueAt ?? null}::timestamptz, analysis_due_at), closure_due_at = COALESCE(${input.closureDueAt ?? null}::timestamptz, closure_due_at)`);
      if (input.closureDueAt) await this.problems.updateDomainSummary(tx as never, { organizationId: record.control.organizationId, id: record.problem.id, expectedVersion: record.problem.version, dueAt: input.closureDueAt, updatedById: actor.id, traceId });
    });
  }

  async submit(actor: SupplierEightDActor, id: string, input: SupplierEightDVersionDto, traceId: string, key: string) {
    return this.command(actor, id, input, 'SUBMIT', traceId, key, async (tx, record) => {
      await this.authorizeReply(tx, actor, record); this.editable(record);
      if (record.control.professionalUserId) await this.incomingProfessional(tx, record.control.organizationId, record.control.professionalUserId, false);
      const document = this.document(record), issues = submissionIssues(document, record.control);
      if (issues.length) throw new ControlledValidationException('SUPPLIER_EIGHT_D_SUBMISSION_INCOMPLETE', issues);
      const evidence = await this.evidence(tx, actor, record, documentFileIds(document), availableIds => {
        const missing = completedD7EvidenceIssues(document, availableIds);
        if (missing.length) throw new ControlledValidationException('SUPPLIER_EIGHT_D_SUBMISSION_INCOMPLETE', missing);
      });
      const revision = await tx.supplierResponseRevision.create({ data: { problemId: id, revision: (await tx.supplierResponseRevision.count({ where: { problemId: id } })) + 1,
        content: json(document), submittedById: actor.id, workflowInstanceId: record.instance.id, workflowVersion: record.instance.version + 1 } });
      const snapshot = { ...await this.reportFacts(tx, record), rowVersion: record.control.rowVersion + 1,
        instance: { id: record.instance.id, version: record.instance.version + 1, status: record.instance.status },
        supplierProblemId: id, responseRevisionId: revision.id, contentVersion: record.supplier.version, document, evidence,
        supplierProblem: { title: record.supplier.title, materialCode: record.supplier.materialCode, materialCategory: record.supplier.materialCategory,
          defectDescription: record.supplier.defectDescription, defectQuantity: record.supplier.defectQuantity, profileId: record.supplier.profileId,
          supplierOrganizationId: record.supplier.supplierOrganizationId, replyMode: record.supplier.replyMode, internalResponderId: record.supplier.internalResponderId },
        severity: record.problem.severity, ownerUserId: record.control.sqeUserId, professionalUserId: record.control.professionalUserId ?? record.control.sqeUserId,
        sqeAssignmentId: record.control.sqeAssignmentId, responsibleSectionDepartmentId: record.control.responsibleSectionDepartmentId,
        submittedBy: actor.id, submittedOrganizationId: actor.organizationId, submittedAt: revision.createdAt.toISOString(),
        analysisDueAt: iso(record.control.analysisDueAt), analysisCompletedAt: iso(record.control.analysisCompletedAt),
        submissionDueAt: iso(record.control.submissionDueAt), closureDueAt: iso(record.control.closureDueAt) };
      await tx.$executeRaw`INSERT INTO supplier_eight_d_submission_origins (revision_id, supplier_problem_id, organization_id, submitted_by, submitted_organization_id, supplier_organization_id, snapshot)
        VALUES (${revision.id}::uuid, ${id}::uuid, ${record.control.organizationId}::uuid, ${actor.id}::uuid, ${actor.organizationId}::uuid, ${record.supplier.supplierOrganizationId}::uuid, ${JSON.stringify(snapshot)}::jsonb)`;
      await this.bump(tx, actor, record, Prisma.sql`, submitted_revision_id = ${revision.id}::uuid`);
      await this.move(tx, actor, record, 'SUBMIT', traceId);
      const current = await this.lockRecord(tx, actor, id);
      await this.rounds.startForSupplierSubmission(tx, actor, record.problem.id, { supplierProblemId: id, responseRevisionId: revision.id,
        expectedContentVersion: current.supplier.version, expectedInstanceVersion: current.instance.version }, traceId);
    });
  }

  async lockRecord(tx: Prisma.TransactionClient, actor: SupplierEightDActor, id: string, readOnly = false): Promise<SupplierEightDRecord> {
    this.uuid(id);
    const supplier = await tx.supplierQualityProblem.findUnique({ where: { id } });
    if (!supplier?.problemIndexId) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    if (actor.accountType === 'INTERNAL') {
      if (!readOnly) this.local(actor);
      if (supplier.ownerOrganizationId !== (actor.scopeOrganizationId ?? actor.organizationId)) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    } else if (supplier.supplierOrganizationId !== actor.organizationId || supplier.replyMode !== 'SUPPLIER' || !supplier.releasedToSupplierAt) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    if (!readOnly) await this.responsibilities.assertWorkflowOrganizationActive(tx, supplier.ownerOrganizationId, true);
    return this.lockFacts(tx, supplier.ownerOrganizationId, supplier.problemIndexId, readOnly);
  }

  private async lockFacts(tx: Prisma.TransactionClient, organizationId: string, indexId: string, readOnly = false): Promise<SupplierEightDRecord> {
    const lock = readOnly ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR UPDATE`;
    await tx.$queryRaw(Prisma.sql`SELECT id FROM problem_indexes WHERE id = ${indexId}::uuid AND organization_id = ${organizationId}::uuid ${lock}`);
    const problem = await tx.problemIndex.findFirst({ where: { id: indexId, organizationId, domainCode: 'supplier-quality', sourceType: 'supplier-quality', problemType: 'EIGHT_D' } });
    if (!problem?.sourceId || !problem.workflowInstanceId) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM workflow_instances WHERE id = ${problem.workflowInstanceId}::uuid AND organization_id = ${organizationId}::uuid ${lock}`);
    const instance = await tx.workflowInstance.findFirst({ where: { id: problem.workflowInstanceId, organizationId, problemIndexId: indexId }, include: { currentNode: true, workflowVersion: true } });
    await tx.$queryRaw(Prisma.sql`SELECT id FROM supplier_quality_problems WHERE id = ${problem.sourceId}::uuid AND owner_organization_id = ${organizationId}::uuid ${lock}`);
    const supplier = await tx.supplierQualityProblem.findFirst({ where: { id: problem.sourceId, ownerOrganizationId: organizationId, problemIndexId: indexId }, include: { responseDraft: true } });
    const [control] = await tx.$queryRaw<SupplierEightDControl[]>(Prisma.sql`SELECT ${columns} FROM supplier_eight_d_controls WHERE organization_id = ${organizationId}::uuid AND problem_index_id = ${indexId}::uuid ${lock}`);
    if (!supplier || !control || control.supplierProblemId !== supplier.id || supplier.responseForm !== 'EIGHT_D') fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    if (!instance?.currentNode || instance.workflowVersion.status !== 'PUBLISHED' || instance.workflowVersion.organizationId !== organizationId
      || instance.currentNode.organizationId !== organizationId || instance.currentNode.workflowVersionId !== instance.workflowVersionId || problem.ownerId !== control.sqeUserId
      || problem.severity !== supplier.severity) fail('WORKFLOW_VERSION_MISMATCH', 409);
    return { problem, supplier, control, instance, node: instance.currentNode };
  }

  async authorizeRead(tx: Prisma.TransactionClient, actor: SupplierEightDActor, record: SupplierEightDRecord) {
    const owner = await tx.organization.findFirst({ where: { id: record.control.organizationId, type: 'INTERNAL', status: 'ACTIVE' } });
    const profile = await tx.supplierBusinessProfile.findFirst({ where: { id: record.supplier.profileId, ownerOrganizationId: record.control.organizationId } });
    if (!owner || !profile || profile.supplierOrganizationId !== record.supplier.supplierOrganizationId) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    if (actor.accountType === 'INTERNAL') {
      const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
      if (organizationId !== record.control.organizationId) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
      if (organizationId !== actor.organizationId) {
        if (!record.control.incomingSourceId || !await hasPlatformAdministrator(tx, actor.id)) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
        await this.responsibilities.assertWorkflowOrganizationActive(tx, organizationId);
        await assertAdminAccess(tx, actor, organizationId, 'supplier-incoming:defects:read');
      }
      await this.authorize(tx, actor, organizationId, 'supplier-quality:issues:read');
    } else {
      if (actor.accountType !== 'SUPPLIER' || record.supplier.replyMode !== 'SUPPLIER' || actor.organizationId !== record.supplier.supplierOrganizationId || !record.supplier.releasedToSupplierAt
        || record.problem.archivedAt || record.problem.status === 'ARCHIVED') fail('SUPPLIER_RECORD_NOT_FOUND', 404);
      await this.authorize(tx, actor, actor.organizationId, 'supplier-quality:responses:read');
    }
  }

  async authorizeReply(tx: Prisma.TransactionClient, actor: SupplierEightDActor, record: SupplierEightDRecord) {
    if (actor.accountType === 'INTERNAL') this.local(actor);
    await this.responsibilities.assertWorkflowOrganizationActive(tx, record.control.organizationId);
    await this.authorizeRead(tx, actor, record);
    if (record.supplier.replyMode === 'INTERNAL') {
      if (actor.accountType !== 'INTERNAL' || actor.id !== record.supplier.internalResponderId) fail('WORKFLOW_NODE_FORBIDDEN', 403);
      if (record.control.incomingSourceId) await this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:work');
      await this.internalResponder(tx, record.control.organizationId, actor.id);
    } else if (actor.accountType !== 'SUPPLIER' || actor.organizationId !== record.supplier.supplierOrganizationId) fail('WORKFLOW_NODE_FORBIDDEN', 403);
    await this.authorize(tx, actor, actor.organizationId, 'supplier-quality:responses:write');
    if (actor.accountType === 'SUPPLIER') await this.authorize(tx, actor, actor.organizationId, 'workflow:act');
  }

  async disclosureFileGrant(tx: Prisma.TransactionClient, actor: SupplierEightDActor, id: string, action: FileResourceAction) {
    if (!['upload', 'complete', 'attach', 'delete', 'read'].includes(action)) fail('FILE_RESOURCE_DENIED', 403);
    const record = await this.lockRecord(tx, actor, id, action === 'read');
    if (action === 'read') await this.authorizeRead(tx, actor, record);
    else {
      await this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:issue');
      this.editable(record);
      if (record.control.submittedRevisionId) fail('WORKFLOW_ACTION_INVALID', 409);
    }
    if (record.supplier.replyMode !== 'SUPPLIER' || !record.supplier.supplierOrganizationId) fail('FILE_RESOURCE_DENIED', 403);
    return { organizationId: record.supplier.supplierOrganizationId, version: record.supplier.version };
  }

  async fileGrant(tx: Prisma.TransactionClient, actor: SupplierEightDActor, id: string, action: FileResourceAction, kind: 'response' | 'supplement') {
    const record = await this.lockRecord(tx, actor, id, action === 'read');
    await this.authorizeRead(tx, actor, record);
    if (kind === 'supplement') {
      if (actor.accountType !== 'INTERNAL') fail('FILE_RESOURCE_DENIED', 403);
      if (!record.control.closedAt) fail('FILE_RESOURCE_DENIED', 403);
      if (action !== 'read') {
        // FileLifecycle later takes this same lock: acquire it before any participant SHARE locks.
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.id}::uuid FOR NO KEY UPDATE`;
        await this.authorizeSave(tx, actor, record);
      }
      return { organizationId: record.control.organizationId, version: record.control.rowVersion,
        ...(action === 'delete' ? { requiredEvidenceRows: completedD7EvidenceRows(this.document(record)),
          relatedEvidenceScope: { organizationId: record.supplier.supplierOrganizationId ?? record.control.organizationId, resourceType: 'supplier-quality' } } : {}) };
    }
    if (kind !== 'response') fail('FILE_RESOURCE_DENIED', 403);
    if (action !== 'read') {
      if (record.control.closedAt) await this.authorizeReply(tx, actor, record);
      else await this.authorizeSave(tx, actor, record);
      this.editable(record);
    }
    return { organizationId: record.supplier.supplierOrganizationId ?? record.control.organizationId, version: record.supplier.version,
      ...(action === 'delete' ? { requiredEvidenceRows: completedD7EvidenceRows(this.document(record)) } : {}) };
  }

  private async authorizeSqe(tx: Prisma.TransactionClient, actor: SupplierEightDActor, record: SupplierEightDRecord, permission: string) {
    this.local(actor);
    await this.authorizeRead(tx, actor, record);
    if (actor.id !== record.control.sqeUserId) fail('WORKFLOW_NODE_FORBIDDEN', 403);
    const a = await this.sqeAssignment(tx, record.control.organizationId, record.control.sqeAssignmentId);
    if (a.userId !== record.control.sqeUserId || a.position.departmentId !== record.control.responsibleSectionDepartmentId) fail('WORKFLOW_NODE_FORBIDDEN', 403);
    await this.authorize(tx, actor, record.control.organizationId, permission);
  }

  private async authorizeSave(tx: Prisma.TransactionClient, actor: SupplierEightDActor, record: SupplierEightDRecord, allowReportMaintenance = true) {
    if (!record.control.closedAt) {
      const c = record.control;
      if (actor.accountType === 'INTERNAL' && actor.organizationId === c.organizationId) {
        this.local(actor);
        if (allowReportMaintenance && actor.id === record.problem.createdById || c.incomingSourceId && (
          allowReportMaintenance && await this.feature(tx, c.organizationId, actor.id, 'supplier-incoming:issues:maintain') ||
          c.collaboratorUserIds.includes(actor.id) && await this.incomingCollaboratorEligible(tx, c.organizationId, actor.id))) {
          return this.authorizeRead(tx, actor, record);
        }
      }
      return this.authorizeReply(tx, actor, record);
    }
    this.local(actor); await this.authorizeRead(tx, actor, record);
    await this.authorize(tx, actor, record.control.organizationId, 'supplier-quality:issues:work');
    if (actor.id === record.control.sqeUserId) return this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:work');
    const management = await this.responsibilities.resolveManagementResponsibilities(tx, record.control.organizationId, record.control.responsibleSectionDepartmentId);
    const valid = await this.responsibilities.revalidateLockedManagementResponsibilities(tx, management, new Date());
    if (!management.responsibilities.some(r => r.responsibility === 'SECTION_MANAGER' && r.userId === actor.id && valid.has(r.bindingId))) fail('WORKFLOW_NODE_FORBIDDEN', 403);
  }

  private async incomingCollaboratorEligible(tx: Prisma.TransactionClient, organizationId: string, userId: string) {
    return !!await this.responsibilities.workflowCurrentAssignment(tx, organizationId, { userId })
      && await this.feature(tx, organizationId, userId, 'supplier-quality:issues:read')
      && await this.feature(tx, organizationId, userId, 'supplier-quality:issues:work');
  }

  async closureContext(tx: Prisma.TransactionClient, actor: SupplierEightDActor, indexId: string, operation: WorkflowClosureOperation): Promise<WorkflowClosureContext> {
    this.local(actor); this.uuid(indexId);
    const record = await this.lockFacts(tx, actor.organizationId, indexId, operation === 'READ');
    await this.authorizeRead(tx, actor, record);
    if (operation !== 'READ') {
      await this.freezeClosureSqe(tx, record);
    }
    if (operation === 'SUBMIT') fail('WORKFLOW_ACTION_INVALID', 409);
    if (operation === 'CANCEL') await this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:work');
    return this.context(tx, record);
  }

  async supplierSubmissionContext(tx: Prisma.TransactionClient, actor: SupplierEightDActor, indexId: string, input: WorkflowSupplierSubmissionInput): Promise<WorkflowClosureContext> {
    const record = await this.lockRecord(tx, actor, input.supplierProblemId);
    await this.authorizeReply(tx, actor, record);
    if (record.problem.id !== indexId || record.control.closedAt || record.instance.status !== 'RUNNING' || !isClosureReviewNode(record.node)
      || record.supplier.version !== input.expectedContentVersion || record.instance.version !== input.expectedInstanceVersion || record.control.submittedRevisionId !== input.responseRevisionId) fail('CONCURRENCY_CONFLICT', 409);
    const origin = await this.origin(tx, record);
    if (origin.submittedBy !== actor.id || origin.submittedOrganizationId !== actor.organizationId) fail('WORKFLOW_NODE_FORBIDDEN', 403);
    const revision = await tx.supplierResponseRevision.findFirst({ where: { id: input.responseRevisionId, problemId: record.supplier.id, submittedById: actor.id,
      workflowInstanceId: record.instance.id, workflowVersion: record.instance.version } });
    if (!revision || canonical(revision.content) !== canonical(this.document(record))) fail('CONCURRENCY_CONFLICT', 409);
    await this.freezeClosureSqe(tx, record);
    return this.context(tx, record);
  }

  private async freezeClosureSqe(tx: Prisma.TransactionClient, record: SupplierEightDRecord) {
    const c = record.control;
    // Keep the shared resolver's lock order; every additional SQE lock is non-waiting against structure-first writers.
    await this.responsibilities.resolveManagementResponsibilities(tx, c.organizationId, c.responsibleSectionDepartmentId);
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT a.id FROM user_positions a
      JOIN users u ON u.id = a.user_id AND u.organization_id = a.organization_id
      JOIN positions p ON p.id = a.position_id AND p.organization_id = a.organization_id
      JOIN departments d ON d.id = p.department_id AND d.organization_id = p.organization_id
      WHERE a.id = ${c.sqeAssignmentId}::uuid AND a.organization_id = ${c.organizationId}::uuid
      FOR SHARE OF u, a, p, d SKIP LOCKED`;
    if (locked.length !== 1) fail('CONCURRENCY_CONFLICT', 409);
    const assignment = await this.sqeAssignment(tx, c.organizationId, c.sqeAssignmentId);
    if (assignment.userId !== c.sqeUserId || assignment.position.departmentId !== c.responsibleSectionDepartmentId) fail('WORKFLOW_NODE_FORBIDDEN', 403);
  }

  async complete(tx: Prisma.TransactionClient, context: WorkflowClosureContext, actor: SupplierEightDActor): Promise<void> {
    const record = await this.lockFacts(tx, context.organizationId, context.problemId);
    await this.assertContext(tx, record, context);
    if (!actor) fail('SUPPLIER_EIGHT_D_TRANSITION_ACTOR_REQUIRED', 409);
    this.local(actor); await this.authorizeRead(tx, actor, record);
    await assertBusinessWorkflowAct(tx, actor, context.organizationId, 'supplier-quality');
    const round = await this.rounds.readProjection(tx, context.organizationId, context.problemId);
    if (!round || round.status !== 'APPROVED' || round.contentVersion !== context.contentVersion || canonical(round.contentSnapshot) !== canonical(context.content)
      || !round.duties.some(d => d.duty === 'PROFESSIONAL' && d.status === 'APPROVED') || !round.duties.every(d => d.status === 'APPROVED')
      || !round.duties.some(d => d.decidedBy === actor.id && d.status === 'APPROVED') || record.control.closedAt) fail('WORKFLOW_ACTION_INVALID', 409);
    const origin = await this.origin(tx, record);
    await this.assertFrozenEvidence(tx, record, origin.snapshot);
    await this.move(tx, actor, record, 'APPROVE', randomUUID(), true);
    // Approval keeps the actual duties, not two additional copies of the immutable full document.
    const approval = { id: round.id, instanceId: round.instanceId, workflowVersionId: round.workflowVersionId, contentVersion: round.contentVersion,
      roundNumber: round.roundNumber, status: round.status, version: round.version, duties: round.duties, createdBy: round.createdBy,
      createdAt: round.createdAt, updatedAt: round.updatedAt };
    const closed = await this.lockFacts(tx, context.organizationId, context.problemId), facts = jsonObject(origin.snapshot);
    const snapshot = { ...facts, rowVersion: record.control.rowVersion + 1,
      problem: { ...jsonObject(facts.problem), closedAt: iso(closed.problem.closedAt) },
      instance: { id: closed.instance.id, version: closed.instance.version, status: closed.instance.status }, approval, closedAt: iso(closed.problem.closedAt) };
    const changed = await tx.$executeRaw`UPDATE supplier_eight_d_controls SET approved_revision_id = submitted_revision_id, approved_snapshot = ${JSON.stringify(snapshot)}::jsonb,
      closed_at = (SELECT closed_at FROM problem_indexes WHERE id = ${record.problem.id}::uuid), row_version = row_version + 1, updated_by = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP
      WHERE supplier_problem_id = ${record.supplier.id}::uuid AND organization_id = ${context.organizationId}::uuid AND row_version = ${record.control.rowVersion} AND approved_revision_id IS NULL`;
    if (changed !== 1) fail('CONCURRENCY_CONFLICT', 409);
    await this.changed(tx, actor, await this.lockFacts(tx, context.organizationId, context.problemId), 'CLOSED', randomUUID(), round.id);
  }

  async returnForChanges(tx: Prisma.TransactionClient, context: WorkflowClosureContext, actor: SupplierEightDActor): Promise<void> {
    const record = await this.lockFacts(tx, context.organizationId, context.problemId);
    await this.assertContext(tx, record, context);
    if (!actor) fail('SUPPLIER_EIGHT_D_TRANSITION_ACTOR_REQUIRED', 409);
    this.local(actor); await this.authorizeRead(tx, actor, record);
    const round = await this.rounds.readProjection(tx, context.organizationId, context.problemId);
    if (!round || !['RETURNED', 'CANCELLED'].includes(round.status) || record.control.closedAt) fail('WORKFLOW_ACTION_INVALID', 409);
    const professionalReturn = record.control.incomingSourceId && record.control.professionalUserId === actor.id
      && round.duties.some(d => d.duty === 'PROFESSIONAL' && d.userId === actor.id && d.status === 'CANCELLED'
        && (round.status === 'RETURNED' ? d.decidedBy === actor.id : d.decidedBy === null));
    await assertBusinessWorkflowAct(tx, actor, context.organizationId, 'supplier-quality', professionalReturn ? 'professional' : undefined);
    await this.move(tx, actor, record, 'RETURN', randomUUID());
    await this.bump(tx, actor, record, Prisma.sql`, submitted_revision_id = NULL`);
    await this.changed(tx, actor, await this.lockFacts(tx, context.organizationId, context.problemId), 'RETURN', randomUUID(), round.id);
  }

  // Read-only server discovery: supplier requests are not stored in the workflow deadline engine.
  async administrativeInvalidationTargets(tx: Prisma.TransactionClient, impact: AdministrativeLifecycleImpact): Promise<WorkflowAdministrativeTarget[]> {
    return tx.$queryRaw(Prisma.sql`SELECT DISTINCT c.organization_id AS "organizationId", c.problem_index_id AS "problemId"
      FROM supplier_eight_d_deadline_requests r JOIN supplier_eight_d_controls c
      ON c.organization_id = r.organization_id AND c.supplier_problem_id = r.supplier_problem_id
      WHERE r.status IN ('QUALITY_PENDING', 'MANAGER_PENDING') AND (${this.administrativeDeadlinePredicate(impact)})`);
  }

  private administrativeDeadlinePredicate(impact: AdministrativeLifecycleImpact): Prisma.Sql {
    const userIds = impact.kind === 'USER' ? impact.userIds : impact.unavailableUserIds ?? [];
    const organizationIds = impact.kind === 'ORGANIZATION' ? impact.organizationIds : [];
    return Prisma.sql`r.organization_id = ANY(${organizationIds}::uuid[])
      OR r.applicant_organization_id = ANY(${organizationIds}::uuid[])
      OR r.sqe_user_id = ANY(${userIds}::uuid[]) OR r.manager_user_id = ANY(${userIds}::uuid[])
      OR r.applicant_user_id = ANY(${userIds}::uuid[])
      OR (c.organization_id = ${impact.organizationId}::uuid AND c.responsible_section_department_id = ANY(${impact.departmentIds}::uuid[]))
      OR EXISTS (SELECT 1 FROM (${organizationAdministrativeAffectedAssignments(impact.organizationId, impact.departmentIds, impact.positionIds)}) affected
        WHERE affected.organization_id = r.organization_id
        AND (affected.assignment_id = r.sqe_assignment_id OR (affected.user_id = r.manager_user_id
          AND affected.section_department_id = c.responsible_section_department_id)))`;
  }

  async administrativeInvalidation(tx: Prisma.TransactionClient, input: WorkflowAdministrativeInvalidationInput): Promise<number> {
    this.uuid(input.actorUserId); this.uuid(input.organizationId); this.uuid(input.problemId);
    if (!await hasPlatformAdministrator(tx, input.actorUserId)) fail('WORKFLOW_NODE_FORBIDDEN', 403);
    const record = await this.lockFacts(tx, input.organizationId, input.problemId);
    const requests = await tx.$queryRaw<{ id: string; status: string; version: number; stage: string }[]>(Prisma.sql`
      SELECT r.id, r.status, r.version, r.stage FROM supplier_eight_d_deadline_requests r JOIN supplier_eight_d_controls c
      ON c.organization_id = r.organization_id AND c.supplier_problem_id = r.supplier_problem_id
      WHERE r.organization_id = ${input.organizationId}::uuid AND r.supplier_problem_id = ${record.supplier.id}::uuid
      AND r.status IN ('QUALITY_PENDING', 'MANAGER_PENDING') AND (${this.administrativeDeadlinePredicate(input.impact)})
      ORDER BY r.id FOR UPDATE OF r`);
    const traceId = randomUUID();
    for (const request of requests) {
      const changed = await tx.$executeRaw`UPDATE supplier_eight_d_deadline_requests SET status = 'CANCELLED', version = version + 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${request.id}::uuid AND organization_id = ${input.organizationId}::uuid AND status = ${request.status}
        AND version = ${request.version} AND version < 2147483647`;
      if (changed !== 1) fail('CONCURRENCY_CONFLICT', 409);
      // Administrative cancellation is audit evidence, never a fabricated APPLICANT decision/signature.
      await this.audit.record({ organizationId: input.organizationId, actorUserId: input.actorUserId, action: 'SUPPLIER_EIGHT_D_DEADLINE_ADMINISTRATIVELY_CANCELLED',
        resourceType: 'SupplierEightDDeadline', resourceId: request.id, outcome: 'SUCCESS', traceId,
        metadata: { status: 'CANCELLED', reasonCode: input.reason, resourceVersion: request.version + 1 } }, tx);
      await this.outbox.enqueue({ eventKey: `supplier-eight-d-deadline:${request.id}:v${request.version + 1}`,
        eventType: 'SUPPLIER_EIGHT_D_DEADLINE_CHANGED', aggregateType: 'SupplierEightDDeadline', aggregateId: request.id,
        payload: { schemaVersion: 1, organizationId: input.organizationId, supplierProblemId: record.supplier.id,
          requestId: request.id, version: request.version + 1, stage: request.stage, status: 'CANCELLED' } }, tx);
    }
    if (record.control.closedAt || record.control.approvedRevisionId || record.problem.closedAt || record.instance.status !== 'RUNNING') return requests.length;
    const round = await this.rounds.readProjection(tx, input.organizationId, input.problemId);
    if (round?.status === 'CANCELLED' && round.instanceId === record.instance.id && round.nodeId === record.node.id
      && round.context.instanceVersion === record.instance.version
      && isClosureReviewNode(record.node) && record.control.submittedRevisionId
      && jsonObject(round.context).endedBy === input.actorUserId && jsonObject(round.context).endReason === input.reason) {
      await this.runtime.administrativeReturn(tx, { orgId: input.organizationId, problemId: input.problemId,
        actorUserId: input.actorUserId, reason: input.reason, expectedInstanceId: record.instance.id,
        expectedInstanceVersion: record.instance.version });
      await this.bump(tx, { id: input.actorUserId }, record, Prisma.sql`, submitted_revision_id = NULL`);
      await this.audit.record({ organizationId: input.organizationId, actorUserId: input.actorUserId,
        action: 'SUPPLIER_EIGHT_D_ADMINISTRATIVELY_INVALIDATED', resourceType: 'SupplierEightDReport', resourceId: record.supplier.id,
        outcome: 'SUCCESS', traceId, metadata: { reasonCode: input.reason, resourceVersion: record.control.rowVersion + 1 } }, tx);
    }
    return requests.length;
  }

  async canNotifyClosureRecipient(tx: Prisma.TransactionClient, context: WorkflowClosureContext, userId: string) {
    try {
      const record = await this.lockFacts(tx, context.organizationId, context.problemId, true);
      await this.assertContext(tx, record, context);
      await this.sqeAssignment(tx, context.organizationId, record.control.sqeAssignmentId);
      return !record.control.closedAt && !!await tx.user.findFirst({ where: { id: userId, organizationId: context.organizationId, accountType: 'INTERNAL', status: 'ACTIVE', organization: { status: 'ACTIVE' } } })
        && await this.feature(tx, context.organizationId, userId, 'supplier-quality:issues:read');
    } catch (error) { if (error instanceof HttpException && [403, 404, 409].includes(error.getStatus())) return false; throw error; }
  }

  private async context(tx: Prisma.TransactionClient, record: SupplierEightDRecord): Promise<WorkflowClosureContext> {
    const origin = record.control.submittedRevisionId ? await this.origin(tx, record) : null;
    return { organizationId: record.control.organizationId, problemId: record.problem.id, instanceId: record.instance.id, workflowVersionId: record.instance.workflowVersionId,
      currentNodeId: record.node.id, instanceVersion: record.instance.version, contentVersion: record.supplier.version, content: json(origin?.snapshot ?? { document: this.document(record), supplierProblemId: record.supplier.id }),
      policy: 'SUPPLIER', severity: record.problem.severity as WorkflowClosureContext['severity'], ownerUserId: record.control.sqeUserId,
      professionalUserId: record.control.professionalUserId ?? record.control.sqeUserId, responsibleSectionDepartmentId: record.control.responsibleSectionDepartmentId };
  }

  private async origin(tx: Prisma.TransactionClient, record: SupplierEightDRecord) {
    const [origin] = await tx.$queryRaw<{ submittedBy: string; submittedOrganizationId: string; snapshot: Prisma.JsonValue }[]>`SELECT submitted_by AS "submittedBy", submitted_organization_id AS "submittedOrganizationId", snapshot
      FROM supplier_eight_d_submission_origins WHERE revision_id = ${record.control.submittedRevisionId}::uuid AND supplier_problem_id = ${record.supplier.id}::uuid AND organization_id = ${record.control.organizationId}::uuid`;
    if (!origin || !record.control.closedAt && (jsonObject(origin.snapshot).contentVersion !== record.supplier.version
      || canonical(jsonObject(origin.snapshot).document) !== canonical(this.document(record)))) fail('CONCURRENCY_CONFLICT', 409);
    if (record.control.closedAt && (record.control.submittedRevisionId !== record.control.approvedRevisionId
      || canonical(jsonObject(origin.snapshot).document) !== canonical(jsonObject(record.control.approvedSnapshot).document))) fail('CONCURRENCY_CONFLICT', 409);
    return origin;
  }

  private async assertContext(tx: Prisma.TransactionClient, record: SupplierEightDRecord, context: WorkflowClosureContext) {
    if (canonical(await this.context(tx, record)) !== canonical(context)) fail('CONCURRENCY_CONFLICT', 409);
  }

  async administrativeOrganizationId(tx: Prisma.TransactionClient, actor: SupplierEightDActor, supplierProblemId: string): Promise<string> {
    await this.authorizeAdministrativeRecovery(tx, actor, true);
    this.uuid(supplierProblemId);
    const [row] = await tx.$queryRaw<{ organizationId: string }[]>`SELECT p.owner_organization_id AS "organizationId"
      FROM supplier_quality_problems p JOIN supplier_eight_d_controls c ON c.supplier_problem_id=p.id
        AND c.organization_id=p.owner_organization_id AND c.problem_index_id=p.problem_index_id
      WHERE p.id=${supplierProblemId}::uuid AND p.response_form='EIGHT_D'`;
    if (!row) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    if (actor.scopeOrganizationId && actor.scopeOrganizationId !== row.organizationId) fail('ORGANIZATION_SCOPE_DENIED', 403);
    return row.organizationId;
  }

  async administrativePending(tx: Prisma.TransactionClient, actor: SupplierEightDActor,
    query: SupplierEightDAdministrativeQueryDto): Promise<SupplierEightDAdministrativePageDto> {
    await this.authorizeAdministrativeRecovery(tx, actor);
    if (!Number.isSafeInteger(query.pageSize) || query.pageSize < 1 || query.pageSize > 100
      || !Number.isSafeInteger(query.offset) || query.offset < 0 || query.offset > 2147483647) fail('SUPPLIER_INPUT_INVALID', 400);
    const rows = await tx.$queryRaw<SupplierEightDControl[]>(Prisma.sql`SELECT ${columns} FROM supplier_eight_d_controls
      WHERE closed_at IS NULL ORDER BY supplier_problem_id LIMIT ${query.pageSize} OFFSET ${query.offset}`);
    const items: SupplierEightDAdministrativePageDto['items'] = [];
    for (const control of rows) {
      if (actor.scopeOrganizationId && actor.scopeOrganizationId !== control.organizationId) continue;
      const problem = await this.problems.findById(control.problemIndexId, control.organizationId, tx as never);
      if (problem.closedAt || problem.archivedAt || ['CLOSED', 'ARCHIVED'].includes(String(problem.status))
        || problem.domainCode !== 'supplier-quality' || problem.sourceType !== 'supplier-quality'
        || problem.problemType !== 'EIGHT_D' || problem.sourceId !== control.supplierProblemId) continue;
      const supplier = await tx.supplierQualityProblem.findFirst({ where: { id: control.supplierProblemId,
        ownerOrganizationId: control.organizationId, problemIndexId: control.problemIndexId, responseForm: 'EIGHT_D' } });
      if (!supplier) continue;
      const requiredConfiguration = await this.administrativeRequiredConfiguration(tx, control, supplier);
      if (requiredConfiguration.length) items.push({ supplierProblemId: supplier.id, problemId: control.problemIndexId, reportNumber: String(problem.reportNumber),
        originalOrganizationId: control.organizationId, version: control.rowVersion, sqeUserId: control.sqeUserId,
        sqeAssignmentId: control.sqeAssignmentId, responsibleSectionDepartmentId: control.responsibleSectionDepartmentId,
        internalResponderId: supplier.internalResponderId, status: String(problem.status), requiredConfiguration });
    }
    return { items, pageSize: query.pageSize, offset: query.offset,
      nextOffset: rows.length === query.pageSize ? query.offset + query.pageSize : null };
  }

  // The root administrative envelope owns idempotency; every domain mutation shares its transaction.
  async administrativeReconfigure(tx: Prisma.TransactionClient, actor: SupplierEightDActor, supplierProblemId: string,
    input: SupplierEightDAdministrativeReconfigureDto, traceId: string = randomUUID()): Promise<SupplierEightDAdministrativeResultDto> {
    const organizationId = await this.administrativeOrganizationId(tx, actor, supplierProblemId);
    this.uuid(supplierProblemId); this.uuid(input.sqeAssignmentId); this.positive(input.expectedVersion);
    if (input.internalResponderAssignmentId !== undefined) this.uuid(input.internalResponderAssignmentId);
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('administrative-lifecycle', 0))::text`;
    const supplier = await tx.supplierQualityProblem.findUnique({ where: { id: supplierProblemId } });
    if (!supplier?.problemIndexId || supplier.ownerOrganizationId !== organizationId) fail('SUPPLIER_RECORD_NOT_FOUND', 404);
    const record = await this.lockFacts(tx, supplier.ownerOrganizationId, supplier.problemIndexId);
    const c = record.control;
    if (c.rowVersion !== input.expectedVersion || c.rowVersion >= 2147483647) fail('CONCURRENCY_CONFLICT', 409);
    this.editable(record);
    if (['CLOSED', 'ARCHIVED'].includes(record.problem.status) || c.submittedRevisionId
      || (await this.rounds.readProjection(tx, c.organizationId, record.problem.id))?.status === 'PENDING'
      || (await tx.$queryRaw<{ id: string }[]>`SELECT id FROM supplier_eight_d_deadline_requests
        WHERE organization_id=${c.organizationId}::uuid AND supplier_problem_id=${supplierProblemId}::uuid
        AND status IN ('QUALITY_PENDING', 'MANAGER_PENDING') LIMIT 1`).length) fail('WORKFLOW_ACTION_INVALID', 409);
    const required = await this.administrativeRequiredConfiguration(tx, c, record.supplier, true);
    const replaceSqe = required.includes('sqeAssignmentId');
    if (!replaceSqe && input.sqeAssignmentId !== c.sqeAssignmentId) fail('WORKFLOW_ACTION_INVALID', 409);
    const assignment = await this.responsibilities.workflowCurrentAssignment(tx, c.organizationId,
      { assignmentId: input.sqeAssignmentId }, true);
    if (!assignment) fail('SUPPLIER_EIGHT_D_SQE_ASSIGNMENT_INVALID', 403);
    if (!await this.feature(tx, c.organizationId, assignment.userId, 'supplier-quality:issues:read')
      || !await this.feature(tx, c.organizationId, assignment.userId, 'supplier-quality:issues:work')) fail('SUPPLIER_EIGHT_D_SQE_ASSIGNMENT_INVALID', 403);
    let responderId = record.supplier.internalResponderId;
    if (input.internalResponderAssignmentId !== undefined) {
      if (!required.includes('internalResponderAssignmentId')) fail('WORKFLOW_ACTION_INVALID', 409);
      const responder = await this.responsibilities.workflowCurrentAssignment(tx, c.organizationId,
        { assignmentId: input.internalResponderAssignmentId }, true);
      if (!responder) fail('SUPPLIER_EIGHT_D_RESPONDER_INVALID', 403);
      await this.assertInternalResponderPermissions(tx, c.organizationId, responder.userId);
      responderId = responder.userId;
    }
    if (!replaceSqe && responderId === record.supplier.internalResponderId) fail('WORKFLOW_ACTION_INVALID', 409);
    if (c.incomingSourceId) {
      if (assignment.userId === c.professionalUserId || input.internalResponderAssignmentId !== undefined && responderId !== assignment.userId) fail('WORKFLOW_ACTION_INVALID', 409);
      await this.assertInternalResponderPermissions(tx, c.organizationId, assignment.userId);
      responderId = assignment.userId;
    }
    await this.authorizeAdministrativeRecovery(tx, actor, true);
    if (responderId !== record.supplier.internalResponderId) {
      if (record.supplier.version >= 2147483647 || (await tx.supplierQualityProblem.updateMany({
        where: { id: supplierProblemId, ownerOrganizationId: c.organizationId, version: record.supplier.version },
        data: { internalResponderId: responderId, version: { increment: 1 } },
      })).count !== 1) fail('CONCURRENCY_CONFLICT', 409);
    }
    await this.bump(tx, actor, record, Prisma.sql`, sqe_user_id=${assignment.userId}::uuid, sqe_assignment_id=${assignment.assignmentId}::uuid,
      responsible_section_department_id=${assignment.departmentId}::uuid, collaborator_user_ids = array_remove(collaborator_user_ids, ${assignment.userId}::uuid)`);
    let problemVersion = record.problem.version;
    if (assignment.userId !== c.sqeUserId) {
      const updated = await this.problems.updateDomainSummary(tx as never, { organizationId: c.organizationId,
        id: record.problem.id, expectedVersion: record.problem.version, ownerId: assignment.userId, updatedById: actor.id, traceId });
      problemVersion = Number(updated.version);
    }
    const event = await this.audit.record({ organizationId: c.organizationId, actorUserId: actor.id, action: 'SUPPLIER_EIGHT_D_RECONFIGURED',
      resourceType: 'SupplierEightD', resourceId: supplierProblemId, outcome: 'SUCCESS', traceId,
      metadata: { originalOrganizationId: c.organizationId, resourceVersion: c.rowVersion + 1, previousResourceVersion: c.rowVersion,
        targetUserId: replaceSqe ? assignment.userId : responderId, departmentId: assignment.departmentId,
        reasonCode: replaceSqe ? 'INVALID_SQE_RECONFIGURED' : 'INVALID_INTERNAL_RESPONDER_RECONFIGURED' } }, tx);
    const previous = await this.responsibilityNames(tx, c);
    const next = await this.responsibilityNames(tx, { ...c, sqeUserId: assignment.userId, responsibleSectionDepartmentId: assignment.departmentId,
      collaboratorUserIds: c.collaboratorUserIds.filter(id => id !== assignment.userId) });
    const document = this.document(record);
    const changes = flowChanges({ document, ...previous, ownerName: previous.sqeName }, { document, ...next, ownerName: next.sqeName });
    if (responderId !== record.supplier.internalResponderId) {
      const ids = [record.supplier.internalResponderId, responderId].filter((id): id is string => !!id);
      const people = await tx.user.findMany({ where: { id: { in: ids }, organizationId: c.organizationId, accountType: 'INTERNAL' }, select: { id: true, fullName: true } });
      const responder = (id: string | null) => id ? readableName(people.find(person => person.id === id)?.fullName) || '姓名未记录' : '未指派';
      changes.details.push('内部回复人：' + responder(record.supplier.internalResponderId) + ' → ' + responder(responderId));
    }
    await storeFlowChanges(tx, { organizationId: c.organizationId, resourceId: supplierProblemId, resourceType: 'SupplierEightD' }, event, changes);
    return { supplierProblemId, problemId: record.problem.id, reportNumber: record.problem.reportNumber, originalOrganizationId: c.organizationId, version: c.rowVersion + 1,
      problemVersion, sqeUserId: assignment.userId, sqeAssignmentId: assignment.assignmentId,
      responsibleSectionDepartmentId: assignment.departmentId, internalResponderId: responderId, status: record.problem.status };
  }

  private async authorizeAdministrativeRecovery(tx: Prisma.TransactionClient, actor: SupplierEightDActor, recent = false) {
    const { user } = recent ? await assertRecentAuthentication(tx, actor) : await assertActiveAuthentication(tx, actor);
    if (actor.accountType !== 'INTERNAL' || user.accountType !== 'INTERNAL' || user.organizationId !== actor.organizationId
      || user.deletedAt || user.configurationRequired || user.organization.type !== 'INTERNAL'
      || user.organization.deletedAt || user.organization.configurationRequired || !await hasPlatformAdministrator(tx, actor.id)) fail('FEATURE_PERMISSION_DENIED', 403);
    await assertAdminAccess(tx, actor, actor.organizationId, 'organization:reconfigure');
  }

  private async administrativeRequiredConfiguration(tx: Prisma.TransactionClient, control: SupplierEightDControl,
    supplier: SupplierEightDRecord['supplier'] | { replyMode: string; internalResponderId: string | null }, lock = false) {
    const sqe = await this.responsibilities.workflowCurrentAssignment(tx, control.organizationId,
      { assignmentId: control.sqeAssignmentId }, lock);
    const required: string[] = [];
    if (!sqe || sqe.userId !== control.sqeUserId || sqe.departmentId !== control.responsibleSectionDepartmentId) required.push('sqeAssignmentId');
    if (supplier.replyMode === 'INTERNAL' && (!supplier.internalResponderId
      || !await this.responsibilities.workflowCurrentAssignment(tx, control.organizationId, { userId: supplier.internalResponderId }, lock))) {
      required.push('internalResponderAssignmentId');
    }
    return required;
  }

  private async command<T extends SupplierEightDVersionDto>(actor: SupplierEightDActor, id: string, input: T, action: string, traceId: string, key: string,
    work: (tx: Prisma.TransactionClient, record: SupplierEightDRecord) => Promise<void>, beforeUsers?: (tx: Prisma.TransactionClient, record: SupplierEightDRecord) => Promise<void>, additionalUserIds: string[] = []) {
    this.key(key); this.positive(input.expectedRowVersion); this.positive(input.expectedInstanceVersion);
    const digest = eightDRequestDigest({ id, action, input });
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, id);
      await this.authorizeRead(tx, actor, record);
      // A proven replay writes nothing and must not be reinterpreted as a new closed-stage attachment.
      const existing = await this.receipt(tx, actor, record.control.organizationId, id, action, key, digest);
      if (!existing) await beforeUsers?.(tx, record);
      await this.lockUsers(tx, [actor.id, record.control.sqeUserId, record.supplier.internalResponderId, ...additionalUserIds].filter((id): id is string => !!id));
      await assertActiveAuthentication(tx, actor, 'SHARE');
      await this.authorizeRead(tx, actor, record);
      await this.receiptLock(tx, actor, record.control.organizationId, key);
      const replay = existing ?? await this.receipt(tx, actor, record.control.organizationId, id, action, key, digest);
      if (replay) {
        if (action === 'DEADLINES') await this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:deadlines');
        else if (action === 'COLLABORATORS') await this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:work');
        else if (action === 'SAVE' && (record.control.incomingSourceId || jsonObject(replay).closedAt !== null
          || !record.control.closedAt && record.instance.status === 'RUNNING' && !record.problem.archivedAt && record.problem.status !== 'ARCHIVED'
          && !isClosureReviewNode(record.node))) await this.authorizeSave(tx, actor, record);
        else await this.authorizeReply(tx, actor, record);
        return replay as unknown as SupplierEightDReportDto;
      }
      if (record.control.rowVersion !== input.expectedRowVersion || record.instance.version !== input.expectedInstanceVersion) fail('CONCURRENCY_CONFLICT', 409);
      if (record.problem.archivedAt || record.problem.status === 'ARCHIVED') fail('WORKFLOW_ACTION_INVALID', 409);
      await work(tx, record);
      const current = await this.lockRecord(tx, actor, id);
      await this.authorizeRead(tx, actor, current);
      const response = await this.model(tx, actor, current);
      if (action !== 'COLLABORATORS') {
        const event = await this.changed(tx, actor, current, action, traceId, key);
        if (record.control.rowVersion !== current.control.rowVersion && ['SAVE', 'ANALYSIS_COMPLETE', 'DEADLINES'].includes(action)) {
          const changes = flowChanges({ ...record.control, document: this.document(record) },
            { ...current.control, document: this.document(current) });
          await storeFlowChanges(tx, { organizationId: current.control.organizationId, resourceId: id, resourceType: 'SupplierEightD',
            ...(actor.accountType === 'SUPPLIER' && !record.control.closedAt ? { supplierOrganizationId: actor.organizationId } : {}) }, event, changes);
        }
      }
      await this.storeReceipt(tx, actor, current, action, key, digest, response);
      return response;
    });
  }

  private async bump(tx: Prisma.TransactionClient, actor: Pick<SupplierEightDActor, 'id'>, record: SupplierEightDRecord, fields: Prisma.Sql, content = false) {
    if (record.control.rowVersion === 2147483647 || content && record.supplier.version === 2147483647) fail('CONCURRENCY_CONFLICT', 409);
    const count = await tx.$executeRaw(Prisma.sql`UPDATE supplier_eight_d_controls SET row_version = row_version + 1, updated_by = ${actor.id}::uuid,
      updated_at = CURRENT_TIMESTAMP ${fields} WHERE supplier_problem_id = ${record.supplier.id}::uuid AND organization_id = ${record.control.organizationId}::uuid AND row_version = ${record.control.rowVersion}`);
    if (count !== 1) fail('CONCURRENCY_CONFLICT', 409);
    if (content && (await tx.supplierQualityProblem.updateMany({ where: { id: record.supplier.id, version: record.supplier.version }, data: { version: { increment: 1 } } })).count !== 1) fail('CONCURRENCY_CONFLICT', 409);
  }

  private async move(tx: Prisma.TransactionClient, actor: Pick<SupplierEightDActor, 'id' | 'organizationId' | 'accountType'>, record: SupplierEightDRecord, action: string, traceId: string, closing = false) {
    const edges = await tx.workflowTransition.findMany({ where: { organizationId: record.control.organizationId, workflowVersionId: record.instance.workflowVersionId, fromNodeId: record.node.id, action }, include: { toNode: true } });
    const target: WorkflowNode | undefined = edges[0]?.toNode;
    if (edges.length !== 1 || !target || !matchesCondition(edges[0]!.condition, record.problem)
      || action === 'SUBMIT' && (!isClosureReviewNode(target) || jsonObject(jsonObject(target.config).closureReview).policy !== 'SUPPLIER')
      || action === 'RETURN' && (target.type !== 'ACTION' || jsonObject(jsonObject(target.config).supplierEightD).schemaVersion !== 1)
      || closing && (target.type !== 'CLOSE' || jsonObject(target.config).isEnd !== true)) fail('WORKFLOW_TRANSITION_AMBIGUOUS', 409);
    const count = await tx.workflowInstance.updateMany({ where: { id: record.instance.id, organizationId: record.control.organizationId, version: record.instance.version, currentNodeId: record.node.id, status: 'RUNNING' },
      data: { currentNodeId: target.id, status: closing ? 'COMPLETED' : 'RUNNING', version: { increment: 1 }, updatedById: actor.id } });
    if (count.count !== 1) fail('CONCURRENCY_CONFLICT', 409);
    const problemVersion = await this.problems.applyWorkflowState(tx, { organizationId: record.control.organizationId, id: record.problem.id, expectedVersion: record.problem.version,
      expectedInstanceId: record.instance.id, instanceId: record.instance.id, status: closing ? 'CLOSED' : isClosureReviewNode(target) ? 'PENDING' : 'IN_PROGRESS', actorUserId: actor.id });
    await persistWorkflowMutation(tx, { organizationId: record.control.organizationId, actor, problemIndexId: record.problem.id, workflowVersionId: record.instance.workflowVersionId,
      expectedProblemVersion: record.problem.version, idempotencyKey: randomUUID(), traceId }, eightDRequestDigest({ action, indexId: record.problem.id, instanceVersion: record.instance.version }),
    closing ? 'CLOSE' : action, record.node.id, record.node.id, { instanceId: record.instance.id, workflowVersionId: record.instance.workflowVersionId, currentNodeId: target.id,
      version: record.instance.version + 1, problemVersion, status: closing ? 'COMPLETED' : 'RUNNING' }, { audit: this.audit, outbox: this.outbox });
  }

  private async evidence(tx: Prisma.TransactionClient, actor: SupplierEightDActor, record: SupplierEightDRecord, ids: string[],
    validateAvailability?: (availableIds: ReadonlySet<string>) => void) {
    if (!ids.length) {
      validateAvailability?.(new Set());
      return [];
    }
    const approvedIds = record.control.closedAt ? new Set(documentFileIds(normalizeProcessEightDDocument(jsonObject(record.control.approvedSnapshot).document))) : null;
    const responseIds = ids.filter(id => !approvedIds || approvedIds.has(id)), supplementIds = ids.filter(id => approvedIds && !approvedIds.has(id));
    const groups = [
      ...(responseIds.length ? [{ resource: { resourceType: 'supplier-quality', resourceId: record.supplier.id }, fileIds: responseIds }] : []),
      ...(supplementIds.length ? [{ resource: { resourceType: 'supplier-eight-d-supplement', resourceId: record.supplier.id }, fileIds: supplementIds }] : []),
    ];
    const files = validateAvailability ? await this.files.readReportEvidence(tx, actor, groups, undefined, validateAvailability)
      : await this.files.readReportEvidence(tx, actor, groups);
    return files.map(f => ({ id: f.id, objectVersionId: f.objectVersionId, sha256: f.sha256, version: f.version, scanStatus: f.scanStatus, scannedAt: f.scannedAt })).sort((a, b) => a.id.localeCompare(b.id));
  }

  private async evidenceFacts(tx: Prisma.TransactionClient, record: SupplierEightDRecord, ids: string[]) {
    const unique = [...new Set(ids)].sort();
    if (unique.length > 100) fail('SUPPLIER_EIGHT_D_EVIDENCE_INVALID', 400);
    for (const id of unique) { this.uuid(id); await tx.$queryRaw`SELECT id FROM file_objects WHERE id = ${id}::uuid FOR SHARE`; }
    const files = await tx.fileObject.findMany({ where: { id: { in: unique }, resourceType: 'supplier-quality', resourceId: record.supplier.id,
      organizationId: { in: [record.control.organizationId, record.supplier.supplierOrganizationId].filter((id): id is string => !!id) }, status: 'AVAILABLE', scanStatus: 'CLEAN',
      deletedAt: null, objectVersionId: { not: null }, uploadCompletedAt: { not: null } }, orderBy: { id: 'asc' } });
    if (files.length !== unique.length || files.some(f => !f.scannedAt || !f.scannerEngine || f.verifiedSha256 !== f.sha256 || f.verifiedContentType !== f.contentType || f.verifiedSizeBytes !== f.sizeBytes)) fail('SUPPLIER_EIGHT_D_EVIDENCE_NOT_CLEAN', 409);
    return files.map(f => ({ id: f.id, objectVersionId: f.objectVersionId, sha256: f.sha256, version: f.version, scanStatus: f.scanStatus, scannedAt: iso(f.scannedAt) }));
  }

  private async assertFrozenEvidence(tx: Prisma.TransactionClient, record: SupplierEightDRecord, snapshot: Prisma.JsonValue) {
    const current = await this.evidenceFacts(tx, record, documentFileIds(this.document(record)));
    if (canonical(current) !== canonical(jsonObject(snapshot).evidence)) fail('SUPPLIER_EIGHT_D_EVIDENCE_CHANGED', 409);
  }

  private async sqeAssignment(tx: Prisma.TransactionClient, organizationId: string, id: string) {
    const assignment = await tx.userPosition.findFirst({ where: { id, organizationId, ...effectivePositionAssignmentWhere(), user: { organizationId, accountType: 'INTERNAL', status: 'ACTIVE' } }, include: { position: true } });
    if (!assignment?.position.departmentId || !await this.feature(tx, organizationId, assignment.userId, 'supplier-quality:issues:read')
      || !await this.feature(tx, organizationId, assignment.userId, 'supplier-quality:issues:work')) fail('SUPPLIER_EIGHT_D_SQE_ASSIGNMENT_INVALID', 403);
    return { ...assignment, position: { ...assignment.position, departmentId: assignment.position.departmentId } };
  }

  private async internalResponder(tx: Prisma.TransactionClient, organizationId: string, id: string | null) {
    if (!id || !await tx.userPosition.findFirst({ where: { organizationId, userId: id, ...effectivePositionAssignmentWhere(), user: { status: 'ACTIVE', accountType: 'INTERNAL', organizationId } } })) {
      fail('SUPPLIER_EIGHT_D_RESPONDER_INVALID', 403);
    }
    await this.assertInternalResponderPermissions(tx, organizationId, id);
  }

  private async assertInternalResponderPermissions(tx: Prisma.TransactionClient, organizationId: string, userId: string) {
    if (!await this.feature(tx, organizationId, userId, 'supplier-quality:responses:read')
      || !await this.feature(tx, organizationId, userId, 'supplier-quality:responses:write')
      || !await this.feature(tx, organizationId, userId, 'supplier-quality:issues:read')) fail('SUPPLIER_EIGHT_D_RESPONDER_INVALID', 403);
  }

  private async authorize(tx: Prisma.TransactionClient, actor: SupplierEightDActor, organizationId: string, permission: string) {
    if (actor.scopeOrganizationId && actor.scopeOrganizationId !== organizationId) fail('ORGANIZATION_SCOPE_DENIED', 403);
    await assertWorkflowFeature(tx, actor, organizationId, permission);
    const session = await tx.session.findFirst({ where: { id: actor.sessionId, userId: actor.id, revokedAt: null, expiresAt: { gt: new Date() }, user: { mustChangePassword: false } }, include: { user: true } });
    if (!session || session.securityVersion !== session.user.securityVersion) fail('AUTH_SESSION_REQUIRED', 401);
    if ((await mfaPolicy(tx, actor.id)).required && !session.mfaVerifiedAt) fail('AUTH_MFA_REQUIRED', 401);
  }

  private async feature(tx: Prisma.TransactionClient, orgId: string, userId: string, permission: string) {
    const [row] = await tx.$queryRaw<{ allowed: boolean }[]>(Prisma.sql`SELECT ${featurePredicate(Prisma.sql`${userId}::uuid`, Prisma.sql`${orgId}::uuid`, Prisma.sql`${permission}`)} AS allowed`);
    return row?.allowed === true;
  }

  private async model(tx: Prisma.TransactionClient, actor: SupplierEightDActor, record: SupplierEightDRecord): Promise<SupplierEightDReportDto> {
    const c = record.control, round = await this.rounds.readProjection(tx, c.organizationId, record.problem.id);
    const submitted = c.submittedRevisionId ? await tx.supplierResponseRevision.findFirst({ where: { id: c.submittedRevisionId, problemId: record.supplier.id }, select: { createdAt: true } }) : null;
    const names = actor.accountType === 'INTERNAL' ? await this.responsibilityNames(tx, c) : {};
    const actions = ['read', 'deadline-extensions'];
    if (actor.accountType === 'SUPPLIER' || await this.can(async () => this.authorize(tx, actor, c.organizationId, 'supplier-quality:issues:report'))) actions.push('report');
    if ((actor.accountType === 'SUPPLIER' || actor.organizationId === c.organizationId) && !record.problem.archivedAt && record.problem.status !== 'ARCHIVED') {
      if (c.closedAt) { if (await this.can(async () => this.authorizeSave(tx, actor, record, false))) actions.push('supplement', 'team-options'); }
      else if (record.instance.status === 'RUNNING' && !isClosureReviewNode(record.node)) {
        const canReply = await this.can(async () => this.authorizeReply(tx, actor, record));
        if (canReply || await this.can(async () => this.authorizeSave(tx, actor, record))) {
          actions.push('save');
          if (canReply || await this.can(async () => this.authorizeSave(tx, actor, record, false))) actions.push('team-options');
        }
        if (canReply) actions.push('analysis-complete', 'submit');
        if (await this.can(async () => this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:deadlines'))) actions.push('deadlines');
        const handling = record.node.type === 'ACTION' && jsonObject(jsonObject(record.node.config).supplierEightD).schemaVersion === 1 && !c.submittedRevisionId;
        if (handling && c.incomingSourceId && canReply) actions.push('collaborators');
        if (handling && record.supplier.replyMode === 'SUPPLIER' && record.supplier.supplierOrganizationId && !record.supplier.releasedToSupplierAt
          && await this.can(async () => this.authorizeSqe(tx, actor, record, 'supplier-quality:issues:issue'))) actions.push('disclosure-preview', 'release');
        if (handling && canReply && (c.analysisDueAt && !c.analysisCompletedAt || c.submissionDueAt || c.closureDueAt)) actions.push('request-extension');
      }
    }
    // The portal sees the approved basis, never an internal post-close supplement.
    const document = actor.accountType === 'SUPPLIER' && c.approvedSnapshot ? normalizeProcessEightDDocument(jsonObject(c.approvedSnapshot).document) : this.document(record);
    const ids = documentFileIds(document);
    const issues = actions.includes('submit') ? submissionIssues(document, c, ids.length
      ? await this.files.reportEvidenceAvailableIds(tx, actor, { resourceType: 'supplier-quality', resourceId: record.supplier.id }, ids) : new Set()) : undefined;
    return { supplierProblemId: record.supplier.id, problemId: record.problem.id, organizationId: c.organizationId, instanceId: record.instance.id,
      workflowVersionId: record.instance.workflowVersionId, reportNumber: record.problem.reportNumber, title: record.supplier.title, severity: record.problem.severity,
      status: record.problem.status, rowVersion: c.rowVersion, contentVersion: record.supplier.version, instanceVersion: record.instance.version,
      sqeUserId: c.sqeUserId, sqeAssignmentId: c.sqeAssignmentId, responsibleSectionDepartmentId: c.responsibleSectionDepartmentId, document,
      ...names,
      ...(c.incomingSourceId && actor.accountType === 'INTERNAL' ? { collaboratorUserIds: c.collaboratorUserIds, professionalUserId: c.professionalUserId!,
        incomingSources: await readIncomingReportSources(tx, c.organizationId, record.supplier.id) } : {}),
      ...(!c.incomingSourceId && actor.accountType === 'INTERNAL' ? {
        analysisSources: await readSupplierAnalysisSources(tx, actor, c.organizationId, record.supplier.id),
      } : {}),
      submittedRevisionId: c.submittedRevisionId, approvedRevisionId: c.approvedRevisionId, analysisDueAt: iso(c.analysisDueAt), analysisCompletedAt: iso(c.analysisCompletedAt),
      submissionDueAt: iso(c.submissionDueAt), submittedAt: submitted?.createdAt.toISOString() ?? null, closureDueAt: iso(c.closureDueAt), closedAt: iso(c.closedAt), releasedToSupplierAt: iso(record.supplier.releasedToSupplierAt), allowedActions: actions,
      ...(issues ? { submissionIssues: issues } : {}),
      closure: round ? { id: round.id, problemId: round.problemId, instanceId: round.instanceId, workflowVersionId: round.workflowVersionId, contentVersion: round.contentVersion,
        roundNumber: round.roundNumber, status: round.status, version: round.version, createdAt: round.createdAt, updatedAt: round.updatedAt,
        duties: round.duties.map(({ id, duty, status, userId, decidedBy, comment, decidedAt, version }) => ({ id, duty, status, userId, decidedBy, comment, decidedAt, version })) } : null };
  }

  private async responsibilityNames(tx: Prisma.TransactionClient, control: SupplierEightDControl) {
    const { organizationId, sqeUserId, professionalUserId, collaboratorUserIds, responsibleSectionDepartmentId } = control;
    const ids = [...new Set([sqeUserId, ...(professionalUserId ? [professionalUserId] : []), ...collaboratorUserIds])];
    const users = await tx.user.findMany({ where: { organizationId, id: { in: ids }, accountType: 'INTERNAL' }, select: { id: true, fullName: true } });
    const section = await readDepartmentLabel(tx, organizationId, responsibleSectionDepartmentId);
    const names = new Map(users.map(user => [user.id, readableName(user.fullName)]));
    return { sqeName: names.get(sqeUserId) ?? null, responsibleSectionName: readableName(section?.name),
      ...(control.incomingSourceId ? { professionalReviewerName: professionalUserId ? names.get(professionalUserId) ?? null : null,
        collaboratorNames: collaboratorUserIds.map(id => names.get(id) ?? '名称未记录') } : {}) };
  }

  private async can(work: () => Promise<void>) { try { await work(); return true; } catch (e) { if (e instanceof HttpException && [401, 403, 404].includes(e.getStatus())) return false; throw e; } }
  private document(record: SupplierEightDRecord) { return normalizeProcessEightDDocument(record.supplier.responseDraft?.content ?? {}); }
  private editable(record: SupplierEightDRecord) {
    if (record.control.closedAt || record.problem.closedAt || record.problem.archivedAt || record.instance.status !== 'RUNNING' || record.node.type !== 'ACTION'
      || jsonObject(jsonObject(record.node.config).supplierEightD).schemaVersion !== 1) fail('WORKFLOW_ACTION_INVALID', 409);
  }
  private async lockUsers(tx: Prisma.TransactionClient, ids: string[]) {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id IN (${Prisma.join([...new Set(ids)].sort().map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR SHARE`);
  }
  private async receiptLock(tx: Prisma.TransactionClient, actor: SupplierEightDActor, organizationId: string, key: string) {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`supplier-eight-d:${organizationId}:${actor.id}:${key}`}, 0))::text`;
  }
  private async receipt(tx: Prisma.TransactionClient, actor: SupplierEightDActor, organizationId: string, id: string, action: string, key: string, digest: string) {
    const [receipt] = await tx.$queryRaw<Receipt[]>`SELECT supplier_problem_id AS "supplierProblemId", action, digest, response FROM supplier_eight_d_receipts
      WHERE organization_id = ${organizationId}::uuid AND actor_user_id = ${actor.id}::uuid AND actor_organization_id = ${actor.organizationId}::uuid AND key = ${key}`;
    if (receipt && (receipt.supplierProblemId !== id || receipt.action !== action || receipt.digest !== digest)) fail('IDEMPOTENCY_REPLAY', 409);
    return receipt?.response ?? null;
  }
  private async storeReceipt(tx: Prisma.TransactionClient, actor: SupplierEightDActor, record: SupplierEightDRecord, action: string, key: string, digest: string, response: SupplierEightDReportDto) {
    await tx.$executeRaw`INSERT INTO supplier_eight_d_receipts (organization_id, supplier_problem_id, actor_user_id, actor_organization_id, key, action, digest, response)
      VALUES (${record.control.organizationId}::uuid, ${record.supplier.id}::uuid, ${actor.id}::uuid, ${actor.organizationId}::uuid, ${key}, ${action}, ${digest}, ${JSON.stringify(response)}::jsonb)`;
  }
  private async changed(tx: Prisma.TransactionClient, actor: Pick<SupplierEightDActor, 'id'>, record: SupplierEightDRecord, action: string, traceId: string, key: string) {
    const event = await this.audit.record({ organizationId: record.control.organizationId, actorUserId: actor.id, action: `SUPPLIER_EIGHT_D_${action}`, resourceType: 'SupplierEightD', resourceId: record.supplier.id,
      outcome: 'SUCCESS', traceId, metadata: { resourceVersion: record.control.rowVersion, contentVersion: record.supplier.version } }, tx);
    await this.outbox.enqueue({ eventKey: `supplier-eight-d:${record.supplier.id}:${action}:${createHash('sha256').update(`${actor.id}:${key}`).digest('hex')}`, eventType: 'SUPPLIER_EIGHT_D_CHANGED', aggregateType: 'SupplierEightD', aggregateId: record.supplier.id,
      payload: { schemaVersion: 1, organizationId: record.control.organizationId, supplierProblemId: record.supplier.id, problemId: record.problem.id, rowVersion: record.control.rowVersion, contentVersion: record.supplier.version, action } }, tx);
    return event;
  }
  private local(actor: SupplierEightDActor) { if (actor.accountType !== 'INTERNAL' || actor.scopeOrganizationId && actor.scopeOrganizationId !== actor.organizationId) fail('ORGANIZATION_SCOPE_DENIED', 403); }
  private uuid(id: string) { if (typeof id !== 'string' || !isUUID(id)) fail('SUPPLIER_INPUT_INVALID', 400); }
  private key(key: string) { if (typeof key !== 'string' || !/^[a-zA-Z0-9._:-]{8,128}$/.test(key)) fail('IDEMPOTENCY_KEY_REQUIRED', 400); }
  private positive(version: number) { if (!Number.isSafeInteger(version) || version < 1 || version > 2147483647) fail('CONCURRENCY_CONFLICT', 400); }
  private date(date: Date) { if (!(date instanceof Date) || !Number.isFinite(date.getTime())) fail('SUPPLIER_EIGHT_D_DUE_AT_INVALID', 400); }
  private async transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
    try { return await this.prisma.$transaction(work, { isolationLevel: 'ReadCommitted', timeout: 30_000 }); }
    catch (error) { if (isSecurityConcurrencyConflict(error)) fail('CONCURRENCY_CONFLICT', 409); throw error; }
  }
}
