import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AdminMutationService, adminError, adminPermissions, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { canReadEmployeeNumber, employeeNumberMask, projectEmployeeNumber } from '../../common/security/employee-number.js';
import { assertRecentAuthentication, isSecurityConcurrencyConflict } from '../../common/security/session-security.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { AdministrativeIdentityReadModel } from '../identity/administrative-identity-read-model.js';
import { featurePredicate } from '../workflow/workflow-access-policy.js';
import type {
  CreateManagementBindingDto, CreateMinisterScopeDto, ManagementBindingDto,
  ManagementConfigurationQueryDto, ManagementResponsibilitiesDto, MinisterScopeDto,
  PositionMemberCountsDto, PositionMembersDto, PositionMembersQueryDto,
  ResponsibilityAssignmentsDto, ResponsibilityAssignmentsQueryDto, ResponsibleAppointmentsDto, UpdateResponsibleAppointmentsDto,
  UpdateManagementBindingDto, UpdateMinisterScopeDto, ResponsibilityAssignmentDto,
} from './organization-responsibility.dto.js';

const bindingColumns = Prisma.sql`id, organization_id AS "organizationId", department_id AS "departmentId", responsibility,
  position_id AS "positionId", status, version, created_by AS "createdBy", updated_by AS "updatedBy", created_at AS "createdAt", updated_at AS "updatedAt"`;
const scopeColumns = Prisma.sql`id, organization_id AS "organizationId", department_id AS "departmentId", section_department_id AS "sectionDepartmentId",
  minister_assignment_id AS "ministerAssignmentId", department_leadership AS "departmentLeadership", valid_from AS "validFrom", valid_to AS "validTo", status, version,
  created_by AS "createdBy", updated_by AS "updatedBy", created_at AS "createdAt", updated_at AS "updatedAt"`;
const responsibleAppointmentsColumns = Prisma.sql`version, assignment_ids AS "assignmentIds", primary_assignment_id AS "primaryAssignmentId"`;
const assignmentInclude = {
  position: { select: { organizationId: true, departmentId: true, status: true, name: true, version: true, department: { select: { status: true } } } },
} as const;
type Assignment = Pick<Prisma.UserPositionGetPayload<{ include: typeof assignmentInclude }>,
  'id' | 'userId' | 'positionId' | 'startedAt' | 'endedAt' | 'position'> & { user: { username: string; fullName: string | null } };

@Injectable()
export class OrganizationResponsibilityService {
  private readonly userLockBudgets = new WeakMap<AdminTransaction, ReadonlySet<string>>();

  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService, private readonly audit: AuditLogService,
    private readonly identity: AdministrativeIdentityReadModel = new AdministrativeIdentityReadModel()) {}

  async assertWorkflowOrganizationActive(tx: AdminTransaction, organizationId: string, lock = false): Promise<void> {
    if (lock) await this.lockOrganization(tx, organizationId);
    const organization = await this.activeOrganization(tx, organizationId);
    if (organization.deletedAt || organization.configurationRequired) adminError('ORGANIZATION_DISABLED', 403);
  }

  // Reference validity only; the owning workflow must authorize its actor and the replacement duty.
  async workflowCurrentAssignment(tx: AdminTransaction, organizationId: string,
    reference: { assignmentId?: string; userId?: string; departmentId?: string }, lock = false): Promise<{ assignmentId: string; userId: string; departmentId: string } | null> {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!!reference.assignmentId === !!reference.userId
      || [organizationId, reference.assignmentId, reference.userId, reference.departmentId].some(value => value !== undefined && !uuid.test(value))) {
      adminError('STRUCTURE_REFERENCE_INVALID', 400);
    }
    type Current = { assignmentId: string; userId: string; departmentId: string };
    const select = (current?: Current) => Prisma.sql`WITH identity_users AS (${this.identity.workflowEligibleUsers(organizationId)})
      SELECT a.id AS "assignmentId", u.id AS "userId", d.id AS "departmentId"
      FROM user_positions a JOIN identity_users u ON u.id = a.user_id
      JOIN positions p ON p.id = a.position_id AND p.organization_id = a.organization_id
      JOIN departments d ON d.id = p.department_id AND d.organization_id = a.organization_id
      JOIN organizations o ON o.id = a.organization_id
      WHERE a.organization_id = ${organizationId}::uuid
      ${current ? Prisma.sql`AND a.id = ${current.assignmentId}::uuid AND a.user_id = ${current.userId}::uuid` : reference.assignmentId
        ? Prisma.sql`AND a.id = ${reference.assignmentId}::uuid` : Prisma.sql`AND a.user_id = ${reference.userId}::uuid`}
      ${reference.departmentId ? Prisma.sql`AND d.id = ${reference.departmentId}::uuid` : Prisma.empty}
      AND a.started_at <= clock_timestamp() AND (a.ended_at IS NULL OR a.ended_at > clock_timestamp())
      AND o.type = 'INTERNAL'
      AND p.status = 'ACTIVE' AND d.status = 'ACTIVE' AND o.status = 'ACTIVE'
      AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND o.deleted_at IS NULL
      AND NOT p.configuration_required AND NOT d.configuration_required AND NOT o.configuration_required
      ORDER BY a.id LIMIT 1`;
    const rows = await tx.$queryRaw<Current[]>(select());
    if (!rows[0] || !lock) return rows[0] ?? null;
    await this.lockUsers(tx, organizationId, [rows[0].userId]);
    if (!(await tx.$queryRaw<Current[]>(Prisma.sql`${select(rows[0])} FOR SHARE OF p, d, a, o`))[0]) return null;
    // Lock waits can cross an appointment's end time. Recheck only the locked identity, never select a new one.
    return (await tx.$queryRaw<Current[]>(select(rows[0])))[0] ?? null;
  }

  // Minimal directory projection for an already-authorized workflow transaction.
  async workflowDepartmentOptions(tx: AdminTransaction, organizationId: string, search: string | undefined, take: number, skip: number, sectionDepartmentId?: string) {
    await this.activeOrganization(tx, organizationId);
    const where: Prisma.DepartmentWhereInput = { organizationId, status: 'ACTIVE', ...(sectionDepartmentId ? { id: sectionDepartmentId } : {}), ...(search ? { OR: [{ code: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }] } : {}) };
    const [items, total] = await Promise.all([tx.department.findMany({ where, select: { id: true, code: true, name: true }, orderBy: [{ code: 'asc' }, { id: 'asc' }], take, skip }), tx.department.count({ where })]);
    return { items, total };
  }

  async workflowAppointmentOptions(tx: AdminTransaction, organizationId: string,
    query: { departmentId?: string; search?: string; limit: number; offset: number }, requiredPermissions: readonly string[], viewerId?: string) {
    await this.activeOrganization(tx, organizationId);
    if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 100 || !Number.isSafeInteger(query.offset)
      || query.offset < 0 || query.offset > 10000 || requiredPermissions.length < 1 || requiredPermissions.length > 10) adminError('ORGANIZATION_DIRECTORY_QUERY_INVALID', 400);
    const pattern = `%${query.search?.replace(/[\\%_]/g, '\\$&') ?? ''}%`;
    const reveal = await this.canReadNumbers(tx, organizationId, viewerId);
    const order = reveal ? Prisma.sql`username` : Prisma.sql`"fullName"`;
    type Item = { assignmentId: string; userId: string; username: string; fullName: string | null; positionName: string; departmentId: string; departmentName: string };
    const [page] = await tx.$queryRaw<{ items: Item[]; total: number }[]>(Prisma.sql`
      WITH identity_users AS (${this.identity.workflowEligibleUsers(organizationId)}), eligible AS MATERIALIZED (
        SELECT a.id AS "assignmentId", u.id AS "userId", ${reveal ? Prisma.sql`u.username` : Prisma.sql`${employeeNumberMask}::text`} AS username, u.full_name AS "fullName",
          pos.name AS "positionName", dept.id AS "departmentId", dept.name AS "departmentName"
        FROM user_positions a JOIN identity_users u ON u.id = a.user_id
        JOIN positions pos ON pos.id = a.position_id AND pos.organization_id = a.organization_id
        JOIN departments dept ON dept.id = pos.department_id AND dept.organization_id = a.organization_id
        WHERE a.organization_id = ${organizationId}::uuid AND a.started_at <= CURRENT_TIMESTAMP
          AND (a.ended_at IS NULL OR a.ended_at > CURRENT_TIMESTAMP)
          AND pos.status = 'ACTIVE' AND dept.status = 'ACTIVE'
          AND pos.deleted_at IS NULL AND dept.deleted_at IS NULL AND NOT pos.configuration_required AND NOT dept.configuration_required
          ${query.departmentId ? Prisma.sql`AND dept.id = ${query.departmentId}::uuid` : Prisma.empty}
          ${query.search ? Prisma.sql`AND (${reveal ? Prisma.sql`u.username ILIKE ${pattern} OR ` : Prisma.empty}u.full_name ILIKE ${pattern} OR pos.name ILIKE ${pattern})` : Prisma.empty}
          AND ${Prisma.join(requiredPermissions.map(permission => featurePredicate(Prisma.sql`u.id`, Prisma.sql`${organizationId}::uuid`, Prisma.sql`${permission}`)), ' AND ')}
      ) SELECT (SELECT count(*)::int FROM eligible) AS total,
        COALESCE((SELECT jsonb_agg(page ORDER BY ${order}, "assignmentId") FROM
          (SELECT * FROM eligible ORDER BY ${order}, "assignmentId" LIMIT ${query.limit} OFFSET ${query.offset}) page), '[]'::jsonb) AS items`);
    return page ?? { items: [], total: 0 };
  }

  async listManagementBindings(organizationId: string, query: ManagementConfigurationQueryDto): Promise<ManagementBindingDto[]> {
    await this.activeOrganization(this.prisma, organizationId);
    return this.bindings(this.prisma, organizationId, Prisma.sql`${query.departmentId ? Prisma.sql`department_id = ${query.departmentId}::uuid` : Prisma.sql`TRUE`}
      ORDER BY created_at, id LIMIT ${query.limit ?? 100} OFFSET ${query.offset ?? 0}`);
  }

  createManagementBinding(actor: AdminActor, organizationId: string, dto: CreateManagementBindingDto, traceId: string, key?: string): Promise<ManagementBindingDto> {
    return this.mutations.run({ actor, organizationId, key, action: 'MANAGEMENT_BINDING_CREATED', payload: dto, permission: 'organization:structure:manage', traceId }, async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.lockDepartments(tx, organizationId, [dto.departmentId]);
      await this.lockPositions(tx, organizationId, [dto.positionId]);
      await this.refreshAccess(tx, actor, organizationId);
      await this.assertBindingPosition(tx, organizationId, dto.departmentId, dto.positionId);
      if ((await this.bindings(tx, organizationId, Prisma.sql`department_id = ${dto.departmentId}::uuid AND responsibility = ${dto.responsibility} AND status = 'ACTIVE'`)).length) adminError('CONCURRENCY_CONFLICT', 409);
      const rows = await this.configurationQuery<ManagementBindingDto>(tx, Prisma.sql`
        INSERT INTO department_management_bindings (id, organization_id, department_id, responsibility, position_id, created_by, updated_by)
        VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${dto.departmentId}::uuid, ${dto.responsibility}, ${dto.positionId}::uuid, ${actor.id}::uuid, ${actor.id}::uuid)
        RETURNING ${bindingColumns}`);
      const result = rows[0]!;
      await this.bindingAudit(tx, actor, result, traceId);
      return result;
    });
  }

  updateManagementBinding(actor: AdminActor, organizationId: string, bindingId: string, dto: UpdateManagementBindingDto, traceId: string, key?: string): Promise<ManagementBindingDto> {
    return this.mutations.run({ actor, organizationId, key, action: 'MANAGEMENT_BINDING_UPDATED', payload: { bindingId, ...dto }, permission: 'organization:structure:manage', traceId }, async (tx) => {
      await this.lockOrganization(tx, organizationId);
      const before = (await this.bindings(tx, organizationId, Prisma.sql`id = ${bindingId}::uuid`))[0];
      if (!before) adminError('STRUCTURE_NOT_FOUND', 404);
      await this.lockDepartments(tx, organizationId, [before.departmentId]);
      await this.lockPositions(tx, organizationId, [before.positionId, dto.positionId ?? before.positionId]);
      await this.refreshAccess(tx, actor, organizationId);
      if (before.version !== dto.expectedVersion || before.version === 2147483647) adminError('CONCURRENCY_CONFLICT', 409);
      const positionId = dto.positionId ?? before.positionId;
      const status = dto.status ?? before.status;
      if (status === 'ACTIVE') await this.assertBindingPosition(tx, organizationId, before.departmentId, positionId);
      if (before.responsibility === 'MINISTER' && (positionId !== before.positionId || status !== before.status)) {
        if ((await this.scopes(tx, organizationId, Prisma.sql`department_id = ${before.departmentId}::uuid AND status = 'ACTIVE' AND (valid_to IS NULL OR valid_to > ${new Date()})`)).length) adminError('STRUCTURE_REFERENCE_INVALID', 409);
      }
      if (status === 'ACTIVE' && (await this.bindings(tx, organizationId, Prisma.sql`department_id = ${before.departmentId}::uuid AND responsibility = ${before.responsibility} AND status = 'ACTIVE' AND id <> ${bindingId}::uuid`)).length) adminError('CONCURRENCY_CONFLICT', 409);
      const rows = await this.configurationQuery<ManagementBindingDto>(tx, Prisma.sql`
        UPDATE department_management_bindings SET position_id = ${positionId}::uuid, status = ${status},
          version = version + 1, updated_by = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP
        WHERE organization_id = ${organizationId}::uuid AND id = ${bindingId}::uuid AND version = ${dto.expectedVersion}
        RETURNING ${bindingColumns}`);
      if (!rows[0]) adminError('CONCURRENCY_CONFLICT', 409);
      await this.bindingAudit(tx, actor, rows[0], traceId, before);
      return rows[0];
    });
  }

  async readResponsibleAppointments(tx: AdminTransaction, organizationId: string, departmentId: string): Promise<ResponsibleAppointmentsDto> {
    const [current] = await tx.$queryRaw<ResponsibleAppointmentsDto[]>(Prisma.sql`SELECT ${responsibleAppointmentsColumns}
      FROM department_responsible_appointments WHERE organization_id = ${organizationId}::uuid AND department_id = ${departmentId}::uuid`);
    return current ?? { version: 0, assignmentIds: [], primaryAssignmentId: null };
  }

  async getResponsibleAppointments(organizationId: string, departmentId: string): Promise<ResponsibleAppointmentsDto> {
    await this.activeOrganization(this.prisma, organizationId);
    if (!await this.prisma.department.findFirst({ where: { id: departmentId, organizationId, deletedAt: null }, select: { id: true } })) adminError('STRUCTURE_NOT_FOUND', 404);
    return this.readResponsibleAppointments(this.prisma, organizationId, departmentId);
  }

  async resolveProcessClosureManagement(tx: AdminTransaction, organizationId: string, sectionDepartmentId: string, highRisk: boolean,
    eligible: (userId: string) => Promise<boolean>, additionalUserIds: string[] = [], previousScopeId?: string | null) {
    const read = async (at: Date) => {
      const section = await tx.department.findFirst({ where: { id: sectionDepartmentId, organizationId, status: 'ACTIVE', deletedAt: null, configurationRequired: false }, select: { parentId: true } });
      const primaryDepartmentId = highRisk ? section?.parentId : section && sectionDepartmentId;
      const primary = primaryDepartmentId ? await this.readResponsibleAppointments(tx, organizationId, primaryDepartmentId) : null;
      const scopes = section && highRisk ? await this.scopes(tx, organizationId, Prisma.sql`department_leadership AND section_department_id = ${sectionDepartmentId}::uuid
        AND status = 'ACTIVE' AND valid_from <= ${at} AND (valid_to IS NULL OR valid_to > ${at})`) : [];
      return { section, primaryDepartmentId, primary, scopes };
    };
    const initial = await read(new Date());
    const ids = [initial.primary?.primaryAssignmentId, ...initial.scopes.map(scope => scope.ministerAssignmentId)]
      .filter((id): id is string => !!id);
    const appointments = await tx.userPosition.findMany({ where: { organizationId, id: { in: ids } }, select: { id: true, userId: true, positionId: true } });
    await this.lockUsers(tx, organizationId, [...appointments.map(item => item.userId), ...additionalUserIds]);
    await this.assertWorkflowOrganizationActive(tx, organizationId, true);
    await this.lockDepartments(tx, organizationId, [sectionDepartmentId, ...initial.scopes.map(scope => scope.departmentId)], false);
    await this.lockPositions(tx, organizationId, appointments.map(item => item.positionId), false);
    await this.lockAssignmentRows(tx, organizationId, appointments, false);
    const at = new Date();
    const { section, primaryDepartmentId, primary, scopes } = await read(at);
    if (primaryDepartmentId !== initial.primaryDepartmentId || primary?.version !== initial.primary?.version
      || scopes.some(scope => !initial.scopes.some(before => before.id === scope.id && before.version === scope.version))) adminError('CONCURRENCY_CONFLICT', 409);
    const candidate = async (id: string, departmentId: string, scope?: MinisterScopeDto) => {
      const [assignment] = await tx.$queryRaw<Assignment[]>(Prisma.sql`${this.effectiveAssignments(organizationId, new Date())}
        AND a.id = ${id}::uuid AND p.department_id = ${departmentId}::uuid`);
      if (!assignment || !await eligible(assignment.userId)) return null;
      return { userId: assignment.userId, assignmentId: assignment.id, positionId: assignment.positionId, departmentId,
        bindingId: null, bindingVersion: null, scopeId: scope?.id ?? null, scopeVersion: scope?.version ?? null };
    };
    const scope = scopes.length === 1 ? scopes[0] : undefined;
    if (scope && await this.isDescendant(tx, organizationId, scope.departmentId, sectionDepartmentId)) {
      const scopedLeads = await this.readResponsibleAppointments(tx, organizationId, scope.departmentId);
      if (scopedLeads.assignmentIds.includes(scope.ministerAssignmentId)) {
        const participant = await candidate(scope.ministerAssignmentId, scope.departmentId, scope);
        if (participant) return { participant, invalidScope: false };
      }
    }
    const [lastScope] = highRisk && section && !scopes.length ? await tx.$queryRaw<{ assignmentExpired: boolean }[]>(Prisma.sql`
      SELECT COALESCE(CASE WHEN coverage.status = 'DISABLED' THEN appointment.ended_at = coverage.updated_at
        ELSE appointment.ended_at <= coverage.valid_to END, false) AS "assignmentExpired"
      FROM department_minister_scopes coverage
      JOIN user_positions appointment ON appointment.organization_id = coverage.organization_id AND appointment.id = coverage.minister_assignment_id
      WHERE coverage.organization_id = ${organizationId}::uuid AND coverage.section_department_id = ${sectionDepartmentId}::uuid
        AND ${previousScopeId ? Prisma.sql`coverage.id = ${previousScopeId}::uuid` : Prisma.sql`coverage.department_leadership`}
        AND coverage.valid_from <= ${at}
        AND ((coverage.status = 'ACTIVE' AND coverage.valid_to <= ${at}) OR coverage.status = 'DISABLED')
      ORDER BY CASE WHEN coverage.status = 'DISABLED' THEN coverage.updated_at ELSE coverage.valid_to END DESC, coverage.id LIMIT 1`) : [];
    const participant = primaryDepartmentId && primary?.primaryAssignmentId ? await candidate(primary.primaryAssignmentId, primaryDepartmentId) : null;
    const label = highRisk ? '直属上级' : '责任部门';
    const unavailableReason = participant ? undefined : !primaryDepartmentId ? (highRisk ? '责任部门无有效直属上级' : '责任部门已失效')
      : !primary?.primaryAssignmentId
        ? primary?.assignmentIds.length ? `${label}有多位负责人但未指定主负责人` : `${label}未配置负责人`
        : `${label}主负责人任职失效或不具备审核权限`;
    return { participant, unavailableReason, invalidScope: scopes.length > 0 || lastScope?.assignmentExpired === true };
  }

  updateResponsibleAppointments(actor: AdminActor, organizationId: string, departmentId: string, dto: UpdateResponsibleAppointmentsDto, traceId: string, key?: string) {
    const action = 'DEPARTMENT_RESPONSIBLE_APPOINTMENTS_UPDATED';
    return this.mutations.run({ actor, organizationId, key, action, payload: { departmentId, ...dto }, permission: 'organization:structure:manage', traceId }, async tx => {
      const assignmentIds = dto.assignmentIds.map(id => id.toLowerCase()).sort();
      const primaryAssignmentId = dto.primaryAssignmentId?.toLowerCase() ?? (assignmentIds.length === 1 ? assignmentIds[0]! : null);
      if (new Set(assignmentIds).size !== assignmentIds.length || (primaryAssignmentId ? !assignmentIds.includes(primaryAssignmentId) : assignmentIds.length > 0)) {
        adminError('STRUCTURE_REFERENCE_INVALID', 409);
      }
      const assignments = await tx.userPosition.findMany({ where: { organizationId, id: { in: assignmentIds } }, select: { id: true, userId: true, positionId: true } });
      if (assignments.length !== assignmentIds.length || new Set(assignments.map(item => item.userId)).size !== assignments.length) adminError('STRUCTURE_REFERENCE_INVALID', 409);
      await this.lockUsers(tx, organizationId, assignments.map(item => item.userId));
      await this.lockOrganization(tx, organizationId);
      await this.lockDepartments(tx, organizationId, [departmentId]);
      await this.lockPositions(tx, organizationId, [...new Set(assignments.map(item => item.positionId))], false);
      await this.lockAssignmentRows(tx, organizationId, assignments, false);
      await this.assertWorkflowOrganizationActive(tx, organizationId);
      await this.refreshAccess(tx, actor, organizationId);
      const department = await tx.department.findFirst({ where: { id: departmentId, organizationId, status: 'ACTIVE', deletedAt: null, configurationRequired: false }, select: { id: true } });
      if (!department) adminError('STRUCTURE_REFERENCE_INVALID', 409);
      const before = await this.readResponsibleAppointments(tx, organizationId, departmentId);
      if (before.version !== dto.expectedVersion || before.version === 2147483647) adminError('CONCURRENCY_CONFLICT', 409);
      if (assignmentIds.length) {
        const effective = await tx.$queryRaw<Assignment[]>(Prisma.sql`${this.effectiveAssignments(organizationId, new Date())}
          AND p.department_id = ${departmentId}::uuid AND a.id IN (${Prisma.join(assignmentIds.map(id => Prisma.sql`${id}::uuid`))})`);
        if (effective.length !== assignmentIds.length) adminError('STRUCTURE_REFERENCE_INVALID', 409);
      }
      const [result] = await this.configurationQuery<ResponsibleAppointmentsDto>(tx, Prisma.sql`
        INSERT INTO department_responsible_appointments (organization_id, department_id, assignment_ids, primary_assignment_id, version)
        VALUES (${organizationId}::uuid, ${departmentId}::uuid, ${assignmentIds}::uuid[], ${primaryAssignmentId}::uuid, ${before.version + 1})
        ON CONFLICT (organization_id, department_id) DO UPDATE SET assignment_ids = EXCLUDED.assignment_ids,
          primary_assignment_id = EXCLUDED.primary_assignment_id, version = EXCLUDED.version
        WHERE department_responsible_appointments.version = ${before.version}
        RETURNING ${responsibleAppointmentsColumns}`);
      if (!result) adminError('CONCURRENCY_CONFLICT', 409);
      await this.audit.record({ actorUserId: actor.id, organizationId, action, resourceType: 'Department', resourceId: departmentId, outcome: 'SUCCESS', traceId,
        metadata: { ...result, previousVersion: before.version, previousAssignmentIds: before.assignmentIds, previousPrimaryAssignmentId: before.primaryAssignmentId } }, tx);
      return result;
    });
  }

  async listMinisterScopes(organizationId: string, query: ManagementConfigurationQueryDto): Promise<MinisterScopeDto[]> {
    await this.activeOrganization(this.prisma, organizationId);
    return this.scopes(this.prisma, organizationId, Prisma.sql`${query.departmentId ? Prisma.sql`department_id = ${query.departmentId}::uuid` : Prisma.sql`TRUE`}
      ORDER BY valid_from, id LIMIT ${query.limit ?? 100} OFFSET ${query.offset ?? 0}`);
  }

  createMinisterScope(actor: AdminActor, organizationId: string, dto: CreateMinisterScopeDto, traceId: string, key?: string): Promise<MinisterScopeDto> {
    return this.mutations.run({ actor, organizationId, key, action: 'MINISTER_SCOPE_CREATED', payload: dto, permission: 'organization:structure:manage', traceId }, async (tx) => {
      await this.lockOrganization(tx, organizationId);
      await this.lockDepartments(tx, organizationId, [dto.departmentId, dto.sectionDepartmentId]);
      const assignment = await this.lockAssignment(tx, organizationId, dto.ministerAssignmentId);
      await this.refreshAccess(tx, actor, organizationId);
      const binding = await this.assertMinisterScope(tx, organizationId, dto.departmentId, dto.sectionDepartmentId, assignment, dto.departmentLeadership === true);
      const validFrom = dto.validFrom === undefined ? new Date() : new Date(dto.validFrom);
      const validTo = dto.validTo === undefined ? assignment.endedAt : dto.validTo === null ? null : new Date(dto.validTo);
      this.assertInterval(assignment, validFrom, validTo);
      await this.retireStaleMinisterScopes(tx, actor, organizationId, dto.sectionDepartmentId, dto.departmentLeadership === true, validFrom, validTo, traceId);
      const rows = await this.configurationQuery<MinisterScopeDto>(tx, Prisma.sql`
        INSERT INTO department_minister_scopes (id, organization_id, department_id, section_department_id, minister_assignment_id, department_leadership, valid_from, valid_to, created_by, updated_by)
        VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${dto.departmentId}::uuid, ${dto.sectionDepartmentId}::uuid, ${dto.ministerAssignmentId}::uuid, ${dto.departmentLeadership === true}, ${validFrom}, ${validTo}, ${actor.id}::uuid, ${actor.id}::uuid)
        RETURNING ${scopeColumns}`);
      const result = rows[0]!;
      await this.scopeAudit(tx, actor, result, binding, traceId);
      return result;
    });
  }

  updateMinisterScope(actor: AdminActor, organizationId: string, scopeId: string, dto: UpdateMinisterScopeDto, traceId: string, key?: string): Promise<MinisterScopeDto> {
    return this.mutations.run({ actor, organizationId, key, action: 'MINISTER_SCOPE_UPDATED', payload: { scopeId, ...dto }, permission: 'organization:structure:manage', traceId }, async (tx) => {
      await this.lockOrganization(tx, organizationId);
      const before = (await this.scopes(tx, organizationId, Prisma.sql`id = ${scopeId}::uuid`))[0];
      if (!before) adminError('STRUCTURE_NOT_FOUND', 404);
      const sectionDepartmentId = dto.sectionDepartmentId ?? before.sectionDepartmentId;
      await this.lockDepartments(tx, organizationId, [before.departmentId, before.sectionDepartmentId, sectionDepartmentId]);
      const assignment = await this.lockAssignment(tx, organizationId, dto.ministerAssignmentId ?? before.ministerAssignmentId);
      await this.refreshAccess(tx, actor, organizationId);
      if (before.version !== dto.expectedVersion || before.version === 2147483647) adminError('CONCURRENCY_CONFLICT', 409);
      const status = dto.status ?? before.status;
      const validFrom = dto.validFrom === undefined ? before.validFrom : new Date(dto.validFrom);
      const validTo = dto.validTo === undefined ? before.validTo : dto.validTo === null ? null : new Date(dto.validTo);
      let binding: ManagementBindingDto | undefined;
      if (status === 'ACTIVE' || dto.sectionDepartmentId !== undefined || dto.ministerAssignmentId !== undefined || dto.validFrom !== undefined || dto.validTo !== undefined) {
        binding = await this.assertMinisterScope(tx, organizationId, before.departmentId, sectionDepartmentId, assignment, before.departmentLeadership === true);
        this.assertInterval(assignment, validFrom, validTo);
      } else if (!before.departmentLeadership) {
        binding = (await this.bindings(tx, organizationId, Prisma.sql`department_id = ${before.departmentId}::uuid AND responsibility = 'MINISTER' AND position_id = ${assignment.positionId}::uuid ORDER BY created_at DESC, id DESC`))[0]!;
        if (!binding) adminError('STRUCTURE_REFERENCE_INVALID', 409);
      }
      if (status === 'ACTIVE') {
        await this.retireStaleMinisterScopes(tx, actor, organizationId, sectionDepartmentId, before.departmentLeadership === true, validFrom, validTo, traceId);
      }
      const rows = await this.configurationQuery<MinisterScopeDto>(tx, Prisma.sql`
        UPDATE department_minister_scopes SET section_department_id = ${sectionDepartmentId}::uuid, minister_assignment_id = ${assignment.id}::uuid,
          valid_from = ${validFrom}, valid_to = ${validTo}, status = ${status}, version = version + 1,
          updated_by = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP
        WHERE organization_id = ${organizationId}::uuid AND id = ${scopeId}::uuid AND version = ${dto.expectedVersion}
        RETURNING ${scopeColumns}`);
      if (!rows[0]) adminError('CONCURRENCY_CONFLICT', 409);
      await this.scopeAudit(tx, actor, rows[0], binding, traceId, before);
      return rows[0];
    });
  }

  private async canReadNumbers(tx: AdminTransaction, organizationId: string, viewerId?: string): Promise<boolean> {
    return !!viewerId && canReadEmployeeNumber(await adminPermissions(tx, viewerId, organizationId));
  }

  async managementResponsibilities(organizationId: string, sectionDepartmentId: string, viewerId?: string): Promise<ManagementResponsibilitiesDto> {
    try {
      return await this.prisma.$transaction(async tx => {
        const reveal = await this.canReadNumbers(tx, organizationId, viewerId);
        return this.resolveManagementResponsibilities(tx, organizationId, sectionDepartmentId, undefined, [], false, reveal);
      });
    } catch (error) {
      if (isSecurityConcurrencyConflict(error)) adminError('CONCURRENCY_CONFLICT', 409);
      throw error;
    }
  }

  // Both endpoints use the same eligibility, lineage and counts. UNION also bounds a malformed cycle.
  private memberScope(organizationId: string) {
    return Prisma.sql`WITH RECURSIVE departments_in_scope AS (
        SELECT id, parent_id, name FROM departments WHERE organization_id = ${organizationId}::uuid
          AND status = 'ACTIVE' AND deleted_at IS NULL AND NOT configuration_required
      ), lineage AS (
        SELECT id AS department_id, id AS ancestor_id FROM departments_in_scope
        UNION
        SELECT l.department_id, parent.id FROM lineage l
        JOIN departments_in_scope d ON d.id = l.ancestor_id
        JOIN departments_in_scope parent ON parent.id = d.parent_id
      ), appointments AS (
        SELECT u.id AS user_id, u.username, u.full_name, p.id, p.code, p.name, d.id AS department_id, d.name AS department_name
        FROM (${this.identity.activeDirectoryUsers(organizationId, 'INTERNAL')}) u
        JOIN user_positions a ON a.user_id = u.id AND a.organization_id = ${organizationId}::uuid
        JOIN positions p ON p.organization_id = a.organization_id AND p.id = a.position_id
        LEFT JOIN departments_in_scope d ON d.id = p.department_id
        WHERE a.started_at <= statement_timestamp() AND (a.ended_at IS NULL OR a.ended_at > statement_timestamp())
          AND p.status = 'ACTIVE' AND p.deleted_at IS NULL AND NOT p.configuration_required
          AND (p.department_id IS NULL OR d.id IS NOT NULL)
      ), department_counts AS (
        SELECT l.ancestor_id, count(DISTINCT a.user_id)::int AS total
        FROM appointments a JOIN lineage l USING (department_id) GROUP BY l.ancestor_id
      ), counts AS (
        SELECT (SELECT count(DISTINCT user_id)::int FROM appointments) AS "organizationTotal",
          COALESCE(jsonb_object_agg(ancestor_id, total), '{}'::jsonb) AS "departmentTotals" FROM department_counts
      )`;
  }

  async positionMemberCounts(organizationId: string): Promise<PositionMemberCountsDto> {
    await this.assertWorkflowOrganizationActive(this.prisma, organizationId);
    const [counts] = await this.prisma.$queryRaw<PositionMemberCountsDto[]>(Prisma.sql`${this.memberScope(organizationId)} SELECT * FROM counts`);
    return counts!;
  }

  async positionMembers(organizationId: string, query: PositionMembersQueryDto, viewerId?: string): Promise<PositionMembersDto> {
    await this.assertWorkflowOrganizationActive(this.prisma, organizationId);
    const reveal = await this.canReadNumbers(this.prisma, organizationId, viewerId);
    const order = reveal ? Prisma.sql`username` : Prisma.sql`"fullName"`;
    const [page] = await this.prisma.$queryRaw<PositionMembersDto[]>(Prisma.sql`
      ${this.memberScope(organizationId)}, members AS (
        SELECT user_id AS "userId", ${reveal ? Prisma.sql`username` : Prisma.sql`${employeeNumberMask}::text`} AS username, full_name AS "fullName",
          array_agg(name ORDER BY code, id) AS "positionNames",
          COALESCE(array_agg(DISTINCT department_name ORDER BY department_name) FILTER (WHERE department_id IS NOT NULL), ARRAY[]::text[]) AS "departmentNames",
          bool_or(department_id IS NULL) AS "organizationDirect"
        FROM appointments
        ${query.departmentId ? Prisma.sql`WHERE department_id IN (SELECT department_id FROM lineage WHERE ancestor_id = ${query.departmentId}::uuid)` : Prisma.empty}
        GROUP BY user_id, username, full_name
      ), page AS (
        SELECT * FROM members ORDER BY ${order}, "userId" LIMIT ${query.limit ?? 20} OFFSET ${query.offset ?? 0}
      )
      SELECT (SELECT count(*)::int FROM members) AS total, (SELECT to_jsonb(counts) FROM counts) AS counts,
        COALESCE(jsonb_agg(page ORDER BY ${order}, "userId"), '[]'::jsonb) AS items FROM page
    `);
    return page!;
  }

  async responsibilityAssignments(organizationId: string, query: ResponsibilityAssignmentsQueryDto, viewerId?: string): Promise<ResponsibilityAssignmentsDto> {
    await this.activeOrganization(this.prisma, organizationId);
    const reveal = await this.canReadNumbers(this.prisma, organizationId, viewerId);
    const at = new Date();
    const pattern = `%${query.search?.replace(/[\\%_]/g, '\\$&') ?? ''}%`;
    const select = Prisma.sql`${this.effectiveAssignments(organizationId, at)}
      ${query.departmentId ? Prisma.sql`AND p.department_id = ${query.departmentId}::uuid` : Prisma.empty}
      ${query.search ? Prisma.sql`AND (${reveal ? Prisma.sql`u.username ILIKE ${pattern} OR ` : Prisma.empty}u.full_name ILIKE ${pattern} OR p.name ILIKE ${pattern})` : Prisma.empty}`;
    const [rows, counts] = await this.prisma.$transaction([
      this.prisma.$queryRaw<Assignment[]>(Prisma.sql`${select} ORDER BY a.position_id, a.id LIMIT ${query.limit ?? 100} OFFSET ${query.offset ?? 0}`),
      this.prisma.$queryRaw<{ total: number }[]>(Prisma.sql`WITH eligible AS (${select}) SELECT count(*)::int AS total FROM eligible`),
    ]);
    return { items: rows.map((row) => this.assignmentResult(row, reveal)), total: counts[0]!.total };
  }

  async resolveManagementResponsibilities(tx: AdminTransaction, organizationId: string, sectionDepartmentId: string, at = new Date(), additionalUserIds: string[] = [], fenceUserLocks = false, reveal = false): Promise<ManagementResponsibilitiesDto> {
    try {
      return await this.resolveLockedResponsibilities(tx, organizationId, sectionDepartmentId, at, additionalUserIds, fenceUserLocks, reveal);
    } catch (error) {
      if (isSecurityConcurrencyConflict(error)) adminError('CONCURRENCY_CONFLICT', 409);
      throw error;
    }
  }

  // Recheck only the resolver's locked identities; never resolve or lock new users here.
  async revalidateLockedManagementResponsibilities(tx: AdminTransaction, management: ManagementResponsibilitiesDto, at: Date): Promise<Set<string>> {
    const { organizationId, sectionDepartmentId } = management;
    const validSources = new Set<string>();
    for (const source of management.responsibilities) {
      const [assignment] = await tx.$queryRaw<Assignment[]>(Prisma.sql`${this.effectiveAssignments(organizationId, at)}
        AND a.id = ${source.assignmentId}::uuid AND a.user_id = ${source.userId}::uuid
        AND a.position_id = ${source.positionId}::uuid AND p.department_id = ${source.departmentId}::uuid`);
      if (!assignment) continue;
      if (source.responsibility === 'SECTION_MANAGER' && (await tx.$queryRaw<Assignment[]>(Prisma.sql`${this.effectiveAssignments(organizationId, at)}
        AND a.position_id = ${source.positionId}::uuid LIMIT 2`)).length !== 1) continue;
      const [binding] = await tx.$queryRaw<{ id: string }[]>`SELECT b.id FROM department_management_bindings b
        WHERE b.id = ${source.bindingId}::uuid AND b.organization_id = ${organizationId}::uuid AND b.status = 'ACTIVE'
          AND b.version = ${source.bindingVersion} AND b.position_id = ${source.positionId}::uuid
          AND b.department_id = ${source.departmentId}::uuid AND b.responsibility = ${source.responsibility}
          AND (${source.scopeId}::uuid IS NULL OR EXISTS (SELECT 1 FROM department_minister_scopes s
            WHERE s.id = ${source.scopeId}::uuid AND s.organization_id = b.organization_id AND s.status = 'ACTIVE'
              AND s.version = ${source.scopeVersion} AND s.department_id = b.department_id
              AND s.section_department_id = ${sectionDepartmentId}::uuid AND s.minister_assignment_id = ${source.assignmentId}::uuid
              AND s.valid_from <= ${at} AND (s.valid_to IS NULL OR s.valid_to > ${at})))`;
      if (binding) validSources.add(source.bindingId);
    }
    return validSources;
  }

  private async resolveLockedResponsibilities(tx: AdminTransaction, organizationId: string, sectionDepartmentId: string, at: Date, additionalUserIds: string[], fenceUserLocks: boolean, reveal: boolean): Promise<ManagementResponsibilitiesDto> {
    if (!Number.isFinite(at.getTime())) adminError('STRUCTURE_REFERENCE_INVALID', 409);
    const result: ManagementResponsibilitiesDto = { organizationId, sectionDepartmentId, at, responsibilities: [], issues: [] };
    // Authentication writers lock users first; callers must resolve before taking structure locks.
    const candidates = await this.responsibilityConfiguration(tx, organizationId, sectionDepartmentId, at);
    const candidateAssignments = candidates.positions.length ? await tx.userPosition.findMany({
      where: { organizationId, positionId: { in: candidates.positions }, startedAt: { lte: at }, OR: [{ endedAt: null }, { endedAt: { gt: at } }] },
      select: { userId: true },
    }) : [];
    const lockedUsers = new Set((await this.lockUsers(tx, organizationId, [...candidateAssignments.map(({ userId }) => userId), ...additionalUserIds])).map(({ id }) => id));
    // Later live resolvers must not grow the user lock set after this caller takes project locks.
    if (fenceUserLocks && !this.userLockBudgets.has(tx)) this.userLockBudgets.set(tx, lockedUsers);
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR SHARE`;
    await this.lockDepartments(tx, organizationId, [sectionDepartmentId], false);
    const organization = await tx.organization.findUnique({ where: { id: organizationId } });
    const section = await tx.department.findFirst({ where: { organizationId, id: sectionDepartmentId, status: 'ACTIVE' } });
    if (!organization || organization.status !== 'ACTIVE' || organization.type !== 'INTERNAL' || !section) {
      result.issues.push(...(['SECTION_MANAGER', 'MINISTER'] as const).map((responsibility) => ({ responsibility, code: 'STRUCTURE_INACTIVE' as const })));
      return result;
    }
    const { scopes, managers, ministers, positions } = await this.responsibilityConfiguration(tx, organizationId, sectionDepartmentId, at);
    await this.lockPositions(tx, organizationId, positions, false);
    if (positions.length) {
      const assignments = await tx.userPosition.findMany({
        where: { organizationId, positionId: { in: positions }, startedAt: { lte: at }, OR: [{ endedAt: null }, { endedAt: { gt: at } }] },
        select: { id: true, userId: true },
      });
      // Never acquire a new user lock after structure locks; a changed candidate set needs a retry.
      if (assignments.some(({ userId }) => !lockedUsers.has(userId))) adminError('CONCURRENCY_CONFLICT', 409);
      await this.lockAssignmentRows(tx, organizationId, assignments, false);
    }
    for (const responsibility of ['SECTION_MANAGER', 'MINISTER'] as const) {
      if (responsibility === 'MINISTER' && scopes.length !== 1) {
        result.issues.push({ responsibility, code: scopes.length ? 'SCOPE_AMBIGUOUS' : 'SCOPE_MISSING' });
        continue;
      }
      const bindings = responsibility === 'SECTION_MANAGER' ? managers : ministers;
      if (bindings.length !== 1) {
        result.issues.push({ responsibility, code: bindings.length ? 'BINDING_AMBIGUOUS' : 'BINDING_MISSING' });
        continue;
      }
      const binding = bindings[0]!;
      const scope = responsibility === 'MINISTER' ? scopes[0]! : null;
      const department = await tx.department.findFirst({ where: { organizationId, id: binding.departmentId, status: 'ACTIVE' } });
      if (!department || (scope && !await this.isDescendant(tx, organizationId, scope.departmentId, sectionDepartmentId))) {
        result.issues.push({ responsibility, code: 'STRUCTURE_INACTIVE' });
        continue;
      }
      const assignments = await tx.$queryRaw<Assignment[]>(Prisma.sql`${this.effectiveAssignments(organizationId, at)}
        AND a.position_id = ${binding.positionId}::uuid AND p.department_id = ${binding.departmentId}::uuid
        ${scope ? Prisma.sql`AND a.id = ${scope.ministerAssignmentId}::uuid` : Prisma.empty} ORDER BY a.id`);
      if (assignments.length !== 1) {
        result.issues.push({ responsibility, code: assignments.length ? 'ASSIGNMENT_AMBIGUOUS' : 'ASSIGNMENT_MISSING' });
        continue;
      }
      result.responsibilities.push({ ...this.assignmentResult(assignments[0]!, reveal), responsibility,
        bindingId: binding.id, bindingVersion: binding.version, scopeId: scope?.id ?? null, scopeVersion: scope?.version ?? null,
        departmentVersion: department.version, sectionDepartmentVersion: section.version, organizationVersion: organization.version,
      });
    }
    return result;
  }

  private async responsibilityConfiguration(tx: AdminTransaction, organizationId: string, sectionDepartmentId: string, at: Date) {
    const scopes = await this.scopes(tx, organizationId, Prisma.sql`section_department_id = ${sectionDepartmentId}::uuid AND NOT department_leadership AND status = 'ACTIVE' AND valid_from <= ${at} AND (valid_to IS NULL OR valid_to > ${at})`);
    const managers = await this.bindings(tx, organizationId, Prisma.sql`department_id = ${sectionDepartmentId}::uuid AND responsibility = 'SECTION_MANAGER' AND status = 'ACTIVE'`);
    const ministers = scopes.length === 1 ? await this.bindings(tx, organizationId, Prisma.sql`department_id = ${scopes[0]!.departmentId}::uuid AND responsibility = 'MINISTER' AND status = 'ACTIVE'`) : [];
    return { scopes, managers, ministers, positions: [...new Set([...managers, ...ministers].map(({ positionId }) => positionId))].sort() };
  }

  private bindings(tx: AdminTransaction, organizationId: string, condition: Prisma.Sql) {
    return tx.$queryRaw<ManagementBindingDto[]>(Prisma.sql`SELECT ${bindingColumns} FROM department_management_bindings WHERE organization_id = ${organizationId}::uuid AND ${condition}`);
  }

  private scopes(tx: AdminTransaction, organizationId: string, condition: Prisma.Sql) {
    return tx.$queryRaw<MinisterScopeDto[]>(Prisma.sql`SELECT ${scopeColumns} FROM department_minister_scopes WHERE organization_id = ${organizationId}::uuid AND ${condition}`);
  }

  private async retireStaleMinisterScopes(tx: AdminTransaction, actor: AdminActor, organizationId: string, sectionDepartmentId: string,
    departmentLeadership: boolean, validFrom: Date, validTo: Date | null, traceId: string) {
    const staleScopes = await this.scopes(tx, organizationId, Prisma.sql`
      section_department_id = ${sectionDepartmentId}::uuid AND department_leadership::integer = ${Number(departmentLeadership)}::integer
      AND status = 'ACTIVE' AND tstzrange(valid_from, valid_to, '[)') && tstzrange(${validFrom}::timestamptz, ${validTo}::timestamptz, '[)')
      AND department_id NOT IN (
        WITH RECURSIVE lineage AS (
          SELECT id, parent_id FROM departments WHERE organization_id = ${organizationId}::uuid AND id = ${sectionDepartmentId}::uuid
          UNION SELECT parent.id, parent.parent_id FROM departments parent JOIN lineage ON lineage.parent_id = parent.id
          WHERE parent.organization_id = ${organizationId}::uuid
        ) SELECT id FROM lineage WHERE id <> ${sectionDepartmentId}::uuid
      ) ORDER BY id`);
    for (const before of staleScopes) {
      if (before.version === 2147483647) adminError('CONCURRENCY_CONFLICT', 409);
      const [retired] = await this.configurationQuery<MinisterScopeDto>(tx, Prisma.sql`
        UPDATE department_minister_scopes SET status = 'DISABLED', version = version + 1, updated_by = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP
        WHERE organization_id = ${organizationId}::uuid AND id = ${before.id}::uuid AND version = ${before.version} AND status = 'ACTIVE'
        RETURNING ${scopeColumns}`);
      if (!retired) adminError('CONCURRENCY_CONFLICT', 409);
      await this.scopeAudit(tx, actor, retired, undefined, traceId, before, 'DEPARTMENT_NO_LONGER_ANCESTOR');
    }
  }

  private async lockOrganization(tx: AdminTransaction, organizationId: string) {
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR SHARE`;
    await this.activeOrganization(tx, organizationId);
  }

  private async activeOrganization(tx: AdminTransaction, organizationId: string) {
    const organization = await tx.organization.findUnique({ where: { id: organizationId } });
    if (!organization) adminError('ORGANIZATION_NOT_FOUND', 404);
    if (organization.status !== 'ACTIVE') adminError('ORGANIZATION_DISABLED', 403);
    if (organization.type !== 'INTERNAL') adminError('STRUCTURE_REFERENCE_INVALID', 409);
    return organization;
  }

  private async lockDepartments(tx: AdminTransaction, organizationId: string, ids: string[], write = true) {
    if (!ids.length) return;
    await tx.$queryRaw(Prisma.sql`WITH RECURSIVE ancestors AS (
      SELECT id, parent_id FROM departments WHERE organization_id = ${organizationId}::uuid AND id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
      UNION SELECT d.id, d.parent_id FROM departments d JOIN ancestors a ON a.parent_id = d.id WHERE d.organization_id = ${organizationId}::uuid
    ) SELECT d.id FROM departments d WHERE d.organization_id = ${organizationId}::uuid AND d.id IN (SELECT id FROM ancestors)
    ORDER BY d.id ${write ? Prisma.sql`FOR UPDATE OF d` : Prisma.sql`FOR SHARE OF d`}`);
  }

  private async lockPositions(tx: AdminTransaction, organizationId: string, ids: string[], write = true) {
    const unique = [...new Set(ids)].sort();
    if (unique.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM positions WHERE organization_id = ${organizationId}::uuid AND id IN (${Prisma.join(unique.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id ${write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`);
  }

  private async lockUsers(tx: AdminTransaction, organizationId: string, ids: string[]): Promise<{ id: string }[]> {
    const userIds = [...new Set(ids)].sort();
    const budget = this.userLockBudgets.get(tx);
    if (budget && userIds.some(id => !budget.has(id))) adminError('CONCURRENCY_CONFLICT', 409);
    return this.identity.lockResponsibilityUsers(tx, organizationId, userIds);
  }

  private async lockAssignmentRows(tx: AdminTransaction, organizationId: string, rows: { id: string; userId: string }[], write = true) {
    await this.lockUsers(tx, organizationId, rows.map(({ userId }) => userId));
    const ids = rows.map(({ id }) => id).sort();
    if (ids.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM user_positions WHERE organization_id = ${organizationId}::uuid AND id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))}) ORDER BY id ${write ? Prisma.sql`FOR UPDATE` : Prisma.sql`FOR SHARE`}`);
  }

  private async lockAssignment(tx: AdminTransaction, organizationId: string, id: string) {
    const before = await tx.userPosition.findFirst({ where: { organizationId, id }, include: assignmentInclude });
    if (!before) adminError('STRUCTURE_REFERENCE_INVALID', 409);
    await this.lockPositions(tx, organizationId, [before.positionId]);
    await this.lockAssignmentRows(tx, organizationId, [before]);
    const assignment = await tx.userPosition.findFirst({ where: { organizationId, id }, include: assignmentInclude });
    if (!assignment) adminError('STRUCTURE_REFERENCE_INVALID', 409);
    const user = await this.identity.responsibilityUser(tx, organizationId, assignment.userId);
    if (!user) adminError('STRUCTURE_REFERENCE_INVALID', 409);
    return { ...assignment, user };
  }

  private async refreshAccess(tx: AdminTransaction, actor: AdminActor, organizationId: string) {
    await assertRecentAuthentication(tx, actor);
    await assertAdminAccess(tx, actor, organizationId, 'organization:structure:manage');
  }

  private async assertBindingPosition(tx: AdminTransaction, organizationId: string, departmentId: string, positionId: string) {
    const position = await tx.position.findFirst({ where: { organizationId, id: positionId, departmentId, status: 'ACTIVE', department: { status: 'ACTIVE' } } });
    if (!position) adminError('STRUCTURE_REFERENCE_INVALID', 409);
  }

  private async assertMinisterScope(tx: AdminTransaction, organizationId: string, departmentId: string, sectionDepartmentId: string, assignment: Assignment, departmentLeadership: boolean) {
    if (!await this.isDescendant(tx, organizationId, departmentId, sectionDepartmentId)) adminError('STRUCTURE_REFERENCE_INVALID', 409);
    if (departmentLeadership) {
      const configuration = await this.readResponsibleAppointments(tx, organizationId, departmentId);
      const [effective] = await tx.$queryRaw<Assignment[]>(Prisma.sql`${this.effectiveAssignments(organizationId, new Date())}
        AND a.id = ${assignment.id}::uuid AND p.department_id = ${departmentId}::uuid`);
      if (!effective || !configuration.assignmentIds.includes(assignment.id)) adminError('STRUCTURE_REFERENCE_INVALID', 409);
      return undefined;
    }
    const bindings = await this.bindings(tx, organizationId, Prisma.sql`department_id = ${departmentId}::uuid AND responsibility = 'MINISTER' AND status = 'ACTIVE'`);
    if (bindings.length !== 1 || bindings[0]!.positionId !== assignment.positionId || assignment.position.departmentId !== departmentId
      || assignment.position.organizationId !== organizationId || assignment.position.status !== 'ACTIVE' || assignment.position.department?.status !== 'ACTIVE') adminError('STRUCTURE_REFERENCE_INVALID', 409);
    if (!(await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM (${this.identity.workflowEligibleUsers(organizationId)}) identity_users
      WHERE id = ${assignment.userId}::uuid`))[0]) adminError('STRUCTURE_REFERENCE_INVALID', 409);
    return bindings[0]!;
  }

  private async isDescendant(tx: AdminTransaction, organizationId: string, departmentId: string, sectionDepartmentId: string) {
    if (departmentId === sectionDepartmentId) return false;
    const seen = new Set<string>();
    let id: string | null = sectionDepartmentId;
    while (id && !seen.has(id)) {
      seen.add(id);
      const current: { id: string; parentId: string | null } | null = await tx.department.findFirst({ where: { organizationId, id, status: 'ACTIVE' }, select: { id: true, parentId: true } });
      if (!current) return false;
      if (current.id === departmentId) return true;
      id = current.parentId;
    }
    return false;
  }

  private assertInterval(assignment: Assignment, from: Date, to: Date | null) {
    if (!Number.isFinite(from.getTime()) || (to !== null && (!Number.isFinite(to.getTime()) || to <= from))
      || from < assignment.startedAt || (assignment.endedAt !== null && (to === null || to > assignment.endedAt))) adminError('STRUCTURE_REFERENCE_INVALID', 409);
  }

  private effectiveAssignments(organizationId: string, at: Date): Prisma.Sql {
    return Prisma.sql`WITH identity_users AS (${this.identity.workflowEligibleUsers(organizationId)})
      SELECT a.id, a.user_id AS "userId", a.position_id AS "positionId", a.started_at AS "startedAt", a.ended_at AS "endedAt",
        jsonb_build_object('username', u.username, 'fullName', u.full_name) AS "user",
        jsonb_build_object('organizationId', p.organization_id, 'departmentId', p.department_id, 'status', p.status,
          'name', p.name, 'version', p.version, 'department', jsonb_build_object('status', d.status)) AS position
      FROM user_positions a JOIN identity_users u ON u.id = a.user_id
      JOIN positions p ON p.id = a.position_id AND p.organization_id = a.organization_id
      JOIN departments d ON d.id = p.department_id AND d.organization_id = a.organization_id
      JOIN organizations o ON o.id = a.organization_id
      WHERE a.organization_id = ${organizationId}::uuid AND a.started_at <= ${at} AND (a.ended_at IS NULL OR a.ended_at > ${at})
        AND p.status = 'ACTIVE' AND d.status = 'ACTIVE' AND o.status = 'ACTIVE' AND o.type = 'INTERNAL'
        AND p.deleted_at IS NULL AND d.deleted_at IS NULL AND o.deleted_at IS NULL
        AND NOT p.configuration_required AND NOT d.configuration_required AND NOT o.configuration_required`;
  }

  private assignmentResult(row: Assignment, reveal: boolean): ResponsibilityAssignmentDto {
    if (row.position.departmentId === null) adminError('STRUCTURE_REFERENCE_INVALID', 409);
    return { assignmentId: row.id, userId: row.userId, username: projectEmployeeNumber(row.user.username, reveal), fullName: row.user.fullName,
      positionId: row.positionId, positionName: row.position.name, positionVersion: row.position.version,
      departmentId: row.position.departmentId, startedAt: row.startedAt, endedAt: row.endedAt,
    };
  }

  private async configurationQuery<Row>(tx: AdminTransaction, query: Prisma.Sql): Promise<Row[]> {
    try {
      return await tx.$queryRaw<Row[]>(query);
    } catch (error) {
      const metadata = (error as { meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } }).meta;
      const sqlState = metadata?.code ?? metadata?.driverAdapterError?.cause?.originalCode;
      if (sqlState === '23P01' || sqlState === '23505') adminError('CONCURRENCY_CONFLICT', 409);
      if (sqlState === '23503' || sqlState === '23514') adminError('STRUCTURE_REFERENCE_INVALID', 409);
      throw error;
    }
  }

  private bindingAudit(tx: AdminTransaction, actor: AdminActor, row: ManagementBindingDto, traceId: string, before?: ManagementBindingDto) {
    return this.audit.record({ actorUserId: actor.id, organizationId: row.organizationId, action: before ? 'MANAGEMENT_BINDING_UPDATED' : 'MANAGEMENT_BINDING_CREATED',
      resourceType: 'DepartmentManagementBinding', resourceId: row.id, outcome: 'SUCCESS', traceId,
      metadata: { departmentId: row.departmentId, responsibility: row.responsibility, positionId: row.positionId, status: row.status, resourceVersion: row.version,
        ...(before ? { previousPositionId: before.positionId, previousStatus: before.status, previousResourceVersion: before.version } : {}),
      },
    }, tx);
  }

  private scopeAudit(tx: AdminTransaction, actor: AdminActor, row: MinisterScopeDto, binding: ManagementBindingDto | undefined, traceId: string,
    before?: MinisterScopeDto, reasonCode?: 'DEPARTMENT_NO_LONGER_ANCESTOR') {
    return this.audit.record({ actorUserId: actor.id, organizationId: row.organizationId, action: before ? 'MINISTER_SCOPE_UPDATED' : 'MINISTER_SCOPE_CREATED',
      resourceType: 'DepartmentMinisterScope', resourceId: row.id, outcome: 'SUCCESS', traceId,
      metadata: { departmentId: row.departmentId, sectionDepartmentId: row.sectionDepartmentId, ministerAssignmentId: row.ministerAssignmentId,
        ...(reasonCode ? { reasonCode } : binding ? { bindingId: binding.id, bindingVersion: binding.version } : { departmentLeadership: true }),
        validFrom: row.validFrom.toISOString(), validTo: row.validTo?.toISOString() ?? null,
        status: row.status, resourceVersion: row.version,
        ...(before ? { previousSectionDepartmentId: before.sectionDepartmentId, previousMinisterAssignmentId: before.ministerAssignmentId,
          previousValidFrom: before.validFrom.toISOString(), previousValidTo: before.validTo?.toISOString() ?? null,
          previousStatus: before.status, previousResourceVersion: before.version } : {}),
      },
    }, tx);
  }
}
