import { HttpException, Injectable } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { personOption } from '../../common/security/business-person.js';
import { assertProblemWorkflowPosition } from '../../common/problem-workflow/problem-workflow-access.js';
import { AdminMutationService, adminPermissions, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { canReadEmployeeNumber, projectEmployeeNumber } from '../../common/security/employee-number.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { effectivePositionAssignmentWhere } from '../../common/security/effective-role-grants.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import type { MaterialMasterListQueryDto } from '../material-master/material-master.dto.js';
import { MaterialMasterService } from '../material-master/material-master.service.js';
import { supplierDeadlineReviewerEligible } from '../supplier-quality/supplier-eight-d-deadline.policy.js';
import { SupplierEightDService } from '../supplier-quality/supplier-eight-d.service.js';
import { SupplierQualityService } from '../supplier-quality/supplier-quality.service.js';
import type { SupplierEightDIncomingIssueInput } from '../supplier-quality/supplier-eight-d.types.js';
import { OutboxService } from '../task-notification/outbox.service.js';
import type { AtomicOutboxHandler, OutboxEvent } from '../task-notification/outbox-worker.service.js';
import { featurePredicate } from '../workflow/workflow-access-policy.js';
import type { ManualIncomingIssueDto, IncomingFollowupQueryDto, IncomingIssueConfigurationDto, IncomingIssueStatusDto, IncomingProfessionalOptionsQueryDto, IncomingReferenceQueryDto, UpdateIncomingIssueConfigurationDto } from './incoming-defect-issue.dto.js';
import { IncomingDefectService, type IncomingDefectIssueFact } from './incoming-defect.service.js';
import { DEFECT_READ, KEY_READ, incomingSqeAssignment, scope } from './incoming-facts.store.js';
import { INCOMING_AUTO_ISSUE, INCOMING_ISSUE_PERMISSION, incomingAnalysisDueAt, incomingAutoIssueKey, qualifiesForAutomaticIssue } from './incoming-issue-policy.js';
import { fail, READ_PERMISSION } from './supplier-incoming.rules.js';

export { INCOMING_ISSUE_PERMISSION } from './incoming-issue-policy.js';
const workflowPermission = 'workflow:manage';

@Injectable()
export class IncomingDefectIssueService implements AtomicOutboxHandler {
  readonly eventTypes = [INCOMING_AUTO_ISSUE];

  constructor(
    private readonly prisma: PrismaService,
    private readonly mutations: AdminMutationService,
    private readonly defects: IncomingDefectService,
    private readonly eightD: SupplierEightDService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditLogService,
    private readonly supplierQuality: SupplierQualityService,
    private readonly materialMaster: MaterialMasterService,
  ) {}

  issue(actor: AdminActor, id: string, body: ManualIncomingIssueDto, traceId: string, key?: string) {
    const organizationId = scope(actor);
    return this.mutations.run({ actor, organizationId, traceId, key, action: 'SUPPLIER_INCOMING_MANUAL_ISSUE',
      permission: [DEFECT_READ, INCOMING_ISSUE_PERMISSION], payload: { id, ...body }, isolationLevel: 'ReadCommitted' }, async tx => {
      const fact = await this.defects.lockForIssue(tx, organizationId, id);
      if (fact.problemId) {
        if (body.issueTitle !== undefined) fail('CONCURRENCY_CONFLICT', 409);
        return this.eightD.readIncomingIssue(tx, organizationId, id, fact.problemId);
      }
      if (fact.version !== body.expectedVersion) fail('CONCURRENCY_CONFLICT', 409);
      return this.issueLocked(tx, fact, traceId, { issuerId: actor.id, recurrence: body.recurrence, reason: body.reason?.trim() || undefined, issueTitle: body.issueTitle });
    }, tx => assertProblemWorkflowPosition(tx, actor, organizationId, 'INCOMING_EIGHT_D', 'ISSUE'));
  }

  async handle(tx: AdminTransaction, event: OutboxEvent) {
    const payload = event.payload as { organizationId?: string; defectId?: string; sourceVersion?: number; traceId?: string } | null;
    if (!payload || !isUUID(payload.organizationId) || !isUUID(payload.defectId) || !Number.isSafeInteger(payload.sourceVersion)
      || typeof payload.traceId !== 'string' || payload.defectId !== event.aggregateId) throw new Error('SUPPLIER_INCOMING_AUTO_ISSUE_INVALID');
    const fact = await this.defects.lockForAutomaticIssue(tx, payload.organizationId!, payload.defectId!);
    if (!fact || fact.version !== payload.sourceVersion || !qualifiesForAutomaticIssue(fact)) return;
    if (!(await this.readConfiguration(tx, fact.organizationId, true)).enabled) return;
    await this.issueLocked(tx, fact, payload.traceId);
  }

  async followup(actor: AdminActor, query: IncomingFollowupQueryDto) {
    return this.eightD.listIncomingFollowup(actor, query);
  }

  status(actor: AdminActor, id: string): Promise<IncomingIssueStatusDto> {
    const organizationId = scope(actor);
    return this.prisma.$transaction(async tx => {
      await assertAdminAccess(tx, actor, organizationId, DEFECT_READ);
      const fact = await this.defects.lockForIssue(tx, organizationId, id);
      if (fact.problemId) return { status: 'ISSUED' };
      if (fact.legacyProblemId) return { status: 'LEGACY' };
      if (!qualifiesForAutomaticIssue(fact)) return { status: 'NOT_APPLICABLE' };
      const configuration = await this.readConfiguration(tx, organizationId);
      if (!configuration.enabled) return { status: 'NOT_APPLICABLE', reason: 'SUPPLIER_INCOMING_AUTO_ISSUE_DISABLED' };
      try {
        await this.defects.assertIssueSource(tx, fact, 'status');
        await this.eightD.preflightIncomingIssue(tx, this.issueInput(fact, configuration, 'incoming-preflight'));
      } catch (cause) {
        if (!(cause instanceof HttpException)) throw cause;
        return { status: 'BLOCKED', reason: (cause.getResponse() as { code?: string }).code ?? 'SUPPLIER_INCOMING_ISSUE_INCOMPLETE' };
      }
      const event = await this.outbox.deliveryState(tx, incomingAutoIssueKey(id, fact.version));
      if (event?.lastError) return { status: 'BLOCKED', reason: /^[A-Z][A-Z0-9_]{2,79}$/.test(event.lastError)
        ? event.lastError : 'SUPPLIER_INCOMING_AUTO_ISSUE_FAILED' };
      if (!event || event.status === 'PROCESSED') return { status: 'BLOCKED', reason: 'SUPPLIER_INCOMING_ISSUE_RESUBMIT_REQUIRED' };
      return { status: 'PENDING' };
    });
  }

  configuration(actor: AdminActor) {
    const organizationId = scope(actor);
    return this.prisma.$transaction(async tx => {
      await assertAdminAccess(tx, actor, organizationId, workflowPermission);
      return this.readConfiguration(tx, organizationId);
    });
  }

  professionalOptions(actor: AdminActor, query: IncomingProfessionalOptionsQueryDto) {
    const organizationId = scope(actor, query.organizationId);
    return this.prisma.$transaction(async tx => {
      await assertAdminAccess(tx, actor, organizationId, workflowPermission);
      const showEmployeeNumber = canReadEmployeeNumber(await adminPermissions(tx, actor.id, organizationId));
      const { page, pageSize } = query;
      const search = query.search?.trim();
      const contains = search ? { contains: search.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const } : undefined;
      const candidates = await tx.userPosition.findMany({
        where: {
          ...effectivePositionAssignmentWhere(), organizationId,
          user: { organizationId, accountType: 'INTERNAL', status: 'ACTIVE', deletedAt: null, configurationRequired: false },
          AND: [{ position: { departmentId: { not: null } } }, ...(contains ? [{ OR: [
            ...(showEmployeeNumber ? [{ user: { username: contains } }] : []), { user: { fullName: contains } },
            { position: { name: contains } }, { position: { department: { name: contains } } },
          ] }] : [])],
        },
        select: { id: true, user: { select: { id: true, username: true, fullName: true } },
          position: { select: { name: true, department: { select: { name: true } } } } },
        orderBy: [{ user: showEmployeeNumber ? { username: 'asc' } : { fullName: 'asc' } }, { userId: 'asc' }, { id: 'asc' }],
      });
      if (!candidates.length) return { items: [], total: 0, page, pageSize };
      const userIds = [...new Set(candidates.map(({ user }) => user.id))];
      const qualified = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT candidate.id FROM unnest(${userIds}::uuid[]) AS candidate(id)
        WHERE ${supplierDeadlineReviewerEligible(Prisma.sql`candidate.id`, Prisma.sql`${organizationId}::uuid`)}`);
      const eligible = new Set(qualified.map(user => user.id));
      const matches = candidates.filter(({ user }) => eligible.has(user.id));
      const start = (page - 1) * pageSize;
      const items = matches.slice(start, start + pageSize).map(({ id, user, position }) => ({
        userId: user.id, assignmentId: id, username: projectEmployeeNumber(user.username, showEmployeeNumber), name: user.fullName?.trim() || '姓名未记录',
        department: position.department?.name ?? null, jobTitle: position.name,
      }));
      return { items, total: matches.length, page, pageSize };
    });
  }

  materials(actor: AdminActor, query: MaterialMasterListQueryDto) {
    const organizationId = scope(actor, query.organizationId);
    return this.prisma.$transaction(async tx => {
      await this.assertReferenceAccess(tx, actor, organizationId, [DEFECT_READ, KEY_READ, READ_PERMISSION]);
      return this.materialMaster.listForOrganization(tx, organizationId, query);
    });
  }

  private async assertReferenceAccess(tx: AdminTransaction, actor: AdminActor, organizationId: string, permissions: string[]) {
    await assertActiveAuthentication(tx, actor, 'SHARE');
    const grants = await adminPermissions(tx, actor.id, organizationId);
    const grant = permissions.find(code => grants.includes(code));
    if (!grant) fail('FEATURE_PERMISSION_DENIED', 403);
    return assertAdminAccess(tx, actor, organizationId, grant);
  }

  references(actor: AdminActor, query: IncomingReferenceQueryDto) {
    const organizationId = scope(actor, query.organizationId);
    return this.prisma.$transaction(async tx => {
      const allowed = query.kind === 'profiles' ? [DEFECT_READ, KEY_READ, READ_PERMISSION] : query.kind === 'sqes' ? [DEFECT_READ] : [KEY_READ];
      const showEmployeeNumber = canReadEmployeeNumber(await this.assertReferenceAccess(tx, actor, organizationId, allowed));
      if (query.businessCode !== undefined) {
        const code = query.businessCode.trim();
        if (query.kind !== 'profiles' || query.selectedId !== undefined || query.search !== undefined || !code) fail('SUPPLIER_INCOMING_INPUT_INVALID');
        return this.supplierQuality.profileReferences(tx, organizationId, query, code);
      }
      if (query.kind === 'profiles') return this.supplierQuality.profileReferences(tx, organizationId, query);

      const effective = { ...effectivePositionAssignmentWhere(), organizationId };
      const candidates = await tx.user.findMany({ where: {
        organizationId, accountType: 'INTERNAL', status: 'ACTIVE', deletedAt: null, configurationRequired: false,
        mustChangePassword: false,
        positions: { some: query.kind === 'sqes' ? await incomingSqeAssignment(tx, organizationId) : effective },
        ...(query.selectedId ? { id: query.selectedId } : query.search?.trim() ? { OR: [
          ...(showEmployeeNumber ? [{ username: { contains: query.search.trim(), mode: 'insensitive' as const } }] : []), { fullName: { contains: query.search.trim(), mode: 'insensitive' } },
          { positions: { some: { AND: [effective, { position: { department: { name: { contains: query.search.trim(), mode: 'insensitive' } } } }] } } },
        ] } : {}),
      }, select: { id: true, fullName: true, positions: { where: effective, orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
        select: { id: true, positionId: true, position: { select: { department: { select: { name: true } } } } } } },
        orderBy: [{ fullName: 'asc' }, { id: 'asc' }] });
      if (!candidates.length) return { items: [], total: 0 };
      const person = Prisma.sql`candidate.id`;
      const organization = Prisma.sql`${organizationId}::uuid`;
      const permissions = query.kind === 'sqes' ? ['supplier-quality:issues:read', 'supplier-quality:issues:work', 'supplier-quality:responses:read',
        'supplier-quality:responses:write', 'workflow:act'] : [KEY_READ, 'supplier-incoming:key-materials:review'];
      const qualified = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT candidate.id FROM unnest(${candidates.map(user => user.id)}::uuid[]) AS candidate(id)
        WHERE ${Prisma.join(permissions.map(code => featurePredicate(person, organization, Prisma.sql`${code}`)), ' AND ')}`);
      const eligible = new Set(qualified.map(user => user.id));
      const matches = candidates.filter(user => eligible.has(user.id));
      const start = query.selectedId ? 0 : (query.page - 1) * query.pageSize;
      return { items: matches.slice(start, start + query.pageSize).map(user => {
        const person = personOption(user, []);
        return { id: user.id, label: person.name + ' / ' + (person.departments.join('、') || '部门未填写') };
      }), total: matches.length };
    });
  }

  configure(actor: AdminActor, input: UpdateIncomingIssueConfigurationDto, traceId: string, key?: string) {
    const organizationId = scope(actor);
    return this.mutations.run({ actor, organizationId, traceId, key, action: 'SUPPLIER_INCOMING_ISSUE_CONFIGURED',
      permission: workflowPermission, payload: input, isolationLevel: 'ReadCommitted' }, async tx => {
      const professionalUserId = input.professionalUserId ?? null;
      if (professionalUserId) await this.eightD.assertIncomingProfessional(tx, organizationId, professionalUserId);
      const [configuration] = await tx.$queryRaw<IncomingIssueConfigurationDto[]>`
        INSERT INTO supplier_incoming_issue_settings (organization_id, enabled, professional_user_id, version, updated_by_id)
        SELECT ${organizationId}::uuid, ${input.enabled}, ${professionalUserId}::uuid, 1, ${actor.id}::uuid
        WHERE ${input.expectedVersion} = 0 OR EXISTS (
          SELECT 1 FROM supplier_incoming_issue_settings WHERE organization_id = ${organizationId}::uuid
        )
        ON CONFLICT (organization_id) DO UPDATE SET enabled = EXCLUDED.enabled, professional_user_id = EXCLUDED.professional_user_id,
          version = supplier_incoming_issue_settings.version + 1, updated_by_id = EXCLUDED.updated_by_id, updated_at = CURRENT_TIMESTAMP
        WHERE supplier_incoming_issue_settings.version = ${input.expectedVersion}
        RETURNING enabled, professional_user_id AS "professionalUserId", version`;
      if (!configuration) fail('CONCURRENCY_CONFLICT', 409);
      await this.audit.record({ organizationId, actorUserId: actor.id, action: 'SUPPLIER_INCOMING_ISSUE_CONFIGURED',
        resourceType: 'SupplierIncomingIssueConfiguration', resourceId: organizationId, outcome: 'SUCCESS', traceId,
        metadata: { enabled: input.enabled, targetUserId: professionalUserId, resourceVersion: configuration.version } }, tx);
      return configuration;
    });
  }

  private async issueLocked(tx: AdminTransaction, fact: IncomingDefectIssueFact, traceId: string, manual?: Pick<SupplierEightDIncomingIssueInput, 'issuerId' | 'recurrence' | 'reason' | 'issueTitle'>) {
    const configuration = await this.readConfiguration(tx, fact.organizationId, true);
    if (!manual && !configuration.enabled) fail('SUPPLIER_INCOMING_AUTO_ISSUE_DISABLED', 409);
    await this.defects.assertIssueSource(tx, fact);
    const result = await this.eightD.issueFromIncoming(tx, { ...this.issueInput(fact, configuration, traceId), ...manual });
    await this.defects.linkIssuedProblem(tx, fact.organizationId, fact.id, fact.version, result.id);
    return result;
  }

  private issueInput(fact: IncomingDefectIssueFact, configuration: IncomingIssueConfigurationDto, traceId: string): SupplierEightDIncomingIssueInput {
    if (fact.status !== 'SUBMITTED' || fact.legacyProblemId || fact.disposition === 'CLOSED') fail('SUPPLIER_INCOMING_ISSUE_NOT_ELIGIBLE', 409);
    const { profileId, materialCode, materialCategory, defectDescription, defectQuantity, severity, responsibleSqeId, reportReplyDueOn } = fact;
    if (!profileId || !materialCode || !materialCategory || !defectDescription || !defectQuantity || !severity || !responsibleSqeId || !reportReplyDueOn) {
      fail('SUPPLIER_INCOMING_ISSUE_INCOMPLETE', 409);
    }
    if (!configuration.professionalUserId) fail('SUPPLIER_INCOMING_PROFESSIONAL_REVIEWER_REQUIRED', 409);
    return { organizationId: fact.organizationId, defectId: fact.id, sourceVersion: fact.version, profileId, materialCode, materialCategory,
      defectDescription, defectQuantity, severity, responsibleSqeId, professionalUserId: configuration.professionalUserId,
      analysisDueAt: incomingAnalysisDueAt(reportReplyDueOn), traceId };
  }

  private async readConfiguration(tx: AdminTransaction, organizationId: string, lock = false): Promise<IncomingIssueConfigurationDto> {
    const query = Prisma.sql`SELECT enabled, professional_user_id AS "professionalUserId", version
      FROM supplier_incoming_issue_settings WHERE organization_id = ${organizationId}::uuid ${lock ? Prisma.sql`FOR SHARE` : Prisma.empty}`;
    const [value] = await tx.$queryRaw<IncomingIssueConfigurationDto[]>(query);
    return value ?? { enabled: true, professionalUserId: null, version: 0 };
  }
}
