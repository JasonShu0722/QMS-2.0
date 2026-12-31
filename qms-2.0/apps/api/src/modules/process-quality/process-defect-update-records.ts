import { PROCESS_DEFECT_MANUAL_UPDATE, type AuditLogService } from '../audit-log/audit-log.service.js';
import { recentDomainSourceLinkChanges } from '../problem-index/domain-source-link-history.read-model.js';
import { Prisma } from '../../generated/prisma/client.js';

const updateFieldLabels = {
  defectTypeCode: '失效类型', description: '不良描述', defectQuantity: '不良数量', occurredAt: '发生时间', factoryCode: '工厂', shift: '班次',
  batchCode: '批次', workOrderCode: '工单', operationCode: '工序编码', operationName: '工序名称', lineCode: '产线编码', lineName: '生产线名称',
  projectCode: '项目号', productCode: '产品编码', traceCode: '追溯码', externalRecordKey: '来源记录键',
  analysisProgress: '分析进度', responsibilityCategory: '责任类别', materialCode: '物料编码', materialName: '物料名称',
  supplierProfileId: '供应商', supplierOrganizationId: '供应商', manufacturer: '原厂', materialBatch: '物料批次', sqeUserId: '责任 SQE', notes: '补充信息',
  failureLocation: '失效位号', failureQuantity: '失效数量', pcbaNumber: 'PCBA 编号', pcbaConfirmed: 'PCBA 核对',
  verification: '复核情况', verificationNotes: '复核说明', dispositionPlan: '处置方案', dispositionProgress: '处置进度', dispositionCompletedAt: '处置完成时间',
  materialAdded: '新增异常物料', materialRemoved: '移除异常物料', materialOrder: '调整异常物料顺序',
  ledgerClosed: '关闭台账', ledgerReopened: '打开已关闭台账', attachmentAdded: '新增附件', attachmentRemoved: '删除附件',
} as const;

export type ProcessDefectUpdateField = keyof typeof updateFieldLabels;
const actionFields = new Set<ProcessDefectUpdateField>(['materialAdded', 'materialRemoved', 'materialOrder', 'ledgerClosed', 'ledgerReopened', 'attachmentAdded', 'attachmentRemoved']);
const updateRecordLimit = 100;

export function processDefectChanges<RecordType, Field extends keyof RecordType & ProcessDefectUpdateField>(previous: RecordType, current: RecordType, fields: readonly Field[]): Field[] {
  return fields.filter(field => {
    const before = previous[field];
    const after = current[field];
    return before instanceof Date && after instanceof Date ? before.getTime() !== after.getTime() : before !== after;
  });
}

const displayValues: Record<string, string> = {
  UNREVIEWED: '未复核', CONFIRMED_DEFECT: '不良属实', NOT_MATERIAL: '非物料', NEGOTIATED: '协商', RETURN_ANALYSIS: '返厂解析',
  FOLLOWING: '跟进中', CLOSED: '已关闭', MATERIAL: '物料', OPERATION: '作业', EQUIPMENT: '设备', PROCESS: '工艺', DESIGN: '设计', FALSE_POSITIVE: '误报',
  REWORK: '返修', SCRAP: '报废', CONCESSION: '让步放行',
};
export type ProcessUpdateDetail = { lines: { field: ProcessDefectUpdateField; text: string }[]; analysisNumbers: string[]; fromAnalysis?: boolean; file?: { id: string; originalName: string } };
export function processUpdateDetail(): ProcessUpdateDetail { return { lines: [], analysisNumbers: [] }; }

export function appendProcessChanges(detail: ProcessUpdateDetail, before: object, after: object, fields: readonly ProcessDefectUpdateField[], label = '') {
  for (const field of fields) {
    const format = (record: object) => {
      const value: unknown = Reflect.get(record, field);
      if (value == null || value === '') return '—';
      if (value instanceof Date) return value.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
      if (typeof value === 'boolean') return value ? '已核对' : '未核对';
      if (['verification', 'responsibilityCategory', 'dispositionPlan', 'ledgerClosed', 'ledgerReopened'].includes(field)) return displayValues[String(value)] ?? '—';
      return String(value);
    };
    detail.lines.push({ field, text: label + updateFieldLabels[field] + '  ' + format(before) + ' → ' + format(after) });
  }
}

export async function recordProcessDefectUpdate(audit: AuditLogService, tx: Prisma.TransactionClient,
  input: { organizationId: string; actorUserId: string; resourceId: string; traceId: string }, fields: readonly ProcessDefectUpdateField[], detail?: ProcessUpdateDetail) {
  if (!fields.length) return;
  const event = await audit.record({ ...input, action: PROCESS_DEFECT_MANUAL_UPDATE, resourceType: 'ProcessDefect', outcome: 'SUCCESS',
    metadata: { changedFields: [...new Set(fields)].join(',') } }, tx);
  if (detail?.lines.length) {
    if (!event || typeof event !== 'object' || !('id' in event) || typeof event.id !== 'string') throw new Error('制程更新记录保存失败');
    await tx.$executeRaw`INSERT INTO process_defect_update_details (event_id, organization_id, defect_id, changes)
      VALUES (${event.id}::uuid, ${input.organizationId}::uuid, ${input.resourceId}::uuid, ${JSON.stringify(detail)}::jsonb)`;
  }
}

export async function processDefectUpdateRecords(audit: AuditLogService, tx: Prisma.TransactionClient, organizationId: string, resourceId: string,
  references: readonly { number: string }[] = [], canReadSuppliers = false, allowedFileIds: string[] = []) {
  const [events, links] = await Promise.all([
    audit.readSuccessfulResourceEvents(tx, { organizationId, action: PROCESS_DEFECT_MANUAL_UPDATE, resourceType: 'ProcessDefect', resourceId }, updateRecordLimit),
    recentDomainSourceLinkChanges(tx, { organizationId, sourceDomain: 'process-quality', sourceType: 'process-defect', sourceId: resourceId }, updateRecordLimit),
  ]);
  const details = events.length ? await tx.$queryRaw<{ eventId: string; changes: ProcessUpdateDetail }[]>`SELECT event_id AS "eventId", changes FROM process_defect_update_details
    WHERE organization_id = ${organizationId}::uuid AND defect_id = ${resourceId}::uuid AND event_id IN (${Prisma.join(events.map(event => Prisma.sql`${event.id}::uuid`))})` : [];
  const byId = new Map(details.map(item => [item.eventId, item.changes]));
  const records = events.flatMap(event => {
    const metadata = event.metadata as { changedFields?: unknown } | null;
    const fields = (typeof metadata?.changedFields === 'string' ? metadata.changedFields.split(',') : []).filter((field): field is ProcessDefectUpdateField => Object.hasOwn(updateFieldLabels, field));
    if (!fields.length) return [];
    const updated = [...new Set(fields.filter(field => !actionFields.has(field)).map(field => updateFieldLabels[field]))];
    const actions = fields.filter(field => actionFields.has(field)).map(field => updateFieldLabels[field]);
    const summary = [...(updated.length ? [`更新${updated.join('、')}`] : []), ...actions].join('；');
    const detail = byId.get(event.id);
    const analysisNumbers = detail?.analysisNumbers.filter(number => references.some(ref => ref.number === number));
    const sync = detail?.analysisNumbers.length ? (detail.fromAnalysis ? '由物料解析同步更新' : '同步至物料解析') : '';
    const content = detail?.lines.map(({ field, text }) => field.startsWith('supplier') && !canReadSuppliers ? '供应商信息已更新' : text).join('\n') || summary;
    return [{ id: event.id, occurredAt: event.createdAt.toISOString(), content, ...(detail ? { summary: [summary, sync].filter(Boolean).join('，') } : {}),
      ...(detail?.file ? { fileName: detail.file.originalName, ...(allowedFileIds.includes(detail.file.id) ? { fileId: detail.file.id } : {}) } : {}),
      ...(analysisNumbers?.length ? { analysisNumbers } : {}), actorName: event.actor?.fullName?.trim() || '—' }];
  });
  for (const link of links) {
    records.push({ id: link.id, occurredAt: link.changedAt.toISOString(), actorName: link.actorName ?? '—',
      content: link.action === 'LINKED' ? '关联问题' : '取消关联问题' });
  }
  return records.sort((left, right) => right.occurredAt.localeCompare(left.occurredAt) || right.id.localeCompare(left.id)).slice(0, updateRecordLimit);
}
