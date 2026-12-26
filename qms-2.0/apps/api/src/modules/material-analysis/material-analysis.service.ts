import { HttpException, Inject, Injectable } from '@nestjs/common';
import { assertProblemWorkflowScope } from '../../common/problem-workflow/problem-workflow-access.js';
import { AdminMutationService, adminPermissions, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { canReadEmployeeNumber, employeeNumberMask, projectEmployeeNumber } from '../../common/security/employee-number.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma, type MaterialAnalysis } from '../../generated/prisma/client.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { FileLifecycleService } from '../file-management/file-lifecycle.service.js';
import { NumberingService } from '../problem-index/numbering.service.js';
import { featurePredicate } from '../workflow/workflow-access-policy.js';
import type { ConfirmMaterialAnalysisSourceDto, CreateMaterialAnalysisDto, MaterialAnalysisAssigneeQueryDto, MaterialAnalysisDetailDto, MaterialAnalysisItemDto, MaterialAnalysisMutationDto, MaterialAnalysisQueryDto, MaterialAnalysisSourceQueryDto } from './material-analysis.dto.js';
import { analysisError, canHandleMaterialAnalysis, canSupplementMaterialAnalysis, hasMaterialAnalysisReopenAccess, MATERIAL_ANALYSIS_ACTIVE, MATERIAL_ANALYSIS_PERMISSIONS, MATERIAL_ANALYSIS_STATUSES, materialAnalysisActive as active, materialAnalysisTransition, type MaterialAnalysisAction, type MaterialAnalysisConclusion, type MaterialAnalysisStatus } from './material-analysis-policy.js';
import { MATERIAL_ANALYSIS_SOURCE_ACCESS, type MaterialAnalysisSourceAccess, type MaterialAnalysisSourceDomain, type MaterialAnalysisSourceFacts, type MaterialAnalysisSourceRef } from './material-analysis-source.js';

const permissions = MATERIAL_ANALYSIS_PERMISSIONS;
const sourceReadPermissions = {
  PROCESS: 'process-quality:defects:read',
  CUSTOMER: 'customer-quality:complaints:read',
  INCOMING: 'supplier-incoming:defects:read',
} as const;
const localOffset = 8 * 60 * 60 * 1000;
const internalId = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const sourceLabelText = (text: string | null | undefined) => text?.trim() && !internalId.test(text) ? text.trim().slice(0, 160) : null;
const day = (value: Date) => value.toISOString().slice(0, 10);
const localToday = () => day(new Date(Date.now() + localOffset));
const normalize = (value: string | null | undefined) => value?.trim() || null;

function dateOnly(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || day(date) !== value) analysisError('MATERIAL_ANALYSIS_DATE_INVALID', 400);
  return date;
}

function json(value: Prisma.JsonValue): Prisma.JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function textField(fields: Prisma.JsonObject, name: string) {
  const value = fields[name];
  return typeof value === 'string' ? value : null;
}

function fileFields(fields: Prisma.JsonObject, name: string) {
  const value = fields[name];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function refFor(source: MaterialAnalysisSourceQueryDto): MaterialAnalysisSourceRef {
  if (source.sourceDomain === 'INCOMING' && source.materialId) analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 400);
  return { domain: source.sourceDomain, id: source.sourceId.toLowerCase(), materialId: source.materialId?.toLowerCase() };
}

function sourceOf(row: MaterialAnalysis): MaterialAnalysisSourceRef {
  const domain = row.sourceDomain as MaterialAnalysisSourceDomain;
  return { domain, id: row.sourceId, materialId: domain === 'INCOMING' ? undefined : row.materialObjectId };
}

function escapeContains(value: string | undefined) {
  return value?.trim().replace(/[\\%_]/g, '\\$&') || undefined;
}

export async function lockMaterialAnalysis(tx: AdminTransaction, organizationId: string, id: string, share = false, allowDeleted = false) {
  await tx.$queryRaw(Prisma.sql`SELECT id FROM material_analyses WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid
    ${allowDeleted ? Prisma.empty : Prisma.sql`AND deleted_at IS NULL`}
    ${share ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR UPDATE`}`);
  const row = await tx.materialAnalysis.findFirst({ where: { id, organizationId, deletedAt: allowDeleted ? undefined : null } });
  if (!row) analysisError('MATERIAL_ANALYSIS_NOT_FOUND', 404);
  return row;
}

function activeSiblings(organizationId: string, sourceDomain: string, sourceId: string, materialObjectId: string): Prisma.MaterialAnalysisWhereInput {
  return { organizationId, sourceDomain, sourceId, materialObjectId, deletedAt: null, status: { in: [...MATERIAL_ANALYSIS_ACTIVE] } };
}

async function lockAnalysisSourceObject(tx: AdminTransaction, organizationId: string, sourceDomain: string, sourceId: string, materialObjectId: string) {
  const key = ['material-analysis', organizationId, sourceDomain, sourceId, materialObjectId].join(':');
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
}

function actionList(row: MaterialAnalysis, userId: string, granted: readonly string[]) {
  const actions: MaterialAnalysisAction[] = [];
  if (row.deletedAt) return actions;
  if (active(row.status) && granted.includes(permissions.assign)) actions.push('ASSIGN');
  const canSupplement = canSupplementMaterialAnalysis(row, userId, granted);
  if (row.status === 'PENDING' && canSupplement) actions.push('WITHDRAW');
  if (canHandleMaterialAnalysis(row, userId, granted)) {
    actions.push('UPDATE');
    if (row.status === 'PENDING') actions.push('START', 'REJECT');
    if (row.status === 'IN_ANALYSIS') actions.push('COMPLETE', 'TERMINATE');
  } else if (canSupplement) actions.push('SUPPLEMENT');
  if (row.status === 'TERMINATED' && hasMaterialAnalysisReopenAccess(row, userId, granted)) actions.push('REOPEN');
  if (granted.includes(permissions.delete)) actions.push('DELETE');
  return actions;
}

function eventStatus(changes: Prisma.JsonObject, field: string) {
  const value = textField(changes, field) as MaterialAnalysisStatus | null;
  return value && MATERIAL_ANALYSIS_STATUSES.includes(value) ? value : undefined;
}

@Injectable()
export class MaterialAnalysisService {
  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService, private readonly audit: AuditLogService,
    private readonly numbering: NumberingService, private readonly files: FileLifecycleService,
    @Inject(MATERIAL_ANALYSIS_SOURCE_ACCESS) private readonly sources: MaterialAnalysisSourceAccess) {}

  private scope(actor: AdminActor, organizationId?: string) {
    return (actor.scopeOrganizationId ?? organizationId ?? actor.organizationId).toLowerCase();
  }

  private async authorize(tx: AdminTransaction, actor: AdminActor, organizationId: string) {
    await assertActiveAuthentication(tx, actor);
    await assertProblemWorkflowScope(tx, { ...actor, scopeOrganizationId: organizationId }, organizationId);
    return assertAdminAccess(tx, actor, organizationId, permissions.read);
  }

  async state(actor: AdminActor, query: MaterialAnalysisSourceQueryDto) {
    const organizationId = this.scope(actor, query.organizationId);
    const ref = refFor(query);
    return this.prisma.$transaction(async tx => {
      const granted = await this.authorize(tx, actor, organizationId);
      const source = await this.sources.read(tx, { ...actor, scopeOrganizationId: organizationId }, ref, false);
      if (!source) analysisError('MATERIAL_ANALYSIS_SOURCE_NOT_FOUND', 404);
      const hasObject = ref.domain !== 'PROCESS' || ref.materialId;
      const select = { id: true, number: true, status: true } as const;
      const current = hasObject ? await tx.materialAnalysis.findFirst({ where: activeSiblings(organizationId, ref.domain, ref.id, ref.materialId ?? ref.id), select }) : null;
      const latest = current ?? (hasObject ? await tx.materialAnalysis.findFirst({
        where: { organizationId, sourceDomain: ref.domain, sourceId: ref.id, materialObjectId: ref.materialId ?? ref.id, deletedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], select,
      }) : null);
      const sqe = source.responsibleSqeId ? await tx.user.findFirst({ where: { id: source.responsibleSqeId, organizationId, deletedAt: null },
        select: { fullName: true, username: true } }) : null;
      const canReadSupplier = granted.includes('supplier-quality:profiles:read');
      return { sourceVersion: source.version, eligible: source.eligible, analysisCompleted: source.analysisCompleted,
        sourceComplete: !!normalize(source.materialCode),
        sourceLabel: sourceLabelText(source.sourceLabel) ?? sourceLabelText(source.defectDescription) ?? '原单', defectDescription: source.defectDescription, materialCode: source.materialCode, materialName: source.materialName,
        supplierId: canReadSupplier ? source.supplierId : null, supplierName: canReadSupplier ? source.supplierName : null,
        materialBatch: source.materialBatch, traceCode: source.traceCode ?? null,
        responsibleSqeId: source.responsibleSqeId, responsibleSqeName: sqe ? sqe.fullName || projectEmployeeNumber(sqe.username, canReadEmployeeNumber(granted)) : null,
        latestRequestId: latest?.id ?? null, latestRequestNumber: latest?.number ?? null,
        latestRequestStatus: latest?.status as MaterialAnalysisStatus | undefined ?? null,
        canConfirm: false,
        canCreate: ref.domain !== 'INCOMING' && !!ref.materialId && source.eligible && !!normalize(source.materialCode)
          && (!latest || !active(latest.status)) && granted.includes(permissions.create) };
    });
  }

  async confirm(actor: AdminActor, body: ConfirmMaterialAnalysisSourceDto, traceId: string, key?: string) {
    const organizationId = this.scope(actor, body.organizationId);
    const scoped = { ...actor, scopeOrganizationId: organizationId };
    const ref = refFor(body);
    if (ref.domain !== 'PROCESS') analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 400);
    await this.mutations.run({ actor: scoped, organizationId, key, traceId, action: 'MATERIAL_ANALYSIS_SOURCE_CONFIRMED',
      payload: { ref, expectedVersion: body.expectedVersion, conclusion: normalize(body.conclusion) }, permission: [permissions.read, permissions.create], isolationLevel: 'ReadCommitted' }, async tx => {
      await assertProblemWorkflowScope(tx, scoped, organizationId);
      await this.sources.confirm(tx, scoped, ref, body.expectedVersion, normalize(body.conclusion) ?? undefined);
      await this.reauthorizeMutation(tx, scoped, organizationId, permissions.create);
      return null;
    }, undefined, async tx => {
      if (!await this.sources.read(tx, scoped, ref, false)) analysisError('MATERIAL_ANALYSIS_SOURCE_NOT_FOUND', 404);
    });
    return this.state(scoped, body);
  }

  async list(actor: AdminActor, query: MaterialAnalysisQueryDto) {
    const organizationId = this.scope(actor, query.organizationId);
    const scoped = { ...actor, scopeOrganizationId: organizationId };
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const today = localToday();
    return this.prisma.$transaction(async tx => {
      const granted = await this.authorize(tx, scoped, organizationId);
      if (query.sourceId && !query.sourceDomain) analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 400);
      if (query.sourceId && query.sourceDomain && !await this.sources.read(tx, scoped,
        { id: query.sourceId.toLowerCase(), domain: query.sourceDomain }, false)) analysisError('MATERIAL_ANALYSIS_SOURCE_NOT_FOUND', 404);
      const dueFrom = query.dueFrom === undefined ? undefined : dateOnly(query.dueFrom);
      const dueTo = query.dueTo === undefined ? undefined : dateOnly(query.dueTo);
      if (dueFrom && dueTo && dueFrom > dueTo) analysisError('MATERIAL_ANALYSIS_DATE_INVALID', 400);
      const contains = (value: string | undefined) => value ? { contains: value, mode: 'insensitive' as const } : undefined;
      const search = escapeContains(query.search);
      const sourceLabel = escapeContains(query.sourceLabel);
      const filters: Prisma.MaterialAnalysisWhereInput[] = [];
      if (query.view === 'MINE') filters.push({ assigneeUserId: actor.id, status: { in: [...MATERIAL_ANALYSIS_ACTIVE] } });
      if (query.view === 'ENDED') filters.push({ status: { notIn: [...MATERIAL_ANALYSIS_ACTIVE] } });
      if (query.view === 'OVERDUE') filters.push({ status: { in: [...MATERIAL_ANALYSIS_ACTIVE] }, dueOn: { lt: dateOnly(today) } });
      const visibleSourceDomains = Object.entries(sourceReadPermissions).filter(([, permission]) => granted.includes(permission)).map(([domain]) => domain);
      const labelFilter = async (value: string): Promise<Prisma.MaterialAnalysisWhereInput> => ({ id: { in: await this.visibleSourceLabelMatches(
        tx, scoped, organizationId, query.sourceDomain ? visibleSourceDomains.filter(domain => domain === query.sourceDomain) : visibleSourceDomains, value,
      ) } });
      if (search) filters.push({ OR: [{ number: contains(search) }, { materialCode: contains(search) },
        { materialName: contains(search) }, { supplierName: contains(search) }, await labelFilter(search)] });
      if (sourceLabel) filters.push(await labelFilter(sourceLabel));
      if (query.logistics === 'RECEIVED') filters.push({ details: { path: ['receivedOn'], not: Prisma.AnyNull } });
      if (query.logistics === 'SHIPPED') filters.push({ AND: [{ details: { path: ['receivedOn'], equals: Prisma.AnyNull } }, { details: { path: ['shippedOn'], not: Prisma.AnyNull } }] });
      if (query.logistics === 'NOT_SHIPPED') filters.push({ details: { path: ['shippedOn'], equals: Prisma.AnyNull } });
      const where: Prisma.MaterialAnalysisWhereInput = { organizationId, deletedAt: null, sourceDomain: query.sourceDomain, sourceId: query.sourceId,
        assigneeUserId: query.assigneeUserId, supplierId: query.supplierId, status: query.status, number: contains(escapeContains(query.number)),
        materialCode: contains(escapeContains(query.materialCode)), dueOn: dueFrom || dueTo ? { gte: dueFrom, lte: dueTo } : undefined, AND: filters };
      const rows = await tx.materialAnalysis.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize });
      const assignees = await tx.user.findMany({ where: { organizationId, id: { in: [...new Set(rows.flatMap(row => row.assigneeUserId ? [row.assigneeUserId] : []))] }, deletedAt: null }, select: { id: true, fullName: true, username: true } });
      const names = new Map(assignees.map(user => [user.id, user.fullName || projectEmployeeNumber(user.username, canReadEmployeeNumber(granted))]));
      const items: MaterialAnalysisItemDto[] = [];
      for (const row of rows) items.push(this.item(row, row.assigneeUserId ? names.get(row.assigneeUserId) ?? null : null, await this.readCurrentSource(tx, scoped, row), actionList(row, actor.id, granted), today));
      return { page, pageSize, total: await tx.materialAnalysis.count({ where }), items };
    }, { isolationLevel: 'RepeatableRead' });
  }

  private async visibleSourceLabelMatches(tx: AdminTransaction, actor: AdminActor, organizationId: string, domains: string[], value: string) {
    const matches: string[] = [];
    if (!domains.length) return matches;
    const visibility = new Map<string, boolean>();
    const batchSize = 250;
    const needle = value.replace(/\\([\\%_])/g, '$1').toLowerCase();
    let after: string | undefined;
    for (;;) {
      const candidates: MaterialAnalysis[] = await tx.materialAnalysis.findMany({
        where: { organizationId, deletedAt: null, sourceDomain: { in: domains }, id: { gt: after },
          OR: [{ sourceSnapshot: { path: ['sourceLabel'], string_contains: value, mode: 'insensitive' } },
            { sourceSnapshot: { path: ['defectDescription'], string_contains: value, mode: 'insensitive' } }] },
        orderBy: { id: 'asc' }, take: batchSize,
      });
      for (const row of candidates) {
        if (!this.snapshotSourceLabel(row)?.toLowerCase().includes(needle)) continue;
        const key = [row.sourceDomain, row.sourceId, row.materialObjectId].join(':');
        let visible = visibility.get(key);
        if (visible === undefined) {
          visible = !!await this.readCurrentSource(tx, actor, row);
          visibility.set(key, visible);
        }
        if (visible) matches.push(row.id);
      }
      if (candidates.length < batchSize) return matches;
      after = candidates.at(-1)!.id;
    }
  }

  async assignees(actor: AdminActor, query: MaterialAnalysisAssigneeQueryDto) {
    const organizationId = this.scope(actor, query.organizationId);
    return this.prisma.$transaction(async tx => {
      const granted = await this.authorize(tx, actor, organizationId);
      if (!granted.includes(permissions.assign)) analysisError('FEATURE_PERMISSION_DENIED', 403);
      const search = query.search?.trim().toLowerCase();
      const organization = Prisma.sql`${organizationId}::uuid`;
      const user = Prisma.sql`candidate.id`;
      const showEmployeeNumber = canReadEmployeeNumber(granted);
      return tx.$queryRaw<Array<{ id: string; name: string }>>(Prisma.sql`
        SELECT candidate.id, COALESCE(NULLIF(candidate.full_name, ''), ${showEmployeeNumber ? Prisma.sql`candidate.username` : employeeNumberMask}) AS name FROM users candidate
        WHERE candidate.organization_id = ${organization} AND candidate.account_type = 'INTERNAL' AND candidate.status = 'ACTIVE'
          AND candidate.deleted_at IS NULL AND NOT candidate.configuration_required AND NOT candidate.must_change_password
          ${query.selectedId ? Prisma.sql`AND candidate.id = ${query.selectedId}::uuid` : Prisma.empty}
          ${search ? Prisma.sql`AND strpos(lower(concat_ws(' ', candidate.full_name, ${showEmployeeNumber ? Prisma.sql`candidate.username` : Prisma.sql`NULL`})), ${search}) > 0` : Prisma.empty}
          AND ${featurePredicate(user, organization, Prisma.sql`${permissions.handle}`)}
          AND ${featurePredicate(user, organization, Prisma.sql`${permissions.read}`)}
        ORDER BY name ASC, candidate.id ASC LIMIT 20`);
    });
  }

  async detail(actor: AdminActor, id: string, organizationId?: string): Promise<MaterialAnalysisDetailDto> {
    const owner = this.scope(actor, organizationId);
    return this.prisma.$transaction(async tx => {
      const granted = await this.authorize(tx, actor, owner);
      return this.view(tx, { ...actor, scopeOrganizationId: owner }, await lockMaterialAnalysis(tx, owner, id, true), granted);
    });
  }

  private async readCurrentSource(tx: AdminTransaction, actor: AdminActor, row: MaterialAnalysis) {
    try {
      return await this.sources.read(tx, actor, sourceOf(row), false);
    } catch (error) {
      if (error instanceof HttpException && [403, 404].includes(error.getStatus())) return null;
      throw error;
    }
  }

  private async assertAssignee(tx: AdminTransaction, organizationId: string, userId: string) {
    const user = await tx.user.findFirst({ where: { id: userId, organizationId, status: 'ACTIVE', deletedAt: null,
      configurationRequired: false, mustChangePassword: false, accountType: 'INTERNAL' }, select: { id: true } });
    const granted = user ? await adminPermissions(tx, userId, organizationId) : [];
    if (!granted.includes(permissions.handle) || !granted.includes(permissions.read)) analysisError('MATERIAL_ANALYSIS_ASSIGNEE_INVALID', 409);
  }

  async create(actor: AdminActor, body: CreateMaterialAnalysisDto, traceId: string, key?: string) {
    const organizationId = this.scope(actor, body.organizationId);
    const scoped = { ...actor, scopeOrganizationId: organizationId };
    const ref = refFor(body);
    if (ref.domain === 'INCOMING' || !ref.materialId) analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 400);
    const materialObjectId = ref.materialId;
    const dueOn = body.dueOn ? dateOnly(body.dueOn) : null;
    const result = await this.mutations.run({ actor: scoped, organizationId, key, traceId, action: 'MATERIAL_ANALYSIS_CREATED',
      payload: { ...body, organizationId, ...ref }, permission: [permissions.read, permissions.create], isolationLevel: 'ReadCommitted' }, async tx => {
      await assertProblemWorkflowScope(tx, scoped, organizationId);
      const source = await this.sources.read(tx, scoped, ref, true);
      await this.reauthorizeMutation(tx, scoped, organizationId, permissions.create);
      if (!source) analysisError('MATERIAL_ANALYSIS_SOURCE_NOT_FOUND', 404);
      if (source.version !== body.sourceVersion) analysisError('CONCURRENCY_CONFLICT', 409);
      if (!source.eligible) analysisError('MATERIAL_ANALYSIS_SOURCE_NOT_READY', 409);
      const materialCode = normalize(source.materialCode);
      if (!materialCode) analysisError('MATERIAL_ANALYSIS_SOURCE_INCOMPLETE', 409);
      const assignee = body.assigneeUserId ?? null;
      if (assignee) {
        await this.reauthorizeMutation(tx, scoped, organizationId, permissions.assign);
        await this.assertAssignee(tx, organizationId, assignee);
      }
      const siblings = { organizationId, sourceDomain: ref.domain, sourceId: ref.id, materialObjectId };
      await lockAnalysisSourceObject(tx, organizationId, ref.domain, ref.id, materialObjectId);
      if (await tx.materialAnalysis.findFirst({ where: activeSiblings(organizationId, ref.domain, ref.id, materialObjectId), select: { id: true } })) analysisError('MATERIAL_ANALYSIS_ALREADY_ACTIVE', 409);
      const previous = await tx.materialAnalysis.findFirst({ where: { ...siblings, deletedAt: null, ...(body.previousId ? { id: body.previousId } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], select: { id: true } });
      const reason = normalize(body.reason);
      if (body.previousId && !previous) analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 400);
      const { number } = await this.numbering.allocateAnnualBusinessNumber(tx, { organizationId, classification: 'MFA', createdById: actor.id });
      const row = await tx.materialAnalysis.create({ data: { ...siblings, number, sourceVersion: source.version, status: 'PENDING',
        materialName: source.materialName, materialBatch: source.materialBatch, materialCode, supplierId: source.supplierId,
        supplierName: source.supplierName, submittedById: actor.id, assigneeUserId: assignee, dueOn, previousId: previous?.id,
        sourceSnapshot: { sourceLabel: sourceLabelText(source.sourceLabel) ?? sourceLabelText(source.defectDescription), defectDescription: source.defectDescription ?? null, traceCode: source.traceCode ?? null, productCode: source.productCode ?? null },
        details: { sampleQuantity: body.sampleQuantity ?? null, operatingCondition: normalize(body.operatingCondition), manufacturer: normalize(body.manufacturer) } } });
      await this.event(tx, scoped, row, 'CREATE', { reason, assigneeUserId: assignee, dueOn: body.dueOn ?? null }, traceId);
      return { id: row.id };
    }, undefined, async (tx, replay) => {
      if (body.assigneeUserId) await this.reauthorizeMutation(tx, scoped, organizationId, permissions.assign);
      else await this.authorize(tx, scoped, organizationId);
      await lockMaterialAnalysis(tx, organizationId, replay.id, true);
    });
    return this.detail(scoped, result.id, organizationId);
  }

  private async reauthorizeMutation(tx: AdminTransaction, actor: AdminActor, organizationId: string, permission: string) {
    await assertActiveAuthentication(tx, actor);
    await assertProblemWorkflowScope(tx, actor, organizationId);
    return assertAdminAccess(tx, actor, organizationId, [permissions.read, permission]);
  }

  async mutate(actor: AdminActor, id: string, body: MaterialAnalysisMutationDto, traceId: string, key?: string) {
    const organizationId = this.scope(actor, body.organizationId);
    const scoped = { ...actor, scopeOrganizationId: organizationId };
    const action = body.action;
    const permission = action === 'ASSIGN' ? permissions.assign : action === 'DELETE' ? permissions.delete : action === 'REOPEN' ? permissions.read
      : action === 'WITHDRAW' || action === 'SUPPLEMENT' ? permissions.create : permissions.handle;
    const assertActor = (row: MaterialAnalysis, granted: readonly string[]) => {
      if (action === 'REOPEN') {
        if (!hasMaterialAnalysisReopenAccess(row, actor.id, granted)) analysisError('FEATURE_PERMISSION_DENIED', 403);
      } else if (action !== 'ASSIGN' && action !== 'DELETE' && actor.id !== (permission === permissions.create ? row.submittedById : row.assigneeUserId)) {
        analysisError('FEATURE_PERMISSION_DENIED', 403);
      }
    };
    await this.mutations.run({ actor: scoped, organizationId, key, traceId, action: 'MATERIAL_ANALYSIS_UPDATED', payload: { id, ...body, organizationId },
      permission: [permissions.read, permission], isolationLevel: 'ReadCommitted' }, async tx => {
      await assertProblemWorkflowScope(tx, scoped, organizationId);
      const row = await lockMaterialAnalysis(tx, organizationId, id);
      const granted = await this.reauthorizeMutation(tx, scoped, organizationId, permission);
      assertActor(row, granted);
      if (row.version !== body.expectedVersion) analysisError('CONCURRENCY_CONFLICT', 409);
      const reason = normalize(body.reason);
      if (['REJECT', 'WITHDRAW', 'TERMINATE'].includes(action) && !reason) analysisError('MATERIAL_ANALYSIS_REASON_REQUIRED', 400);
      if (action !== 'ASSIGN' && body.assigneeUserId !== undefined) analysisError('FEATURE_PERMISSION_DENIED', 403);
      if (action === 'SUPPLEMENT' && [body.dueOn, body.plan, body.shippedOn, body.trackingNumber, body.receivedOn, body.expectedResponseOn,
        body.interimSummary, body.conclusion, body.conclusionSummary, body.noReportReason].some(value => value !== undefined)) analysisError('FEATURE_PERMISSION_DENIED', 403);
      const now = new Date();
      if (action === 'DELETE') {
        const deleted = await tx.materialAnalysis.update({ where: { id }, data: { deletedAt: now, version: { increment: 1 } } });
        await this.event(tx, scoped, deleted, action, { reason, previousStatus: row.status }, traceId);
        return { id };
      }
      const status = materialAnalysisTransition(row.status as MaterialAnalysisStatus, action);
      if (action === 'REOPEN') {
        await lockAnalysisSourceObject(tx, organizationId, row.sourceDomain, row.sourceId, row.materialObjectId);
        const current = await tx.materialAnalysis.findFirst({ where: activeSiblings(organizationId, row.sourceDomain, row.sourceId, row.materialObjectId), select: { number: true } });
        if (current) analysisError('MATERIAL_ANALYSIS_ALREADY_ACTIVE', 409, current.number);
      }
      const details = json(row.details);
      const handlesProgress = action === 'START' || action === 'UPDATE' || action === 'COMPLETE';
      const patch = handlesProgress || action === 'SUPPLEMENT' ? await this.detailsPatch(tx, scoped, id, details, body) : {};
      const assignee = action === 'ASSIGN' ? normalize(body.assigneeUserId)?.toLowerCase() : undefined;
      const dueOn = handlesProgress && body.dueOn ? dateOnly(body.dueOn) : undefined;
      if (action === 'ASSIGN') {
        if (!assignee) analysisError('MATERIAL_ANALYSIS_ASSIGNEE_INVALID', 409);
        await this.assertAssignee(tx, organizationId, assignee);
      }
      const updated = await tx.materialAnalysis.update({ where: { id }, data: { status, version: { increment: 1 },
        assigneeUserId: assignee, dueOn, details: { ...details, ...patch },
        acceptedAt: action === 'START' ? now : undefined, completedAt: action === 'COMPLETE' ? now : undefined } });
      await this.event(tx, scoped, updated, action, { ...patch, reason, ...(status !== row.status ? { previousStatus: row.status, status } : {}), ...(assignee ? { assigneeUserId: assignee } : {}),
        ...(dueOn ? { dueOn: day(dueOn) } : {}) }, traceId);
      return { id };
    }, undefined, async tx => {
      const granted = await this.reauthorizeMutation(tx, scoped, organizationId, permission);
      assertActor(await lockMaterialAnalysis(tx, organizationId, id, true, action === 'DELETE'), granted);
    });
    if (action === 'DELETE') return this.prisma.$transaction(async tx => {
      const granted = await this.reauthorizeMutation(tx, scoped, organizationId, permissions.delete);
      return this.view(tx, scoped, await lockMaterialAnalysis(tx, organizationId, id, true, true), granted);
    });
    return this.detail(scoped, id, organizationId);
  }

  private async detailsPatch(tx: AdminTransaction, actor: AdminActor, id: string, current: Prisma.JsonObject, body: MaterialAnalysisMutationDto) {
    const details: Record<string, Prisma.InputJsonValue | null> = {};
    for (const field of ['operatingCondition', 'manufacturer', 'plan', 'shippedOn', 'trackingNumber', 'receivedOn', 'expectedResponseOn', 'interimSummary'] as const) {
      if (body[field] !== undefined) details[field] = normalize(body[field]);
    }
    if (body.sampleQuantity !== undefined) details.sampleQuantity = body.sampleQuantity;
    const dateFields = ['shippedOn', 'receivedOn', 'expectedResponseOn'] as const;
    for (const field of dateFields) if (typeof details[field] === 'string') dateOnly(details[field]);
    const next = { ...current, ...details };
    const shipped = typeof next.shippedOn === 'string' ? next.shippedOn : null;
    const received = typeof next.receivedOn === 'string' ? next.receivedOn : null;
    if (received && (!shipped || received < shipped)) analysisError('MATERIAL_ANALYSIS_LOGISTICS_INVALID', 400);
    const evidenceTypes = { photoFileIds: 'material-analysis-photo', recordFileIds: 'material-analysis-record', reportFileIds: 'material-analysis-report' } as const;
    for (const field of Object.keys(evidenceTypes) as (keyof typeof evidenceTypes)[]) {
      const fileIds = body[field] ?? fileFields(current, field);
      if (fileIds.length && (body[field] || body.action === 'COMPLETE')) await this.files.assertAttachable(tx, actor, { resourceType: evidenceTypes[field], resourceId: id }, fileIds);
      if (body[field]) details[field] = fileIds;
    }
    if (body.action === 'COMPLETE') {
      const summary = normalize(body.conclusionSummary);
      const noReport = normalize(body.noReportReason);
      const hasReport = (body.reportFileIds ?? fileFields(current, 'reportFileIds')).length > 0;
      const hasInternalEvidence = (body.recordFileIds ?? fileFields(current, 'recordFileIds')).length > 0;
      if (!body.conclusion || !summary || (!hasReport && (!noReport || !hasInternalEvidence))) analysisError('MATERIAL_ANALYSIS_CONCLUSION_REQUIRED', 400);
      details.conclusion = body.conclusion;
      details.conclusionSummary = summary;
      details.noReportReason = noReport;
    }
    return details;
  }

  private async event(tx: AdminTransaction, actor: AdminActor, row: MaterialAnalysis, action: string, changes: Prisma.InputJsonObject, traceId: string) {
    await tx.materialAnalysisEvent.create({ data: { organizationId: row.organizationId, analysisId: row.id, actorUserId: actor.id, action, version: row.version, changes } });
    await this.audit.record({ organizationId: row.organizationId, actorUserId: actor.id, action: `MATERIAL_ANALYSIS_${action}`,
      resourceType: 'MaterialAnalysis', resourceId: row.id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: row.version } }, tx);
  }

  private snapshotSourceLabel(row: MaterialAnalysis) {
    const snapshot = json(row.sourceSnapshot);
    return sourceLabelText(textField(snapshot, 'sourceLabel')) ?? sourceLabelText(textField(snapshot, 'defectDescription'));
  }

  private item(row: MaterialAnalysis, assigneeName: string | null, source: MaterialAnalysisSourceFacts | null, allowedActions: MaterialAnalysisAction[], today = localToday()): MaterialAnalysisItemDto {
    return { id: row.id, organizationId: row.organizationId, number: row.number, version: row.version, sourceDomain: row.sourceDomain as MaterialAnalysisSourceDomain,
      sourceId: source ? row.sourceId : null, sourceLabel: source ? this.snapshotSourceLabel(row) : null,
      materialId: source ? sourceOf(row).materialId ?? null : null, materialCode: row.materialCode, materialName: row.materialName,
      materialBatch: row.materialBatch, supplierName: row.supplierName, manufacturer: textField(json(row.details), 'manufacturer'),
      assigneeUserId: row.assigneeUserId, assigneeName, status: row.status as MaterialAnalysisStatus, dueOn: row.dueOn ? day(row.dueOn) : null, updatedAt: row.updatedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null, overdue: active(row.status) && !!row.dueOn && day(row.dueOn) < today, allowedActions };
  }

  private async view(tx: AdminTransaction, actor: AdminActor, row: MaterialAnalysis, granted: readonly string[]): Promise<MaterialAnalysisDetailDto> {
    const current = await this.readCurrentSource(tx, actor, row);
    const snapshot = json(row.sourceSnapshot);
    const details = json(row.details);
    const user = row.assigneeUserId ? await tx.user.findFirst({ where: { id: row.assigneeUserId, organizationId: row.organizationId, deletedAt: null }, select: { fullName: true, username: true } }) : null;
    const previous = row.previousId ? await tx.materialAnalysis.findFirst({ where: { id: row.previousId, organizationId: row.organizationId }, select: { number: true, deletedAt: true } }) : null;
    const events = await tx.materialAnalysisEvent.findMany({ where: { organizationId: row.organizationId, analysisId: row.id }, orderBy: { version: 'asc' } });
    const eventUsers = events.length ? await tx.user.findMany({ where: { id: { in: [...new Set(events.map(event => event.actorUserId))] }, organizationId: row.organizationId, deletedAt: null },
      select: { id: true, fullName: true } }) : [];
    const actorNames = new Map(eventUsers.map(eventUser => [eventUser.id, normalize(eventUser.fullName)]));
    return { ...this.item(row, user ? user.fullName || projectEmployeeNumber(user.username, canReadEmployeeNumber(granted)) : null, current, actionList(row, actor.id, granted)), submittedById: row.submittedById, createdAt: row.createdAt.toISOString(),
      acceptedAt: row.acceptedAt?.toISOString() ?? null, previousId: previous && !previous.deletedAt ? row.previousId : null, previousNumber: previous?.number ?? null,
      sourceChanged: current ? current.version !== row.sourceVersion || !current.eligible : true,
      defectDescription: textField(snapshot, 'defectDescription') ?? '', traceCode: current ? textField(snapshot, 'traceCode') : null,
      productCode: current ? textField(snapshot, 'productCode') : null, sampleQuantity: typeof details.sampleQuantity === 'number' ? details.sampleQuantity : null,
      operatingCondition: textField(details, 'operatingCondition'), plan: textField(details, 'plan'), shippedOn: textField(details, 'shippedOn'),
      trackingNumber: textField(details, 'trackingNumber'), receivedOn: textField(details, 'receivedOn'), expectedResponseOn: textField(details, 'expectedResponseOn'),
      interimSummary: textField(details, 'interimSummary'), conclusion: textField(details, 'conclusion') as MaterialAnalysisConclusion | null,
      conclusionSummary: textField(details, 'conclusionSummary'), noReportReason: textField(details, 'noReportReason'),
      photoFileIds: fileFields(details, 'photoFileIds'), recordFileIds: fileFields(details, 'recordFileIds'), reportFileIds: fileFields(details, 'reportFileIds'),
      events: events.map(event => {
        const changes = json(event.changes);
        return { id: event.id, actorUserId: event.actorUserId, actorName: actorNames.get(event.actorUserId) ?? null, action: event.action, version: event.version,
          createdAt: event.createdAt.toISOString(), reason: textField(changes, 'reason') ?? undefined, previousStatus: eventStatus(changes, 'previousStatus'), status: eventStatus(changes, 'status') };
      }) };
  }

  async listAssignedToMe(actor: AdminActor) {
    const organizationId = actor.organizationId;
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor);
      await assertProblemWorkflowScope(tx, actor, organizationId);
      const granted = await adminPermissions(tx, actor.id, organizationId);
      if (!granted.includes(permissions.read) || !granted.includes(permissions.handle)) return [];
      const rows = await tx.materialAnalysis.findMany({ where: { organizationId, deletedAt: null, assigneeUserId: actor.id, status: { in: [...MATERIAL_ANALYSIS_ACTIVE] } },
        select: { id: true, number: true, status: true, dueOn: true } });
      return rows.map(row => ({ ...row, dueAt: row.dueOn ? new Date(row.dueOn.getTime() + (24 * 60 * 60 * 1000 - localOffset) - 1).toISOString() : null }));
    });
  }
}
