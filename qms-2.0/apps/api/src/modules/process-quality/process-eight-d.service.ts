import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { isUUID, validateSync } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { Prisma, type FileObject, type WorkflowNode } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ControlledValidationException } from '../../common/contracts/controlled-validation.exception.js';
import { assertProblemWorkflowPosition } from '../../common/problem-workflow/problem-workflow-access.js';
import { adminPermissions, assertAdminAccess } from '../../common/security/admin-mutation.service.js';
import { employeeNumberMask } from '../../common/security/employee-number.js';
import { InternalEightDAdministrativeQueryDto, InternalEightDAdministrativeReconfigureDto, type InternalEightDAdministrativePendingPageDto,
  type InternalEightDAdministrativePendingItemDto, type InternalEightDAdministrativeResultDto } from '../../common/eight-d/internal-eight-d-administrative.dto.js';
import { effectivePositionAssignmentWhere } from '../../common/security/effective-role-grants.js';
import { hasPlatformAdministrator } from '../../common/security/platform-administrator.js';
import { assertActiveAuthentication, assertRecentAuthentication, isSecurityConcurrencyConflict, mfaPolicy } from '../../common/security/session-security.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { FileResourceAccess } from '../file-management/file-resource-access.js';
import { OrganizationResponsibilityService } from '../organization/organization-responsibility.service.js';
import { readOrganizationMemberOptions, resolveOrganizationMemberSnapshots } from '../organization/organization-member-directory.read-model.js';
import { DomainSourceIssueService, type DomainSourceRecord, type DomainSourceReference } from '../problem-index/domain-source-issue.service.js';
import { DomainSourceLinkService } from '../problem-index/domain-source-link.service.js';
import { ProblemIndexService } from '../problem-index/problem-index.service.js';
import { ProblemDomainRegistry } from '../problem-index/problem-domain-registry.js';
import { OutboxService } from '../task-notification/outbox.service.js';
import { assertBusinessWorkflowAct, assertWorkflowFeature, canBusinessWorkflowAct, canProcessWorkflowNode, featurePredicate } from '../workflow/workflow-access-policy.js';
import { WorkflowClosureRoundService } from '../workflow/workflow-closure-round.service.js';
import { WorkflowClosureTemplateService } from '../workflow/workflow-closure-template.service.js';
import type { WorkflowClosureContext, WorkflowClosureOperation } from '../workflow/workflow-closure-round.types.js';
import type { WorkflowAdministrativeInvalidationInput } from '../workflow/workflow-administrative-invalidation.types.js';
import type { WorkflowDeadlineContext, WorkflowDeadlinePolicy, WorkflowDeadlineStage } from '../workflow/workflow-deadline-extension.types.js';
import { deadlineDueAt, deadlineStageOpen, parseDeadlinePolicy } from '../workflow/workflow-deadline-extension.policy.js';
import { WorkflowDeadlineExtensionService } from '../workflow/workflow-deadline-extension.service.js';
import { canonical, isClosureReviewNode, jsonObject, matchesCondition } from '../workflow/workflow-runtime-policy.js';
import { domainSourceLinkChanges } from '../problem-index/domain-source-link-history.read-model.js';
import { WorkflowRuntimeService } from '../workflow/workflow-runtime.service.js';
import { persistWorkflowMutation } from '../workflow/workflow-start.js';
import { deadlineChange, flowChanges, readFlowChanges, storeFlowChanges, type FlowProjection } from './eight-d-flow-changes.js';
import type { ProcessEightDFlowRecordDto } from './process-eight-d.dto.js';
import { ProcessDefectLedgerService } from './process-defect-ledger.service.js';
import { ProcessEightDWorkflowConfigurationService } from './process-eight-d-workflow-configuration.service.js';
import { assertInternalEightDDomain, INTERNAL_EIGHT_D_DOMAIN, INTERNAL_EIGHT_D_DOMAINS, internalEightDSql, type InternalEightDDomainDescriptor } from '../../common/eight-d/internal-eight-d-domain.js';
import type { InternalEightDSourcePort } from './process-eight-d.types.js';
import { analysisCompletionIssues, analysisPlan, completedD7EvidenceIssues, completedD7EvidenceRows, documentFileIds, emptyProcessEightDDocument, normalizeProcessEightDDocument, ProcessEightDDocumentError, submissionIssues } from './process-eight-d-document.js';
import type { InternalEightDTeamOptionsQueryDto } from './process-eight-d-document-team.dto.js';
import { PROCESS_EIGHT_D_MAX_FILES } from './process-eight-d-document.dto.js';
import { assertEightDSources, assertProcessIssueRecurrence, assertSourceConfirmation, eightDError as workflowError, eightDRequestDigest, resolveProcessIssueBoard, resolveProcessIssueTitle } from './process-eight-d-policy.js';
import { customerEightDSourceTitleSql, processEightDDisplayTitle } from './process-eight-d-followup.read-model.js';
import type { IssueProcessEightDInput, ProcessEightDActor, ProcessEightDPurpose, ProcessEightDRecord, ProcessEightDReport, ProcessEightDRevision, ProcessEightDSourceConfirmation, ProcessEightDStage, ProcessEightDVersionInput, SaveProcessEightDInput } from './process-eight-d.types.js';
import { ProcessEightDAssignmentOptionsQueryDto, type ProcessEightDAssignmentOptionsDto, type ProcessEightDAnalysisCompleteDto, type ProcessEightDDeadlinesDto, type ProcessEightDRelatedProblemDto, type ProcessEightDRiskDto, type ProcessEightDSourceConfirmationDto, type ProcessEightDSourcePreviewDto, type ProcessEightDSourcePreviewInputDto, type ProcessEightDSourcesDto, type ReassignProcessEightDDto } from './process-eight-d.dto.js';

const reportColumns = Prisma.sql`problem_id AS "problemId", organization_id AS "organizationId",
  responsible_section_department_id AS "responsibleSectionDepartmentId", professional_user_id AS "professionalUserId", document,
  version, content_version AS "contentVersion", analysis_completed_at AS "analysisCompletedAt", analysis_due_at AS "analysisDueAt",
  submission_due_at AS "submissionDueAt", closure_due_at AS "closureDueAt", submitted_at AS "submittedAt", closed_revision_id AS "closedRevisionId",
  created_by AS "createdBy", updated_by AS "updatedBy", created_at AS "createdAt", updated_at AS "updatedAt"`;
type Binding = { organizationId: string; workflowDefinitionId: string; workflowVersionId: string; enabled: boolean; version: number };
type ReassignmentAccess = { kind: 'OWNER' | 'MANAGEMENT' | 'CROSS_DEPARTMENT'; sectionDepartmentId: string };
const bindingColumns = Prisma.sql`organization_id AS "organizationId", workflow_definition_id AS "workflowDefinitionId", workflow_version_id AS "workflowVersionId", enabled, version`;
const iso = (date: Date | null) => date?.toISOString() ?? null;
function customerEightDNumberClassification({ stage, complaintType }: Prisma.InputJsonObject) {
  const prefix = stage === 'MASS_PRODUCTION' || stage === 'DISCONTINUED' ? 'CQ' : stage === 'NEW_PRODUCT' ? 'DQ' : null;
  const suffix = complaintType === 'ZERO_KM' ? '0' : complaintType === 'AFTER_SALES' ? '1' : null;
  return prefix && suffix ? `${prefix}${suffix}` as const : null;
}
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const flowTransitions: Readonly<Record<string, string>> = { SUBMIT: '提交关闭审核', RETURN: '退回处理' };
const additionalFlowEvents = {
  SAVE: '保存 8D 报告',
  ANALYSIS_COMPLETE: '确认分析完成', COLLABORATORS: '维护协作者', REASSIGN: '调整责任安排', DEADLINES: '设置办理期限',
  ADMINISTRATIVELY_RECONFIGURED: '重新配置责任安排', ADMINISTRATIVELY_INVALIDATED: '责任配置失效',
} as const;
const riskLabels: Readonly<Record<string, string>> = { LOW: '低风险', MEDIUM: '中风险', HIGH: '高风险', CRITICAL: '重大风险' };
const deadlineLabels: Record<WorkflowDeadlineStage, string> = { ANALYSIS: '分析', SUBMISSION: '完整提交', CLOSURE: '关闭' };
const deadlineFlowActions: Record<string, string> = { REQUESTED: '申请延期', LEADER_SKIPPED_SAME_PERSON: '同人跳过管理审核',
  'LEADER_PENDING:QUALITY_PENDING': '管理审核通过', 'QUALITY_PENDING:APPROVED': '专业审核通过，延期生效',
  'LEADER_PENDING:RETURNED': '管理审核退回', 'QUALITY_PENDING:RETURNED': '专业审核退回',
  'LEADER_PENDING:CANCELLED': '取消延期申请', 'QUALITY_PENDING:CANCELLED': '取消延期申请' };
const flowDeadlineDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

@Injectable()
export class ProcessEightDService {
  constructor(private readonly prisma: PrismaService, @Inject(ProcessDefectLedgerService) private readonly ledger: InternalEightDSourcePort,
    private readonly domainIssues: DomainSourceIssueService, private readonly links: DomainSourceLinkService,
    private readonly runtime: WorkflowRuntimeService, private readonly problems: ProblemIndexService,
    private readonly rounds: WorkflowClosureRoundService, private readonly responsibilities: OrganizationResponsibilityService,
    private readonly resources: FileResourceAccess, private readonly audit: AuditLogService, private readonly outbox: OutboxService,
    private readonly readRegistry: ProblemDomainRegistry, private readonly extensions: WorkflowDeadlineExtensionService,
    @Optional() @Inject(INTERNAL_EIGHT_D_DOMAIN) private readonly internalDomain: InternalEightDDomainDescriptor = INTERNAL_EIGHT_D_DOMAINS.PROCESS,
    @Optional() private readonly workflowConfiguration?: ProcessEightDWorkflowConfigurationService,
    @Optional() private readonly templates?: WorkflowClosureTemplateService) {
    assertInternalEightDDomain(internalDomain);
  }

  get domain(): InternalEightDDomainDescriptor { return this.internalDomain ?? INTERNAL_EIGHT_D_DOMAINS.PROCESS; }
  private get tables() { return internalEightDSql(this.domain); }
  private auditEvent(action: string) {
    const prefix = this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS ? 'PROCESS' : this.domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER ? 'CUSTOMER' : 'NEW_PRODUCT';
    return `${prefix}_EIGHT_D_${action}`;
  }
  private auditType(kind: 'Report' | 'Revision' | 'Binding') {
    if (kind === 'Revision') return this.domain.revisionType;
    const prefix = this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS ? 'Process' : this.domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER ? 'Customer' : 'NewProduct';
    return `${prefix}EightD${kind}`;
  }

  private resolveSource(tx: Prisma.TransactionClient, reference: DomainSourceReference, actor: ProcessEightDActor) {
    this.assertSourceReference(reference, reference.sourceId);
    return this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS
      ? this.ledger.lockAndResolve(tx, reference)
      : this.ledger.lockAndResolve(tx, reference, actor);
  }

  private assertSourceReference(reference: DomainSourceReference, sourceId: string) {
    if (!reference || reference.sourceDomain !== this.domain.sourceDomain || reference.sourceType !== this.domain.sourceType
      || reference.sourceId !== sourceId) workflowError('PROCESS_EIGHT_D_SOURCES_INVALID', 400);
  }

  async readResourceOrganizationId(tx: Prisma.TransactionClient, problemId: string): Promise<string> {
    this.uuid(problemId);
    const [report] = await tx.$queryRaw<{ organizationId: string }[]>`SELECT organization_id AS "organizationId" FROM ${this.tables.reports} WHERE problem_id = ${problemId}::uuid`;
    if (!report) workflowError('PROBLEM_NOT_FOUND', 404);
    return report.organizationId;
  }

  async lockRecord(tx: Prisma.TransactionClient, actor: ProcessEightDActor, problemId: string, purpose: ProcessEightDPurpose): Promise<ProcessEightDRecord> {
    const readOnly = purpose === 'READ';
    this.scope(actor, readOnly); this.uuid(problemId);
    const organizationId = readOnly ? actor.scopeOrganizationId ?? actor.organizationId : actor.organizationId;
    this.uuid(organizationId);
    return this.lockFacts(tx, organizationId, problemId, readOnly);
  }

  private async lockFacts(tx: Prisma.TransactionClient, organizationId: string, problemId: string, readOnly = false): Promise<ProcessEightDRecord> {
    await tx.$queryRaw`SELECT id FROM problem_indexes WHERE organization_id = ${organizationId}::uuid AND id = ${problemId}::uuid ${readOnly ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR UPDATE`}`;
    const problem = await tx.problemIndex.findFirst({ where: { id: problemId, organizationId, domainCode: this.domain.domainCode, sourceType: this.domain.sourceType, ...(readOnly ? {} : { archivedAt: null }) } });
    if (!problem?.workflowInstanceId) workflowError('PROBLEM_NOT_FOUND', 404);
    await tx.$queryRaw`SELECT id FROM workflow_instances WHERE organization_id = ${organizationId}::uuid AND id = ${problem.workflowInstanceId}::uuid ${readOnly ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR UPDATE`}`;
    const instance = await tx.workflowInstance.findFirst({ where: { id: problem.workflowInstanceId, organizationId, problemIndexId: problem.id }, include: { currentNode: true, workflowVersion: true } });
    const customer = this.domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER;
    const issueTitle = this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS || customer ? Prisma.sql`, issue_title AS "issueTitle"` : Prisma.empty;
    const sourceTitle = customer && readOnly ? Prisma.sql`, CASE WHEN NULLIF(BTRIM(issue_title), '') IS NULL THEN
      ${customerEightDSourceTitleSql(Prisma.sql`${organizationId}::uuid`, Prisma.sql`${problemId}::uuid`)} END AS "sourceTitle"` : Prisma.empty;
    const [report] = await tx.$queryRaw<ProcessEightDReport[]>(Prisma.sql`SELECT ${reportColumns}${issueTitle}${sourceTitle} FROM ${this.tables.reports}
      WHERE organization_id = ${organizationId}::uuid AND problem_id = ${problemId}::uuid ${readOnly ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR UPDATE`}`);
    if (!report) workflowError('PROCESS_EIGHT_D_NOT_FOUND', 404);
    if (!instance?.currentNode || instance.workflowVersion.status !== 'PUBLISHED' || instance.workflowVersion.organizationId !== organizationId
      || instance.currentNode.organizationId !== organizationId || instance.currentNode.workflowVersionId !== instance.workflowVersionId) workflowError('WORKFLOW_VERSION_MISMATCH', 409);
    const collaborators = await tx.$queryRaw<{ userId: string }[]>`SELECT user_id AS "userId" FROM ${this.tables.collaborators}
      WHERE organization_id = ${organizationId}::uuid AND problem_id = ${problemId}::uuid ORDER BY user_id`;
    return { problem, instance, node: instance.currentNode, report, collaboratorUserIds: collaborators.map(c => c.userId) };
  }

  // Read-only security checks deliberately take no user/structure locks after the domain lock/resolver.
  async authorizeRead(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord): Promise<void> {
    await this.authorizeOrganizationRead(tx, actor, record.problem.organizationId);
  }

  async authorizeOrganizationRead(tx: Prisma.TransactionClient, actor: ProcessEightDActor, organizationId: string): Promise<void> {
    await this.authorize(tx, actor, `${this.domain.permissionPrefix}:read`, organizationId, 'READ');
  }

  async authorizeAssignedTaskList(tx: Prisma.TransactionClient, actor: ProcessEightDActor): Promise<void> {
    await this.authorize(tx, actor, `${this.domain.permissionPrefix}:read`);
  }

  async authorizeEdit(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord): Promise<void> {
    await this.authorizeRead(tx, actor, record);
    await this.authorize(tx, actor, `${this.domain.permissionPrefix}:work`, record.problem.organizationId);
    this.editable(record);
    await this.authorizeWorker(tx, actor, record);
  }

  async authorizeDocumentEdit(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord): Promise<void> {
    await this.authorizeRead(tx, actor, record);
    this.scope(actor);
    if (actor.organizationId !== record.problem.organizationId) workflowError('ORGANIZATION_SCOPE_DENIED', 403);
    this.editable(record);
    if (actor.id === record.report.createdBy) return;
    if (this.domain !== INTERNAL_EIGHT_D_DOMAINS.NEW_PRODUCT && await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:maintain`)) return;
    await this.authorize(tx, actor, `${this.domain.permissionPrefix}:work`, record.problem.organizationId);
    await this.authorizeWorker(tx, actor, record);
  }

  private async authorizeWorker(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord): Promise<void> {
    if (actor.id === record.problem.ownerId) await this.assertOwnerAssignment(tx, record.problem.organizationId, actor.id, record.report.responsibleSectionDepartmentId);
    else if (!record.collaboratorUserIds.includes(actor.id) || !await this.eligibleWorker(tx, record.problem.organizationId, actor.id)) workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
  }

  private managedVersion(tx: Prisma.TransactionClient, record: ProcessEightDRecord) {
    return this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS && this.workflowConfiguration?.isManagedVersion(tx, record.problem.organizationId, record.instance.workflowVersionId);
  }

  async authorizeDeadlineRequest(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord): Promise<void> {
    await this.authorizeRead(tx, actor, record);
    await this.authorize(tx, actor, `${this.domain.permissionPrefix}:work`);
    this.owner(actor, record); this.notClosed(record);
    await this.assertOwnerAssignment(tx, actor.organizationId, actor.id, record.report.responsibleSectionDepartmentId);
    if (record.node.id !== (await this.ownerNode(tx, record)).id && !isClosureReviewNode(record.node)) workflowError('WORKFLOW_ACTION_INVALID', 409);
  }

  async deadlineContext(tx: Prisma.TransactionClient, record: ProcessEightDRecord): Promise<WorkflowDeadlineContext> {
    const ownerNode = await this.ownerNode(tx, record);
    return { organizationId: record.problem.organizationId, problemId: record.problem.id, instanceId: record.instance.id,
      workflowVersionId: record.instance.workflowVersionId, ownerNodeId: ownerNode.id, instanceVersion: record.instance.version,
      rowVersion: record.report.version, contentVersion: record.report.contentVersion, ownerUserId: record.problem.ownerId!,
      professionalUserId: record.report.professionalUserId, responsibleSectionDepartmentId: record.report.responsibleSectionDepartmentId,
      analysisDueAt: iso(record.report.analysisDueAt), submissionDueAt: iso(record.report.submissionDueAt), closureDueAt: iso(record.report.closureDueAt),
      analysisCompletedAt: iso(record.report.analysisCompletedAt), submittedAt: iso(record.report.submittedAt), closedAt: iso(record.problem.closedAt),
      policy: this.deadlinePolicy(ownerNode.config),
      ...(await this.managedVersion(tx, record) ? { processProfessionalAdminFallback: true } : {}) };
  }

  async deadlineRequestStages(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord): Promise<WorkflowDeadlineStage[]> {
    if (actor.id !== record.problem.ownerId || actor.id === record.report.professionalUserId || record.problem.closedAt
      || record.report.closedRevisionId || record.instance.status !== 'RUNNING') return [];
    try {
      await this.authorizeDeadlineRequest(tx, actor, record);
      const c = await this.deadlineContext(tx, record);
      if (!await canProcessWorkflowNode(tx, actor.id, c.organizationId, { assigneeUserId: actor.id }, `${this.domain.permissionPrefix}:work`) || !await this.extensions.policyCurrent(tx, c)) return [];
      const requests = await this.extensions.readProjection(tx, c.organizationId, c.problemId);
      const stages: WorkflowDeadlineStage[] = record.instance.currentNodeId === c.ownerNodeId ? ['ANALYSIS', 'SUBMISSION', 'CLOSURE'] : ['CLOSURE'];
      return stages.filter(stage => deadlineDueAt(c, stage) !== null && deadlineStageOpen(c, stage)
        && !requests.some(request => request.stage === stage && ['LEADER_PENDING', 'QUALITY_PENDING'].includes(request.status)));
    } catch (error) {
      if (error instanceof HttpException && ([403, 404].includes(error.getStatus()) || error.getStatus() === 409
        && (error.getResponse() as { code?: string }).code === 'WORKFLOW_ACTION_INVALID')) return [];
      throw error;
    }
  }

  async applyDeadlineExtension(tx: Prisma.TransactionClient, record: ProcessEightDRecord, stage: ProcessEightDStage, dueAt: Date): Promise<void> {
    this.date(dueAt);
    if (record.problem.closedAt || record.report.closedRevisionId || record.instance.status !== 'RUNNING') workflowError('WORKFLOW_ACTION_INVALID', 409);
    const column = stage === 'ANALYSIS' ? Prisma.sql`analysis_due_at` : stage === 'SUBMISSION' ? Prisma.sql`submission_due_at` : stage === 'CLOSURE' ? Prisma.sql`closure_due_at` : workflowError('WORKFLOW_ACTION_INVALID', 400);
    const old = stage === 'ANALYSIS' ? record.report.analysisDueAt : stage === 'SUBMISSION' ? record.report.submissionDueAt : record.report.closureDueAt;
    if (!old || dueAt <= old || stage === 'ANALYSIS' && record.report.analysisCompletedAt || stage === 'SUBMISSION' && record.report.submittedAt) workflowError('WORKFLOW_ACTION_INVALID', 409);
    const changed = await tx.$executeRaw(Prisma.sql`UPDATE ${this.tables.reports} SET ${column} = ${dueAt}, version = version + 1, updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = ${record.problem.organizationId}::uuid AND problem_id = ${record.problem.id}::uuid AND version = ${record.report.version}`);
    if (changed !== 1) workflowError('CONCURRENCY_CONFLICT', 409);
    if (stage === 'CLOSURE') await this.problems.updateDomainSummary(tx as never, { organizationId: record.problem.organizationId, id: record.problem.id,
      expectedVersion: record.problem.version, dueAt });
    await this.audit.record({ organizationId: record.problem.organizationId, action: this.auditEvent('DEADLINE_EXTENDED'), resourceType: this.auditType('Report'),
      resourceId: record.problem.id, outcome: 'SUCCESS', traceId: randomUUID(), metadata: { status: stage, resourceVersion: record.report.version + 1,
        previousDueAt: old.toISOString(), dueAt: dueAt.toISOString() } }, tx);
    await this.outbox.enqueue({ eventKey: `${this.domain.resourceType}:${record.problem.id}:deadline:${record.report.version + 1}`, aggregateType: this.auditType('Report'),
      aggregateId: record.problem.id, eventType: this.auditEvent('DEADLINE_EXTENDED'), payload: { organizationId: record.problem.organizationId, problemId: record.problem.id, stage, dueAt: dueAt.toISOString() } }, tx);
  }

  async notificationContext(tx: Prisma.TransactionClient, organizationId: string, problemId: string): Promise<WorkflowDeadlineContext | null> {
    this.uuid(organizationId); this.uuid(problemId);
    try {
      const record = await this.lockFacts(tx, organizationId, problemId);
      if (record.problem.closedAt || record.report.closedRevisionId || record.instance.status !== 'RUNNING') return null;
      return this.deadlineContext(tx, record);
    } catch (error) {
      if (error instanceof HttpException && [403, 404, 409].includes(error.getStatus())) return null;
      throw error;
    }
  }

  async reconcileProcessManagementReview(tx: Prisma.TransactionClient, organizationId: string, problemId: string) {
    if (this.domain !== INTERNAL_EIGHT_D_DOMAINS.PROCESS) return false;
    const record = await this.lockFacts(tx, organizationId, problemId);
    if (!isClosureReviewNode(record.node) || record.instance.status !== 'RUNNING' || record.problem.closedAt || record.report.closedRevisionId) return false;
    return this.rounds.reconcileProcessManagement(tx, await this.contextFromRecord(tx, record));
  }

  async canNotifyRecipient(tx: Prisma.TransactionClient, context: WorkflowDeadlineContext, userId: string): Promise<boolean> {
    const current = await this.notificationContext(tx, context.organizationId, context.problemId);
    if (!current || canonical(current) !== canonical(context)) return false;
    const user = await tx.user.findFirst({ where: { id: userId, organizationId: context.organizationId, accountType: 'INTERNAL', status: 'ACTIVE', organization: { status: 'ACTIVE', type: 'INTERNAL' } } });
    if (!user || !await this.feature(tx, context.organizationId, userId, `${this.domain.permissionPrefix}:read`)) return false;
    if (userId === current.ownerUserId) {
      try { await this.assertOwnerAssignment(tx, current.organizationId, userId, current.responsibleSectionDepartmentId); }
      catch (error) { if (error instanceof HttpException) return false; throw error; }
      return this.feature(tx, current.organizationId, userId, `${this.domain.permissionPrefix}:work`);
    }
    // D/N2 selects and revalidates actual duties; this hook adds domain access without a second, late resolver lock.
    const appointment = await tx.userPosition.findFirst({ where: { organizationId: current.organizationId, userId, ...effectivePositionAssignmentWhere() } });
    return (!!appointment || await this.extensions.canUseProcessProfessionalAdminFallback(tx, current, userId))
      && canBusinessWorkflowAct(tx, userId, current.organizationId, this.domain.domainCode, userId === current.professionalUserId ? 'professional' : undefined);
  }

  async applyApprovedDeadlineExtension(tx: Prisma.TransactionClient, context: WorkflowDeadlineContext, stage: ProcessEightDStage, dueAt: Date): Promise<void> {
    const record = await this.lockFacts(tx, context.organizationId, context.problemId);
    if (canonical(await this.deadlineContext(tx, record)) !== canonical(context)) workflowError('CONCURRENCY_CONFLICT', 409);
    return this.applyDeadlineExtension(tx, record, stage, dueAt);
  }

  async hasReport(tx: Prisma.TransactionClient, organizationId: string, problemId: string): Promise<boolean> {
    const [row] = await tx.$queryRaw<{ present: boolean }[]>`SELECT EXISTS(SELECT 1 FROM ${this.tables.reports}
      WHERE organization_id = ${organizationId}::uuid AND problem_id = ${problemId}::uuid) AS present`;
    return row?.present === true;
  }

  async taskCandidates(tx: Prisma.TransactionClient, organizationId: string, ownerUserId: string, additionalProblemIds: string[] = [], problemId?: string): Promise<{ problemId: string }[]> {
    this.uuid(organizationId); this.uuid(ownerUserId); additionalProblemIds.forEach(id => this.uuid(id)); if (problemId) this.uuid(problemId);
    return tx.$queryRaw<{ problemId: string }[]>(Prisma.sql`SELECT r.problem_id AS "problemId"
      FROM ${this.tables.reports} r JOIN problem_indexes p ON p.organization_id = r.organization_id AND p.id = r.problem_id
      WHERE r.organization_id = ${organizationId}::uuid AND p.closed_at IS NULL AND p.archived_at IS NULL AND p.status NOT IN ('CLOSED', 'ARCHIVED')
        AND (p.owner_id = ${ownerUserId}::uuid ${additionalProblemIds.length ? Prisma.sql`OR r.problem_id IN (${Prisma.join(additionalProblemIds.map(id => Prisma.sql`${id}::uuid`))})` : Prisma.empty})
        ${problemId ? Prisma.sql`AND r.problem_id = ${problemId}::uuid` : Prisma.empty} ORDER BY r.problem_id`);
  }

  async reminderCandidates(cursor: string | null, limit: number): Promise<{ organizationId: string; problemId: string }[]> {
    if (cursor) this.uuid(cursor);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) workflowError('PROCESS_EIGHT_D_LIMIT_INVALID', 400);
    return this.prisma.$queryRaw<{ organizationId: string; problemId: string }[]>(Prisma.sql`SELECT r.organization_id AS "organizationId", r.problem_id AS "problemId"
      FROM ${this.tables.reports} r JOIN problem_indexes p ON p.organization_id = r.organization_id AND p.id = r.problem_id
      WHERE p.closed_at IS NULL AND p.archived_at IS NULL AND p.status NOT IN ('CLOSED', 'ARCHIVED')
        ${cursor ? Prisma.sql`AND r.problem_id > ${cursor}::uuid` : Prisma.empty} ORDER BY r.problem_id LIMIT ${limit}`);
  }

  visibilityPredicate(actor: ProcessEightDActor, organizationId: string, legacy: Prisma.Sql): Prisma.Sql {
    const exists = Prisma.sql`EXISTS (SELECT 1 FROM ${this.tables.reports} eight_d WHERE eight_d.organization_id = p.organization_id AND eight_d.problem_id = p.id)`;
    const read = featurePredicate(Prisma.sql`${actor.id}::uuid`, Prisma.sql`${organizationId}::uuid`, this.tables.readPermission);
    return Prisma.sql`((${exists} AND ${read} AND p.organization_id = ${organizationId}::uuid) OR (NOT ${exists} AND ${legacy}))`;
  }

  async read(actor: ProcessEightDActor, problemId: string) {
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, problemId, 'READ');
      await this.authorizeRead(tx, actor, record);
      return this.reportModel(tx, actor, record);
    });
  }

  async closureCheck(actor: ProcessEightDActor, problemId: string, draft: unknown) {
    this.scope(actor);
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, problemId, 'READ');
      await this.authorizeDocumentEdit(tx, actor, record);
      const document = this.normalizeDraft(draft);
      const available = (await this.evidenceRows(tx, record, documentFileIds(document), true)).filter(this.verifiedEvidence);
      const { report } = record;
      const analysisCompletedAt = canonical(analysisPlan(document)) === canonical(analysisPlan(report.document)) ? report.analysisCompletedAt : null;
      return submissionIssues(document, { analysisCompletedAt, submissionDueAt: report.submissionDueAt }, new Set(available.map(file => file.id)));
    });
  }

  async teamOptions(actor: ProcessEightDActor, problemId: string, query: InternalEightDTeamOptionsQueryDto) {
    this.scope(actor);
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, problemId, 'READ');
      await this.authorizeDocumentEdit(tx, actor, record);
      return readOrganizationMemberOptions(tx, record.problem.organizationId, 'INTERNAL', query, actor.id);
    });
  }

  async flowRecords(actor: ProcessEightDActor, problemId: string): Promise<ProcessEightDFlowRecordDto[]> {
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, problemId, 'READ');
      await this.authorizeRead(tx, actor, record);
      const organizationId = record.problem.organizationId;
      const transitions = await this.runtime.readTransitionProjection(tx, organizationId, problemId);
      const isProcess = this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS;
      const canReadDetails = isProcess || (actor.organizationId === organizationId
        && await this.feature(tx, organizationId, actor.id, 'workflow:act'));
      if (!isProcess && canReadDetails) await this.rounds.assertActor(tx, actor);
      const rounds = canReadDetails ? await this.rounds.readHistoryProjection(tx, organizationId, problemId) : [];
      const extensions = canReadDetails ? await this.extensions.readProjection(tx, organizationId, problemId) : [];
      const domainName = this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS ? '制程' : this.domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER ? '客诉' : '新品';
      const riskAction = this.auditEvent('RISK'), sourceAction = this.auditEvent('SOURCES');
      const additionalActions = new Map(Object.entries(additionalFlowEvents).map(([action, label]) => [this.auditEvent(action), label]));
      const changes = await this.audit.readSuccessfulResourceEvents(tx, {
        organizationId, resourceId: problemId, resourceType: this.auditType('Report'), action: [riskAction, sourceAction, ...additionalActions.keys()],
      });
      const detailsByEvent = canReadDetails ? await readFlowChanges(tx,
        { organizationId, resourceId: problemId, resourceType: this.auditType('Report') }, documentFileIds(record.report.document), async ids => {
          const resourceType = this.domain.resourceType;
          const grant = await this.resources.authorizeAndLock(tx, actor, { resourceType, resourceId: problemId }, 'read');
          const readable = grant.readableFileIds ? new Set(grant.readableFileIds) : null;
          const files = await tx.fileObject.findMany({ where: { organizationId: grant.organizationId, resourceType, resourceId: problemId,
            id: { in: readable ? ids.filter(id => readable.has(id)) : ids } } });
          return new Map(files.map(file => [file.id, { originalName: file.originalName, resourceType,
            downloadable: !file.deletedAt && file.status === 'AVAILABLE' && file.scanStatus === 'CLEAN' && !!file.uploadCompletedAt
              && !!file.objectVersionId && this.verifiedEvidence(file) }]));
        }) : new Map<string, FlowProjection>();
      const historyIds = [...new Set(changes.flatMap(change => {
        const { sourceHistoryIds } = jsonObject(change.metadata);
        return change.action === sourceAction && Array.isArray(sourceHistoryIds)
          ? sourceHistoryIds.filter(id => typeof id === 'string' && isUUID(id)) : [];
      }))];
      const sourceLabels = new Map<string, string>();
      if (historyIds.length && actor.organizationId === organizationId
        && await this.feature(tx, organizationId, actor.id, this.domain.sourceReadPermission)) {
        const history = await domainSourceLinkChanges(tx, { organizationId, problemIndexId: problemId,
          sourceDomain: this.domain.sourceDomain, sourceType: this.domain.sourceType }, historyIds);
        for (const link of history) {
          const { description, traceCode } = jsonObject(link.sourceSnapshot);
          const label = [traceCode, description].filter(value => typeof value === 'string')
            .map(value => value.replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi, ' ').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim())
            .find(value => value.length > 0);
          if (label) sourceLabels.set(`${link.id}:${link.action}:${link.sourceId}`, Array.from(label).slice(0, 80).join(''));
        }
      }
      const events: (FlowProjection & { occurredAt: string; userId: string | null; content: string; order: number })[] = [];
      for (const change of changes) {
        const { previousSeverity, severity, addedSourceIds, removedSourceIds, sourceHistoryIds, status } = jsonObject(change.metadata);
        const details: string[] = [];
        const businessLabel = additionalActions.get(change.action);
        if (businessLabel) details.push(businessLabel);
        if (change.action === riskAction && typeof previousSeverity === 'string' && typeof severity === 'string'
          && previousSeverity !== severity && Object.hasOwn(riskLabels, previousSeverity) && Object.hasOwn(riskLabels, severity)) {
          details.push(`调整风险：${riskLabels[previousSeverity]} → ${riskLabels[severity]}`);
        }
        if (change.action === sourceAction) {
          const sourceGroups = [
            { ids: addedSourceIds, action: 'LINKED', title: status === 'CLOSED' ? '关闭后补充关联来源' : '新增关联来源' },
            { ids: removedSourceIds, action: 'UNLINKED', title: '移除关联来源' },
          ];
          for (const { ids, action, title } of sourceGroups) {
            if (!Array.isArray(ids) || !ids.length) continue;
            const labels = ids.map(id => Array.isArray(sourceHistoryIds)
              ? sourceHistoryIds.map(historyId => sourceLabels.get(`${historyId}:${action}:${id}`)).find(Boolean) : undefined);
            details.push(`${title}（${ids.length} 条）${labels.every(Boolean) ? `：${labels.join('、')}` : ''}`);
          }
        }
        if (details.length) events.push({ occurredAt: change.createdAt.toISOString(), userId: change.actorUserId, order: 3,
          content: details.join('；'), ...detailsByEvent.get(change.id) });
      }
      const returnsWithRound = new Set(rounds.flatMap(round => {
        const hasDecision = round.duties.some(duty => duty.status !== 'APPROVED' && duty.decidedAt && duty.decidedBy);
        const endedBy = jsonObject(round.context).endedBy;
        return round.status === 'CANCELLED' || (round.status === 'RETURNED' && (hasDecision || typeof endedBy === 'string' && isUUID(endedBy)))
          ? [`${round.instanceId}:${round.context.instanceVersion + 1}`] : [];
      }));
      for (const transition of transitions) {
        if (transition.action === 'RETURN' && returnsWithRound.has(`${transition.instanceId}:${transition.instanceVersion}`)) continue;
        const content = transition.action === 'START' ? `发起${domainName} 8D` : transition.action === 'CLOSE' ? `关闭${domainName} 8D`
          : transition.action === 'UPGRADE' ? `升级为${domainName} 8D` : Object.hasOwn(flowTransitions, transition.action) ? flowTransitions[transition.action] : undefined;
        if (content) events.push({ occurredAt: transition.occurredAt.toISOString(), userId: transition.actorUserId,
          order: ['START', 'SUBMIT', 'UPGRADE'].includes(transition.action) ? 0 : 3, content });
      }
      for (const round of rounds.reverse()) {
        const context = jsonObject(round.context);
        const hasReturnDecision = round.duties.some(duty => duty.status !== 'APPROVED' && duty.decidedAt && duty.decidedBy);
        if (!isProcess && round.duties.some(duty => duty.status === 'SKIPPED_SAME_PERSON')) {
          events.push({ occurredAt: round.createdAt, userId: null, order: 2,
            content: '责任人与管理审核人为同一人，跳过该审核职责' });
        }
        for (const duty of round.duties) {
          if (!duty.decidedAt || !duty.decidedBy) continue;
          const label = duty.duty === 'PROFESSIONAL' ? '专业审核' : '管理审核';
          events.push({ occurredAt: duty.decidedAt, userId: duty.decidedBy, order: 2,
            content: `${label}${duty.status === 'APPROVED' ? '通过' : '退回'}${duty.comment ? `：${duty.comment}` : ''}` });
        }
        if (round.status === 'RETURNED' && !hasReturnDecision && typeof context.endedBy === 'string' && isUUID(context.endedBy)) {
          const reason = typeof context.endReason === 'string' ? context.endReason.trim() : '';
          events.push({ occurredAt: round.updatedAt, userId: context.endedBy, order: 2,
            content: reason ? `退回审核：${reason}` : '退回审核' });
        }
        if (round.status === 'CANCELLED') {
          events.push({ occurredAt: round.updatedAt, userId: typeof context.endedBy === 'string' ? context.endedBy : null, order: 2,
            content: context.endReason === 'SOURCE_CHANGED' ? '审核人或职责配置已变更，取消本轮关闭审核' : '取消本轮关闭审核' });
        }
        if (round.status === 'APPROVED' && round.context.closedAfterManagementSkip === true) {
          events.push({ occurredAt: round.updatedAt, userId: null, order: 3, content: `跳过管理审核后自动关闭${domainName} 8D` });
        }
      }
      for (const extension of extensions) {
        for (const entry of extension.history) {
          const action = deadlineFlowActions[entry.action];
          if (!action) continue;
          const date = new Date(extension.requestedDueAt);
          const detail = entry.action === 'REQUESTED' ? `${Number.isFinite(date.getTime()) ? '至 ' + flowDeadlineDate.format(date) : ''}${entry.comment ? '：' + entry.comment : ''}`
            : entry.action.endsWith('CANCELLED') || entry.action === 'LEADER_SKIPPED_SAME_PERSON' || !entry.comment ? '' : `：${entry.comment}`;
          events.push({ occurredAt: entry.at, userId: entry.userId, order: 2, content: `${deadlineLabels[extension.stage]}期限：${action}${detail}`,
            ...(entry.action === 'QUALITY_PENDING:APPROVED' ? { details: [deadlineChange(deadlineLabels[extension.stage] + '期限', new Date(extension.originalDueAt), date)] } : {}) });
        }
      }
      const ids = [...new Set(events.flatMap(event => event.userId ? [event.userId] : []))];
      const people = await tx.user.findMany({ where: { organizationId, id: { in: ids } }, select: { id: true, fullName: true } });
      const names = new Map(people.map(person => [person.id, person.fullName?.trim() || (isProcess ? '******' : '历史操作人')]));
      await this.authorizeRead(tx, actor, record);
      if (!isProcess && canReadDetails) await this.rounds.assertActor(tx, actor);
      return [...events.map(({ userId, ...event }) => ({ ...event, person: userId ? names.get(userId) ?? '历史操作人' : '系统' })),
        ...rounds.flatMap(round => (round.context.flowRecords ?? []).map(({ occurredAt, person, content }) => ({ occurredAt, person, content, order: 1 })))]
        .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt) || right.order - left.order)
        .map(({ order: _order, ...entry }) => entry);
    });
  }

  async readReport(tx: Prisma.TransactionClient, actor: ProcessEightDActor, problemId: string, revisionId?: string | null): Promise<{ record: ProcessEightDRecord; revision: ProcessEightDRevision | null; snapshot: Prisma.JsonValue }> {
    const record = await this.lockRecord(tx, actor, problemId, 'READ');
    await this.authorizeRead(tx, actor, record);
    const readable = async (value: Prisma.JsonValue) => {
      const snapshot = await this.readableSnapshot(tx, actor, value);
      if (this.domain !== INTERNAL_EIGHT_D_DOMAINS.CUSTOMER) return snapshot;
      const body = snapshot as Prisma.JsonObject;
      const document = jsonObject(body.document);
      if (typeof body.issueTitle === 'string') return snapshot;
      const sources = (Array.isArray(body.sources) ? body.sources : []).map(jsonObject)
        .filter(source => source.sourceDomain === 'customer-quality' && source.sourceType === 'customer-complaint');
      const snapshotDescription = (source: Record<string, unknown>) => {
        const value = jsonObject(jsonObject(source.sourceSnapshot).normalized).defectDescription;
        return typeof value === 'string' ? value.trim() : '';
      };
      const sourceTitle = revisionId
        ? snapshotDescription(sources.find(source => source.sourceId === body.primarySourceId) ?? {}) || sources.map(snapshotDescription).find(Boolean)
        : record.report.sourceTitle;
      return { ...body, issueTitle: processEightDDisplayTitle({ ...record, report: { ...record.report, sourceTitle } }, {
        title: typeof document.title === 'string' ? document.title : null,
        description: typeof document.description === 'string' ? document.description : '',
      }) };
    };
    if (revisionId) {
      const revisions = await this.revisions(tx, record);
      const revision = revisions.find(r => r.id === revisionId);
      if (!revision) workflowError('PROBLEM_REPORT_REVISION_NOT_FOUND', 404);
      const snapshot = await readable(revision.snapshot);
      return { record, revision: { ...revision, snapshot }, snapshot };
    }
    const current = record.report.closedRevisionId;
    if (current && revisionId !== null) return this.readReport(tx, actor, problemId, current);
    const snapshot = await readable(json(await this.fullSnapshot(tx, record)) as Prisma.JsonValue);
    if (current && this.domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER && !record.report.issueTitle) {
      const pinned = await this.readReport(tx, actor, problemId, current);
      return { record, revision: null, snapshot: { ...jsonObject(snapshot), issueTitle: jsonObject(pinned.snapshot).issueTitle } as Prisma.JsonValue };
    }
    return { record, revision: null, snapshot };
  }

  async revisions(tx: Prisma.TransactionClient, record: ProcessEightDRecord): Promise<ProcessEightDRevision[]> {
    return tx.$queryRaw<ProcessEightDRevision[]>`SELECT id, problem_id AS "problemId", organization_id AS "organizationId", content_version AS "contentVersion", snapshot, recorded_at AS "recordedAt"
      FROM ${this.tables.revisions} WHERE organization_id = ${record.problem.organizationId}::uuid AND problem_id = ${record.problem.id}::uuid ORDER BY recorded_at, id`;
  }

  async binding(actor: ProcessEightDActor) {
    const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
    this.scope(actor, true); this.uuid(organizationId);
    return this.transaction(async tx => { await this.authorize(tx, actor, 'configuration:read', organizationId, 'ADMIN_CONFIGURATION'); return this.readBinding(tx, organizationId); });
  }

  async bind(actor: ProcessEightDActor, input: { expectedVersion: number; workflowDefinitionId: string; workflowVersionId: string }, key: string, traceId: string) {
    const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
    return this.configuration(actor, organizationId, input, key, traceId, async (tx, current) => {
      await this.validateFlow(tx, organizationId, input.workflowDefinitionId, input.workflowVersionId);
      if (current) await tx.$executeRaw`UPDATE ${this.tables.bindings} SET workflow_definition_id = ${input.workflowDefinitionId}::uuid,
        workflow_version_id = ${input.workflowVersionId}::uuid, enabled = false, version = version + 1, updated_by = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP
        WHERE organization_id = ${organizationId}::uuid AND version = ${input.expectedVersion}`;
      else await tx.$executeRaw`INSERT INTO ${this.tables.bindings} (organization_id, workflow_definition_id, workflow_version_id, updated_by)
        VALUES (${organizationId}::uuid, ${input.workflowDefinitionId}::uuid, ${input.workflowVersionId}::uuid, ${actor.id}::uuid)`;
    });
  }

  async activate(actor: ProcessEightDActor, input: { expectedVersion: number; enabled: boolean }, key: string, traceId: string) {
    const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
    return this.configuration(actor, organizationId, input, key, traceId, async (tx, current) => {
      if (!current) workflowError('PROCESS_EIGHT_D_CONFIGURATION_REQUIRED', 409);
      await this.validateFlow(tx, organizationId, current.workflowDefinitionId, current.workflowVersionId);
      await tx.$executeRaw`UPDATE ${this.tables.bindings} SET enabled = ${input.enabled}, version = version + 1, updated_by = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP
        WHERE organization_id = ${organizationId}::uuid AND version = ${input.expectedVersion}`;
    });
  }

  async assignmentOptions(actor: ProcessEightDActor, input: ProcessEightDAssignmentOptionsQueryDto): Promise<ProcessEightDAssignmentOptionsDto> {
    this.scope(actor);
    const query = plainToInstance(ProcessEightDAssignmentOptionsQueryDto, input);
    if (validateSync(query, { whitelist: true, forbidNonWhitelisted: true }).length || query.action !== 'ISSUE' && !query.problemId
      || query.action === 'ISSUE' && query.problemId) workflowError('PROCESS_EIGHT_D_ASSIGNMENT_QUERY_INVALID', 400);
    if (query.organizationId && query.organizationId !== actor.organizationId) workflowError('ORGANIZATION_SCOPE_DENIED', 403);
    return this.transaction(async tx => {
      const record = query.problemId ? await this.lockRecord(tx, actor, query.problemId, 'READ') : null;
      let sectionId = query.sectionDepartmentId;
      const crossDepartmentReassign = query.action === 'REASSIGN' && await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:reassign`);
      if (query.action === 'REASSIGN' && !sectionId && !crossDepartmentReassign) sectionId = record!.report.responsibleSectionDepartmentId;
      const authorize = async () => {
        await this.authorize(tx, actor, `${this.domain.permissionPrefix}:read`);
        if (query.action === 'ISSUE') await this.authorize(tx, actor, `${this.domain.permissionPrefix}:issue`);
        else if (query.action === 'COLLABORATORS') { await this.authorizeEdit(tx, actor, record!); this.owner(actor, record!); }
        else if (crossDepartmentReassign) { await this.authorizeRead(tx, actor, record!); this.editable(record!); await this.authorize(tx, actor, `${this.domain.permissionPrefix}:reassign`); }
        else await this.authorizeReassignment(tx, actor, record!, sectionId!);
      };
      await authorize();
      const search = query.search?.trim(), skip = (query.page - 1) * query.pageSize;
      const revealEmployeeNumber = await this.feature(tx, actor.organizationId, actor.id, 'account:users:update');
      const sectionAssignment = Prisma.sql`(${query.action === 'COLLABORATORS' ? Prisma.sql`TRUE` : Prisma.sql`pos.department_id IS NOT NULL`}
        ${sectionId ? Prisma.sql`AND pos.department_id = ${sectionId}::uuid` : Prisma.empty})`;
      const departments = await this.responsibilities.workflowDepartmentOptions(tx, actor.organizationId, search, query.pageSize, skip,
        query.action === 'REASSIGN' && !crossDepartmentReassign ? record!.report.responsibleSectionDepartmentId : undefined);
      const work = featurePredicate(Prisma.sql`u.id`, Prisma.sql`${actor.organizationId}::uuid`, this.tables.workPermission);
      const read = featurePredicate(Prisma.sql`u.id`, Prisma.sql`${actor.organizationId}::uuid`, this.tables.readPermission);
      const diagnoseSection = query.action === 'ISSUE' && !!sectionId && !search;
      const pattern = `%${search?.replace(/[\\%_]/g, '\\$&') ?? ''}%`;
      const [page] = await tx.$queryRaw<{ users: ProcessEightDAssignmentOptionsDto['users']; userTotal: number; hasAssignments?: boolean }[]>(Prisma.sql`
        WITH assigned AS (SELECT u.id, ${revealEmployeeNumber ? Prisma.sql`u.username` : Prisma.sql`${employeeNumberMask}::text`} AS username, u.full_name AS "fullName", identity."departmentName" FROM users u
          JOIN LATERAL (SELECT string_agg(DISTINCT dept.name, '、' ORDER BY dept.name) FILTER (WHERE ${sectionAssignment}) AS "departmentName"
              FROM user_positions a JOIN positions pos ON pos.id = a.position_id
              LEFT JOIN departments dept ON dept.id = pos.department_id JOIN organizations org ON org.id = a.organization_id
              WHERE a.user_id = u.id AND a.organization_id = u.organization_id AND a.started_at <= statement_timestamp() AND (a.ended_at IS NULL OR a.ended_at > statement_timestamp())
                AND pos.organization_id = u.organization_id AND pos.status = 'ACTIVE' AND pos.deleted_at IS NULL AND NOT pos.configuration_required
                AND (pos.department_id IS NULL OR (dept.organization_id = u.organization_id AND dept.status = 'ACTIVE' AND dept.deleted_at IS NULL AND NOT dept.configuration_required))
                AND org.status = 'ACTIVE' AND org.type = 'INTERNAL' AND org.deleted_at IS NULL AND NOT org.configuration_required
              HAVING count(*) FILTER (WHERE ${sectionAssignment}) > 0) identity ON TRUE
          WHERE u.organization_id = ${actor.organizationId}::uuid AND u.account_type = 'INTERNAL' AND u.status = 'ACTIVE'
            AND u.deleted_at IS NULL AND NOT u.configuration_required
            ${search ? Prisma.sql`AND (u.full_name ILIKE ${pattern} ${revealEmployeeNumber ? Prisma.sql`OR u.username ILIKE ${pattern}` : Prisma.empty})` : Prisma.empty}
            ${query.action === 'COLLABORATORS' ? Prisma.sql`AND u.id <> ${record!.problem.ownerId}::uuid` : Prisma.empty}),
        eligible AS MATERIALIZED (SELECT * FROM assigned u WHERE ${work} AND ${read})
        SELECT (SELECT count(*)::int FROM eligible) AS "userTotal",
          ${diagnoseSection ? Prisma.sql`EXISTS (SELECT 1 FROM assigned) AS "hasAssignments",` : Prisma.empty}
          COALESCE((SELECT jsonb_agg(selected ORDER BY username, id) FROM (SELECT * FROM eligible ORDER BY username, id LIMIT ${query.pageSize} OFFSET ${skip}) selected), '[]'::jsonb) AS users`);
      let emptyReason: ProcessEightDAssignmentOptionsDto['emptyReason'];
      if (diagnoseSection && page?.userTotal === 0 && typeof page.hasAssignments === 'boolean'
        && await this.feature(tx, actor.organizationId, actor.id, 'account:users:read')
        && await this.feature(tx, actor.organizationId, actor.id, 'organization:structure:read')) {
        emptyReason = page.hasAssignments ? 'MISSING_BUSINESS_PERMISSIONS' : 'NO_ACTIVE_ASSIGNMENT';
      }
      await authorize();
      return { ...(emptyReason && { emptyReason }), departments: departments.items, departmentTotal: departments.total, users: (page?.users ?? []).map(u => ({ id: u.id, username: u.username, fullName: u.fullName, departmentName: u.departmentName ?? null })),
        userTotal: page?.userTotal ?? 0, page: query.page, pageSize: query.pageSize };
    });
  }

  async previewSources(actor: ProcessEightDActor, input: ProcessEightDSourcePreviewInputDto) {
    this.scope(actor); assertEightDSources(input.sources);
    if (input.problemId) this.uuid(input.problemId);
    const references = await Promise.all(input.sources.map(source => this.ledger.sourceReference(actor, source.defectId)));
    references.forEach((reference, index) => this.assertSourceReference(reference, input.sources[index]!.defectId));
    return this.transaction(async tx => {
      await this.authorize(tx, actor, this.domain.sourceReadPermission);
      await this.authorize(tx, actor, input.problemId ? `${this.domain.permissionPrefix}:sources` : `${this.domain.permissionPrefix}:issue`);
      if (!input.problemId && this.domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER) {
        await assertProblemWorkflowPosition(tx, actor, actor.organizationId, 'CUSTOMER_EIGHT_D', 'ISSUE');
      }
      if (input.problemId) await this.authorizeRead(tx, actor, await this.lockRecord(tx, actor, input.problemId, 'READ'));
      const previews: Array<ProcessEightDSourcePreviewDto & { numberClassification?: NonNullable<ReturnType<typeof customerEightDNumberClassification>> }> = [];
      for (const [index, source] of input.sources.entries()) {
        if (references[index]!.sourceVersion !== source.expectedVersion) workflowError('SOURCE_VERSION_CONFLICT', 409);
        const { preview } = await this.sourcePreview(tx, actor, source.defectId, input.problemId);
        const numberClassification = this.domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER
          ? customerEightDNumberClassification(references[index]!.sourceSnapshot) : null;
        previews.push(numberClassification ? { ...preview, numberClassification } : preview);
      }
      return previews;
    });
  }

  async issue(actor: ProcessEightDActor, input: Omit<IssueProcessEightDInput, 'sourceConfirmations'> & { sourceConfirmations?: ProcessEightDSourceConfirmationDto[]; primarySourceId?: string }, traceId: string, key: string) {
    this.scope(actor); this.key(key); assertEightDSources(input.sources);
    const processIssue = this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS;
    const customerIssue = this.domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER;
    const supportsTitle = processIssue || customerIssue;
    if ((!processIssue && input.processBoardCode !== undefined) || (!supportsTitle && input.issueTitle !== undefined)) workflowError('PROCESS_EIGHT_D_SOURCES_INVALID', 400);
    if (input.primarySourceId !== undefined && (!customerIssue || !input.sources.some(source => source.defectId === input.primarySourceId))) {
      workflowError('CUSTOMER_EIGHT_D_PRIMARY_SOURCE_INVALID', 400);
    }
    const requestedSources = input.primarySourceId === undefined ? input.sources : [
      input.sources.find(source => source.defectId === input.primarySourceId)!,
      ...input.sources.filter(source => source.defectId !== input.primarySourceId),
    ];
    this.validateConfirmations(input.sources.map(s => s.defectId), input.sourceConfirmations ?? []);
    this.uuid(input.ownerUserId); this.uuid(input.responsibleSectionDepartmentId);
    if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(input.severity)) workflowError('PROCESS_ISSUE_SEVERITY_INVALID', 400);
    if (input.analysisDueAt) this.date(input.analysisDueAt);
    if (input.closureDueAt) this.date(input.closureDueAt);
    const digest = createHash('sha256').update(key).digest('hex');
    const previous = await this.prisma.outboxEvent.findUnique({ where: { eventKey: `domain-source-issue:${actor.organizationId}:${digest}` } });
    if ((processIssue || customerIssue) && !previous) assertProcessIssueRecurrence(input.sources.length, input.sourceConfirmations ?? []);
    const payload = jsonObject(previous?.payload);
    const references = previous ? payload.sourceReferences as unknown as DomainSourceReference[] : await Promise.all(requestedSources.map(async source => ({
      ...await this.ledger.sourceReference(actor, source.defectId), sourceVersion: source.expectedVersion,
    })));
    if (!Array.isArray(references) || references.length !== requestedSources.length || references.some((s, i) => s.sourceDomain !== this.domain.sourceDomain || s.sourceType !== this.domain.sourceType
      || s.sourceId !== requestedSources[i]!.defectId || s.sourceVersion !== requestedSources[i]!.expectedVersion)) workflowError('IDEMPOTENCY_REPLAY', 409);
    const assertIssuePosition = async (tx: Prisma.TransactionClient) => {
      if (customerIssue) await assertProblemWorkflowPosition(tx, actor, actor.organizationId, 'CUSTOMER_EIGHT_D', 'ISSUE');
    };
    const activeBinding = async (tx: Prisma.TransactionClient, lock = false) => {
      if (processIssue) {
        if (!this.workflowConfiguration) return workflowError('PROCESS_EIGHT_D_WORKFLOW_NOT_READY', 409);
        return this.workflowConfiguration.assertCanIssue(tx, actor, actor.organizationId);
      }
      if (customerIssue) {
        if (!this.templates) return workflowError('PROCESS_EIGHT_D_CONFIGURATION_REQUIRED', 409);
        return this.templates.ensureBuiltInEightD(tx, actor.organizationId, 'customer-quality', traceId);
      }
      const binding = await this.readBinding(tx, actor.organizationId, lock);
      if (!binding?.enabled) return workflowError('PROCESS_EIGHT_D_CONFIGURATION_REQUIRED', 409);
      return binding;
    };
    const bound = previous ? jsonObject(payload.workflowBinding) : await this.transaction(async tx => {
      await this.authorize(tx, actor, `${this.domain.permissionPrefix}:issue`);
      await assertIssuePosition(tx);
      return activeBinding(tx);
    });
    const instanceKey = `eight-d:${digest}:${eightDRequestDigest(input)}`;
    const workflowDefinitionId = String(bound.workflowDefinitionId), workflowVersionId = String(bound.workflowVersionId);
    const confirmedSources: ProcessEightDSourceConfirmation[] = [];
    let sourceLinksWritten: (() => Promise<void>) | undefined;
    const result = await this.domainIssues.issue({ organizationId: actor.organizationId, actor, source: references[0]!, additionalSources: references.slice(1),
      problemType: this.domain.problemType, responseForm: 'EIGHT_D', responsibleScope: this.domain.domainCode, severity: input.severity, ownerId: input.ownerUserId,
      dueAt: input.closureDueAt, idempotencyKey: key, traceId, workflowBinding: { workflowDefinitionId, workflowVersionId, instanceKey } }, {
      authorize: async (tx, _command, replay) => {
        await this.authorize(tx, actor, `${this.domain.permissionPrefix}:issue`);
        await this.authorize(tx, actor, this.domain.sourceReadPermission);
        await assertIssuePosition(tx);
        if (replay) {
          if (processIssue) {
            if (!this.workflowConfiguration) return workflowError('PROCESS_EIGHT_D_WORKFLOW_NOT_READY', 409);
            await this.workflowConfiguration.assertIssueReplayAccess(tx, actor, actor.organizationId);
          }
          return;
        }
        const current = await activeBinding(tx, true);
        if (current.workflowDefinitionId !== workflowDefinitionId || current.workflowVersionId !== workflowVersionId) workflowError(processIssue ? 'PROCESS_EIGHT_D_WORKFLOW_NOT_READY' : 'PROCESS_EIGHT_D_CONFIGURATION_REQUIRED', 409);
        await this.validateFlow(tx, actor.organizationId, workflowDefinitionId, workflowVersionId);
        await this.assertOwnerAssignment(tx, actor.organizationId, input.ownerUserId, input.responsibleSectionDepartmentId);
        await this.assertEligibleOwner(tx, actor.organizationId, input.ownerUserId);
        if (this.ledger.prepareSourceLinks) {
          // DomainIssue already holds actor/session locks; bindWorkflow must not wait on owner after project locks.
          await this.lockUsers(tx, actor.organizationId, [input.ownerUserId]);
          sourceLinksWritten = await this.ledger.prepareSourceLinks(tx, references, actor);
        }
      },
      lockAndResolve: async (tx, reference) => {
        const source = await this.resolveSource(tx, reference, actor);
        const confirmed = await this.confirmSourcePreview(tx, actor, reference.sourceId, input.sourceConfirmations ?? []);
        if (confirmed) confirmedSources.push(confirmed);
        return source;
      },
      ...(processIssue ? { processEightDBoard: (sources: readonly DomainSourceRecord[]) => resolveProcessIssueBoard(
        sources.map(source => ({ operationSector: source.sourceSnapshot.operationSector })), input.processBoardCode,
      ) } : {}),
      ...(customerIssue ? { eightDClassification: (sources: readonly DomainSourceRecord[]) => {
        const classifications = sources.map(source => customerEightDNumberClassification(source.sourceSnapshot));
        if (new Set(classifications).size > 1 && input.primarySourceId === undefined) workflowError('CUSTOMER_EIGHT_D_PRIMARY_SOURCE_REQUIRED', 409);
        return classifications[0] ?? workflowError('CUSTOMER_EIGHT_D_CLASSIFICATION_REQUIRED', 409);
      } } : {}),
      bindWorkflow: async (tx, binding) => {
        // Source waits can outlive an appointment; the user lock also fences authorization writers.
        await this.lockUsers(tx, actor.organizationId, [input.ownerUserId]);
        await this.assertOwnerAssignment(tx, actor.organizationId, input.ownerUserId, input.responsibleSectionDepartmentId);
        await this.assertEligibleOwner(tx, actor.organizationId, input.ownerUserId);
        const issueTitle = supportsTitle ? resolveProcessIssueTitle(references.map(({ sourceSnapshot }) => ({
          description: customerIssue ? jsonObject(sourceSnapshot?.normalized).defectDescription : sourceSnapshot?.description,
        })), input.issueTitle) : null;
        const instance = await this.runtime.startInstance({ organizationId: binding.organizationId, actor,
          problemIndexId: binding.problemIndexId, expectedProblemVersion: binding.expectedProblemVersion, workflowDefinitionId, workflowVersionId,
          instanceKey, idempotencyKey: key, traceId }, tx, undefined, tx => this.authorize(tx, actor, `${this.domain.permissionPrefix}:issue`), `${this.domain.permissionPrefix}:issue`);
        await tx.$executeRaw`INSERT INTO ${this.tables.reports} (problem_id, organization_id, responsible_section_department_id, professional_user_id,
          document, analysis_due_at, closure_due_at, created_by, updated_by ${supportsTitle ? Prisma.sql`, issue_title` : Prisma.empty}) VALUES (${binding.problemIndexId}::uuid, ${actor.organizationId}::uuid,
          ${input.responsibleSectionDepartmentId}::uuid, ${actor.id}::uuid, ${JSON.stringify(emptyProcessEightDDocument())}::jsonb,
          ${input.analysisDueAt ?? null}, ${input.closureDueAt ?? null}, ${actor.id}::uuid, ${actor.id}::uuid ${supportsTitle ? Prisma.sql`, ${issueTitle}` : Prisma.empty})`;
        await this.confirmations(tx, actor, binding.problemIndexId, confirmedSources);
        await sourceLinksWritten?.();
        await this.audit.record({ organizationId: actor.organizationId, actorUserId: actor.id, action: this.auditEvent('ISSUED'), resourceType: this.auditType('Report'),
          resourceId: binding.problemIndexId, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: 1 } }, tx);
        return instance;
      },
    });
    return { problem: result.problem, replayed: result.replayed };
  }

  private normalizeDraft(input: unknown) {
    try { return normalizeProcessEightDDocument(input); }
    catch (error) { if (error instanceof ProcessEightDDocumentError) throw new ControlledValidationException('PROCESS_EIGHT_D_DOCUMENT_INVALID', error.issues); throw error; }
  }

  async save(actor: ProcessEightDActor, problemId: string, input: SaveProcessEightDInput, traceId: string, key: string) {
    const document = this.normalizeDraft(input.document);
    return this.command(actor, problemId, input, 'SAVE', key, traceId, async (tx, record) => {
      await this.authorizeDocumentEdit(tx, actor, record);
      const teamIssues = await resolveOrganizationMemberSnapshots(tx, record.problem.organizationId, 'INTERNAL', document.team, record.report.document.team);
      if (teamIssues.length) throw new ControlledValidationException('PROCESS_EIGHT_D_DOCUMENT_INVALID', teamIssues);
      const changedEvidence = completedD7EvidenceRows(document, record.report.document).flatMap(row => row.fileIds);
      const available = (await this.evidenceRows(tx, record, changedEvidence, true)).filter(this.verifiedEvidence);
      const issues = completedD7EvidenceIssues(document, new Set(available.map(file => file.id)), record.report.document);
      if (issues.length) throw new ControlledValidationException('PROCESS_EIGHT_D_DOCUMENT_INVALID', issues);
      await this.assertEvidence(tx, actor, record, documentFileIds(document), false);
      if (canonical(document) === canonical(record.report.document)) return;
      const analysisChanged = canonical(analysisPlan(document)) !== canonical(analysisPlan(record.report.document));
      await this.updateReport(tx, actor, record, Prisma.sql`document = ${JSON.stringify(document)}::jsonb,
        analysis_completed_at = ${analysisChanged ? null : record.report.analysisCompletedAt}::timestamptz`, true);
    }, [], tx => this.lockEvidence(tx, documentFileIds(document)));
  }

  async analysisComplete(actor: ProcessEightDActor, problemId: string, input: ProcessEightDAnalysisCompleteDto, traceId: string, key: string) {
    this.date(input.submissionDueAt);
    return this.command(actor, problemId, input, 'ANALYSIS_COMPLETE', key, traceId, async (tx, record) => {
      await this.authorizeEdit(tx, actor, record); this.owner(actor, record);
      if (record.report.submissionDueAt && record.report.submissionDueAt.getTime() !== input.submissionDueAt.getTime()) workflowError('PROCESS_EIGHT_D_EXTENSION_REQUIRED', 409);
      if (record.report.analysisCompletedAt) return;
      const issues = analysisCompletionIssues(record.report.document);
      if (issues.length) throw new ControlledValidationException('PROCESS_EIGHT_D_ANALYSIS_INCOMPLETE', issues);
      await this.assertEvidence(tx, actor, record, documentFileIds(record.report.document), false);
      await this.updateReport(tx, actor, record, Prisma.sql`analysis_completed_at = CURRENT_TIMESTAMP, submission_due_at = COALESCE(submission_due_at, ${input.submissionDueAt})`, false);
    }, [], (tx, record) => this.lockEvidence(tx, documentFileIds(record.report.document)));
  }

  async collaborators(actor: ProcessEightDActor, problemId: string, input: ProcessEightDVersionInput & { userIds: string[] }, traceId: string, key: string) {
    if (!Array.isArray(input.userIds) || input.userIds.length > 100 || new Set(input.userIds).size !== input.userIds.length) workflowError('PROCESS_EIGHT_D_COLLABORATORS_INVALID', 400);
    input.userIds.forEach(id => this.uuid(id));
    return this.command(actor, problemId, input, 'COLLABORATORS', key, traceId, async (tx, record) => {
      await this.authorizeEdit(tx, actor, record); this.owner(actor, record);
      for (const userId of input.userIds) if (userId === record.problem.ownerId || !await this.eligibleWorker(tx, actor.organizationId, userId)) workflowError('PROCESS_EIGHT_D_COLLABORATOR_INVALID', 400);
      if (canonical([...input.userIds].sort()) === canonical(record.collaboratorUserIds)) return;
      await tx.$executeRaw`DELETE FROM ${this.tables.collaborators} WHERE organization_id = ${actor.organizationId}::uuid AND problem_id = ${problemId}::uuid`;
      for (const userId of [...input.userIds].sort()) await tx.$executeRaw`INSERT INTO ${this.tables.collaborators} (organization_id, problem_id, user_id, added_by)
        VALUES (${actor.organizationId}::uuid, ${problemId}::uuid, ${userId}::uuid, ${actor.id}::uuid)`;
      await this.updateReport(tx, actor, record, Prisma.sql`updated_by = ${actor.id}::uuid`, true);
    }, input.userIds);
  }

  async reassign(actor: ProcessEightDActor, problemId: string, input: ReassignProcessEightDDto, traceId: string, key: string) {
    this.uuid(input.ownerUserId); this.uuid(input.responsibleSectionDepartmentId); this.reason(input.reason);
    return this.command(actor, problemId, input, 'REASSIGN', key, traceId, async (tx, record) => {
      const access = await this.authorizeReassignment(tx, actor, record, input.responsibleSectionDepartmentId);
      await this.assertOwnerAssignment(tx, actor.organizationId, input.ownerUserId, input.responsibleSectionDepartmentId);
      await this.assertEligibleOwner(tx, actor.organizationId, input.ownerUserId);
      await this.problems.updateDomainSummary(tx as never, { organizationId: actor.organizationId, id: problemId, expectedVersion: record.problem.version,
        ownerId: input.ownerUserId, updatedById: actor.id, traceId });
      await tx.$executeRaw`DELETE FROM ${this.tables.collaborators} WHERE organization_id = ${actor.organizationId}::uuid AND problem_id = ${problemId}::uuid AND user_id = ${input.ownerUserId}::uuid`;
      await this.updateReport(tx, actor, record, Prisma.sql`responsible_section_department_id = ${input.responsibleSectionDepartmentId}::uuid`, true);
      return access;
    }, [input.ownerUserId]);
  }

  async risk(actor: ProcessEightDActor, problemId: string, input: ProcessEightDRiskDto, traceId: string, key: string) {
    this.reason(input.reason);
    if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(input.severity)) workflowError('PROCESS_ISSUE_SEVERITY_INVALID', 400);
    return this.command(actor, problemId, input, 'RISK', key, traceId, async (tx, record) => {
      await this.authorizeRead(tx, actor, record); await this.authorize(tx, actor, `${this.domain.permissionPrefix}:risk`);
      this.notClosed(record);
      if (record.problem.severity === input.severity) return;
      record = await this.cancelBeforeChange(tx, actor, record, input.confirmCancelApproval === true, input.reason?.trim() || this.auditEvent('RISK_CHANGED'), key, traceId);
      await this.problems.updateDomainSummary(tx as never, { organizationId: actor.organizationId, id: problemId, expectedVersion: record.problem.version,
        severity: input.severity, updatedById: actor.id, traceId });
      await this.updateReport(tx, actor, record, Prisma.sql`updated_by = ${actor.id}::uuid`, true);
    });
  }

  async sources(actor: ProcessEightDActor, problemId: string, input: ProcessEightDSourcesDto, traceId: string, key: string) {
    this.reason(input.reason);
    if (!Array.isArray(input.add) || !Array.isArray(input.removeDefectIds) || input.removeDefectIds.length > 100) workflowError('PROCESS_EIGHT_D_SOURCES_INVALID', 400);
    if (input.add.length) assertEightDSources(input.add);
    input.removeDefectIds.forEach(id => this.uuid(id));
    if (input.primaryDefectId) this.uuid(input.primaryDefectId);
    this.validateConfirmations(input.add.map(s => s.defectId), input.sourceConfirmations ?? []);
    const add = await Promise.all(input.add.map(async source => ({ ...await this.ledger.sourceReference(actor, source.defectId), sourceVersion: source.expectedVersion })));
    add.forEach((reference, index) => this.assertSourceReference(reference, input.add[index]!.defectId));
    const confirmedSources: ProcessEightDSourceConfirmation[] = [];
    let sourceHistoryIds: string[] = [];
    let sourceLinksWritten: (() => Promise<void>) | undefined;
    return this.command(actor, problemId, input, 'SOURCES', key, traceId, async (tx, record) => {
      await this.authorizeRead(tx, actor, record); await this.authorize(tx, actor, `${this.domain.permissionPrefix}:sources`);
      await this.authorize(tx, actor, this.domain.sourceReadPermission);
      if (record.report.closedRevisionId && (input.removeDefectIds.length || input.primaryDefectId || !add.length)) workflowError('PROCESS_EIGHT_D_CLOSED_SOURCES_APPEND_ONLY', 409);
      const old = await tx.domainSourceIssueLink.findMany({ where: { organizationId: actor.organizationId, problemIndexId: problemId, removedAt: null } });
      if (old.length + add.length - input.removeDefectIds.length > 100) workflowError('PROCESS_EIGHT_D_SOURCES_INVALID', 400);
      record = await this.cancelBeforeChange(tx, actor, record, input.confirmCancelApproval === true, input.reason?.trim() || this.auditEvent('SOURCES_CHANGED'), key, traceId);
      const identity = (id: string) => ({ sourceDomain: this.domain.sourceDomain, sourceType: this.domain.sourceType, sourceId: id });
      await this.links.change({ organizationId: actor.organizationId, problemIndexId: problemId, actor, expectedProblemVersion: record.problem.version, add,
        remove: input.removeDefectIds.map(identity), ...(input.primaryDefectId ? { primary: identity(input.primaryDefectId) } : {}),
        idempotencyKey: `8d-sources:${createHash('sha256').update(key).digest('hex')}`, traceId }, {
        authorize: async tx => { await this.authorizeRead(tx, actor, record); await this.authorize(tx, actor, `${this.domain.permissionPrefix}:sources`); },
        lockAndResolve: async (tx, source) => {
          const found = await this.resolveSource(tx, source, actor);
          const confirmed = await this.confirmSourcePreview(tx, actor, source.sourceId, input.sourceConfirmations ?? [], problemId);
          if (confirmed) confirmedSources.push(confirmed);
          return found;
        },
        collectHistoryIds: ids => { sourceHistoryIds = ids; },
      }, tx);
      await sourceLinksWritten?.();
      await this.confirmations(tx, actor, problemId, confirmedSources);
      await this.updateReport(tx, actor, record, Prisma.sql`updated_by = ${actor.id}::uuid`, !record.report.closedRevisionId);
    }, [], async (tx, record) => {
      if (add.length && this.ledger.prepareSourceLinks) {
        // Lock management and participants together before structure/project; later resolvers still revalidate.
        await this.responsibilities.resolveManagementResponsibilities(tx, actor.organizationId, record.report.responsibleSectionDepartmentId, undefined,
          [actor.id, record.problem.ownerId!, record.report.professionalUserId, ...record.collaboratorUserIds], true);
        await assertActiveAuthentication(tx, actor, 'SHARE');
        sourceLinksWritten = await this.ledger.prepareSourceLinks(tx, add, actor);
      }
      for (const source of [...add].sort((a, b) => a.sourceId.localeCompare(b.sourceId))) await this.resolveSource(tx, source, actor);
    }, () => sourceHistoryIds);
  }

  async deadlines(actor: ProcessEightDActor, problemId: string, input: ProcessEightDDeadlinesDto, traceId: string, key: string) {
    if (!input.analysisDueAt && !input.closureDueAt) workflowError('PROCESS_EIGHT_D_DUE_AT_REQUIRED', 400);
    if (input.analysisDueAt) this.date(input.analysisDueAt);
    if (input.closureDueAt) this.date(input.closureDueAt);
    return this.command(actor, problemId, input, 'DEADLINES', key, traceId, async (tx, record) => {
      await this.authorizeRead(tx, actor, record); await this.authorize(tx, actor, `${this.domain.permissionPrefix}:deadlines`); this.notClosed(record);
      if (input.analysisDueAt && (record.report.analysisDueAt || record.report.analysisCompletedAt) || input.closureDueAt && record.report.closureDueAt) workflowError('PROCESS_EIGHT_D_EXTENSION_REQUIRED', 409);
      await this.updateReport(tx, actor, record, Prisma.sql`analysis_due_at = COALESCE(${input.analysisDueAt ?? null}::timestamptz, analysis_due_at),
        closure_due_at = COALESCE(${input.closureDueAt ?? null}::timestamptz, closure_due_at)`, false);
      if (input.closureDueAt) await this.problems.updateDomainSummary(tx as never, { organizationId: actor.organizationId, id: problemId,
        expectedVersion: record.problem.version, dueAt: input.closureDueAt, updatedById: actor.id, traceId });
    });
  }

  async submit(actor: ProcessEightDActor, problemId: string, input: ProcessEightDVersionInput, traceId: string, key: string) {
    return this.command(actor, problemId, input, 'SUBMIT', key, traceId, async (tx, record) => {
      await this.authorizeEdit(tx, actor, record); this.owner(actor, record);
      const issues = submissionIssues(record.report.document, record.report);
      if (issues.length) throw new ControlledValidationException('PROCESS_EIGHT_D_SUBMISSION_INCOMPLETE', issues);
      await this.assertEvidence(tx, actor, record, documentFileIds(record.report.document), true, true);
      const edges = await tx.workflowTransition.findMany({ where: { organizationId: actor.organizationId, workflowVersionId: record.instance.workflowVersionId, fromNodeId: record.node.id, action: 'SUBMIT' }, include: { toNode: true } });
      if (edges.length !== 1 || !isClosureReviewNode(edges[0]!.toNode) || !matchesCondition(edges[0]!.condition, record.problem)) workflowError('WORKFLOW_TRANSITION_AMBIGUOUS', 409);
      await this.updateReport(tx, actor, record, Prisma.sql`submitted_at = CURRENT_TIMESTAMP`, false);
      await this.move(tx, record, edges[0]!.toNode, 'SUBMIT', actor.id, traceId);
      record = await this.lockRecord(tx, actor, problemId, 'SUBMIT');
      await this.rounds.start(actor, problemId, { expectedContentVersion: record.report.contentVersion, expectedInstanceVersion: record.instance.version },
        `8d-submit:${createHash('sha256').update(key).digest('hex')}`, traceId, tx);
    }, [], (tx, record) => this.lockEvidence(tx, documentFileIds(record.report.document)));
  }

  async closureContext(tx: Prisma.TransactionClient, actor: ProcessEightDActor, problemId: string, operation: WorkflowClosureOperation): Promise<WorkflowClosureContext> {
    const record = await this.lockRecord(tx, actor, problemId, operation === 'READ' ? 'READ' : operation);
    await this.authorizeRead(tx, actor, record);
    if (operation === 'SUBMIT') {
      this.owner(actor, record); await this.authorize(tx, actor, `${this.domain.permissionPrefix}:work`);
      await this.assertOwnerAssignment(tx, actor.organizationId, actor.id, record.report.responsibleSectionDepartmentId);
    }
    if (operation === 'CANCEL') {
      const owner = actor.id === record.problem.ownerId && await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:work`);
      const change = await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:risk`) || await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:sources`);
      if (!owner && !change) workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
    }
    return this.contextFromRecord(tx, record);
  }

  async complete(tx: Prisma.TransactionClient, context: WorkflowClosureContext, actor?: ProcessEightDActor): Promise<void> {
    const record = await this.lockFacts(tx, context.organizationId, context.problemId);
    await this.assertContext(tx, record, context);
    const round = await this.rounds.readProjection(tx, context.organizationId, context.problemId);
    if (!round || round.status !== 'APPROVED' || round.contentVersion !== context.contentVersion || canonical(round.contentSnapshot) !== canonical(context.content)
      || !round.duties.some(d => d.duty === 'PROFESSIONAL' && d.status === 'APPROVED') || !round.duties.every(d => ['APPROVED', 'SKIPPED_SAME_PERSON'].includes(d.status))) workflowError('WORKFLOW_ACTION_INVALID', 409);
    const professional = round.duties.find(duty => duty.duty === 'PROFESSIONAL');
    if (actor) { await this.authorizeRead(tx, actor, record); await assertBusinessWorkflowAct(tx, actor, record.problem.organizationId, this.domain.domainCode, actor.id === context.professionalUserId ? 'professional' : undefined); }
    else if (this.domain !== INTERNAL_EIGHT_D_DOMAINS.PROCESS || !context.processManagement || !round.context.closedAfterManagementSkip
      || round.duties.some(duty => duty.duty !== 'PROFESSIONAL' && duty.status === 'APPROVED') || !professional?.decidedBy) {
      workflowError('PROCESS_EIGHT_D_TRANSITION_ACTOR_REQUIRED', 409);
    }
    this.notClosed(record);
    const fileIds = documentFileIds(record.report.document);
    if (fileIds.length > PROCESS_EIGHT_D_MAX_FILES) throw new ControlledValidationException('PROCESS_EIGHT_D_SUBMISSION_INCOMPLETE',
      [{ path: 'fileIds', message: `正文最多关联 ${PROCESS_EIGHT_D_MAX_FILES} 个不同附件` }]);
    if (actor && !round.duties.some(d => d.decidedBy === actor.id && d.status === 'APPROVED')) workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
    const id = randomUUID();
    const evidence = await this.evidenceSnapshot(tx, record, fileIds);
    const traceId = randomUUID();
    if (actor) {
      const end = await tx.workflowNode.findMany({ where: { organizationId: context.organizationId, workflowVersionId: context.workflowVersionId, type: 'CLOSE' } });
      if (end.length !== 1 || jsonObject(end[0]!.config).isEnd !== true) workflowError('WORKFLOW_TRANSITION_AMBIGUOUS', 409);
      await this.move(tx, record, end[0]!, 'CLOSE', actor.id, traceId, true);
    } else {
      await this.runtime.completeProcessAfterManagementSkip(tx, context, traceId);
    }
    const closedRecord = await this.lockFacts(tx, context.organizationId, context.problemId);
    const snapshot = { ...await this.fullSnapshot(tx, closedRecord), rowVersion: record.report.version + 1, closedRevisionId: id, approval: round, evidence };
    await tx.$executeRaw`INSERT INTO ${this.tables.revisions} (id, organization_id, problem_id, content_version, snapshot)
      VALUES (${id}::uuid, ${context.organizationId}::uuid, ${context.problemId}::uuid, ${context.contentVersion}, ${JSON.stringify(snapshot)}::jsonb)`;
    const changed = await tx.$executeRaw`UPDATE ${this.tables.reports} SET closed_revision_id = ${id}::uuid, version = version + 1,
      updated_by = COALESCE(${actor?.id ?? null}::uuid, updated_by), updated_at = CURRENT_TIMESTAMP WHERE organization_id = ${context.organizationId}::uuid
      AND problem_id = ${context.problemId}::uuid AND version = ${record.report.version} AND closed_revision_id IS NULL`;
    if (changed !== 1) workflowError('CONCURRENCY_CONFLICT', 409);
    await this.audit.record({ organizationId: context.organizationId, actorUserId: actor?.id ?? null, action: this.auditEvent('CLOSED'), resourceType: this.auditType('Revision'), resourceId: id,
      outcome: 'SUCCESS', traceId, metadata: { problemId: context.problemId, resourceVersion: context.contentVersion } }, tx);
  }

  async returnForChanges(tx: Prisma.TransactionClient, context: WorkflowClosureContext, actor?: ProcessEightDActor): Promise<void> {
    const record = await this.lockFacts(tx, context.organizationId, context.problemId);
    await this.assertContext(tx, record, context);
    if (!actor) workflowError('PROCESS_EIGHT_D_TRANSITION_ACTOR_REQUIRED', 409);
    await this.authorizeRead(tx, actor, record); await assertBusinessWorkflowAct(tx, actor, record.problem.organizationId, this.domain.domainCode, actor.id === context.professionalUserId ? 'professional' : undefined);
    const round = await this.rounds.readProjection(tx, context.organizationId, context.problemId);
    if (!round || !['RETURNED', 'CANCELLED'].includes(round.status)) workflowError('WORKFLOW_ACTION_INVALID', 409);
    const actorId = actor.id;
    await this.move(tx, record, await this.ownerNode(tx, record), 'RETURN', actorId, randomUUID());
    // Keep completed analysis and all collaborators; the next real content edit invalidates analysis completion.
    await tx.$executeRaw`UPDATE ${this.tables.reports} SET submitted_at = NULL, version = version + 1, updated_by = ${actorId}::uuid, updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = ${context.organizationId}::uuid AND problem_id = ${context.problemId}::uuid AND version = ${record.report.version}`;
  }

  async administrativePending(tx: Prisma.TransactionClient, actor: ProcessEightDActor,
    input: InternalEightDAdministrativeQueryDto): Promise<InternalEightDAdministrativePendingPageDto> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) workflowError('ORGANIZATION_DIRECTORY_QUERY_INVALID', 400);
    const query = plainToInstance(InternalEightDAdministrativeQueryDto, input);
    if (validateSync(query, { whitelist: true, forbidNonWhitelisted: true }).length) workflowError('ORGANIZATION_DIRECTORY_QUERY_INVALID', 400);
    await this.administrativeAuthorize(tx, actor);
    // Bound the report scan itself; an empty filtered page can still have a next window.
    const rows = await tx.$queryRaw<{ problemId: string; organizationId: string }[]>(Prisma.sql`SELECT problem_id AS "problemId", organization_id AS "organizationId"
      FROM ${this.tables.reports} WHERE closed_revision_id IS NULL AND submitted_at IS NULL
      ${actor.scopeOrganizationId ? Prisma.sql`AND organization_id = ${actor.scopeOrganizationId}::uuid` : Prisma.empty}
      ORDER BY problem_id LIMIT ${query.pageSize + 1} OFFSET ${query.offset}`);
    const items: InternalEightDAdministrativePendingItemDto[] = [];
    for (const row of rows.slice(0, query.pageSize)) {
      const record = await this.lockFacts(tx, row.organizationId, row.problemId, true);
      if (record.problem.archivedAt || record.problem.closedAt || ['CLOSED', 'ARCHIVED'].includes(record.problem.status)
        || record.instance.status !== 'RUNNING' || record.node.type !== 'ACTION' || jsonObject(record.node.config).isStart !== true
        || !this.deadlinePolicy(record.node.config)) continue;
      if ((await this.rounds.readProjection(tx, row.organizationId, row.problemId))?.status === 'PENDING') continue;
      const state = await this.administrativeReferences(tx, record);
      if (!state.organizationAvailable || !state.professionalInvalid && !state.ownerInvalid && !state.departmentInvalid) continue;
      items.push({ ...this.administrativeProjection(record), requiredConfiguration: [
        ...(state.professionalInvalid ? ['professionalAssignmentId' as const] : []),
        ...(state.ownerInvalid || state.departmentInvalid ? ['ownerAssignmentId' as const] : []),
      ] });
    }
    await this.administrativeAuthorize(tx, actor);
    return { items, pageSize: query.pageSize, offset: query.offset,
      nextOffset: rows.length > query.pageSize ? query.offset + query.pageSize : null };
  }

  async administrativeReconfigure(tx: Prisma.TransactionClient, actor: ProcessEightDActor, problemId: string,
    input: InternalEightDAdministrativeReconfigureDto, traceId: string = randomUUID()): Promise<InternalEightDAdministrativeResultDto> {
    this.uuid(problemId);
    if (!input || typeof input !== 'object' || Array.isArray(input)) workflowError('STRUCTURE_REFERENCE_INVALID', 400);
    const command = plainToInstance(InternalEightDAdministrativeReconfigureDto, input);
    if (validateSync(command, { whitelist: true, forbidNonWhitelisted: true }).length) workflowError('STRUCTURE_REFERENCE_INVALID', 400);
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('administrative-lifecycle', 0))::text`;
    await this.administrativeAuthorize(tx, actor, true);
    const organizationId = await this.readResourceOrganizationId(tx, problemId);
    if (actor.scopeOrganizationId && actor.scopeOrganizationId !== organizationId) workflowError('ORGANIZATION_SCOPE_DENIED', 403);
    const record = await this.lockFacts(tx, organizationId, problemId);
    this.editable(record);
    if (record.report.version !== command.expectedVersion) workflowError('CONCURRENCY_CONFLICT', 409);
    if (record.report.submittedAt || (await this.rounds.readProjection(tx, organizationId, problemId))?.status === 'PENDING') workflowError('PROCESS_EIGHT_D_APPROVAL_LOCKED', 409);
    const state = await this.administrativeReferences(tx, record, true);
    if (!state.organizationAvailable) workflowError('STRUCTURE_REFERENCE_INVALID', 409);
    if (!command.professionalAssignmentId && !command.ownerAssignmentId
      || command.professionalAssignmentId && !state.professionalInvalid
      || command.ownerAssignmentId && !state.ownerInvalid && !state.departmentInvalid) workflowError('CONCURRENCY_CONFLICT', 409);
    const professional = command.professionalAssignmentId ? await this.responsibilities.workflowCurrentAssignment(tx, organizationId,
      { assignmentId: command.professionalAssignmentId }, true) : null;
    const owner = command.ownerAssignmentId ? await this.responsibilities.workflowCurrentAssignment(tx, organizationId,
      { assignmentId: command.ownerAssignmentId }, true) : null;
    if (command.professionalAssignmentId && !professional || command.ownerAssignmentId && !owner
      || owner && !state.departmentInvalid && owner.departmentId !== record.report.responsibleSectionDepartmentId) workflowError('STRUCTURE_REFERENCE_INVALID', 400);
    for (const [candidate, required] of [[professional, [`${this.domain.permissionPrefix}:issue`, `${this.domain.permissionPrefix}:read`]],
      [owner, [`${this.domain.permissionPrefix}:work`, `${this.domain.permissionPrefix}:read`]]] as const) {
      if (!candidate) continue;
      const permissions = await adminPermissions(tx, candidate.userId, organizationId);
      if (required.some(permission => !permissions.includes(permission))
        || !await canProcessWorkflowNode(tx, candidate.userId, organizationId, { assigneeUserId: candidate.userId }, required[0])) workflowError('STRUCTURE_REFERENCE_INVALID', 400);
    }
    if (owner && owner.userId !== record.problem.ownerId) {
      await this.problems.updateDomainSummary(tx as never, { organizationId, id: problemId, expectedVersion: record.problem.version,
        ownerId: owner.userId, updatedById: actor.id, traceId });
    }
    const changed = await tx.$executeRaw`UPDATE ${this.tables.reports}
      SET professional_user_id = ${professional?.userId ?? record.report.professionalUserId}::uuid,
        responsible_section_department_id = ${state.departmentInvalid && owner ? owner.departmentId : record.report.responsibleSectionDepartmentId}::uuid,
        version = version + 1, updated_by = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = ${organizationId}::uuid AND problem_id = ${problemId}::uuid AND version = ${command.expectedVersion}
        AND closed_revision_id IS NULL AND submitted_at IS NULL`;
    if (changed !== 1) workflowError('CONCURRENCY_CONFLICT', 409);
    await this.administrativeAuthorize(tx, actor, true);
    for (const candidate of [professional, owner]) {
      if (candidate && canonical(await this.responsibilities.workflowCurrentAssignment(tx, organizationId,
        { assignmentId: candidate.assignmentId }, true)) !== canonical(candidate)) workflowError('CONCURRENCY_CONFLICT', 409);
    }
    const event = await this.audit.record({ organizationId, actorUserId: actor.id, action: this.auditEvent('ADMINISTRATIVELY_RECONFIGURED'),
      resourceType: this.auditType('Report'), resourceId: problemId, outcome: 'SUCCESS', traceId,
      metadata: { resourceVersion: record.report.version + 1, previousProfessionalUserId: record.report.professionalUserId,
        professionalUserId: professional?.userId ?? record.report.professionalUserId,
        previousOwnerUserId: record.problem.ownerId, ownerUserId: owner?.userId ?? record.problem.ownerId,
        previousSectionDepartmentId: record.report.responsibleSectionDepartmentId,
        departmentId: state.departmentInvalid && owner ? owner.departmentId : record.report.responsibleSectionDepartmentId } }, tx);
    const current = await this.lockFacts(tx, organizationId, problemId);
    await storeFlowChanges(tx, { organizationId, resourceType: this.auditType('Report'), resourceId: problemId }, event,
      flowChanges({ ...record.report, ...await this.reportNames(tx, record) }, { ...current.report, ...await this.reportNames(tx, current) }));
    return this.administrativeProjection(current);
  }

  private async administrativeAuthorize(tx: Prisma.TransactionClient, actor: ProcessEightDActor, recent = false): Promise<void> {
    this.uuid(actor.id); this.uuid(actor.organizationId); if (actor.scopeOrganizationId) this.uuid(actor.scopeOrganizationId);
    const { user } = recent ? await assertRecentAuthentication(tx, actor) : await assertActiveAuthentication(tx, actor);
    if (actor.accountType !== 'INTERNAL' || user.accountType !== 'INTERNAL' || user.organizationId !== actor.organizationId
      || user.deletedAt || user.configurationRequired || user.organization.type !== 'INTERNAL'
      || user.organization.deletedAt || user.organization.configurationRequired || !await hasPlatformAdministrator(tx, actor.id)) workflowError('FEATURE_PERMISSION_DENIED', 403);
    await assertAdminAccess(tx, actor, actor.organizationId, 'organization:reconfigure');
  }

  private async administrativeReferences(tx: Prisma.TransactionClient, record: ProcessEightDRecord, lock = false) {
    const organizationId = record.problem.organizationId;
    try {
      const departments = await this.responsibilities.workflowDepartmentOptions(tx, organizationId, undefined, 1, 0, record.report.responsibleSectionDepartmentId);
      // Current identities are checked without newly introduced business permissions or guessed baseline appointments.
      const professional = await this.responsibilities.workflowCurrentAssignment(tx, organizationId, { userId: record.report.professionalUserId }, lock);
      const owner = record.problem.ownerId ? await this.responsibilities.workflowCurrentAssignment(tx, organizationId,
        { userId: record.problem.ownerId, departmentId: record.report.responsibleSectionDepartmentId }, lock) : null;
      return { organizationAvailable: true, professionalInvalid: !professional, ownerInvalid: !owner, departmentInvalid: departments.items.length === 0 };
    } catch (error) {
      if (error instanceof HttpException && ['ORGANIZATION_NOT_FOUND', 'ORGANIZATION_DISABLED', 'STRUCTURE_REFERENCE_INVALID']
        .includes(String((error.getResponse() as { code?: string }).code))) {
        return { organizationAvailable: false, professionalInvalid: false, ownerInvalid: false, departmentInvalid: false };
      }
      throw error;
    }
  }

  private administrativeProjection(record: ProcessEightDRecord): InternalEightDAdministrativeResultDto {
    return { problemId: record.problem.id, originalOrganizationId: record.problem.organizationId, domainCode: this.domain.domainCode,
      reportNumber: record.problem.reportNumber, version: record.report.version, problemVersion: record.problem.version,
      professionalUserId: record.report.professionalUserId, ownerUserId: record.problem.ownerId,
      responsibleSectionDepartmentId: record.report.responsibleSectionDepartmentId, status: 'PROCESSING' };
  }

  // Called only by the authorized deletion transaction; this is not a business review or user command.
  async administrativeInvalidation(tx: Prisma.TransactionClient, input: WorkflowAdministrativeInvalidationInput): Promise<number> {
    this.uuid(input.actorUserId); this.uuid(input.organizationId); this.uuid(input.problemId);
    if (!await hasPlatformAdministrator(tx, input.actorUserId)) workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
    const record = await this.lockFacts(tx, input.organizationId, input.problemId);
    if (record.report.closedRevisionId || record.problem.closedAt || record.instance.status !== 'RUNNING') return 0;
    const round = await this.rounds.readProjection(tx, input.organizationId, input.problemId);
    if (!round || round.status !== 'CANCELLED' || round.instanceId !== record.instance.id || round.nodeId !== record.node.id
      || round.context.instanceVersion !== record.instance.version
      || !isClosureReviewNode(record.node) || !record.report.submittedAt
      || jsonObject(round.context).endedBy !== input.actorUserId || jsonObject(round.context).endReason !== input.reason) return 0;
    const traceId = randomUUID();
    await this.runtime.administrativeReturn(tx, { orgId: input.organizationId, problemId: input.problemId,
      actorUserId: input.actorUserId, reason: input.reason, expectedInstanceId: record.instance.id,
      expectedInstanceVersion: record.instance.version });
    const changed = await tx.$executeRaw`UPDATE ${this.tables.reports} SET submitted_at = NULL, version = version + 1,
      updated_by = ${input.actorUserId}::uuid, updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = ${input.organizationId}::uuid AND problem_id = ${input.problemId}::uuid
      AND version = ${record.report.version} AND closed_revision_id IS NULL`;
    if (changed !== 1) workflowError('CONCURRENCY_CONFLICT', 409);
    await this.audit.record({ organizationId: input.organizationId, actorUserId: input.actorUserId, action: this.auditEvent('ADMINISTRATIVELY_INVALIDATED'),
      resourceType: this.auditType('Report'), resourceId: input.problemId, outcome: 'SUCCESS', traceId,
      metadata: { reasonCode: input.reason, resourceVersion: record.report.version + 1 } }, tx);
    return 0;
  }

  async canNotifyClosureRecipient(tx: Prisma.TransactionClient, context: WorkflowClosureContext, userId: string): Promise<boolean> {
    try {
      const record = await this.lockFacts(tx, context.organizationId, context.problemId);
      await this.assertContext(tx, record, context);
      const user = await tx.user.findFirst({ where: { id: userId, organizationId: context.organizationId, accountType: 'INTERNAL', status: 'ACTIVE', organization: { status: 'ACTIVE' } } });
      return !!user && !record.problem.closedAt && await this.feature(tx, context.organizationId, userId, `${this.domain.permissionPrefix}:read`);
    } catch (error) { if (error instanceof HttpException && [403, 404, 409].includes(error.getStatus())) return false; throw error; }
  }

  async allowedActions(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord): Promise<string[]> {
    const actions = ['read'];
    if (record.problem.archivedAt || record.problem.status === 'ARCHIVED' || record.problem.organizationId !== actor.organizationId) return actions;
    if ((await this.deadlineRequestStages(tx, actor, record)).length) actions.push('request-extension');
    if (!record.report.closedRevisionId && record.instance.status === 'RUNNING') {
      if (!isClosureReviewNode(record.node)) {
        try {
          await this.authorizeDocumentEdit(tx, actor, record);
          actions.push('save');
        }
        catch (error) { if (!(error instanceof HttpException) || ![403, 409].includes(error.getStatus())) throw error; }
        if (actor.id === record.problem.ownerId) try {
          await this.authorizeEdit(tx, actor, record);
          if (actor.id === record.problem.ownerId) {
            actions.push('collaborators');
            if (this.domain !== INTERNAL_EIGHT_D_DOMAINS.PROCESS) {
              actions.push('analysis-complete');
              actions.push('submit');
              if (this.domain !== INTERNAL_EIGHT_D_DOMAINS.PROCESS) actions.push('reassign');
            }
            else if (record.report.analysisCompletedAt) {
              const organizationId = record.problem.organizationId;
              const plan = await this.rounds.plan(tx, { organizationId, policy: 'INTERNAL', severity: record.problem.severity as WorkflowClosureContext['severity'],
                ownerUserId: actor.id, professionalUserId: record.report.professionalUserId, responsibleSectionDepartmentId: record.report.responsibleSectionDepartmentId,
                processManagement: true });
              if (plan.duties.some(duty => duty.duty === 'PROFESSIONAL' && duty.participant)) actions.push('submit');
            } else {
              actions.push('analysis-complete');
            }
          }
        }
        catch (error) { if (!(error instanceof HttpException) || ![403, 409].includes(error.getStatus())) throw error; }
        if (this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS) {
          try {
            await this.authorizeReassignment(tx, actor, record, record.report.responsibleSectionDepartmentId);
            actions.push('reassign');
          }
          catch (error) { if (!(error instanceof HttpException) || ![403, 409].includes(error.getStatus())) throw error; }
        } else if (actor.id !== record.problem.ownerId && await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:work`)) {
          const management = await this.responsibilities.resolveManagementResponsibilities(tx, actor.organizationId, record.report.responsibleSectionDepartmentId);
          const valid = await this.responsibilities.revalidateLockedManagementResponsibilities(tx, management, new Date());
          if (management.responsibilities.some(responsibility => responsibility.userId === actor.id && valid.has(responsibility.bindingId))) actions.push('reassign');
        }
      }
      for (const action of ['risk', 'sources', 'deadlines']) if (await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:${action}`)) actions.push(action);
      if (this.domain !== INTERNAL_EIGHT_D_DOMAINS.PROCESS && !isClosureReviewNode(record.node)
        && await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:reassign`)) actions.push('reassign');
    } else if (record.report.closedRevisionId && await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:sources`)) actions.push('sources');
    return [...new Set(actions)];
  }

  async reportModel(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord) {
    const { problem, instance, report } = record;
    const sources = await tx.domainSourceIssueLink.findMany({ where: { organizationId: problem.organizationId, problemIndexId: problem.id, removedAt: null }, orderBy: { sourceId: 'asc' } });
    const allowedActions = await this.allowedActions(tx, actor, record);
    const issues = allowedActions.includes('save') ? submissionIssues(report.document, report,
      new Set((await this.evidenceRows(tx, record, documentFileIds(report.document), true)).filter(this.verifiedEvidence).map(file => file.id))) : undefined;
    return { problemId: problem.id, reportNumber: problem.reportNumber, organizationId: problem.organizationId, instanceId: instance.id, workflowVersionId: instance.workflowVersionId,
      instanceVersion: instance.version, problemVersion: problem.version, version: report.version, contentVersion: report.contentVersion,
      status: report.closedRevisionId ? 'CLOSED' : isClosureReviewNode(record.node) ? 'IN_REVIEW' : 'PROCESSING', severity: problem.severity,
      ...await this.reportNames(tx, record), currentNodeName: record.node.name,
      ownerUserId: problem.ownerId!, professionalUserId: report.professionalUserId, responsibleSectionDepartmentId: report.responsibleSectionDepartmentId,
      collaboratorUserIds: record.collaboratorUserIds, document: report.document, analysisCompletedAt: iso(report.analysisCompletedAt), analysisDueAt: iso(report.analysisDueAt),
      submissionDueAt: iso(report.submissionDueAt), closureDueAt: iso(report.closureDueAt), submittedAt: iso(report.submittedAt), closedAt: iso(problem.closedAt), closedRevisionId: report.closedRevisionId,
      sources: sources.map(s => ({ defectId: s.sourceId, sourceVersion: s.sourceVersion, snapshot: s.sourceSnapshot, primary: s.sourceId === problem.sourceId })),
      revisions: (await this.revisions(tx, record)).map(r => ({ id: r.id, contentVersion: r.contentVersion, recordedAt: r.recordedAt.toISOString() })),
      allowedActions, ...(issues ? { submissionIssues: issues } : {}) };
  }

  private async fullSnapshot(tx: Prisma.TransactionClient, record: ProcessEightDRecord) {
    const sourceConfirmations = await tx.$queryRaw<Prisma.JsonObject[]>`SELECT ${this.tables.confirmationSourceColumn} AS "defectId", related_problem_ids AS "relatedProblemIds", recurrence, reason,
      actor_user_id AS "actorUserId", recorded_at AS "recordedAt" FROM ${this.tables.sourceConfirmations}
      WHERE organization_id = ${record.problem.organizationId}::uuid AND problem_id = ${record.problem.id}::uuid ORDER BY recorded_at, id`;
    return { ...await this.contentSnapshot(tx, record), problem: json(record.problem), instance: json(record.instance),
      ...(this.domain === INTERNAL_EIGHT_D_DOMAINS.CUSTOMER && record.report.issueTitle ? { issueTitle: record.report.issueTitle } : {}),
      ...(this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS ? await this.reportNames(tx, record, true) : {}),
      deadlines: { analysisDueAt: iso(record.report.analysisDueAt), submissionDueAt: iso(record.report.submissionDueAt), closureDueAt: iso(record.report.closureDueAt) },
      analysisCompletedAt: iso(record.report.analysisCompletedAt), submittedAt: iso(record.report.submittedAt),
      sourceConfirmations: json(sourceConfirmations), approvalRounds: json(await this.rounds.readHistoryProjection(tx, record.problem.organizationId, record.problem.id)),
      contentVersion: record.report.contentVersion, rowVersion: record.report.version };
  }

  private async contentSnapshot(tx: Prisma.TransactionClient, record: ProcessEightDRecord) {
    const sources = await tx.domainSourceIssueLink.findMany({ where: { organizationId: record.problem.organizationId, problemIndexId: record.problem.id, removedAt: null }, orderBy: [{ sourceDomain: 'asc' }, { sourceType: 'asc' }, { sourceId: 'asc' }] });
    return { document: json(record.report.document), severity: record.problem.severity, ownerUserId: record.problem.ownerId,
      professionalUserId: record.report.professionalUserId, responsibleSectionDepartmentId: record.report.responsibleSectionDepartmentId,
      collaboratorUserIds: record.collaboratorUserIds, primarySourceId: record.problem.sourceId,
      sources: sources.map(s => ({ sourceDomain: s.sourceDomain, sourceType: s.sourceType, sourceId: s.sourceId, sourceVersion: s.sourceVersion, sourceSnapshot: s.sourceSnapshot })) };
  }

  private async reportNames(tx: Prisma.TransactionClient, record: ProcessEightDRecord, snapshot = false) {
    const organizationId = record.problem.organizationId;
    const { ownerId } = record.problem;
    const { professionalUserId } = record.report;
    const ids = [...new Set((snapshot ? [ownerId] : [ownerId, professionalUserId, ...record.collaboratorUserIds]).filter((id): id is string => !!id))];
    const [people, section] = await Promise.all([
      tx.user.findMany({ where: { id: { in: ids }, organizationId }, select: { id: true, fullName: true } }),
      tx.department.findFirst({ where: { id: record.report.responsibleSectionDepartmentId, organizationId }, select: { name: true } }),
    ]);
    const names = new Map(people.map(person => [person.id, person.fullName?.trim() || null]));
    if (snapshot) return { ownerName: ownerId && names.has(ownerId) ? names.get(ownerId) || '******' : null, responsibleSectionName: section?.name ?? null };
    return { ownerName: ownerId ? names.get(ownerId) ?? null : null, responsibleSectionName: section?.name ?? null,
      professionalReviewerName: names.get(professionalUserId) ?? null, collaboratorNames: record.collaboratorUserIds.map(id => names.get(id) ?? null) };
  }

  private async contextFromRecord(tx: Prisma.TransactionClient, record: ProcessEightDRecord): Promise<WorkflowClosureContext> {
    if (!record.problem.ownerId || !['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(record.problem.severity)) workflowError('WORKFLOW_ACTION_INVALID', 409);
    const process = this.domain === INTERNAL_EIGHT_D_DOMAINS.PROCESS;
    const round = process && isClosureReviewNode(record.node) ? await this.rounds.readProjection(tx, record.problem.organizationId, record.problem.id) : null;
    const legacy = round && !round.context.processManagement && round.instanceId === record.instance.id && round.context.instanceVersion === record.instance.version;
    return { organizationId: record.problem.organizationId, problemId: record.problem.id, instanceId: record.instance.id, workflowVersionId: record.instance.workflowVersionId,
      currentNodeId: record.node.id, instanceVersion: record.instance.version, contentVersion: record.report.contentVersion,
      content: json(await this.contentSnapshot(tx, record)), policy: 'INTERNAL', severity: record.problem.severity as WorkflowClosureContext['severity'],
      ownerUserId: record.problem.ownerId, professionalUserId: record.report.professionalUserId, responsibleSectionDepartmentId: record.report.responsibleSectionDepartmentId,
      ...(process && !legacy ? { processManagement: true } : {}) };
  }

  private async assertContext(tx: Prisma.TransactionClient, record: ProcessEightDRecord, context: WorkflowClosureContext) {
    if (canonical(await this.contextFromRecord(tx, record)) !== canonical(context)) workflowError('CONCURRENCY_CONFLICT', 409);
  }

  private async cancelBeforeChange(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord, confirmed: boolean, reason: string, key: string, traceId: string) {
    if (!isClosureReviewNode(record.node)) return record;
    if (!confirmed) workflowError('PROCESS_EIGHT_D_CANCEL_APPROVAL_CONFIRMATION_REQUIRED', 409);
    const round = await this.rounds.readProjection(tx, actor.organizationId, record.problem.id);
    if (!round || round.status !== 'PENDING') workflowError('CONCURRENCY_CONFLICT', 409);
    await this.rounds.cancel(actor, round.id, { expectedRoundVersion: round.version, reason }, `8d-cancel:${createHash('sha256').update(key).digest('hex')}`, traceId, tx);
    return this.lockRecord(tx, actor, record.problem.id, 'EDIT');
  }

  private async command(actor: ProcessEightDActor, problemId: string, input: ProcessEightDVersionInput, action: string, key: string, traceId: string,
    work: (tx: Prisma.TransactionClient, record: ProcessEightDRecord) => Promise<void | ReassignmentAccess>, additionalUserIds: string[] = [],
    lockDomain?: (tx: Prisma.TransactionClient, record: ProcessEightDRecord) => Promise<void>, sourceHistoryIds?: () => string[]) {
    this.key(key); this.scope(actor);
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) workflowError('CONCURRENCY_CONFLICT', 400);
    const digest = eightDRequestDigest({ problemId, action, input });
    return this.transaction(async tx => {
      const record = await this.lockRecord(tx, actor, problemId, 'EDIT');
      await lockDomain?.(tx, record);
      await this.lockUsers(tx, actor.organizationId, [actor.id, record.problem.ownerId!, record.report.professionalUserId, ...record.collaboratorUserIds, ...additionalUserIds]);
      await this.authorizeRead(tx, actor, record);
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${this.domain.resourceType}:${actor.organizationId}:${actor.id}:${key}`}, 0))::text`;
      const replay = await this.receipt(tx, actor, key, digest);
      if (replay) {
        const stored = jsonObject(replay) as Prisma.JsonObject;
        await this.replayAccess(tx, actor, record, action, stored.reassignmentAccess);
        if (action === 'SUBMIT' && await this.managedVersion(tx, record)) await this.authorize(tx, actor, `${this.domain.permissionPrefix}:work`);
        return action === 'REASSIGN' || Array.isArray(stored.workStages) ? stored.response! : replay;
      }
      if (record.report.version !== input.expectedVersion) workflowError('CONCURRENCY_CONFLICT', 409);
      const workAccess = await work(tx, record);
      const current = await this.lockRecord(tx, actor, problemId, 'READ');
      await this.authorizeRead(tx, actor, current);
      const response = await this.reportModel(tx, actor, current);
      const sourceChange = action === 'SOURCES' ? input as ProcessEightDSourcesDto : undefined;
      const event = await this.audit.record({ organizationId: actor.organizationId, actorUserId: actor.id, action: this.auditEvent(action), resourceType: this.auditType('Report'),
        resourceId: problemId, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: current.report.version, contentVersion: current.report.contentVersion,
          ...(action === 'RISK' && record.problem.severity !== current.problem.severity
            ? { previousSeverity: record.problem.severity, severity: current.problem.severity } : {}),
          ...(sourceChange ? { addedSourceIds: sourceChange.add.map(source => source.defectId).sort(), removedSourceIds: [...sourceChange.removeDefectIds].sort(), sourceHistoryIds: sourceHistoryIds?.(),
            ...(current.report.closedRevisionId ? { status: 'CLOSED' } : {}) } : {}),
          ...(typeof (input as { reason?: string }).reason === 'string' ? { reason: (input as { reason?: string }).reason! } : {}) } }, tx);
      if (current.report.version !== record.report.version && ['SAVE', 'ANALYSIS_COMPLETE', 'DEADLINES', 'COLLABORATORS', 'REASSIGN', 'RISK'].includes(action)) {
        const assignment = action === 'COLLABORATORS' || action === 'REASSIGN';
        const changes = flowChanges({ ...record.report, ...(assignment ? await this.reportNames(tx, record) : {}) },
          { ...(assignment ? response : {}), ...current.report });
        const reason = (action === 'REASSIGN' || action === 'RISK') && (input as ReassignProcessEightDDto).reason?.trim();
        if (reason) changes.details.push('调整原因：' + reason);
        await storeFlowChanges(tx, { organizationId: actor.organizationId, resourceType: this.auditType('Report'), resourceId: problemId }, event, changes);
      }
      await this.outbox.enqueue({ eventKey: `${this.domain.resourceType}:${problemId}:${action}:${createHash('sha256').update(key).digest('hex')}`, eventType: this.auditEvent('CHANGED'), aggregateType: this.auditType('Report'), aggregateId: problemId,
        payload: { organizationId: actor.organizationId, problemId, rowVersion: current.report.version, contentVersion: current.report.contentVersion, action,
          ...(action === 'RISK' ? { riskChange: { actorUserId: actor.id, previousSeverity: record.problem.severity, severity: current.problem.severity,
            reason: (input as ProcessEightDRiskDto).reason ?? null } } : {}) } }, tx);
      // Keep the original authorization route private; never replace it with a different grant on replay.
      await this.storeReceipt(tx, actor, key, digest, action === 'REASSIGN' ? { response, reassignmentAccess: workAccess } : response);
      return response;
    });
  }

  private async replayAccess(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord, action: string, reassignmentAccess?: Prisma.JsonValue) {
    if (action === 'REASSIGN') {
      const access = jsonObject(reassignmentAccess);
      if (!['OWNER', 'MANAGEMENT', 'CROSS_DEPARTMENT'].includes(String(access.kind)) || typeof access.sectionDepartmentId !== 'string'
        || access.kind !== 'CROSS_DEPARTMENT' && access.sectionDepartmentId !== record.report.responsibleSectionDepartmentId) workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
      await this.authorizeReassignment(tx, actor, record, record.report.responsibleSectionDepartmentId, access.kind as ReassignmentAccess['kind']);
      return;
    }
    const permission: Record<string, string> = { RISK: 'risk', SOURCES: 'sources', DEADLINES: 'deadlines' };
    if (permission[action]) await this.authorize(tx, actor, `${this.domain.permissionPrefix}:${permission[action]}`);
    else {
      if (action === 'SAVE' && record.instance.status === 'RUNNING' && !isClosureReviewNode(record.node) && !record.problem.closedAt) {
        await this.authorizeDocumentEdit(tx, actor, record);
        return;
      }
      await this.authorize(tx, actor, `${this.domain.permissionPrefix}:work`);
      if (action === 'SAVE' && actor.id !== record.problem.ownerId) {
        if (!record.collaboratorUserIds.includes(actor.id) || !await this.eligibleWorker(tx, actor.organizationId, actor.id)) workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
      } else { this.owner(actor, record); await this.assertOwnerAssignment(tx, actor.organizationId, actor.id, record.report.responsibleSectionDepartmentId); }
    }
  }

  private async updateReport(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord, fields: Prisma.Sql, content: boolean) {
    if (record.report.version === 2_147_483_647 || content && record.report.contentVersion === 2_147_483_647) workflowError('CONCURRENCY_CONFLICT', 409);
    const changed = await tx.$executeRaw(Prisma.sql`UPDATE ${this.tables.reports} SET ${fields}, version = version + 1,
      ${content ? Prisma.sql`content_version = content_version + 1,` : Prisma.empty} updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = ${actor.organizationId}::uuid AND problem_id = ${record.problem.id}::uuid AND version = ${record.report.version}`);
    if (changed !== 1) workflowError('CONCURRENCY_CONFLICT', 409);
    await tx.$executeRaw`UPDATE ${this.tables.reports} SET updated_by = ${actor.id}::uuid WHERE organization_id = ${actor.organizationId}::uuid AND problem_id = ${record.problem.id}::uuid`;
  }

  private async move(tx: Prisma.TransactionClient, record: ProcessEightDRecord, target: WorkflowNode, action: string, actorId: string, traceId: string, closing = false, administrative = false) {
    const transitions = await tx.workflowTransition.findMany({ where: { organizationId: record.problem.organizationId, workflowVersionId: record.instance.workflowVersionId,
      fromNodeId: record.node.id, toNodeId: target.id, action: closing ? 'APPROVE' : action } });
    if (transitions.length !== 1 || !matchesCondition(transitions[0]!.condition, record.problem)) workflowError('WORKFLOW_TRANSITION_AMBIGUOUS', 409);
    const user = await tx.user.findFirst({ where: { id: actorId, ...(administrative ? {} : { organizationId: record.problem.organizationId }), accountType: 'INTERNAL', status: 'ACTIVE' } });
    if (!user || administrative && !await hasPlatformAdministrator(tx, actorId)) workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
    const changed = await tx.workflowInstance.updateMany({ where: { id: record.instance.id, organizationId: record.problem.organizationId, version: record.instance.version, status: 'RUNNING', currentNodeId: record.node.id },
      data: { currentNodeId: target.id, status: closing ? 'COMPLETED' : 'RUNNING', version: { increment: 1 }, updatedById: actorId } });
    if (changed.count !== 1) workflowError('CONCURRENCY_CONFLICT', 409);
    const problemVersion = await this.problems.applyWorkflowState(tx, { organizationId: record.problem.organizationId, id: record.problem.id, expectedVersion: record.problem.version,
      expectedInstanceId: record.instance.id, instanceId: record.instance.id, status: closing ? 'CLOSED' : isClosureReviewNode(target) ? 'PENDING' : 'IN_PROGRESS', actorUserId: actorId });
    const key = randomUUID();
    await persistWorkflowMutation(tx, { organizationId: record.problem.organizationId, actor: { id: user.id, organizationId: user.organizationId, accountType: user.accountType },
      problemIndexId: record.problem.id, workflowVersionId: record.instance.workflowVersionId, expectedProblemVersion: record.problem.version, idempotencyKey: key, traceId },
    createHash('sha256').update(canonical({ problemId: record.problem.id, contentVersion: record.report.contentVersion, action, instanceVersion: record.instance.version })).digest('hex'),
    action, record.node.id, record.node.id, { instanceId: record.instance.id, currentNodeId: target.id, workflowVersionId: record.instance.workflowVersionId,
      version: record.instance.version + 1, problemVersion, status: closing ? 'COMPLETED' : 'RUNNING' }, { audit: this.audit, outbox: this.outbox });
  }

  private async assertEvidence(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord, ids: string[], clean = true, validateD7 = false) {
    if (!ids.length) return;
    await this.resources.authorizeAndLock(tx, actor, { resourceType: this.domain.resourceType, resourceId: record.problem.id }, 'read');
    await this.evidenceSnapshot(tx, record, ids, clean, validateD7);
  }

  private async evidenceSnapshot(tx: Prisma.TransactionClient, record: ProcessEightDRecord, ids: string[], clean = true, validateD7 = false) {
    const unique = [...new Set(ids)].sort();
    if (!unique.length) return [];
    await this.lockEvidence(tx, unique);
    const files = await this.evidenceRows(tx, record, unique, clean);
    const available = clean ? files.filter(this.verifiedEvidence) : files;
    if (validateD7) {
      const issues = completedD7EvidenceIssues(record.report.document, new Set(available.map(file => file.id)));
      if (issues.length) throw new ControlledValidationException('PROCESS_EIGHT_D_SUBMISSION_INCOMPLETE', issues);
    }
    if (available.length !== unique.length) workflowError('PROCESS_EIGHT_D_EVIDENCE_NOT_CLEAN', 409);
    return available.map(f => ({ id: f.id, objectVersionId: f.objectVersionId, sha256: f.sha256, version: f.version, scanStatus: f.scanStatus, scannedAt: iso(f.scannedAt) }));
  }

  private evidenceRows(tx: Prisma.TransactionClient, record: ProcessEightDRecord, ids: string[], clean: boolean) {
    if (!ids.length) return [];
    return tx.fileObject.findMany({ where: { id: { in: ids }, organizationId: record.problem.organizationId, resourceType: this.domain.resourceType, resourceId: record.problem.id,
      ...(clean ? { status: 'AVAILABLE' as const, scanStatus: 'CLEAN' } : { status: { not: 'DELETED' as const } }),
      deletedAt: null, objectVersionId: { not: null }, uploadCompletedAt: { not: null } }, orderBy: { id: 'asc' } });
  }

  private verifiedEvidence(file: FileObject): boolean {
    return !!file.scannedAt && !!file.scannerEngine && file.verifiedSha256 === file.sha256
      && file.verifiedContentType === file.contentType && file.verifiedSizeBytes === file.sizeBytes;
  }

  private async lockEvidence(tx: Prisma.TransactionClient, ids: string[]) {
    for (const id of [...new Set(ids)].sort()) { this.uuid(id); await tx.$queryRaw`SELECT id FROM file_objects WHERE id = ${id}::uuid FOR SHARE`; }
  }

  private async ownerNode(tx: Prisma.TransactionClient, record: ProcessEightDRecord) {
    const nodes = await tx.workflowNode.findMany({ where: { organizationId: record.problem.organizationId, workflowVersionId: record.instance.workflowVersionId, type: 'ACTION' } });
    const owners = nodes.filter(n => jsonObject(n.config).isStart === true && this.deadlinePolicy(n.config));
    if (owners.length !== 1) workflowError('PROCESS_EIGHT_D_CONFIGURATION_INVALID', 409);
    return owners[0]!;
  }

  private deadlinePolicy(config: Prisma.JsonValue): WorkflowDeadlinePolicy | null {
    return parseDeadlinePolicy(jsonObject(config).processEightD);
  }

  private async validateFlow(tx: Prisma.TransactionClient, organizationId: string, definitionId: string, versionId: string) {
    const version = await tx.workflowVersion.findFirst({ where: { id: versionId, organizationId, workflowDefinitionId: definitionId, status: 'PUBLISHED' }, include: { nodes: true, transitions: true } });
    const owners = version?.nodes.filter(n => n.type === 'ACTION' && jsonObject(n.config).isStart === true && this.deadlinePolicy(n.config)) ?? [];
    const gates = version?.nodes.filter(n => isClosureReviewNode(n) && jsonObject(jsonObject(n.config).closureReview).policy === 'INTERNAL' && jsonObject(jsonObject(n.config).closureReview).domainCode === this.domain.domainCode) ?? [];
    const ends = version?.nodes.filter(n => n.type === 'CLOSE' && jsonObject(n.config).isEnd === true) ?? [];
    if (!version || owners.length !== 1 || gates.length !== 1 || ends.length !== 1
      || !version.transitions.some(t => t.fromNodeId === owners[0]!.id && t.toNodeId === gates[0]!.id && t.action === 'SUBMIT')
      || !version.transitions.some(t => t.fromNodeId === gates[0]!.id && t.toNodeId === owners[0]!.id && t.action === 'RETURN')
      || !version.transitions.some(t => t.fromNodeId === gates[0]!.id && t.toNodeId === ends[0]!.id && t.action === 'APPROVE')) workflowError('PROCESS_EIGHT_D_CONFIGURATION_INVALID', 409);
    return version;
  }

  private async readBinding(tx: Prisma.TransactionClient, organizationId: string, lock = false): Promise<Binding | null> {
    const [binding] = await tx.$queryRaw<Binding[]>(Prisma.sql`SELECT ${bindingColumns} FROM ${this.tables.bindings} WHERE organization_id = ${organizationId}::uuid ${lock ? Prisma.sql`FOR SHARE` : Prisma.empty}`);
    return binding ?? null;
  }

  private async configuration(actor: ProcessEightDActor, organizationId: string, input: { expectedVersion: number }, key: string, traceId: string, work: (tx: Prisma.TransactionClient, binding: Binding | null) => Promise<void>) {
    this.key(key); this.scope(actor, true); this.uuid(organizationId);
    const digest = eightDRequestDigest({ operation: 'configuration', input });
    return this.transaction(async tx => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${this.domain.resourceType}-configuration:${organizationId}`}, 0))::text`;
      await assertActiveAuthentication(tx, actor);
      await this.authorize(tx, actor, 'configuration:manage', organizationId, 'ADMIN_CONFIGURATION');
      const replay = await this.receipt(tx, actor, key, digest, organizationId); if (replay) return replay;
      const binding = await this.readBinding(tx, organizationId);
      if ((binding?.version ?? 0) !== input.expectedVersion) workflowError('CONCURRENCY_CONFLICT', 409);
      await work(tx, binding);
      const response = await this.readBinding(tx, organizationId);
      await this.audit.record({ organizationId, actorUserId: actor.id, action: this.auditEvent('BINDING_CHANGED'), resourceType: this.auditType('Binding'),
        resourceId: organizationId, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: response!.version, status: response!.enabled ? 'ENABLED' : 'DISABLED' } }, tx);
      await this.storeReceipt(tx, actor, key, digest, response, organizationId);
      return response;
    });
  }

  private async confirmations(tx: Prisma.TransactionClient, actor: ProcessEightDActor, problemId: string, confirmations: ProcessEightDSourceConfirmation[]) {
    for (const c of confirmations) {
      this.uuid(c.defectId); this.reason(c.reason);
      await tx.$executeRaw`INSERT INTO ${this.tables.sourceConfirmations} (id, organization_id, problem_id, ${this.tables.confirmationSourceColumn}, related_problem_ids, recurrence, reason, actor_user_id)
        VALUES (${randomUUID()}::uuid, ${actor.organizationId}::uuid, ${problemId}::uuid, ${c.defectId}::uuid, ${JSON.stringify(c.relatedProblemIds)}::jsonb, ${c.recurrence}, ${c.reason ?? ''}, ${actor.id}::uuid)`;
    }
  }

  private validateConfirmations(defectIds: string[], confirmations: ProcessEightDSourceConfirmation[]) {
    if (!Array.isArray(confirmations) || confirmations.length > 100 || new Set(confirmations.map(c => c.defectId)).size !== confirmations.length
      || confirmations.some(c => !defectIds.includes(c.defectId))) workflowError('PROCESS_EIGHT_D_SOURCE_CONFIRMATION_INVALID', 400);
  }

  private async sourcePreview(tx: Prisma.TransactionClient, actor: ProcessEightDActor, defectId: string, except?: string) {
    const links = await tx.domainSourceIssueLink.findMany({ where: { organizationId: actor.organizationId, sourceDomain: this.domain.sourceDomain, sourceType: this.domain.sourceType, sourceId: defectId,
      removedAt: null, ...(except ? { problemIndexId: { not: except } } : {}) }, select: { problemIndexId: true } });
    const relatedProblemIds = [...new Set(links.map(l => l.problemIndexId))].sort();
    const relatedProblems = await this.visibleSourceProblems(tx, actor, defectId, relatedProblemIds);
    const preview: ProcessEightDSourcePreviewDto = { defectId, relatedProblems, hasHiddenRelations: relatedProblems.length !== relatedProblemIds.length,
      relatedSetToken: eightDRequestDigest({ organizationId: actor.organizationId, actorUserId: actor.id, defectId, except: except ?? null, relatedProblemIds }) };
    return { relatedProblemIds, preview };
  }

  private async visibleSourceProblems(tx: Prisma.TransactionClient, actor: ProcessEightDActor, defectId: string, ids: string[]): Promise<ProcessEightDRelatedProblemDto[]> {
    if (!ids.length) return [];
    const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
    const visible = await tx.$queryRaw<ProcessEightDRelatedProblemDto[]>(Prisma.sql`SELECT p.id AS "problemId", p.report_number AS "reportNumber", p.status,
      COALESCE(NULLIF(r.document->>'description', ''), p.report_number) AS title,
      (p.domain_code = ${this.domain.domainCode} AND p.source_type = ${this.domain.sourceType} AND p.source_id = ${defectId}::uuid) AS primary
      FROM problem_indexes p LEFT JOIN ${this.tables.reports} r ON r.organization_id = p.organization_id AND r.problem_id = p.id
        AND p.domain_code = ${this.domain.domainCode} AND p.source_type = ${this.domain.sourceType}
      WHERE p.organization_id = ${organizationId}::uuid AND p.archived_at IS NULL
        AND p.id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) AND ${this.readRegistry.visibility(actor, organizationId)} ORDER BY p.id`);
    const otherDomains = visible.length ? await tx.problemIndex.findMany({ where: { organizationId, id: { in: visible.map(p => p.problemId) }, domainCode: { not: this.domain.domainCode } } }) : [];
    for (const problem of otherDomains) {
      const adapter = this.readRegistry.forProblem(problem);
      await adapter.authorizeRead(tx, { actor, problem, purpose: 'overview' });
      const summary = (await adapter.readSummaries(tx, actor, [problem])).get(problem.id);
      if (!summary) workflowError('PROBLEM_SUMMARY_UNAVAILABLE', 409);
      visible.find(p => p.problemId === problem.id)!.title = summary.title;
    }
    return visible;
  }

  private async readableSnapshot(tx: Prisma.TransactionClient, actor: ProcessEightDActor, snapshot: Prisma.JsonValue): Promise<Prisma.JsonValue> {
    const body = jsonObject(snapshot);
    if (!Array.isArray(body.sourceConfirmations)) return snapshot;
    const sourceConfirmations = [];
    for (const raw of body.sourceConfirmations) {
      const confirmation = jsonObject(raw);
      const ids = Array.isArray(confirmation.relatedProblemIds) ? confirmation.relatedProblemIds.filter((id): id is string => typeof id === 'string' && isUUID(id)) : [];
      const visible = await this.visibleSourceProblems(tx, actor, String(confirmation.defectId), ids);
      sourceConfirmations.push(visible.length === ids.length ? confirmation : { ...confirmation, relatedProblemIds: visible.map(p => p.problemId), hasHiddenRelations: true });
    }
    return json({ ...body, sourceConfirmations }) as Prisma.JsonValue;
  }

  private async confirmSourcePreview(tx: Prisma.TransactionClient, actor: ProcessEightDActor, defectId: string, confirmations: ProcessEightDSourceConfirmationDto[], except?: string) {
    // The caller holds the source row lock; retain existing links until this mutation commits.
    await tx.$queryRaw`SELECT id FROM domain_source_issue_links WHERE organization_id = ${actor.organizationId}::uuid
      AND source_domain = ${this.domain.sourceDomain} AND source_type = ${this.domain.sourceType} AND source_id = ${defectId}::uuid AND removed_at IS NULL ORDER BY id FOR SHARE`;
    const { relatedProblemIds, preview } = await this.sourcePreview(tx, actor, defectId, except);
    const confirmation = confirmations.find(c => c.defectId === defectId);
    assertSourceConfirmation(defectId, preview.relatedProblems.map(p => p.problemId), confirmations);
    if ((preview.hasHiddenRelations || confirmation?.relatedSetToken !== undefined) && confirmation?.relatedSetToken !== preview.relatedSetToken) workflowError('PROCESS_EIGHT_D_SOURCE_CONFIRMATION_REQUIRED', 409);
    return confirmation ? { ...confirmation, relatedProblemIds } : undefined;
  }

  private async receipt(tx: Prisma.TransactionClient, actor: ProcessEightDActor, key: string, digest: string, organizationId = actor.organizationId): Promise<Prisma.JsonValue | null> {
    const [receipt] = await tx.$queryRaw<{ digest: string; response: Prisma.JsonValue }[]>`SELECT digest, response FROM ${this.tables.receipts}
      WHERE organization_id = ${organizationId}::uuid AND actor_user_id = ${actor.id}::uuid AND key = ${key}`;
    if (receipt && receipt.digest !== digest) workflowError('IDEMPOTENCY_REPLAY', 409);
    return receipt?.response ?? null;
  }

  private storeReceipt(tx: Prisma.TransactionClient, actor: ProcessEightDActor, key: string, digest: string, response: unknown, organizationId = actor.organizationId) {
    return tx.$executeRaw`INSERT INTO ${this.tables.receipts} (organization_id, actor_user_id, key, digest, response)
      VALUES (${organizationId}::uuid, ${actor.id}::uuid, ${key}, ${digest}, ${JSON.stringify(response)}::jsonb)`;
  }

  private async authorize(tx: Prisma.TransactionClient, actor: ProcessEightDActor, permission: string, organizationId = actor.organizationId, purpose: 'LOCAL' | 'READ' | 'ADMIN_CONFIGURATION' = 'LOCAL') {
    this.scope(actor, purpose !== 'LOCAL');
    if (organizationId !== actor.organizationId && (purpose === 'LOCAL' || !await hasPlatformAdministrator(tx, actor.id))) workflowError('ORGANIZATION_SCOPE_DENIED', 403);
    await assertWorkflowFeature(tx, actor, organizationId, permission);
    if (purpose === 'ADMIN_CONFIGURATION' && (await tx.organization.findUnique({ where: { id: organizationId }, select: { type: true } }))?.type !== 'INTERNAL') workflowError('ORGANIZATION_SCOPE_DENIED', 403);
    const session = await tx.session.findFirst({ where: { id: actor.sessionId, userId: actor.id, revokedAt: null, expiresAt: { gt: new Date() }, user: { mustChangePassword: false } },
      select: { securityVersion: true, mfaVerifiedAt: true, user: { select: { securityVersion: true, organization: { select: { type: true } } } } } });
    if (!session || session.securityVersion !== session.user.securityVersion) workflowError('AUTH_SESSION_REQUIRED', 401);
    if (session.user.organization.type !== 'INTERNAL') workflowError('ORGANIZATION_SCOPE_DENIED', 403);
    if ((await mfaPolicy(tx, actor.id)).required && !session.mfaVerifiedAt) workflowError('AUTH_MFA_REQUIRED', 401);
  }

  private async feature(tx: Prisma.TransactionClient, organizationId: string, userId: string, permission: string) {
    const [row] = await tx.$queryRaw<{ allowed: boolean }[]>(Prisma.sql`SELECT ${featurePredicate(Prisma.sql`${userId}::uuid`, Prisma.sql`${organizationId}::uuid`, Prisma.sql`${permission}`)} AS allowed`);
    return row?.allowed === true;
  }

  private async eligibleWorker(tx: Prisma.TransactionClient, organizationId: string, userId: string) {
    const user = await tx.user.findFirst({ where: { id: userId, organizationId, accountType: 'INTERNAL', status: 'ACTIVE', organization: { status: 'ACTIVE', type: 'INTERNAL' } } });
    const assignment = await tx.userPosition.findFirst({ where: { organizationId, userId, ...effectivePositionAssignmentWhere() } });
    return !!user && !!assignment && await this.feature(tx, organizationId, userId, `${this.domain.permissionPrefix}:work`) && await this.feature(tx, organizationId, userId, `${this.domain.permissionPrefix}:read`);
  }

  private async assertEligibleOwner(tx: Prisma.TransactionClient, organizationId: string, userId: string) {
    if (!await this.eligibleWorker(tx, organizationId, userId)) {
      workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
    }
  }

  private async authorizeReassignment(tx: Prisma.TransactionClient, actor: ProcessEightDActor, record: ProcessEightDRecord, sectionId: string,
    requiredKind?: ReassignmentAccess['kind']): Promise<ReassignmentAccess> {
    await this.authorizeRead(tx, actor, record); this.editable(record);
    const sectionDepartmentId = record.report.responsibleSectionDepartmentId;
    if (requiredKind === 'CROSS_DEPARTMENT' || !requiredKind && (sectionId !== sectionDepartmentId
      || await this.feature(tx, actor.organizationId, actor.id, `${this.domain.permissionPrefix}:reassign`))) {
      await this.authorize(tx, actor, `${this.domain.permissionPrefix}:reassign`);
      return { kind: 'CROSS_DEPARTMENT', sectionDepartmentId };
    }
    if (sectionId !== sectionDepartmentId) workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
    await this.authorize(tx, actor, `${this.domain.permissionPrefix}:work`);
    if (requiredKind === 'OWNER') this.owner(actor, record);
    if (requiredKind === 'MANAGEMENT' || actor.id !== record.problem.ownerId) {
      const management = await this.responsibilities.resolveManagementResponsibilities(tx, actor.organizationId, sectionDepartmentId);
      const valid = await this.responsibilities.revalidateLockedManagementResponsibilities(tx, management, new Date());
      if (!management.responsibilities.some(r => r.userId === actor.id && valid.has(r.bindingId))) workflowError('WORKFLOW_NODE_FORBIDDEN', 403);
      return { kind: 'MANAGEMENT', sectionDepartmentId };
    }
    await this.assertOwnerAssignment(tx, actor.organizationId, actor.id, sectionDepartmentId);
    return { kind: 'OWNER', sectionDepartmentId };
  }

  private async assertOwnerAssignment(tx: Prisma.TransactionClient, organizationId: string, ownerId: string, sectionId: string) {
    const assignment = await tx.userPosition.findFirst({ where: { organizationId, userId: ownerId, ...effectivePositionAssignmentWhere(), user: { organizationId, accountType: 'INTERNAL', status: 'ACTIVE' },
      position: { organizationId, departmentId: sectionId, status: 'ACTIVE', department: { organizationId, status: 'ACTIVE' } } } });
    if (!assignment) workflowError('PROCESS_EIGHT_D_OWNER_ASSIGNMENT_INVALID', 403);
  }

  private async lockUsers(tx: Prisma.TransactionClient, organizationId: string, ids: string[]) {
    const unique = [...new Set(ids.filter(Boolean))].sort();
    if (unique.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE organization_id = ${organizationId}::uuid AND id IN (${Prisma.join(unique.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR SHARE`);
  }

  private scope(actor: ProcessEightDActor, allowCrossScope = false) { if (actor.accountType !== 'INTERNAL' || !allowCrossScope && actor.scopeOrganizationId && actor.scopeOrganizationId !== actor.organizationId) workflowError('ORGANIZATION_SCOPE_DENIED', 403); }
  private owner(actor: ProcessEightDActor, record: ProcessEightDRecord) { if (actor.id !== record.problem.ownerId) workflowError('WORKFLOW_NODE_FORBIDDEN', 403); }
  private notClosed(record: ProcessEightDRecord) { if (record.report.closedRevisionId || record.problem.closedAt || ['CLOSED', 'ARCHIVED'].includes(record.problem.status) || record.instance.status !== 'RUNNING') workflowError('WORKFLOW_ACTION_INVALID', 409); }
  private editable(record: ProcessEightDRecord) { this.notClosed(record); if (isClosureReviewNode(record.node) || jsonObject(record.node.config).isStart !== true || !this.deadlinePolicy(record.node.config) || record.node.type !== 'ACTION') workflowError('PROCESS_EIGHT_D_APPROVAL_LOCKED', 409); }
  private uuid(id: string) { if (!isUUID(id)) workflowError('PROCESS_EIGHT_D_ID_INVALID', 400); }
  private key(key: string) { if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key ?? '')) workflowError('IDEMPOTENCY_KEY_REQUIRED', 400); }
  private date(date: Date) { if (!(date instanceof Date) || !Number.isFinite(date.getTime())) workflowError('PROCESS_EIGHT_D_DUE_AT_INVALID', 400); }
  private reason(reason?: string) { if (reason !== undefined && (typeof reason !== 'string' || reason.length > 2000)) workflowError('PROCESS_EIGHT_D_REASON_INVALID', 400); }
  private async transaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try { return await this.prisma.$transaction(work, { isolationLevel: 'ReadCommitted', timeout: 30_000 }); }
    catch (error) { if (isSecurityConcurrencyConflict(error) || (error as { code?: string }).code === 'P2002') workflowError('CONCURRENCY_CONFLICT', 409); throw error; }
  }
}
