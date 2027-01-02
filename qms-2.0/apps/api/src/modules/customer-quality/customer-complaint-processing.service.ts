import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { assertProblemWorkflowPosition, type ProblemWorkflowStage } from '../../common/problem-workflow/problem-workflow-access.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AdminMutationService, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { canReadEmployeeNumber, projectEmployeeNumber } from '../../common/security/employee-number.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { FileLifecycleService } from '../file-management/file-lifecycle.service.js';
import { readWorkflowProblem } from '../problem-index/workflow-problem-read.js';
import { validateEightDContent, type CustomerComplaintEightDContent } from './customer-complaint-8d.rules.js';
import { workflowCapabilities } from '../workflow/workflow-capabilities.js';
import { WorkflowRuntimeService, type WorkflowDomainMutation } from '../workflow/workflow-runtime.service.js';
import { jsonObject } from '../workflow/workflow-runtime-policy.js';
import { OrganizationService } from '../organization/organization.service.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { assertLegacyCustomerComplaint } from './customer-quality.service.js';

type Row = Record<string, any>;
type LegacyEightDWorkflow = {
  problem_id: string; report_number: string; problem_version: number; instance_id: string;
  workflow_version_id: string; instance_version: number; current_node_id: string | null; in_progress: boolean;
};
export type ComplaintCategory = 'PRODUCT_QUALITY' | 'DELIVERY' | 'SERVICE' | 'OTHER';
export type TriageInput = { expectedVersion: number; category: ComplaintCategory; categoryNote?: string | null; responsibleDepartmentId: string; ownerUserId: string; note: string };
export type ProgressInput = { expectedVersion: number; note: string; evidenceFileObjectId?: string };
export type ResolveInput = { expectedVersion: number; resolutionSummary: string };
export type NoteInput = { expectedVersion: number; note: string };

function fail(code: string, status: number): never { throw new HttpException({ code, message: code }, status); }
function validUuid(id: string): string { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) fail('CUSTOMER_QUALITY_INPUT_INVALID', 400); return id; }
function note(value: string, max = 10000): string { const result = value?.trim(); if (!result || result.length > max) fail('CUSTOMER_QUALITY_INPUT_INVALID', 400); return result; }
function version(value: number) { if (!Number.isSafeInteger(value) || value < 1) fail('CUSTOMER_QUALITY_INPUT_INVALID', 400); }

@Injectable()
export class CustomerComplaintProcessingService {
  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService, private readonly audit: AuditLogService, private readonly files: FileLifecycleService, private readonly organizations: OrganizationService, private readonly runtime?: WorkflowRuntimeService) {}

  private scope(actor: AdminActor) {
    if (actor.accountType !== 'INTERNAL') fail('ORGANIZATION_SCOPE_DENIED', 403);
    return actor.scopeOrganizationId ?? actor.organizationId;
  }

  async assignees(actor: AdminActor) {
    const organizationId = this.scope(actor);
    return this.prisma.$transaction(async (tx) => {
      const revealEmployeeNumber = canReadEmployeeNumber(await assertAdminAccess(tx, actor, organizationId, 'customer-quality:complaints:read'));
      const [departments, users] = await Promise.all([
        tx.department.findMany({ where: { organizationId, status: 'ACTIVE' }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
        tx.user.findMany({ where: { organizationId, status: 'ACTIVE', accountType: 'INTERNAL' }, select: { id: true, username: true, fullName: true }, orderBy: [revealEmployeeNumber ? { username: 'asc' } : { fullName: 'asc' }, { id: 'asc' }] }),
      ]);
      return { departments, users: users.map(user => ({ id: user.id, username: user.fullName || projectEmployeeNumber(user.username, revealEmployeeNumber) })) };
    });
  }

  async events(actor: AdminActor, id: string) {
    const organizationId = this.scope(actor); id = validUuid(id);
    return this.prisma.$transaction(async (tx) => {
      await assertAdminAccess(tx, actor, organizationId, 'customer-quality:complaints:read');
      const complaint = await tx.$queryRaw<Row[]>`SELECT id, ledger_status FROM customer_quality_complaints WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid AND deleted_at IS NULL`;
      assertLegacyCustomerComplaint(complaint[0]);
      return tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaint_events WHERE organization_id = ${organizationId}::uuid AND complaint_id = ${id}::uuid ORDER BY seq ASC`;
    });
  }

  async attachments(actor: AdminActor, id: string) {
    await this.events(actor, id);
    return this.files.listResource(actor, { resourceType: 'CustomerComplaint', resourceId: id });
  }

  private async locked(tx: AdminTransaction, organizationId: string, id: string, expectedVersion?: number): Promise<Row> {
    const rows = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
    assertLegacyCustomerComplaint(rows[0]);
    if (expectedVersion !== undefined && rows[0].version !== expectedVersion) fail('CONCURRENCY_CONFLICT', 409);
    return rows[0];
  }

  private async append(tx: AdminTransaction, organizationId: string, complaint: Row, actor: AdminActor, eventType: string, toStatus: string, description: string, evidenceFileObjectId: string | null = null) {
    await tx.$executeRaw`INSERT INTO customer_quality_complaint_events
      (id, organization_id, complaint_id, seq, event_type, from_status, to_status, note, category, responsible_department_id, owner_user_id, evidence_file_object_id, actor_user_id)
      VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${complaint.id}::uuid,
      (SELECT COALESCE(MAX(seq), 0) + 1 FROM customer_quality_complaint_events WHERE organization_id = ${organizationId}::uuid AND complaint_id = ${complaint.id}::uuid),
      ${eventType}, ${complaint.status}, ${toStatus}, ${description}, ${complaint.category}, ${complaint.responsible_department_id}::uuid, ${complaint.owner_user_id}::uuid, ${evidenceFileObjectId}::uuid, ${actor.id}::uuid)`;
  }

  private async mutate(actor: AdminActor, id: string, expectedVersion: number, stage: ProblemWorkflowStage, action: string, payload: unknown, traceId: string, key: string | undefined, work: (tx: AdminTransaction, organizationId: string, complaint: Row) => Promise<Row>) {
    const organizationId = this.scope(actor); id = validUuid(id); version(expectedVersion);
    return this.mutations.run({ actor, organizationId, key, traceId, action, payload: { id, ...payload as object }, permission: 'customer-quality:complaints:write', isolationLevel: 'ReadCommitted' }, async (tx) => {
      const complaint = await this.locked(tx, organizationId, id, expectedVersion);
      const updated = await work(tx, organizationId, complaint);
      await this.audit.record({ organizationId, actorUserId: actor.id, action, resourceType: 'CustomerComplaint', resourceId: id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: updated.version } }, tx);
      return updated;
    }, async tx => {
      await assertProblemWorkflowPosition(tx, actor, organizationId, 'CUSTOMER_LEDGER', stage);
      await this.locked(tx, organizationId, id);
    });
  }

  async triage(actor: AdminActor, id: string, input: TriageInput, traceId: string, key?: string) {
    const category = input.category;
    if (!['PRODUCT_QUALITY', 'DELIVERY', 'SERVICE', 'OTHER'].includes(category)) fail('CUSTOMER_QUALITY_INPUT_INVALID', 400);
    const categoryNote = input.categoryNote?.trim() || null;
    if ((category === 'OTHER' && (!categoryNote || categoryNote.length > 200)) || (category !== 'OTHER' && categoryNote)) fail('CUSTOMER_QUALITY_INPUT_INVALID', 400);
    const departmentId = validUuid(input.responsibleDepartmentId); const ownerId = validUuid(input.ownerUserId); const description = note(input.note);
    return this.mutate(actor, id, input.expectedVersion, 'RESPONSIBILITY', 'CUSTOMER_COMPLAINT_TRIAGED', { ...input, categoryNote, note: description }, traceId, key, async (tx, organizationId, complaint) => {
      if (!['OPEN', 'IN_ANALYSIS'].includes(complaint.status)) fail('CUSTOMER_COMPLAINT_TRANSITION_INVALID', 409);
      const department = await this.organizations.lockActiveDepartment(tx, organizationId, departmentId);
      const owner = await tx.user.findFirst({ where: { id: ownerId, organizationId, accountType: 'INTERNAL', status: 'ACTIVE' } });
      if (!department || !owner) fail('CUSTOMER_COMPLAINT_RESPONSIBILITY_INVALID', 400);
      const rows = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET category = ${category}, category_note = ${categoryNote}, responsible_department_id = ${departmentId}::uuid, owner_user_id = ${ownerId}::uuid, status = 'IN_ANALYSIS', version = version + 1, updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${complaint.id}::uuid RETURNING *`;
      await this.append(tx, organizationId, { ...complaint, category, responsible_department_id: departmentId, owner_user_id: ownerId }, actor, complaint.status === 'OPEN' ? 'TRIAGED' : 'REASSIGNED', 'IN_ANALYSIS', description);
      return rows[0]!;
    });
  }

  async progress(actor: AdminActor, id: string, input: ProgressInput, traceId: string, key?: string) {
    const description = note(input.note); const evidenceId = input.evidenceFileObjectId ? validUuid(input.evidenceFileObjectId) : null;
    return this.mutate(actor, id, input.expectedVersion, 'ANALYSIS', 'CUSTOMER_COMPLAINT_PROGRESS_RECORDED', { expectedVersion: input.expectedVersion, note: description, evidenceId }, traceId, key, async (tx, organizationId, complaint) => {
      if (complaint.status !== 'IN_ANALYSIS') fail('CUSTOMER_COMPLAINT_TRANSITION_INVALID', 409);
      if (evidenceId) {
        await this.files.assertAttachable(tx, actor, { resourceType: 'CustomerComplaint', resourceId: id }, [evidenceId]);
      }
      const rows = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET version = version + 1, updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${complaint.id}::uuid RETURNING *`;
      await this.append(tx, organizationId, complaint, actor, 'PROGRESS_RECORDED', complaint.status, description, evidenceId);
      return rows[0]!;
    });
  }

  async resolve(actor: AdminActor, id: string, input: ResolveInput, traceId: string, key?: string) {
    const summary = note(input.resolutionSummary);
    return this.mutate(actor, id, input.expectedVersion, 'DISPOSITION', 'CUSTOMER_COMPLAINT_RESOLVED', { expectedVersion: input.expectedVersion, summary }, traceId, key, async (tx, organizationId, complaint) => {
      if (complaint.status !== 'IN_ANALYSIS' || !complaint.category || !complaint.responsible_department_id || !complaint.owner_user_id) fail('CUSTOMER_COMPLAINT_TRANSITION_INVALID', 409);
      if (complaint.physical_analysis_required) {
        const analyses = await tx.$queryRaw<Row[]>`SELECT status, evidence_summary FROM customer_quality_physical_analyses WHERE organization_id = ${organizationId}::uuid AND complaint_id = ${complaint.id}::uuid ORDER BY version DESC LIMIT 1`;
        if (analyses[0]?.status !== 'COMPLETED' && !(analyses[0]?.status === 'MISSING' && analyses[0].evidence_summary?.trim())) fail('CUSTOMER_COMPLAINT_ANALYSIS_REQUIRED', 409);
      }
      if (complaint.return_required) {
        const dispositions = await tx.$queryRaw<Row[]>`SELECT status FROM customer_quality_physical_dispositions WHERE organization_id = ${organizationId}::uuid AND complaint_id = ${complaint.id}::uuid ORDER BY version DESC LIMIT 1`;
        if (dispositions[0]?.status !== 'CLOSED') fail('CUSTOMER_COMPLAINT_DISPOSITION_REQUIRED', 409);
      }
      const snapshot = complaint.severity_snapshot as Record<string, unknown>;
      if (snapshot.requiresFormalIssue === true) {
        const links = await tx.domainSourceIssueLink.count({ where: { organizationId, sourceDomain: 'customer-quality', sourceType: 'customer-complaint', sourceId: complaint.id, removedAt: null } });
        if (!links) fail('CUSTOMER_COMPLAINT_FORMAL_ISSUE_REQUIRED', 409);
      }
      const rows = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET status = 'RESOLVED', resolution_summary = ${summary}, resolved_at = CURRENT_TIMESTAMP, resolved_by_id = ${actor.id}::uuid, version = version + 1, updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${complaint.id}::uuid RETURNING *`;
      await this.append(tx, organizationId, complaint, actor, 'RESOLVED', 'RESOLVED', summary);
      return rows[0]!;
    });
  }

  async close(actor: AdminActor, id: string, input: NoteInput, traceId: string, key?: string) {
    const description = note(input.note);
    return this.mutate(actor, id, input.expectedVersion, 'CLOSURE', 'CUSTOMER_COMPLAINT_CLOSED', { expectedVersion: input.expectedVersion, note: description }, traceId, key, async (tx, organizationId, complaint) => {
      if (complaint.status !== 'RESOLVED') fail('CUSTOMER_COMPLAINT_TRANSITION_INVALID', 409);
      if (complaint.resolved_by_id === actor.id) fail('CUSTOMER_COMPLAINT_INDEPENDENT_REVIEW_REQUIRED', 403);
      const problems = await tx.$queryRaw<Row[]>`SELECT p.status AS problem_status, p.archived_at, wi.status AS workflow_status,
        wd.code AS workflow_code FROM domain_source_issue_links l
        JOIN problem_indexes p ON p.id = l.problem_index_id AND p.organization_id = l.organization_id
        LEFT JOIN workflow_instances wi ON wi.id = p.workflow_instance_id AND wi.organization_id = p.organization_id
        LEFT JOIN workflow_definitions wd ON wd.id = wi.workflow_definition_id AND wd.organization_id = wi.organization_id
        WHERE l.organization_id = ${organizationId}::uuid AND l.source_domain = 'customer-quality' AND l.source_type = 'customer-complaint'
          AND l.source_id = ${complaint.id}::uuid AND l.removed_at IS NULL FOR UPDATE OF l, p`;
      const activeProblems = problems.filter(problem => problem.problem_status !== 'ARCHIVED' && !problem.archived_at);
      if (activeProblems.some(problem => problem.problem_status !== 'CLOSED' || problem.workflow_status !== 'COMPLETED')) fail('CUSTOMER_COMPLAINT_ISSUE_OPEN', 409);
      if (complaint.eight_d_status !== 'APPROVED' && activeProblems.some(problem => problem.workflow_code === 'CUSTOMER_8D')) fail('CUSTOMER_8D_APPROVAL_REQUIRED', 409);
      const rows = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP, closed_by_id = ${actor.id}::uuid, closure_note = ${description}, version = version + 1, updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${complaint.id}::uuid RETURNING *`;
      await this.append(tx, organizationId, complaint, actor, 'CLOSED', 'CLOSED', description);
      return rows[0]!;
    });
  }

  async reopen(actor: AdminActor, id: string, input: NoteInput, traceId: string, key?: string) {
    const description = note(input.note);
    return this.mutate(actor, id, input.expectedVersion, 'CLOSURE', 'CUSTOMER_COMPLAINT_REOPENED', { expectedVersion: input.expectedVersion, note: description }, traceId, key, async (tx, organizationId, complaint) => {
      if (!['RESOLVED', 'CLOSED'].includes(complaint.status)) fail('CUSTOMER_COMPLAINT_TRANSITION_INVALID', 409);
      const department = await this.organizations.lockActiveDepartment(tx, organizationId, complaint.responsible_department_id);
      const owner = await tx.user.findFirst({ where: { id: complaint.owner_user_id, organizationId, accountType: 'INTERNAL', status: 'ACTIVE' } });
      if (!department || !owner) fail('CUSTOMER_COMPLAINT_RESPONSIBILITY_INVALID', 409);
      const rows = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET status = 'IN_ANALYSIS', resolution_summary = NULL, resolved_at = NULL, resolved_by_id = NULL, closed_at = NULL, closed_by_id = NULL, closure_note = NULL, version = version + 1, updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${complaint.id}::uuid RETURNING *`;
      await this.append(tx, organizationId, complaint, actor, 'REOPENED', 'IN_ANALYSIS', description);
      return rows[0]!;
    });
  }

  private eightDDto(row: Row) {
    const content = (row.eight_d_content ?? {}) as CustomerComplaintEightDContent;
    return { complaintId: row.id, ...content, version: row.version, status: row.eight_d_status, approvalLevel: row.eight_d_approval_level,
      submittedAt: row.eight_d_submitted_at?.toISOString?.() ?? null, approvedAt: row.eight_d_approved_at?.toISOString?.() ?? null };
  }

  private async legacyEightDWorkflow(tx: AdminTransaction, organizationId: string, complaintId: string, lock = false) {
    const [workflow] = await tx.$queryRaw<LegacyEightDWorkflow[]>(Prisma.sql`
      SELECT p.id AS problem_id, p.report_number, p.version AS problem_version, wi.id AS instance_id,
        wi.workflow_version_id, wi.version AS instance_version, wi.current_node_id,
        (l.removed_at IS NULL AND p.closed_at IS NULL AND p.archived_at IS NULL AND p.status NOT IN ('CLOSED', 'ARCHIVED')
          AND wi.status = 'RUNNING' AND wi.current_node_id IS NOT NULL) AS in_progress
      FROM domain_source_issue_links l
      JOIN problem_indexes p ON p.organization_id = l.organization_id AND p.id = l.problem_index_id
      JOIN workflow_instances wi ON wi.organization_id = p.organization_id AND wi.id = p.workflow_instance_id AND wi.problem_index_id = p.id
      JOIN workflow_definitions wd ON wd.organization_id = wi.organization_id AND wd.id = wi.workflow_definition_id
      WHERE l.organization_id = ${organizationId}::uuid AND l.source_domain = 'customer-quality'
        AND l.source_type = 'customer-complaint' AND l.source_id = ${complaintId}::uuid AND wd.code = 'CUSTOMER_8D'
        AND p.domain_code = l.source_domain AND p.source_type = l.source_type
        AND NOT EXISTS (SELECT 1 FROM customer_eight_d_reports report WHERE report.organization_id = p.organization_id AND report.problem_id = p.id)
      ORDER BY (l.removed_at IS NULL) DESC, l.linked_at DESC, l.id DESC LIMIT 1 ${lock ? Prisma.sql`FOR UPDATE OF p, wi` : Prisma.empty}`);
    return workflow;
  }

  private isEightDInProgress(workflow: LegacyEightDWorkflow | undefined, complaint: Row) {
    return workflow?.in_progress === true && !complaint.archived_at &&
      !['CLOSED', 'ARCHIVED'].includes(complaint.status) && complaint.eight_d_status !== 'APPROVED';
  }

  private assertEightDInProgress(workflow: LegacyEightDWorkflow | undefined, complaint: Row) {
    if (!workflow) this.noLegacyEightD(complaint);
    if (!this.isEightDInProgress(workflow, complaint)) fail('CUSTOMER_8D_HISTORY_READ_ONLY', 409);
  }

  private noLegacyEightD(complaint: Row): never {
    fail(complaint.ledger_status === null ? 'CUSTOMER_8D_REQUIRES_FORMAL_ISSUE' : 'CUSTOMER_LEDGER_ROUTE_REQUIRED', 409);
  }

  private async assertEightDComplaintScope(tx: AdminTransaction, actor: AdminActor, organizationId: string, complaint: Row | undefined): Promise<Row> {
    if (!complaint) fail('CUSTOMER_COMPLAINT_NOT_FOUND', 404);
    if (complaint.ledger_status !== null) {
      await assertAdminAccess(tx, actor, organizationId, 'customer-quality:complaints:read');
      if ((await this.organizations.lookup(organizationId, tx))?.type !== 'INTERNAL') fail('ORGANIZATION_SCOPE_DENIED', 403);
    }
    return complaint;
  }

  private async lockEightDComplaint(tx: AdminTransaction, actor: AdminActor, organizationId: string, id: string, expectedVersion?: number) {
    const [row] = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid FOR UPDATE`;
    const complaint = await this.assertEightDComplaintScope(tx, actor, organizationId, row);
    if (expectedVersion !== undefined && complaint.version !== expectedVersion) fail('CONCURRENCY_CONFLICT', 409);
    return complaint;
  }

  private async eightDApprovalLevel(tx: AdminTransaction, organizationId: string, workflowVersionId: string) {
    const approval = await tx.workflowNode.findFirst({ where: { organizationId, workflowVersionId, type: 'APPROVAL' }, orderBy: { id: 'asc' } });
    const approvalLevel = approval ? jsonObject(approval.config).approvalLevel : null;
    return typeof approvalLevel === 'string' ? approvalLevel : null;
  }

  async eightD(actor: AdminActor, id: string) {
    const organizationId = this.scope(actor); id = validUuid(id);
    return this.prisma.$transaction(async (tx) => {
      await assertActiveAuthentication(tx, actor);
      const permissions = await assertAdminAccess(tx, actor, organizationId, 'customer-quality:complaints:read');
      const [source] = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid`;
      const row = await this.assertEightDComplaintScope(tx, actor, organizationId, source);
      const workflow = await this.legacyEightDWorkflow(tx, organizationId, id);
      if (!workflow && row.eight_d_version === 0 && row.eight_d_status === 'DRAFT') this.noLegacyEightD(row);
      const legacyWorkflowActive = this.isEightDInProgress(workflow, row);
      const writable = legacyWorkflowActive && permissions.includes('customer-quality:complaints:write');
      const draft = row.eight_d_status === 'DRAFT';
      const independentReviewer = row.eight_d_status === 'SUBMITTED' && row.eight_d_submitted_by_id !== actor.id;
      let canSubmit = false;
      let canApprove = false;
      if (workflow && writable && this.runtime && (draft || independentReviewer)) {
        const problem = await readWorkflowProblem(tx, organizationId, workflow.problem_id, workflow.instance_id);
        const instance = await tx.workflowInstance.findFirst({ where: { id: workflow.instance_id, organizationId, problemIndexId: workflow.problem_id } });
        if (problem && instance) {
          const { allowedActions } = await workflowCapabilities(tx, actor, problem, instance, 'customer-quality:complaints:write');
          canSubmit = draft && allowedActions.includes('SUBMIT');
          canApprove = independentReviewer && allowedActions.includes('APPROVE');
        }
      }
      return { ...this.eightDDto(row), problemId: workflow?.problem_id ?? null, reportNumber: workflow?.report_number ?? null,
        workflowInstanceId: workflow?.instance_id ?? null, eightDVersion: row.eight_d_version,
        submittedById: row.eight_d_submitted_by_id, approvedById: row.eight_d_approved_by_id,
        legacyWorkflowActive, canSaveDraft: writable && draft, canSubmit, canApprove };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async saveEightD(actor: AdminActor, id: string, input: { expectedVersion: number; content: unknown }, traceId: string, key?: string) {
    let content: CustomerComplaintEightDContent;
    try { content = validateEightDContent(input.content, 'DRAFT'); } catch { fail('CUSTOMER_8D_INPUT_INVALID', 400); }
    const organizationId = this.scope(actor); const complaintId = validUuid(id);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'CUSTOMER_COMPLAINT_8D_DRAFT_SAVED', payload: { id: complaintId, ...input }, permission: 'customer-quality:complaints:write', isolationLevel: 'ReadCommitted' }, async (tx) => {
      const lockedWorkflow = await this.legacyEightDWorkflow(tx, organizationId, complaintId, true);
      const complaint = await this.lockEightDComplaint(tx, actor, organizationId, complaintId);
      const workflow = await this.legacyEightDWorkflow(tx, organizationId, complaintId);
      this.assertEightDInProgress(workflow, complaint);
      if (workflow!.instance_id !== lockedWorkflow?.instance_id || complaint.version !== input.expectedVersion) fail('CONCURRENCY_CONFLICT', 409);
      if (complaint.eight_d_status !== 'DRAFT') fail('CUSTOMER_8D_LOCKED', 409);
      const approvalLevel = await this.eightDApprovalLevel(tx, organizationId, workflow!.workflow_version_id);
      const [row] = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET eight_d_content = ${JSON.stringify(content)}::jsonb, eight_d_version = eight_d_version + 1, eight_d_approval_level = ${approvalLevel}, version = version + 1, updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${complaint.id}::uuid AND version = ${input.expectedVersion} RETURNING *`;
      await this.audit.record({ organizationId: complaint.organization_id, actorUserId: actor.id, action: 'CUSTOMER_COMPLAINT_8D_DRAFT_SAVED', resourceType: 'CustomerComplaint8D', resourceId: complaintId, outcome: 'SUCCESS', traceId, metadata: { version: row!.version, eightDVersion: row!.eight_d_version } }, tx);
      return this.eightDDto(row!);
    }, undefined, async tx => { await this.lockEightDComplaint(tx, actor, organizationId, complaintId); });
  }

  private async runLegacyEightDAction(actor: AdminActor, complaintId: string, action: 'SUBMIT' | 'APPROVE',
    commandPayload: { complaintId: string; expectedVersion: number; note?: string }, traceId: string, key: string | undefined,
    mutate: (organizationId: string, workflow: LegacyEightDWorkflow) => WorkflowDomainMutation) {
    const organizationId = this.scope(actor);
    return this.prisma.$transaction(async (tx) => {
      await assertActiveAuthentication(tx, actor);
      await assertAdminAccess(tx, actor, organizationId, 'customer-quality:complaints:write');
      const [source] = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE id = ${complaintId}::uuid AND organization_id = ${organizationId}::uuid`;
      const complaint = await this.assertEightDComplaintScope(tx, actor, organizationId, source);
      if (!key || !/^[a-zA-Z0-9._:-]{8,128}$/.test(key)) fail('IDEMPOTENCY_KEY_REQUIRED', 400);
      const lock = `workflow:${organizationId}:${actor.id}:${key}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))::text`;
      const receipt = await tx.workflowMutation.findUnique({ where: { organizationId_actorUserId_key: { organizationId, actorUserId: actor.id, key } } });
      const workflow = await this.legacyEightDWorkflow(tx, organizationId, complaintId);
      if (!workflow) this.noLegacyEightD(complaint);
      if (receipt) {
        if (receipt.instanceId !== workflow.instance_id || receipt.action !== action) fail('IDEMPOTENCY_REPLAY', 409);
      } else this.assertEightDInProgress(workflow, complaint);
      if (!this.runtime) fail('CUSTOMER_8D_WORKFLOW_CONFIGURATION_REQUIRED', 409);
      await this.runtime.submitAction({ organizationId, actor, problemIndexId: workflow.problem_id,
        workflowVersionId: receipt?.workflowVersionId ?? workflow.workflow_version_id,
        expectedProblemVersion: receipt ? Number(jsonObject(receipt.response).problemVersion) - 1 : workflow.problem_version,
        idempotencyKey: key, traceId, instanceId: workflow.instance_id, currentNodeId: receipt?.nodeId ?? workflow.current_node_id!,
        expectedVersion: receipt ? receipt.instanceVersion - 1 : workflow.instance_version, action, commandPayload,
      }, tx, mutate(organizationId, workflow), async (tx, { replay }) => {
        await assertAdminAccess(tx, actor, organizationId, 'customer-quality:complaints:write');
        const currentComplaint = await this.lockEightDComplaint(tx, actor, organizationId, complaintId);
        const currentWorkflow = await this.legacyEightDWorkflow(tx, organizationId, complaintId);
        if (currentWorkflow?.instance_id !== workflow.instance_id) fail('CONCURRENCY_CONFLICT', 409);
        if (!replay) this.assertEightDInProgress(currentWorkflow, currentComplaint);
      }, undefined, 'customer-quality:complaints:write');
      const [current] = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE id = ${complaintId}::uuid AND organization_id = ${organizationId}::uuid`;
      return this.eightDDto(current!);
    }, { isolationLevel: 'ReadCommitted' });
  }

  async submitEightD(actor: AdminActor, id: string, input: { expectedVersion: number; content: unknown }, traceId: string, key?: string) {
    let content: CustomerComplaintEightDContent;
    try { content = validateEightDContent(input.content, 'SUBMIT'); } catch (error) { fail((error as Error).message === 'CUSTOMER_8D_SUBMISSION_INCOMPLETE' ? 'CUSTOMER_8D_SUBMISSION_INCOMPLETE' : 'CUSTOMER_8D_INPUT_INVALID', 400); }
    const complaintId = validUuid(id);
    return this.runLegacyEightDAction(actor, complaintId, 'SUBMIT', { complaintId, expectedVersion: input.expectedVersion }, traceId, key, (organizationId, workflow) => async (tx) => {
      const complaint = await this.lockEightDComplaint(tx, actor, organizationId, complaintId, input.expectedVersion);
      if (complaint.eight_d_status !== 'DRAFT') fail('CUSTOMER_8D_LOCKED', 409);
      const evidence = await this.files.readEvidence(tx, actor, [{ resource: { resourceType: 'CustomerComplaint', resourceId: complaintId }, fileIds: content.verificationEvidenceFileIds }]);
      if (evidence.length !== content.verificationEvidenceFileIds.length || evidence.some((file) => !file.downloadable)) fail('CUSTOMER_8D_EVIDENCE_INVALID', 409);
      const approvalLevel = await this.eightDApprovalLevel(tx, organizationId, workflow.workflow_version_id);
      await tx.$executeRaw`UPDATE customer_quality_complaints SET eight_d_content = ${JSON.stringify(content)}::jsonb, eight_d_version = eight_d_version + 1, eight_d_status = 'SUBMITTED', eight_d_approval_level = ${approvalLevel}, eight_d_submitted_at = CURRENT_TIMESTAMP, eight_d_submitted_by_id = ${actor.id}::uuid, version = version + 1, updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${complaintId}::uuid AND version = ${input.expectedVersion}`;
    });
  }

  async approveEightD(actor: AdminActor, id: string, input: { expectedVersion: number; note: string }, traceId: string, key?: string) {
    const noteText = note(input.note, 2000);
    const complaintId = validUuid(id);
    return this.runLegacyEightDAction(actor, complaintId, 'APPROVE', { complaintId, expectedVersion: input.expectedVersion, note: noteText }, traceId, key, (organizationId) => async (tx) => {
      const complaint = await this.lockEightDComplaint(tx, actor, organizationId, complaintId, input.expectedVersion);
      if (complaint.eight_d_status !== 'SUBMITTED') fail('CUSTOMER_8D_APPROVAL_INVALID', 409);
      if (complaint.eight_d_submitted_by_id === actor.id) fail('CUSTOMER_8D_INDEPENDENT_APPROVAL_REQUIRED', 403);
      const content = complaint.eight_d_content as CustomerComplaintEightDContent;
      const evidence = await this.files.readEvidence(tx, actor, [{ resource: { resourceType: 'CustomerComplaint', resourceId: complaintId }, fileIds: content.verificationEvidenceFileIds }]);
      if (evidence.length !== content.verificationEvidenceFileIds.length || evidence.some((file) => !file.downloadable)) fail('CUSTOMER_8D_EVIDENCE_INVALID', 409);
      await tx.$executeRaw`UPDATE customer_quality_complaints SET eight_d_status = 'APPROVED', eight_d_approved_at = CURRENT_TIMESTAMP, eight_d_approved_by_id = ${actor.id}::uuid, version = version + 1, updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${complaintId}::uuid AND version = ${input.expectedVersion}`;
      await this.audit.record({ organizationId, actorUserId: actor.id, action: 'CUSTOMER_COMPLAINT_8D_APPROVED', resourceType: 'CustomerComplaint8D', resourceId: complaintId, outcome: 'SUCCESS', traceId, metadata: { approvalLevel: complaint.eight_d_approval_level, note: noteText, version: complaint.version + 1 } }, tx);
    });
  }
}
