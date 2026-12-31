import type { SupplierQualityService } from '../supplier-quality/supplier-quality.service.js';
import { isUUID } from 'class-validator';
import type { AdminActor, AdminTransaction } from '../../common/security/admin-mutation.service.js';
import type { MaterialAnalysis, MaterialAnalysisEvent, Prisma } from '../../generated/prisma/client.js';
import type { FileLifecycleService } from '../file-management/file-lifecycle.service.js';
import type { AnalysisHistoryFileDto } from './material-analysis.dto.js';

const labels: Record<string, string> = {
  materialCode: '物料编码', materialName: '物料名称', materialBatch: '物料批次', manufacturer: '原厂', supplierId: '供应商',
  pcbaNumber: 'PCBA 编号', pcbaConfirmed: '编号核对', failurePosition: '失效位号', failureQuantity: '失效数量',
  notes: '补充信息', operatingCondition: '补充信息', responsibleSqeId: '责任 SQE', sampleQuantity: '样品数量', dueOn: '要求完成日期',
  plan: '解析计划', shippedOn: '寄出日期', trackingNumber: '快递单号', receivedOn: '收件日期', expectedResponseOn: '预计回复日期',
  interimSummary: '阶段性结论', conclusion: '解析结论', conclusionSummary: '结论说明', noReportReason: '无报告原因',
};
const conclusions: Record<string, string> = { CONFIRMED_DEFECT: '确认不良', NOT_REPRODUCED: '未复现', NOT_MATERIAL: '非物料原因', INSUFFICIENT_EVIDENCE: '证据不足' };
const evidence = { photoFileIds: 'material-analysis-photo', recordFileIds: 'material-analysis-record', reportFileIds: 'material-analysis-report' } as const;
type Change = { field: string; before: unknown; after: unknown };
const ids = (value: unknown): string[] => Array.isArray(value) ? value.filter(id => typeof id === 'string' && isUUID(id)) : [];

export function progressChanges(current: Prisma.JsonObject, patch: Record<string, Prisma.InputJsonValue | null>, notesChanged: boolean) {
  return Object.entries(patch).flatMap(([field, after]) => {
    const before = current[field] ?? null;
    if (field === 'operatingCondition' && notesChanged || JSON.stringify(before) === JSON.stringify(after)) return [];
    return [{ field, before, after }];
  });
}

export async function historyFileNames(tx: AdminTransaction, actor: AdminActor, lifecycle: FileLifecycleService, resourceId: string,
  current: Prisma.JsonObject, patch: Record<string, Prisma.InputJsonValue | null>) {
  const names: Record<string, string> = {};
  for (const [field, resourceType] of Object.entries(evidence)) {
    if (!Object.hasOwn(patch, field)) continue;
    const before = ids(current[field]), after = ids(patch[field]);
    const changed = [...before.filter(id => !after.includes(id)), ...after.filter(id => !before.includes(id))];
    if (!changed.length) continue;
    const files = await lifecycle.readHistoryFiles(tx, actor, { resourceType, resourceId }, changed);
    for (const [id, file] of files) names[id] = file.originalName;
  }
  return names;
}

export async function projectAnalysisChanges(tx: AdminTransaction, actor: AdminActor, row: MaterialAnalysis,
  events: MaterialAnalysisEvent[], lifecycle: FileLifecycleService, profiles: SupplierQualityService, sourceVisible: boolean, supplierVisible: boolean) {
  const groups = events.map(event => {
    const changes = event.changes as Prisma.JsonObject;
    const synchronized = event.action === 'SOURCE_SYNC' || !!changes.domain;
    const fields: Change[] = Array.isArray(changes.fields) ? changes.fields as unknown as Change[] : [];
    const fileNames = (changes.fileNames ?? {}) as Record<string, string>;
    const legacy = !Array.isArray(changes.fields) && typeof changes.operatingCondition === 'string' ? ['补充信息　' + changes.operatingCondition] : [];
    return { synchronized, fileNames, legacy, fields: fields.filter(item => item && typeof item.field === 'string') };
  });
  const values = (key: string) => [...new Set(groups.flatMap(g => g.fields.filter(f => f.field === key)
    .flatMap(f => [f.before, f.after]).filter((v): v is string => typeof v === 'string' && isUUID(v))))];
  const people = values('responsibleSqeId');
  const suppliers = supplierVisible && sourceVisible ? values('supplierId') : [];
  const users = new Map(people.length ? (await tx.user.findMany({ where: { organizationId: row.organizationId, id: { in: people } },
    select: { id: true, fullName: true } })).map(user => [user.id, user.fullName]) : []);
  const names = new Map(suppliers.length ? (await profiles.ledgerProfileReferences(tx, row.organizationId, suppliers.map(supplierProfileId => ({ supplierProfileId })))).map(profile => [profile.id, profile.displayName]) : []);
  const show = (field: string, value: unknown) => {
    if (value == null || value === '') return '未填写';
    if (field === 'responsibleSqeId') return users.get(String(value))?.trim() || '姓名不可用';
    if (field === 'supplierId') return names.get(String(value)) || '供应商不可用';
    if (field === 'conclusion') return conclusions[String(value)] ?? '未知结论';
    if (typeof value === 'boolean') return value ? '已核对' : '未核对';
    return isUUID(String(value)) ? '内容不可用' : String(value);
  };
  const result = groups.map(({ synchronized, fields, legacy }) => ({ synchronized, files: [] as AnalysisHistoryFileDto[],
    details: legacy.concat(fields.filter(f => Object.hasOwn(labels, f.field) && (f.field !== 'supplierId' || supplierVisible) &&
      (sourceVisible || !synchronized || f.field === 'responsibleSqeId')).map(f => labels[f.field] + '　' + show(f.field, f.before) + ' → ' + show(f.field, f.after))) }));
  if (row.deletedAt) return result;
  const current = row.details as Prisma.JsonObject;
  for (const [field, resourceType] of Object.entries(evidence)) {
    const changes = groups.map(group => group.fields.find(f => f.field === field));
    const referenced = changes.flatMap(change => [...ids(change?.before), ...ids(change?.after)]);
    if (!referenced.length) continue;
    const accessible = await lifecycle.readHistoryFiles(tx, actor, { resourceType, resourceId: row.id }, referenced);
    const present = new Set(ids(current[field]));
    changes.forEach((change, index) => {
      if (!change) return;
      const before = ids(change.before), after = ids(change.after);
      for (const added of [true, false]) {
        const changed = (added ? after : before).filter(id => !(added ? before : after).includes(id));
        if (!changed.length) continue;
        const label = added ? '新增附件' : '移除附件';
        result[index]!.details.push(label + ' ' + changed.length + ' 个');
        for (const id of changed) {
          const file = accessible.get(id);
          result[index]!.files.push({ label, resourceType, fileName: file?.originalName ?? groups[index]!.fileNames[id] ?? '原附件已不可用',
            ...(added && file?.downloadable && present.has(id) ? { fileId: id } : {}) });
        }
      }
    });
  }
  return result;
}
