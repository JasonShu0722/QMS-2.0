import { SupplierQualityService } from '../supplier-quality/supplier-quality.service.js';
import { historyFileNames, progressChanges, projectAnalysisChanges } from './material-analysis-history.js';
import { analysisReferences, assertMaterialAssignee, materialDifferences, materialSync, type SharedMaterialPatch } from '../../common/material-sync.js';
import type { MaterialBasicEditDto } from './material-analysis.dto.js';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { assertProblemWorkflowScope } from '../../common/problem-workflow/problem-workflow-access.js';
import { AdminMutationService, adminPermissions, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { businessPeople } from '../../common/security/business-person.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma, type MaterialAnalysis } from '../../generated/prisma/client.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { FileLifecycleService } from '../file-management/file-lifecycle.service.js';
import { NumberingService } from '../problem-index/numbering.service.js';
import type { ConfirmMaterialAnalysisSourceDto, CreateMaterialAnalysisDto, MaterialAnalysisAssigneeQueryDto, MaterialAnalysisDetailDto, MaterialAnalysisItemDto, MaterialAnalysisMutationDto, MaterialAnalysisQueryDto, MaterialAnalysisSourceQueryDto } from './material-analysis.dto.js';
import { analysisError, canHandleMaterialAnalysis, canSupplementMaterialAnalysis, hasMaterialAnalysisReopenAccess, MATERIAL_ANALYSIS_ACTIVE, MATERIAL_ANALYSIS_PERMISSIONS, MATERIAL_ANALYSIS_STATUSES, materialAnalysisActive as active, materialAnalysisTransition, type MaterialAnalysisAction, type MaterialAnalysisConclusion, type MaterialAnalysisStatus } from './material-analysis-policy.js';
import { MATERIAL_ANALYSIS_SOURCE_ACCESS, materialAnalysisSourceKey, type MaterialAnalysisSourceAccess, type MaterialAnalysisSourceDomain, type MaterialAnalysisSourceFacts, type MaterialAnalysisSourceRef } from './material-analysis-source.js';

const permissions = MATERIAL_ANALYSIS_PERMISSIONS;
const supplierReadPermission = 'supplier-quality:profiles:read';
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

function dateRange(fromValue?: string, toValue?: string, timestamp = false) {
  if (!fromValue && !toValue) return undefined;
  const from = fromValue ? dateOnly(fromValue) : undefined;
  const to = toValue ? dateOnly(toValue) : undefined;
  if (from && to && from > to) analysisError('MATERIAL_ANALYSIS_DATE_INVALID', 400);
  if (!timestamp) return { gte: from, lte: to };
  return { gte: from && new Date(from.getTime() - localOffset), lt: to && new Date(to.getTime() + 86400000 - localOffset) };
}

const sourceFilterFields = ['sourceLabel', 'materialCode', 'materialName', 'materialBatch', 'supplierName', 'manufacturer'] as const;
const acceptsText = (value: string | null, query: string | undefined) => !normalize(query) || !!value?.toLowerCase().includes(query!.trim().toLowerCase());

function currentFacts(row: MaterialAnalysis, source: MaterialAnalysisSourceFacts | null, canReadSupplier: boolean) {
  const snapshot = json(row.sourceSnapshot);
  const material = source?.materialAvailable === false ? null : source;
  return {
    sourceLabel: source ? sourceLabelText(source.sourceLabel) ?? sourceLabelText(source.defectDescription) : null,
    materialCode: material ? material.materialCode : row.materialCode,
    materialName: material ? material.materialName : row.materialName,
    materialBatch: material ? material.materialBatch : row.materialBatch,
    supplierName: canReadSupplier ? (material ? material.supplierName : row.supplierName) : null,
    supplierId: canReadSupplier ? (material ? material.supplierId : row.supplierId) : null,
    manufacturer: material?.manufacturer !== undefined ? material.manufacturer
      : !material && Object.hasOwn(snapshot, 'manufacturer') ? textField(snapshot, 'manufacturer') : textField(json(row.details), 'manufacturer'),
    defectDescription: source ? source.defectDescription : textField(snapshot, 'defectDescription'),
  };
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
    private readonly numbering: NumberingService, private readonly files: FileLifecycleService, private readonly profiles: SupplierQualityService,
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
      const canReadSupplier = granted.includes(supplierReadPermission);
      return { canAssign: granted.includes(permissions.assign), failureQuantity: source.failureQuantity, sourceVersion: source.version, eligible: source.eligible, analysisCompleted: source.analysisCompleted,
        sourceComplete: !!normalize(source.materialCode),
        sourceLabel: sourceLabelText(source.sourceLabel) ?? sourceLabelText(source.defectDescription) ?? '原单', defectDescription: source.defectDescription, materialCode: source.materialCode, materialName: source.materialName,
        supplierId: canReadSupplier ? source.supplierId : null, supplierName: canReadSupplier ? source.supplierName : null,
        materialBatch: source.materialBatch, traceCode: source.traceCode ?? null,
        responsibleSqeId: source.responsibleSqeId, responsibleSqeName: sqe ? sqe.fullName?.trim() || '姓名未填写' : null,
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
      const dueOn = dateRange(query.dueFrom, query.dueTo);
      const completedAt = dateRange(query.completedFrom, query.completedTo, true);
      const updatedAt = dateRange(query.updatedFrom, query.updatedTo, true);
      const canReadSupplier = granted.includes(supplierReadPermission);
      if (!canReadSupplier && (query.supplierId || normalize(query.supplierName))) return { page, pageSize, total: 0, items: [] };
      const number = escapeContains(query.number);
      const filters: Prisma.MaterialAnalysisWhereInput[] = [];
      if (query.view === 'MINE') filters.push({ assigneeUserId: actor.id, status: { in: [...MATERIAL_ANALYSIS_ACTIVE] } });
      if (query.view === 'ENDED') filters.push({ status: { notIn: [...MATERIAL_ANALYSIS_ACTIVE] } });
      if (query.view === 'OVERDUE') filters.push({ status: { in: [...MATERIAL_ANALYSIS_ACTIVE] }, dueOn: { lt: dateOnly(today) } });
      if (query.logistics === 'RECEIVED') filters.push({ details: { path: ['receivedOn'], not: Prisma.AnyNull } });
      if (query.logistics === 'SHIPPED') filters.push({ AND: [{ details: { path: ['receivedOn'], equals: Prisma.AnyNull } }, { details: { path: ['shippedOn'], not: Prisma.AnyNull } }] });
      if (query.logistics === 'NOT_SHIPPED') filters.push({ details: { path: ['shippedOn'], equals: Prisma.AnyNull } });
      if (normalize(query.assigneeName)) {
        const candidates = await tx.user.findMany({ where: { organizationId, deletedAt: null,
          fullName: { contains: escapeContains(query.assigneeName), mode: 'insensitive' } }, select: { id: true } });
        filters.push({ assigneeUserId: { in: candidates.map(user => user.id) } });
      }
      const where: Prisma.MaterialAnalysisWhereInput = { organizationId, deletedAt: null, sourceDomain: query.sourceDomain, sourceId: query.sourceId?.toLowerCase(),
        assigneeUserId: query.assigneeUserId?.toLowerCase(), status: query.status, number: number ? { contains: number, mode: 'insensitive' } : undefined,
        dueOn, completedAt, updatedAt, AND: filters };
      const orderBy = [{ updatedAt: 'desc' }, { id: 'asc' }] as const;
      const offset = (page - 1) * pageSize;
      const search = normalize(query.search);
      const queryCurrent = sourceFilterFields.some(field => normalize(query[field])) || !!(search || query.supplierId || query.manufacturerPresence);
      let total = 0;
      const matched: { row: MaterialAnalysis; source: MaterialAnalysisSourceFacts | null }[] = [];
      if (!queryCurrent) {
        const rows = await tx.materialAnalysis.findMany({ where, orderBy: [...orderBy], skip: offset, take: pageSize });
        const sources = await this.sources.readMany(tx, scoped, rows.map(sourceOf));
        for (const row of rows) matched.push({ row, source: sources.get(materialAnalysisSourceKey(sourceOf(row))) ?? null });
        total = await tx.materialAnalysis.count({ where });
      } else {
        const batchSize = 250;
        let cursor: { id: string } | undefined;
        for (;;) {
          const rows: MaterialAnalysis[] = await tx.materialAnalysis.findMany({ where, orderBy: [...orderBy], cursor, skip: cursor ? 1 : 0, take: batchSize });
          const sources = await this.sources.readMany(tx, scoped, rows.map(sourceOf));
          for (const row of rows) {
            const source = sources.get(materialAnalysisSourceKey(sourceOf(row))) ?? null;
            const facts = currentFacts(row, source, canReadSupplier);
            if (!sourceFilterFields.every(field => acceptsText(facts[field], query[field]))) continue;
            if (query.supplierId && facts.supplierId !== query.supplierId.toLowerCase()) continue;
            if (query.manufacturerPresence === 'EMPTY' && facts.manufacturer) continue;
            if (search && ![row.number, ...sourceFilterFields.map(field => facts[field])].some(value => acceptsText(value, search))) continue;
            if (total >= offset && matched.length < pageSize) matched.push({ row, source });
            total++;
          }
          if (rows.length < batchSize) break;
          cursor = { id: rows.at(-1)!.id };
        }
      }
      const assignees = await tx.user.findMany({ where: { organizationId, id: { in: [...new Set(matched.flatMap(({ row }) => row.assigneeUserId ? [row.assigneeUserId] : []))] }, deletedAt: null }, select: { id: true, fullName: true, username: true } });
      const names = new Map(assignees.map(user => [user.id, user.fullName?.trim() || '姓名未填写']));
      const items: MaterialAnalysisItemDto[] = [];
      for (const { row, source } of matched) items.push(this.item(row, row.assigneeUserId ? names.get(row.assigneeUserId) ?? null : null, source, actionList(this.assignment(row, source), actor.id, granted), canReadSupplier, today));
      return { page, pageSize, total, items };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async assignees(actor: AdminActor, query: MaterialAnalysisAssigneeQueryDto) {
    const organizationId = this.scope(actor, query.organizationId);
    return this.prisma.$transaction(async tx => {
      const granted = await this.authorize(tx, actor, organizationId);
      if (!granted.includes(permissions.assign)) analysisError('FEATURE_PERMISSION_DENIED', 403);
      const people = await businessPeople(tx, organizationId, 'SQE', { search: query.search, userId: query.selectedId });
      const result: Array<{ id: string; name: string }> = [];
      for (const person of people.items) {
        const rights = await adminPermissions(tx, person.userId, organizationId);
        if (rights.includes(permissions.handle) && rights.includes(permissions.read)) result.push({ id: person.userId, name: person.name });
      }
      return result;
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
      const assignee = body.assigneeUserId === undefined ? source.responsibleSqeId ?? null : body.assigneeUserId;
      if (assignee) await assertMaterialAssignee(tx, organizationId, assignee, ref.domain);
      if (body.assigneeUserId !== undefined) {
        await this.reauthorizeMutation(tx, scoped, organizationId, permissions.assign);
        if (assignee !== source.responsibleSqeId && !body.confirmMaterialSync) analysisError('MATERIAL_SYNC_CONFIRM_REQUIRED', 409);
      }
      const siblings = { organizationId, sourceDomain: ref.domain, sourceId: ref.id, materialObjectId };
      await lockAnalysisSourceObject(tx, organizationId, ref.domain, ref.id, materialObjectId);
      if (await tx.materialAnalysis.findFirst({ where: activeSiblings(organizationId, ref.domain, ref.id, materialObjectId), select: { id: true } })) analysisError('MATERIAL_ANALYSIS_ALREADY_ACTIVE', 409);
      const previous = await tx.materialAnalysis.findFirst({ where: { ...siblings, deletedAt: null, ...(body.previousId ? { id: body.previousId } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], select: { id: true } });
      const reason = normalize(body.reason);
      if (body.previousId && !previous) analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 400);
      const { number } = await this.numbering.allocateAnnualBusinessNumber(tx, { organizationId, classification: 'MFA', createdById: actor.id });
      const initial: SharedMaterialPatch = {};
      if (assignee !== source.responsibleSqeId) initial.responsibleSqeId = assignee;
      if (body.operatingCondition !== undefined && normalize(body.operatingCondition) !== source.notes) initial.notes = normalize(body.operatingCondition);
      if (Object.keys(initial).length) {
        if (!body.confirmMaterialSync) analysisError('MATERIAL_SYNC_CONFIRM_REQUIRED', 409);
        if (!this.sources.apply) analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 409);
        await this.sources.apply(tx, scoped, ref, initial, number, traceId);
        await materialSync(tx, scoped, ref.domain, ref.id, materialObjectId, initial, traceId, true);
      }
      const row = await tx.materialAnalysis.create({ data: { ...siblings, number, sourceVersion: source.version, status: 'PENDING',
        materialName: source.materialName, materialBatch: source.materialBatch, materialCode, supplierId: source.supplierId,
        supplierName: source.supplierName, submittedById: actor.id, assigneeUserId: assignee, dueOn, previousId: previous?.id,
        sourceSnapshot: { sourceLabel: sourceLabelText(source.sourceLabel) ?? sourceLabelText(source.defectDescription), defectDescription: source.defectDescription ?? null,
          traceCode: source.traceCode ?? null, productCode: source.productCode ?? null, ...(source.manufacturer !== undefined ? { manufacturer: source.manufacturer } : {}) },
        details: { shared: { pcbaNumber: source.pcbaNumber ?? null, failureQuantity: source.failureQuantity ?? 1, failurePosition: source.failurePosition ?? null,
          manufacturer: source.manufacturer ?? null, notes: initial.notes !== undefined ? initial.notes : source.notes ?? null, pcbaConfirmed: source.pcbaConfirmed ?? false },
          sampleQuantity: body.sampleQuantity ?? source.failureQuantity ?? 1, operatingCondition: initial.notes !== undefined ? initial.notes : source.notes ?? null, manufacturer: normalize(body.manufacturer) } } });
      await this.event(tx, scoped, row, 'CREATE', { reason, assigneeUserId: assignee, dueOn: body.dueOn ?? null,
        fields: progressChanges({}, { responsibleSqeId: assignee, dueOn: body.dueOn ?? null, sampleQuantity: body.sampleQuantity ?? source.failureQuantity ?? 1 }, false) }, traceId);
      return { id: row.id };
    }, undefined, async (tx, replay) => {
      if (body.assigneeUserId !== undefined) await this.reauthorizeMutation(tx, scoped, organizationId, permissions.assign);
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

  async basic(actor: AdminActor, id: string, body: MaterialBasicEditDto, traceId: string, key?: string) {
    const organizationId = this.scope(actor, body.organizationId);
    const scoped = { ...actor, scopeOrganizationId: organizationId };
    const authorize = async (tx: AdminTransaction) => {
      const granted = await this.reauthorizeMutation(tx, scoped, organizationId, permissions.read);
      const row = await tx.materialAnalysis.findFirst({ where: { id, organizationId, deletedAt: null } });
      if (!row) analysisError('MATERIAL_ANALYSIS_NOT_FOUND', 404);
      const source = await this.sources.read(tx, scoped, sourceOf(row), true);
      if (!source || source.materialAvailable === false) analysisError('MATERIAL_ANALYSIS_SOURCE_NOT_FOUND', 404);
      if (!this.basicAllowed(this.assignment(row, source), actor.id, granted) || (body.fields?.supplierId !== undefined && !granted.includes(supplierReadPermission))) analysisError('FEATURE_PERMISSION_DENIED', 403);
      return { row, source };
    };
    await this.mutations.run({ actor: scoped, organizationId, key, traceId, action: 'MATERIAL_ANALYSIS_BASIC', payload: { id, ...body },
      permission: permissions.read, isolationLevel: 'ReadCommitted' }, async tx => {
      const { row: existing, source } = await authorize(tx);
      const ref = sourceOf(existing);
      if (!this.sources.apply) analysisError('MATERIAL_ANALYSIS_SOURCE_NOT_FOUND', 404);
      const row = await lockMaterialAnalysis(tx, organizationId, id);
      await authorize(tx);
      if (source.version !== body.sourceVersion || row.version !== body.expectedVersion) analysisError('CONCURRENCY_CONFLICT', 409);
      if (!body.confirmMaterialSync) analysisError('MATERIAL_SYNC_CONFIRM_REQUIRED', 409);
      if (!body.fields || Array.isArray(body.fields) || body.fields.materialCode !== undefined && !body.fields.materialCode?.trim()) analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 400);
      const input: SharedMaterialPatch = Object.fromEntries(Object.entries(body.fields).map(([k,v]) => [k, typeof v === 'string' ? normalize(v) : v]));
      if (input.failureQuantity === null || input.pcbaConfirmed === null) analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 400);
      if (ref.domain === 'PROCESS' && input.pcbaNumber !== undefined && input.pcbaNumber !== source.pcbaNumber) input.pcbaConfirmed ??= false;
      const legacy = json(row.details);
      const before = { ...source, notes: source.notes ?? textField(legacy, 'operatingCondition'),
        manufacturer: source.manufacturer === undefined ? textField(legacy, 'manufacturer') : source.manufacturer,
        failureQuantity: source.failureQuantity ?? undefined };
      const changes = materialDifferences(before, input);
      if (!changes.length) return { id };
      const patch = Object.fromEntries(changes.map(change => [change.field, change.after])) as SharedMaterialPatch;
      if (ref.domain === 'PROCESS' && patch.pcbaNumber !== undefined) patch.pcbaConfirmed = input.pcbaConfirmed;
      await this.sources.apply(tx, scoped, ref, patch, row.number, traceId);
      const saved = await this.sources.read(tx, scoped, ref, false);
      if (!saved || saved.materialAvailable === false) analysisError('CONCURRENCY_CONFLICT', 409);
      const actual = materialDifferences(before, { ...patch, materialCode: saved.materialCode, materialName: saved.materialName,
        supplierId: saved.supplierId, ...(patch.manufacturer !== undefined ? { manufacturer: saved.manufacturer } : {}), pcbaConfirmed: saved.pcbaConfirmed });
      const applied = Object.fromEntries(actual.map(change => [change.field, change.after])) as SharedMaterialPatch;
      await materialSync(tx, scoped, ref.domain, ref.id, row.materialObjectId, applied, traceId, true, row.id);
      const details = json(row.details);
      const updated = await tx.materialAnalysis.update({ where: { id }, data: { version: { increment: 1 },
        details: { ...details, shared: { ...json(details.shared ?? null), ...applied }, ...(applied.notes !== undefined ? { operatingCondition: applied.notes } : {}) } } });
      await this.event(tx, scoped, updated, 'UPDATE', { fields: actual, domain: ref.domain }, traceId);
      return { id };
    }, undefined, async tx => { await authorize(tx); });
    return this.detail(scoped, id, organizationId);
  }

  private assignment(row: MaterialAnalysis, source: MaterialAnalysisSourceFacts | null) {
    return !active(row.status) && source ? { ...row, assigneeUserId: source.responsibleSqeId } : row;
  }

  private basicAllowed(row: MaterialAnalysis, userId: string, granted: readonly string[]) {
    return !row.deletedAt && ((userId === row.submittedById && granted.includes(permissions.create))
      || (userId === row.assigneeUserId && granted.includes(permissions.handle)) || granted.includes('platform:admin'));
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
      const candidate = action === 'ASSIGN' || body.manufacturer !== undefined || body.operatingCondition !== undefined || action === 'REOPEN'
        ? await tx.materialAnalysis.findFirst({ where: { id, organizationId, deletedAt: null } }) : null;
      const source = candidate ? await this.sources.read(tx, scoped, sourceOf(candidate), true) : null;
      const row = await lockMaterialAnalysis(tx, organizationId, id);
      const granted = await this.reauthorizeMutation(tx, scoped, organizationId, permission);
      const effectiveSqe = source && source.materialAvailable !== false ? source.responsibleSqeId : row.assigneeUserId;
      assertActor(action === 'REOPEN' ? { ...row, assigneeUserId: effectiveSqe } : row, granted);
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
      const assignee = action === 'REOPEN' ? effectiveSqe : action === 'ASSIGN' ? normalize(body.assigneeUserId)?.toLowerCase() ?? null : undefined;
      const dueOn = handlesProgress && body.dueOn ? dateOnly(body.dueOn) : undefined;
      if (action === 'ASSIGN' && body.assigneeUserId === undefined) analysisError('MATERIAL_ANALYSIS_ASSIGNEE_INVALID', 409);
      if (assignee) await assertMaterialAssignee(tx, organizationId, assignee, row.sourceDomain);
      if (action === 'REOPEN' && (!source || !source.eligible || source.materialAvailable === false)) analysisError('MATERIAL_ANALYSIS_SOURCE_NOT_READY', 409);
      const shared: SharedMaterialPatch = {};
      if (action === 'ASSIGN' && assignee !== source?.responsibleSqeId) shared.responsibleSqeId = assignee;
      if ((handlesProgress || action === 'SUPPLEMENT') && row.sourceDomain !== 'INCOMING' && body.operatingCondition !== undefined &&
          normalize(body.operatingCondition) !== (source?.notes ?? textField(details, 'operatingCondition'))) shared.notes = normalize(body.operatingCondition);
      if ((handlesProgress || action === 'SUPPLEMENT') && row.sourceDomain !== 'INCOMING' && body.manufacturer !== undefined &&
          normalize(body.manufacturer) !== (source?.manufacturer ?? null)) shared.manufacturer = normalize(body.manufacturer);
      const fields = materialDifferences({ responsibleSqeId: row.assigneeUserId, notes: source?.notes ?? textField(details, 'operatingCondition'), manufacturer: source?.manufacturer }, { ...shared, responsibleSqeId: assignee });
      if (Object.keys(shared).length) {
        if (!body.confirmMaterialSync) analysisError('MATERIAL_SYNC_CONFIRM_REQUIRED', 409);
        if (!source || source.materialAvailable === false || !this.sources.apply || source.version !== body.sourceVersion) analysisError('CONCURRENCY_CONFLICT', 409);
        const ref = sourceOf(row);
        await this.sources.apply(tx, scoped, ref, shared, row.number, traceId);
        await materialSync(tx, scoped, ref.domain, ref.id, row.materialObjectId, shared, traceId, true, id);
      }
      if (shared.manufacturer !== undefined) delete patch.manufacturer;
      const fileNames = await historyFileNames(tx, scoped, this.files, id, details, patch);
      const updated = await tx.materialAnalysis.update({ where: { id }, data: { status, version: { increment: 1 },
        assigneeUserId: assignee, dueOn, details: { ...details, ...patch, ...(fields.length ? { shared: { ...json(details.shared ?? null), ...shared } } : {}) },
        acceptedAt: action === 'START' ? now : undefined, completedAt: action === 'COMPLETE' ? now : undefined } });
      await this.event(tx, scoped, updated, action, { reason, fileNames, ...(Object.keys(shared).length ? { domain: row.sourceDomain } : {}),
        fields: [...fields, ...progressChanges({ ...details, dueOn: row.dueOn ? day(row.dueOn) : null },
          { ...patch, ...(dueOn ? { dueOn: day(dueOn) } : {}) }, shared.notes !== undefined)], ...(status !== row.status ? { previousStatus: row.status, status } : {}), ...(assignee ? { assigneeUserId: assignee } : {}),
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

  private item(row: MaterialAnalysis, assigneeName: string | null, source: MaterialAnalysisSourceFacts | null, allowedActions: MaterialAnalysisAction[], canReadSupplier: boolean, today = localToday()): MaterialAnalysisItemDto {
    const { supplierId: _supplierId, defectDescription: _defectDescription, ...facts } = currentFacts(row, source, canReadSupplier);
    return { id: row.id, organizationId: row.organizationId, number: row.number, version: row.version, sourceDomain: row.sourceDomain as MaterialAnalysisSourceDomain,
      analysisUserName: source?.analysisUserName ?? null, sourceId: source ? row.sourceId : null, materialId: source ? sourceOf(row).materialId ?? null : null, ...facts,
      assigneeUserId: row.assigneeUserId, assigneeName, status: row.status as MaterialAnalysisStatus, dueOn: row.dueOn ? day(row.dueOn) : null, updatedAt: row.updatedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null, overdue: active(row.status) && !!row.dueOn && day(row.dueOn) < today, allowedActions };
  }

  private async view(tx: AdminTransaction, actor: AdminActor, row: MaterialAnalysis, granted: readonly string[]): Promise<MaterialAnalysisDetailDto> {
    const current = await this.readCurrentSource(tx, actor, row);
    const details = json(row.details);
    const user = row.assigneeUserId ? await tx.user.findFirst({ where: { id: row.assigneeUserId, organizationId: row.organizationId, deletedAt: null }, select: { fullName: true, username: true } }) : null;
    const previous = row.previousId ? await tx.materialAnalysis.findFirst({ where: { id: row.previousId, organizationId: row.organizationId }, select: { number: true, deletedAt: true } }) : null;
    const events = await tx.materialAnalysisEvent.findMany({ where: { organizationId: row.organizationId, analysisId: row.id }, orderBy: { version: 'asc' } });
    const history = await projectAnalysisChanges(tx, actor, row, events, this.files, this.profiles, !!current, granted.includes(supplierReadPermission));
    const eventUsers = events.length ? await tx.user.findMany({ where: { id: { in: [...new Set(events.map(event => event.actorUserId))] }, organizationId: row.organizationId, deletedAt: null },
      select: { id: true, fullName: true } }) : [];
    const actorNames = new Map(eventUsers.map(eventUser => [eventUser.id, normalize(eventUser.fullName)]));
    const canReadSupplier = granted.includes(supplierReadPermission);
    return { ...this.item(row, user ? user.fullName?.trim() || '姓名未填写' : null, current, actionList(this.assignment(row, current), actor.id, granted), canReadSupplier), submittedById: row.submittedById, createdAt: row.createdAt.toISOString(),
      acceptedAt: row.acceptedAt?.toISOString() ?? null, previousId: previous && !previous.deletedAt ? row.previousId : null, previousNumber: previous?.number ?? null,
      canEditBasic: !!current && current.materialAvailable !== false && this.basicAllowed(this.assignment(row, current), actor.id, granted),
      canEditSupplier: canReadSupplier, supplierId: canReadSupplier ? current?.supplierId ?? null : null,
      sourceVersion: current?.version, pcbaNumber: current?.pcbaNumber, pcbaConfirmed: current?.pcbaConfirmed,
      pcbaNumbers: current?.pcbaNumbers, failurePosition: current?.failurePosition, failureQuantity: current?.failureQuantity,
      operationSector: current?.operationSector, affectedMaterials: current?.pcbaMaterialCodes, affectedNumbers: current?.pcbaMaterialIds?.length ? (await analysisReferences(tx, actor, 'CUSTOMER', row.sourceId, current.pcbaMaterialIds)).map(r => r.number) : [],
      sourceChanged: !current || current.materialAvailable === false,
      manufacturerFromSource: current?.manufacturer !== undefined || ((!current || current.materialAvailable === false) && Object.hasOwn(json(row.sourceSnapshot), 'manufacturer')),
      defectDescription: currentFacts(row, current, canReadSupplier).defectDescription ?? '', traceCode: current?.traceCode ?? null,
      productCode: current?.productCode ?? null, sampleQuantity: typeof details.sampleQuantity === 'number' ? details.sampleQuantity : null,
      operatingCondition: current?.materialAvailable === false ? textField(details, 'operatingCondition') : current?.notes ?? textField(details, 'operatingCondition'), plan: textField(details, 'plan'), shippedOn: textField(details, 'shippedOn'),
      trackingNumber: textField(details, 'trackingNumber'), receivedOn: textField(details, 'receivedOn'), expectedResponseOn: textField(details, 'expectedResponseOn'),
      interimSummary: textField(details, 'interimSummary'), conclusion: textField(details, 'conclusion') as MaterialAnalysisConclusion | null,
      conclusionSummary: textField(details, 'conclusionSummary'), noReportReason: textField(details, 'noReportReason'),
      photoFileIds: fileFields(details, 'photoFileIds'), recordFileIds: fileFields(details, 'recordFileIds'), reportFileIds: fileFields(details, 'reportFileIds'),
      events: events.map((event, index) => {
        const changes = json(event.changes);
        return { ...history[index], id: event.id, actorUserId: event.actorUserId, actorName: actorNames.get(event.actorUserId) ?? null, action: event.action, version: event.version,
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
