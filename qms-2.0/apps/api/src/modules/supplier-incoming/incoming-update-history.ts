import type { IncomingUpdateRecordDto } from './supplier-incoming.dto.js';

type Snapshot = Record<string, unknown>;
export type IncomingRevision = { version: number; snapshot: Snapshot; actorId: string; createdAt: Date };
type Files = ReadonlyMap<string, { originalName: string; downloadable: boolean }>;
type People = ReadonlyMap<string, string>;
const fields: Record<string, string> = {
  status: '状态', oaNumber: 'OA 单号', materialCode: '物料编码', materialName: '物料名称', supplierName: '供应商', supplierBusinessCode: '供应商编码',
  incomingBatch: '来料批次', reelCode: 'Reel / 追溯码', arrivalCategory: '到料分类', materialCategory: '物料类别', severity: '严重度',
  receivedQuantity: '到货数量', sampledQuantity: '抽检数量', defectQuantity: '实际不良数量', responsibleSqeId: '责任 SQE',
  defectDescription: '不良描述', reportReplyDueOn: '报告要求回复时间', disposition: '处置', conclusion: '检验结论',
};
const labels: Record<string, Record<string, string>> = {
  status: { DRAFT: '草稿', SUBMITTED: '已提交', COMPLETED: '已完成', CORRECTED: '已更正' },
  arrivalCategory: { MASS_PRODUCTION: '量产', NEW_PRODUCT: '新品' }, materialCategory: { STRUCTURE: '结构料', ELECTRONIC: '电子料' },
  severity: { LOW: '低', MEDIUM: '中', HIGH: '高', CRITICAL: '严重' },
  disposition: { OPEN: '待处置', CONCESSION: '特采', RETURN: '退货', SORT: '挑选', SCRAP: '报废', CLOSED: '已结束' },
  conclusion: { PENDING: '待判定', PASS: '合格', NG: '不合格' },
};
function display(key: string, value: unknown, people: People) {
  if (typeof value !== 'string' && typeof value !== 'number' || value === '') return '未填写';
  if (key === 'responsibleSqeId') return people.get(String(value)) || '姓名未记录';
  if (labels[key]) return Object.hasOwn(labels[key], value) ? labels[key][value] : '未识别';
  return String(value);
}
function changes(previous: Snapshot, next: Snapshot, people: People) {
  const lines: string[] = [];
  for (const [key, field] of Object.entries(fields)) {
    if ((previous[key] ?? null) === (next[key] ?? null)) continue;
    lines.push(field + '：' + display(key, previous[key], people) + ' → ' + display(key, next[key], people));
  }
  return lines;
}
export const stringList = (input: unknown): string[] => Array.isArray(input) ? input.filter(item => typeof item === 'string') : [];
function attachments(previous: string[], next: string[], files: Files, current: string[]) {
  function item(id: string, added: boolean) {
    const file = files.get(id);
    return { name: file?.originalName || '文件名未记录', added,
      ...(added && current.includes(id) && file?.downloadable ? { fileId: id } : {}) };
  }
  return [...next.filter(id => !previous.includes(id)).map(id => item(id, true)),
    ...previous.filter(id => !next.includes(id)).map(id => item(id, false))];
}
function sourceVersion(snapshot: Snapshot) {
  const source = snapshot.source;
  if (source && typeof source === 'object' && 'version' in source && typeof source.version === 'number') return source.version;
}

export function defectUpdates(rows: IncomingRevision[], people: People, files: Files, current: string[], readableNumbers: string[]): IncomingUpdateRecordDto[] {
  return rows.map(({ version, snapshot, actorId, createdAt }, index) => {
    const prior = rows[index + 1];
    const previous: Snapshot | undefined = version === 1 ? {} : prior?.version === version - 1 ? prior.snapshot : undefined;
    const lines = previous ? changes(previous, snapshot, people) : ['缺少上一版本，无法核对变更明细'];
    let summary = version === 1 ? '登记来料不良' : '更新来料不良';
    if (previous && version > 1 && previous.status !== snapshot.status && snapshot.status === 'SUBMITTED') summary = '提交来料不良';
    const from = previous && sourceVersion(previous), to = sourceVersion(snapshot);
    if (from && to && from !== to) {
      summary = '更新检验来源';
      lines.push('来源版本：' + from + ' → ' + to);
    }
    if (snapshot.syncDirection === 'FROM') summary = '由物料解析同步更新';
    if (snapshot.syncDirection === 'TO') summary = '更新来料不良并同步至物料解析';
    const syncNumbers = stringList(snapshot.syncNumbers).filter(number => readableNumbers.includes(number));
    return { id: String(version), occurredAt: createdAt.toISOString(), actorName: people.get(actorId) || null,
      summary, content: lines.join('\n'), syncNumbers,
      attachments: previous ? attachments(stringList(previous.evidenceFileIds), stringList(snapshot.evidenceFileIds), files, current) : [] };
  });
}

export const inspectionActions: Record<string, string> = {
  SUPPLIER_INCOMING_CREATED: '登记来料检验', SUPPLIER_INCOMING_COMPLETED: '完成来料检验', SUPPLIER_INCOMING_CORRECTED: '更正来料检验',
  SUPPLIER_INCOMING_PHOTO_ATTACHED: '归档检验照片', SUPPLIER_INCOMING_PROBLEM_LINKED: '关联供应商问题',
};
type InspectionEvent = { id: string; action: string; actor: { fullName: string | null } | null; createdAt: Date; metadata: unknown };
export function inspectionUpdates(events: InspectionEvent[], rows: Pick<IncomingRevision, 'version' | 'snapshot'>[], files: Files, current: string[]): IncomingUpdateRecordDto[] {
  const byVersion = new Map(rows.map(row => [row.version, row.snapshot]));
  return events.map(event => {
    const metadata = event.metadata as Snapshot | null;
    const saved = typeof metadata?.resourceVersion === 'number' ? byVersion.get(metadata.resourceVersion) : undefined;
    const lines = saved ? changes({ status: saved.previousStatus, conclusion: saved.previousConclusion }, saved, new Map()) : [];
    if (typeof saved?.correctionReason === 'string') lines.push('更正原因：' + saved.correctionReason);
    const added = typeof metadata?.fileId === 'string' ? [metadata.fileId] : [];
    return { id: event.id, occurredAt: event.createdAt.toISOString(), actorName: event.actor?.fullName?.trim() || null,
      summary: inspectionActions[event.action], content: lines.join('\n'), attachments: attachments([], added, files, current) };
  });
}
