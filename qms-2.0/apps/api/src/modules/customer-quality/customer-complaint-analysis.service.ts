import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AdminMutationService, adminPermissions, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { canReadEmployeeNumber, projectEmployeeNumber } from '../../common/security/employee-number.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { FileLifecycleService } from '../file-management/file-lifecycle.service.js';
import type { FileResourceAction } from '../file-management/file-resource-access.js';
import { OrganizationService } from '../organization/organization.service.js';
import { CustomerComplaintLedgerService } from './customer-complaint-ledger.service.js';
import { LEDGER_PERMISSIONS, ledgerDisplayStatus, type CustomerLedgerCase } from './customer-complaint-ledger.types.js';
import { ANALYSIS_PERMISSIONS, ANALYSIS_RESOURCE_TYPE, analysisContent, analysisFail, assertAnalysisTransfer, assertAnalysisWriter, faeAnalysisStatus, type AnalysisAssignmentInput, type AnalysisContent, type AnalysisSaveInput, type AnalysisSection, type AnalysisSnapshot } from './customer-complaint-analysis.types.js';
import type { AssignedCustomerFaeTaskDto, CustomerAnalysisCandidatesQueryDto } from './customer-complaint-analysis.dto.js';

type StoredAnalysis = Omit<AnalysisSnapshot, keyof AnalysisContent | 'faeStatus' | 'updatedAt'> & { content: AnalysisContent; updatedAt: Date };
const columns = Prisma.sql`id, organization_id AS "organizationId", complaint_id AS "complaintId", section,
  assignee_user_id AS "assigneeUserId", assignee_assignment_id AS "assigneeAssignmentId", department_id AS "departmentId",
  content, version, updated_by_user_id AS "updatedByUserId", updated_at AS "updatedAt"`;
const uuid = (id: string) => { if (!isUUID(id)) analysisFail('CUSTOMER_ANALYSIS_INPUT_INVALID'); return id; };
const version = (value: number, minimum = 1) => { if (!Number.isSafeInteger(value) || value < minimum || value > 2147483647) analysisFail('CUSTOMER_ANALYSIS_INPUT_INVALID'); };
const sectionValue = (value: string): AnalysisSection => { if (value !== 'FAE' && value !== 'SUPPLIER') analysisFail('CUSTOMER_ANALYSIS_SECTION_INVALID'); return value; };

@Injectable()
export class CustomerComplaintAnalysisService {
  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService, private readonly audit: AuditLogService,
    private readonly files: FileLifecycleService, private readonly organizations: OrganizationService, private readonly ledger: CustomerComplaintLedgerService) {}

  private scope(actor: AdminActor, write = true) {
    const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
    if (actor.accountType !== 'INTERNAL' || (write && organizationId !== actor.organizationId)) analysisFail('ORGANIZATION_SCOPE_DENIED', 403);
    return organizationId;
  }

  // This unlocked lookup only locates the source; the public ledger lock must precede the analysis lock.
  private async locate(tx: AdminTransaction, id: string) {
    const [row] = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses WHERE id = ${uuid(id)}::uuid`);
    if (!row) analysisFail('CUSTOMER_ANALYSIS_NOT_FOUND', 404);
    return row;
  }

  private async lock(tx: AdminTransaction, actor: AdminActor, id: string, write: boolean) {
    // FileLifecycle reauthenticates with NO KEY UPDATE; take it before source/session locks, never upgrade SHARE later.
    await assertActiveAuthentication(tx, actor);
    const located = await this.locate(tx, id);
    if (located.organizationId !== this.scope(actor, write)) analysisFail('ORGANIZATION_SCOPE_DENIED', 403);
    const source = await this.ledger.readCase(tx, actor, located.complaintId, write ? 'analysis' : 'read');
    const [row] = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses WHERE id = ${id}::uuid ${write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`);
    if (!row || row.complaintId !== source.id || row.organizationId !== source.organizationId) analysisFail('CUSTOMER_ANALYSIS_NOT_FOUND', 404);
    return { row, source };
  }

  private async candidate(tx: AdminTransaction, organizationId: string, userId: string, assignmentId: string, section: AnalysisSection) {
    uuid(userId); uuid(assignmentId);
    const user = await tx.user.findFirst({ where: { id: userId, organizationId, accountType: 'INTERNAL', status: 'ACTIVE' }, select: { id: true, username: true, fullName: true } });
    const assignment = (await this.organizations.currentAssignments(userId, organizationId, new Date(), tx)).find(item => item.id === assignmentId);
    const permissions = user && assignment ? await adminPermissions(tx, userId, organizationId) : [];
    if (!user || !assignment?.department || [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, ANALYSIS_PERMISSIONS[section]].some(code => !permissions.includes(code))) analysisFail('CUSTOMER_ANALYSIS_CANDIDATE_INVALID', 403);
    return { userId, username: user.username, fullName: user.fullName, assignmentId, departmentId: assignment.department.id, departmentName: assignment.department.name, positionName: assignment.position.name };
  }

  private async writer(tx: AdminTransaction, actor: AdminActor, row: StoredAnalysis, source: Pick<CustomerLedgerCase, 'organizationId' | 'status'>) {
    if (actor.id !== row.assigneeUserId) analysisFail('CUSTOMER_ANALYSIS_ASSIGNEE_REQUIRED', 403);
    await assertAdminAccess(tx, actor, source.organizationId, [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, ANALYSIS_PERMISSIONS[row.section]]);
    const current = await this.candidate(tx, source.organizationId, actor.id, row.assigneeAssignmentId, row.section);
    assertAnalysisWriter(actor.id, row.assigneeUserId, current.departmentId === row.departmentId, source.status);
  }

  private async dispatcher(tx: AdminTransaction, actor: AdminActor, source: CustomerLedgerCase) {
    this.scope(actor);
    if (source.status !== 'FOLLOWING') analysisFail('CUSTOMER_ANALYSIS_SOURCE_CLOSED', 409);
    if (source.qualityEngineerId !== actor.id || !source.qualityEngineerAssignmentId) analysisFail('CUSTOMER_ANALYSIS_ENGINEER_REQUIRED', 403);
    const assignments = await this.organizations.currentAssignments(actor.id, source.organizationId, new Date(), tx);
    if (!assignments.some(item => item.id === source.qualityEngineerAssignmentId && item.department !== null)) analysisFail('CUSTOMER_ANALYSIS_ENGINEER_REQUIRED', 403);
    await assertAdminAccess(tx, actor, source.organizationId, (source.responsibilityStage ?? source.stage) === 'NEW_PRODUCT'
      ? [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, LEDGER_PERMISSIONS.project] : [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write]);
  }

  private async staleAssignment(tx: AdminTransaction, row: StoredAnalysis) {
    try {
      return (await this.candidate(tx, row.organizationId, row.assigneeUserId, row.assigneeAssignmentId, row.section)).departmentId !== row.departmentId;
    } catch (error) {
      if (error instanceof HttpException && (error.getResponse() as { code: string }).code === 'CUSTOMER_ANALYSIS_CANDIDATE_INVALID') return true;
      throw error;
    }
  }

  private plain(row: StoredAnalysis): AnalysisSnapshot {
    const content = { ...analysisContent({}, row.section), ...row.content };
    return { id: row.id, organizationId: row.organizationId, complaintId: row.complaintId, section: row.section,
      assigneeUserId: row.assigneeUserId, assigneeAssignmentId: row.assigneeAssignmentId, departmentId: row.departmentId,
      version: row.version, ...content, faeStatus: row.section === 'FAE' ? faeAnalysisStatus(content.text, 0) : null,
      updatedByUserId: row.updatedByUserId, updatedAt: row.updatedAt.toISOString() };
  }

  private async project(tx: AdminTransaction, actor: AdminActor, row: StoredAnalysis): Promise<AnalysisSnapshot> {
    const result = this.plain(row);
    if (result.fileIds.length) {
      const evidence = await this.files.readEvidence(tx, actor, [{ resource: { resourceType: ANALYSIS_RESOURCE_TYPE, resourceId: row.id }, fileIds: result.fileIds }]);
      if (row.section === 'FAE') result.faeStatus = faeAnalysisStatus(result.text, evidence.filter(file => file.downloadable).length);
    }
    return result;
  }

  async snapshot(tx: AdminTransaction, actor: AdminActor, complaintId: string) {
    const organizationId = this.scope(actor, false); uuid(complaintId);
    await assertActiveAuthentication(tx, actor);
    await this.ledger.readCase(tx, actor, complaintId, 'read');
    const rows = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses WHERE complaint_id = ${complaintId}::uuid AND organization_id = ${organizationId}::uuid ORDER BY id FOR SHARE`);
    const snapshots = [];
    for (const row of rows) snapshots.push(await this.project(tx, actor, row));
    let canDispatch = false;
    try { await this.dispatcher(tx, actor, await this.ledger.readCase(tx, actor, complaintId, 'analysis')); canDispatch = true; }
    catch (error) {
      if (!(error instanceof HttpException) || !['CUSTOMER_ANALYSIS_ENGINEER_REQUIRED', 'CUSTOMER_ANALYSIS_SOURCE_CLOSED',
        'CUSTOMER_LEDGER_ARCHIVED', 'ORGANIZATION_SCOPE_DENIED', 'FEATURE_PERMISSION_DENIED'].includes((error.getResponse() as { code: string }).code)) throw error;
    }
    const fae = rows.find(row => row.section === 'FAE');
    const canRecoverAssignment = canDispatch && !!fae && (await adminPermissions(tx, actor.id, organizationId)).includes(LEDGER_PERMISSIONS.reassign)
      && await this.staleAssignment(tx, fae);
    return { complaintId, canDispatch, canRecoverAssignment, fae: snapshots.find(row => row.section === 'FAE') ?? null, supplier: snapshots.find(row => row.section === 'SUPPLIER') ?? null };
  }

  summary(actor: AdminActor, complaintId: string) {
    return this.prisma.$transaction(tx => this.snapshot(tx, actor, complaintId), { isolationLevel: 'ReadCommitted' });
  }

  async history(actor: AdminActor, id: string) {
    return this.prisma.$transaction(async tx => {
      const { row } = await this.lock(tx, actor, id, false);
      return tx.$queryRaw<{ id: string; action: string; snapshot: AnalysisSnapshot }[]>`SELECT id, action, snapshot FROM customer_complaint_analysis_history WHERE analysis_id = ${row.id}::uuid AND organization_id = ${row.organizationId}::uuid ORDER BY version`;
    }, { isolationLevel: 'ReadCommitted' });
  }

  async candidates(actor: AdminActor, complaintId: string, rawSection: string, recoverStale?: boolean, query: Pick<CustomerAnalysisCandidatesQueryDto, 'search' | 'limit' | 'offset'> = {}) {
    const section = sectionValue(rawSection); const organizationId = this.scope(actor); uuid(complaintId);
    if (recoverStale !== undefined && typeof recoverStale !== 'boolean' || recoverStale && section !== 'FAE') analysisFail('CUSTOMER_ANALYSIS_INPUT_INVALID');
    return this.prisma.$transaction(async tx => {
      const source = await this.ledger.readCase(tx, actor, complaintId, 'analysis');
      const [existing] = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses WHERE complaint_id = ${complaintId}::uuid AND section = ${section} AND organization_id = ${organizationId}::uuid FOR SHARE`);
      let departmentId: string | undefined;
      if (recoverStale) {
        await this.dispatcher(tx, actor, source);
        await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.reassign);
        if (!existing || !await this.staleAssignment(tx, existing)) analysisFail('CUSTOMER_ANALYSIS_RECOVERY_NOT_REQUIRED', 409);
      }
      else if (existing && section === 'FAE') { await this.writer(tx, actor, existing, source); departmentId = existing.departmentId; }
      else await this.dispatcher(tx, actor, source);
      const search = query.search?.trim();
      const revealEmployeeNumber = canReadEmployeeNumber(await adminPermissions(tx, actor.id, organizationId));
      const users = await tx.user.findMany({ where: { organizationId, accountType: 'INTERNAL', status: 'ACTIVE',
        ...(search ? { OR: [...(revealEmployeeNumber ? [{ username: { contains: search, mode: 'insensitive' as const } }] : []), { fullName: { contains: search, mode: 'insensitive' as const } }] } : {}) }, select: { id: true }, orderBy: { id: 'asc' } });
      const result = [];
      for (const user of users) {
        const permissions = await adminPermissions(tx, user.id, organizationId);
        if ([LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, ANALYSIS_PERMISSIONS[section]].some(code => !permissions.includes(code))) continue;
        for (const assignment of await this.organizations.currentAssignments(user.id, organizationId, new Date(), tx)) {
          if (!assignment.department || departmentId && assignment.department.id !== departmentId) continue;
          const candidate = await this.candidate(tx, organizationId, user.id, assignment.id, section);
          result.push({ ...candidate, username: projectEmployeeNumber(candidate.username, revealEmployeeNumber) });
        }
      }
      return result.slice(query.offset ?? 0, query.limit === undefined ? undefined : (query.offset ?? 0) + query.limit);
    }, { isolationLevel: 'ReadCommitted' });
  }

  async listFAETasks(actor: AdminActor) {
    const organizationId = this.scope(actor);
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor);
      await assertAdminAccess(tx, actor, organizationId, [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, ANALYSIS_PERMISSIONS.FAE]);
      const rows = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses WHERE organization_id = ${organizationId}::uuid AND assignee_user_id = ${actor.id}::uuid AND section = 'FAE' ORDER BY complaint_id, id`);
      const tasks = [];
      for (const entry of rows) {
        const { row, source } = await this.lock(tx, actor, entry.id, false);
        if (row.assigneeUserId !== actor.id || source.status !== 'FOLLOWING') continue;
        const appointments = await this.organizations.currentAssignments(actor.id, organizationId, new Date(), tx);
        if (!appointments.some(item => item.id === row.assigneeAssignmentId && item.department?.id === row.departmentId)) continue;
        tasks.push({ kind: 'CUSTOMER_COMPLAINT_FAE' as const, analysis: await this.project(tx, actor, row) });
      }
      return tasks;
    }, { isolationLevel: 'ReadCommitted' });
  }

  async listAssignedFAETasks(actor: AdminActor) {
    const organizationId = this.scope(actor);
    return this.prisma.$transaction(async tx => {
      const { user } = await assertActiveAuthentication(tx, actor);
      if (user.organizationId !== organizationId || user.accountType !== 'INTERNAL' || user.organization.type !== 'INTERNAL') analysisFail('ORGANIZATION_SCOPE_DENIED', 403);
      const required = [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, ANALYSIS_PERMISSIONS.FAE];
      const granted = await adminPermissions(tx, actor.id, organizationId);
      if (required.some(code => !granted.includes(code))) return [];
      const rows = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses
        WHERE organization_id = ${organizationId}::uuid AND assignee_user_id = ${actor.id}::uuid AND section = 'FAE' ORDER BY complaint_id, id`);
      const tasks = [];
      for (const entry of rows) {
        const source = await this.lockComplaintFacts(tx, organizationId, entry.complaintId);
        if (!source || source.archivedAt || source.status === 'ARCHIVED' || ledgerDisplayStatus(source.ledgerStatus, source.status) !== 'FOLLOWING') continue;
        const [row] = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses
          WHERE id = ${entry.id}::uuid AND organization_id = ${organizationId}::uuid AND assignee_user_id = ${actor.id}::uuid FOR SHARE`);
        if (!row) continue;
        const appointments = await this.organizations.currentAssignments(actor.id, organizationId, new Date(), tx);
        if (!appointments.some(item => item.id === row.assigneeAssignmentId && item.department?.id === row.departmentId)) continue;
        if ((await this.project(tx, actor, row)).faeStatus !== 'NOT_ANALYSED') continue;
        tasks.push({ id: row.id, complaintId: row.complaintId, complaintNumber: source.complaintNumber });
      }
      await assertAdminAccess(tx, actor, organizationId, required);
      return tasks;
    }, { isolationLevel: 'ReadCommitted' });
  }

  async readAssignedFAETask(actor: AdminActor, id: string): Promise<AssignedCustomerFaeTaskDto> {
    const organizationId = this.scope(actor); uuid(id);
    return this.prisma.$transaction(async tx => {
      const { user } = await assertActiveAuthentication(tx, actor);
      if (user.organizationId !== organizationId || user.accountType !== 'INTERNAL' || user.organization.type !== 'INTERNAL') analysisFail('ORGANIZATION_SCOPE_DENIED', 403);
      await assertAdminAccess(tx, actor, organizationId, [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, ANALYSIS_PERMISSIONS.FAE]);
      const [located] = await tx.$queryRaw<{ complaintId: string }[]>`SELECT complaint_id AS "complaintId" FROM customer_complaint_analyses
        WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid AND section = 'FAE' AND assignee_user_id = ${actor.id}::uuid`;
      if (!located) analysisFail('CUSTOMER_ANALYSIS_NOT_FOUND', 404);
      const source = await this.lockComplaintFacts(tx, organizationId, located.complaintId);
      const status = source && ledgerDisplayStatus(source.ledgerStatus, source.status);
      if (!source || source.archivedAt || source.status === 'ARCHIVED' || status !== 'FOLLOWING') analysisFail('CUSTOMER_ANALYSIS_NOT_FOUND', 404);
      const [row] = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses
        WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid AND complaint_id = ${located.complaintId}::uuid
          AND section = 'FAE' AND assignee_user_id = ${actor.id}::uuid FOR SHARE`);
      if (!row) analysisFail('CUSTOMER_ANALYSIS_NOT_FOUND', 404);
      await this.writer(tx, actor, row, { organizationId, status });
      const { faeStatus, complaintId, version, text, completedOn, failedPart, failedMaterialCode, supplierAnalysisRequired, fileIds } = await this.project(tx, actor, row);
      if (faeStatus !== 'NOT_ANALYSED') analysisFail('CUSTOMER_ANALYSIS_NOT_FOUND', 404);
      await this.writer(tx, actor, row, { organizationId, status });
      return { complaintNumber: source.complaintNumber, defectDescription: source.defectDescription,
        analysis: { id: row.id, complaintId, version, text, completedOn, failedPart, failedMaterialCode, supplierAnalysisRequired, fileIds } };
    }, { isolationLevel: 'ReadCommitted' });
  }

  private async lockComplaintFacts(tx: AdminTransaction, organizationId: string, complaintId: string) {
    const [source] = await tx.$queryRaw<{ complaintNumber: string; defectDescription: string | null; status: string; ledgerStatus: string | null; archivedAt: Date | null }[]>`
      SELECT complaint_number AS "complaintNumber", defect_description AS "defectDescription", status, ledger_status AS "ledgerStatus", archived_at AS "archivedAt"
      FROM customer_quality_complaints WHERE organization_id = ${organizationId}::uuid AND id = ${complaintId}::uuid AND deleted_at IS NULL FOR SHARE`;
    return source;
  }

  async assign(actor: AdminActor, complaintId: string, rawSection: string, input: AnalysisAssignmentInput, traceId: string, key?: string) {
    const section = sectionValue(rawSection); const organizationId = this.scope(actor); uuid(complaintId); version(input.expectedVersion, 0);
    uuid(input.assigneeUserId); uuid(input.assigneeAssignmentId);
    if (input.recoverStale !== undefined && typeof input.recoverStale !== 'boolean' || input.recoverStale && section !== 'FAE') analysisFail('CUSTOMER_ANALYSIS_INPUT_INVALID');
    const permission = [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, ...(input.recoverStale ? [LEDGER_PERMISSIONS.reassign] : [])];
    const authorize = async (tx: AdminTransaction) => {
      const source = await this.ledger.readCase(tx, actor, complaintId, 'analysis'); await this.dispatcher(tx, actor, source);
      if (input.recoverStale) {
        await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.reassign);
        await this.candidate(tx, organizationId, input.assigneeUserId, input.assigneeAssignmentId, section);
      }
    };
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'CUSTOMER_ANALYSIS_ASSIGNED', payload: { complaintId, section, ...input }, permission, isolationLevel: 'ReadCommitted' }, async tx => {
      const [existing] = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses WHERE organization_id = ${organizationId}::uuid AND complaint_id = ${complaintId}::uuid AND section = ${section} FOR UPDATE`);
      if ((existing?.version ?? 0) !== input.expectedVersion) analysisFail('CONCURRENCY_CONFLICT', 409);
      // Only new writes require stale ownership; a receipt replay still rechecks all current authority.
      if (input.recoverStale) {
        if (!existing || !await this.staleAssignment(tx, existing)) analysisFail('CUSTOMER_ANALYSIS_RECOVERY_NOT_REQUIRED', 409);
      } else if (existing && section === 'FAE') analysisFail('CUSTOMER_ANALYSIS_TRANSFER_REQUIRED', 409);
      const target = await this.candidate(tx, organizationId, input.assigneeUserId, input.assigneeAssignmentId, section);
      const id = existing?.id ?? randomUUID();
      if (existing) {
        const changed = await tx.$executeRaw`UPDATE customer_complaint_analyses SET assignee_user_id = ${target.userId}::uuid, assignee_assignment_id = ${target.assignmentId}::uuid, department_id = ${target.departmentId}::uuid,
          version = version + 1, updated_by_user_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${id}::uuid AND version = ${input.expectedVersion}`;
        if (changed !== 1) analysisFail('CONCURRENCY_CONFLICT', 409);
      }
      else await tx.$executeRaw`INSERT INTO customer_complaint_analyses (id, organization_id, complaint_id, section, assignee_user_id, assignee_assignment_id, department_id, updated_by_user_id)
        VALUES (${id}::uuid, ${organizationId}::uuid, ${complaintId}::uuid, ${section}, ${target.userId}::uuid, ${target.assignmentId}::uuid, ${target.departmentId}::uuid, ${actor.id}::uuid)`;
      await authorize(tx);
      const currentTarget = await this.candidate(tx, organizationId, target.userId, target.assignmentId, section);
      if (currentTarget.departmentId !== target.departmentId) analysisFail('CONCURRENCY_CONFLICT', 409);
      return this.record(tx, actor, await this.locate(tx, id), 'ASSIGNED', traceId);
    }, authorize);
  }

  async transfer(actor: AdminActor, id: string, input: AnalysisAssignmentInput, traceId: string, key?: string) {
    const organizationId = this.scope(actor); uuid(id); uuid(input.assigneeUserId); uuid(input.assigneeAssignmentId); version(input.expectedVersion);
    const authorize = async (tx: AdminTransaction) => { const { row, source } = await this.lock(tx, actor, id, true); await this.writer(tx, actor, row, source); };
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'CUSTOMER_ANALYSIS_TRANSFERRED', payload: { id, ...input }, permission: [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, ANALYSIS_PERMISSIONS.FAE], isolationLevel: 'ReadCommitted' }, async tx => {
      const { row, source } = await this.lock(tx, actor, id, true);
      if (row.version !== input.expectedVersion) analysisFail('CONCURRENCY_CONFLICT', 409);
      const target = await this.candidate(tx, organizationId, input.assigneeUserId, input.assigneeAssignmentId, 'FAE');
      assertAnalysisTransfer(row.section, row.departmentId, target.departmentId);
      await this.writer(tx, actor, row, await this.ledger.readCase(tx, actor, source.id, 'analysis'));
      const changed = await tx.$executeRaw`UPDATE customer_complaint_analyses SET assignee_user_id = ${target.userId}::uuid, assignee_assignment_id = ${target.assignmentId}::uuid, department_id = ${target.departmentId}::uuid,
        version = version + 1, updated_by_user_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${id}::uuid AND version = ${input.expectedVersion}`;
      if (changed !== 1) analysisFail('CONCURRENCY_CONFLICT', 409);
      const currentTarget = await this.candidate(tx, organizationId, target.userId, target.assignmentId, 'FAE');
      if (currentTarget.departmentId !== target.departmentId) analysisFail('CONCURRENCY_CONFLICT', 409);
      assertAnalysisTransfer(row.section, row.departmentId, currentTarget.departmentId);
      return this.record(tx, actor, await this.locate(tx, id), 'TRANSFERRED', traceId);
    }, authorize);
  }

  async save(actor: AdminActor, id: string, input: AnalysisSaveInput, traceId: string, key?: string, requiredSection?: AnalysisSection) {
    const organizationId = this.scope(actor); uuid(id); version(input.expectedVersion);
    const authorize = async (tx: AdminTransaction) => {
      const { row, source } = await this.lock(tx, actor, id, true);
      if (requiredSection && row.section !== requiredSection) analysisFail('CUSTOMER_ANALYSIS_SECTION_INVALID');
      await this.writer(tx, actor, row, source);
    };
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'CUSTOMER_ANALYSIS_SAVED', payload: { id, requiredSection, ...input }, permission: [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write], isolationLevel: 'ReadCommitted' }, async tx => {
      const { row } = await this.lock(tx, actor, id, true);
      if (row.version !== input.expectedVersion) analysisFail('CONCURRENCY_CONFLICT', 409);
      const { organizationId: _scope, ...body } = input as AnalysisSaveInput & { organizationId?: string };
      const content = analysisContent(body, row.section);
      // File authorization never calls assertAttachable: only the content mutation validates file evidence.
      if (content.fileIds.length) await this.files.assertAttachable(tx, actor, { resourceType: ANALYSIS_RESOURCE_TYPE, resourceId: id }, content.fileIds);
      await authorize(tx);
      const changed = await tx.$executeRaw`UPDATE customer_complaint_analyses SET content = ${JSON.stringify(content)}::jsonb, version = version + 1,
        updated_by_user_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${id}::uuid AND version = ${input.expectedVersion}`;
      if (changed !== 1) analysisFail('CONCURRENCY_CONFLICT', 409);
      return this.record(tx, actor, await this.locate(tx, id), 'SAVED', traceId);
    }, authorize);
  }

  private async record(tx: AdminTransaction, actor: AdminActor, row: StoredAnalysis, action: 'ASSIGNED' | 'TRANSFERRED' | 'SAVED', traceId: string) {
    const snapshot = await this.project(tx, actor, row);
    await tx.$executeRaw`INSERT INTO customer_complaint_analysis_history (id, organization_id, analysis_id, version, action, snapshot)
      VALUES (${randomUUID()}::uuid, ${row.organizationId}::uuid, ${row.id}::uuid, ${row.version}, ${action}, ${JSON.stringify(snapshot)}::jsonb)`;
    await this.audit.record({ organizationId: row.organizationId, actorUserId: actor.id, action: `CUSTOMER_ANALYSIS_${action}`, resourceType: ANALYSIS_RESOURCE_TYPE,
      resourceId: row.id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: row.version, targetUserId: row.assigneeUserId } }, tx);
    return snapshot;
  }

  async authorizeFile(tx: AdminTransaction, actor: AdminActor, id: string, action: FileResourceAction) {
    if (action === 'read') {
      await assertActiveAuthentication(tx, actor);
      const located = await this.locate(tx, id);
      const organizationId = this.scope({ ...actor, scopeOrganizationId: located.organizationId }, false);
      await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.read);
      if ((await this.organizations.lookup(organizationId, tx))?.type !== 'INTERNAL') analysisFail('ORGANIZATION_SCOPE_DENIED', 403);
      if (!await this.lockComplaintFacts(tx, organizationId, located.complaintId)) analysisFail('CUSTOMER_ANALYSIS_NOT_FOUND', 404);
      const [row] = await tx.$queryRaw<StoredAnalysis[]>(Prisma.sql`SELECT ${columns} FROM customer_complaint_analyses
        WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid AND complaint_id = ${located.complaintId}::uuid FOR SHARE`);
      if (!row) analysisFail('CUSTOMER_ANALYSIS_NOT_FOUND', 404);
      return { organizationId, version: row.version };
    }
    const { row, source } = await this.lock(tx, actor, id, true);
    await this.writer(tx, actor, row, source);
    return { organizationId: row.organizationId, version: row.version };
  }
}
