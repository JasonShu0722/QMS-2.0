import { HttpException } from '@nestjs/common';
import { adminError, adminPermissions, type AdminActor, type AdminTransaction } from './security/admin-mutation.service.js';
import { businessPerson } from './security/business-person.js';
import type { Prisma } from '../generated/prisma/client.js';

type Domain = 'CUSTOMER' | 'PROCESS' | 'INCOMING';
export type SharedMaterialPatch = {
  materialCode?: string | null; materialName?: string | null; supplierId?: string | null; manufacturer?: string | null;
  materialBatch?: string | null; pcbaNumber?: string | null; failurePosition?: string | null; notes?: string | null;
  responsibleSqeId?: string | null; failureQuantity?: number; pcbaConfirmed?: boolean;
};
export function materialDifferences(previous: SharedMaterialPatch, patch: SharedMaterialPatch) {
  return (Object.keys(patch) as (keyof SharedMaterialPatch)[]).flatMap(field => {
    const before = previous[field] ?? null;
    const after = patch[field];
    return after === undefined || after === before ? [] : [{ field, before, after }];
  });
}
const active = ['PENDING', 'IN_ANALYSIS'];
function scope(actor: AdminActor, sourceDomain: Domain, sourceId: string) {
  return { organizationId: actor.scopeOrganizationId ?? actor.organizationId, sourceDomain, sourceId, deletedAt: null };
}
export async function hasActiveAnalysis(tx: AdminTransaction, actor: AdminActor, domain: Domain, id: string) {
  return !!await tx.materialAnalysis.findFirst({ where: { ...scope(actor, domain, id), status: { in: active } }, select: { id: true } });
}
export async function hasAnalysisReference(tx: AdminTransaction, actor: AdminActor, domain: Domain, id: string, materialId: string) {
  return !!await tx.materialAnalysis.findFirst({ where: { ...scope(actor, domain, id), materialObjectId: materialId }, select: { id: true } });
}
export async function analysisReferences(tx: AdminTransaction, actor: AdminActor, domain: Domain, id: string, materialIds?: string[]) {
  const base = scope(actor, domain, id);
  if (!(await adminPermissions(tx, actor.id, base.organizationId)).includes('material-analysis:requests:read')) return [];
  const rows = await tx.materialAnalysis.findMany({ where: { ...base, ...(materialIds ? { materialObjectId: { in: materialIds } } : {}) },
    select: { id: true, number: true, materialObjectId: true }, orderBy: { createdAt: 'desc' } });
  return rows.map(row => ({ id: row.id, number: row.number, materialId: row.materialObjectId }));
}
export async function assertMaterialAssignee(tx: AdminTransaction, organizationId: string, id: string, domain?: string) {
  const person = await businessPerson(tx, organizationId, 'SQE', id);
  const granted = person ? await adminPermissions(tx, id, organizationId) : [];
  if (domain === 'PROCESS' && !granted.includes('process-quality:defects:read')) {
    throw new HttpException({ code: 'MATERIAL_ANALYSIS_ASSIGNEE_INVALID', message: '制程责任 SQE 需具备制程不良品台账查看权限' }, 409);
  }
  if (!granted.includes('material-analysis:requests:handle') || !granted.includes('material-analysis:requests:read')) {
    throw new HttpException({ code: 'MATERIAL_ANALYSIS_ASSIGNEE_INVALID', message: '责任 SQE 需符合岗位配置并具备物料解析查看和办理权限' }, 409);
  }
}

// The caller holds the source lock. Never update the original application snapshot.
export async function materialSync(tx: AdminTransaction, actor: AdminActor, domain: Domain, id: string, materialId: string,
  patch: SharedMaterialPatch, traceId: string, confirmed?: boolean, exceptId?: string) {
  if (!Object.values(patch).some(value => value !== undefined)) return [];
  const base = scope(actor, domain, id);
  const rows = await tx.materialAnalysis.findMany({ where: { ...base, materialObjectId: materialId, ...(exceptId ? { id: { not: exceptId } } : {}) }, orderBy: { id: 'asc' } });
  if (!rows.length) return [];
  if (!confirmed) adminError('MATERIAL_SYNC_CONFIRM_REQUIRED', 409);
  const numbers: string[] = [];
  for (const row of rows) {
    const details = row.details as Prisma.JsonObject;
    const last = details.shared as SharedMaterialPatch | undefined;
    const effective = { ...patch };
    if (!active.includes(row.status)) delete effective.responsibleSqeId;
    const changes = materialDifferences({ materialCode: row.materialCode, materialName: row.materialName, materialBatch: row.materialBatch,
      supplierId: row.supplierId, manufacturer: details.manufacturer as string | null, notes: details.operatingCondition as string | null,
      ...last, responsibleSqeId: row.assigneeUserId }, effective);
    if (!changes.length) continue;
    if (patch.responsibleSqeId && patch.responsibleSqeId !== row.assigneeUserId && active.includes(row.status)) {
      await assertMaterialAssignee(tx, base.organizationId, patch.responsibleSqeId, domain);
    }
    const updated = await tx.materialAnalysis.updateMany({ where: { id: row.id, organizationId: row.organizationId, version: row.version, deletedAt: null },
      data: { version: { increment: 1 }, assigneeUserId: effective.responsibleSqeId,
        details: { ...details, shared: { ...last, ...effective }, ...(patch.notes !== undefined ? { operatingCondition: patch.notes } : {}) } } });
    if (updated.count !== 1) adminError('CONCURRENCY_CONFLICT', 409);
    await tx.materialAnalysisEvent.create({ data: { organizationId: row.organizationId, analysisId: row.id, actorUserId: actor.id,
      action: 'SOURCE_SYNC', version: row.version + 1, changes: { domain, traceId, fields: changes } } });
    numbers.push(row.number);
  }
  return numbers;
}
