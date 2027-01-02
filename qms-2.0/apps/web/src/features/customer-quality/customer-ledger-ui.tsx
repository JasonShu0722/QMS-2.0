import type { components } from '@qms/contracts';
import { Alert, Tag, Tooltip } from 'antd';
import { ApiError, safeAccountError } from '../../api/client';
import { ledgerFields, rawText } from './customer-ledger-import';
import { ledgerDenied } from './customer-ledger-write';
import { personLabel } from '../../ui/personLabel';

export type LedgerItem = components['schemas']['CustomerLedgerItemDto'];
export type LedgerDetail = components['schemas']['CustomerLedgerDetailDto'];
export type LedgerCandidate = components['schemas']['CustomerLedgerCandidateDto'];
export type LedgerSeverity = NonNullable<LedgerItem['severity']>;
export const ledgerSeverityOptions = [
  { value: 'S', label: 'S类 · 致命/安全问题', color: 'error' },
  { value: 'A', label: 'A类 · 重大功能问题', color: 'warning' },
  { value: 'B', label: 'B类 · 一般功能/外观问题', color: 'processing' },
  { value: 'C', label: 'C类 · 轻微瑕疵问题', color: 'default' },
] as const satisfies readonly { value: LedgerSeverity; label: string; color: string }[];
export function LedgerSeverityLabel({ value, full = false }: { value: LedgerItem['severity']; full?: boolean }) {
  const grade = ledgerSeverityOptions.find(option => option.value === value);
  return grade ? <Tag color={grade.color} title={grade.label}>{full ? grade.label : grade.value}</Tag> : <>—</>;
}
export const ledgerBase = '/api/v1/customer-quality/ledger';
export const customerAnalysisPath = '/app/customer-quality/analyses';
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const scopedLedger = (path: string, organizationId?: string) => organizationId ? `${path}${path.includes('?') ? '&' : '?'}organizationId=${encodeURIComponent(organizationId)}` : path;
export const candidateLabel = (candidate: LedgerCandidate) => personLabel(candidate);
export const followUpEngineerLabel = (record: LedgerItem, candidates: LedgerCandidate[]) => {
  if (!record.qualityEngineerId) return '待分配';
  const candidate = candidates.find(item => item.userId === record.qualityEngineerId);
  return candidate?.fullName?.trim() || record.qualityEngineerName || '原客诉责任工程师（姓名或任职待核对）';
};
export const typeLabel = (value: string | null) => value === 'ZERO_KM' ? '零公里' : value === 'AFTER_SALES' ? '售后' : '待补正';
export const progressChoices = [['RETURNING', '退件中'], ['FOLLOW_UP', '待跟进关闭'], ['ANALYSING', '解析中'], ['COMPLETED', '解析完成'], ['CLOSED', '已关闭']] as const;
export const progressLabel = (record: LedgerItem) => progressChoices.find(([value]) => value === record.progress)?.[1] ?? (record.status === 'CLOSED' ? '已关闭' : '待跟进关闭');
export function closureBlock(record: LedgerItem) {
  if (record.status === 'CLOSED') return '';
  const reasons = [];
  if (record.returnRequired && !record.receivedOn) reasons.push('涉及退件，尚未收件');
  if (record.faOpen && record.analysisStatus !== 'COMPLETED') reasons.push('客诉解析尚未完成');
  return reasons.join('，');
}
export const analysisStatusChoices = [['PENDING', '待解析'], ['IN_PROGRESS', '解析中'], ['COMPLETED', '解析完成']] as const;
export const analysisStatusLabel = (value: string | null | undefined) => analysisStatusChoices.find(([status]) => status === value)?.[1] ?? '待解析';
export const stageLabel = (value: LedgerItem['stage']) => value === 'NEW_PRODUCT' ? '新品' : value === 'MASS_PRODUCTION' ? '量产' : value === 'DISCONTINUED' ? '停产' : '阶段待匹配';
export const ledgerMappedProject = (mapping: LedgerItem['mapping']) => mapping?.outcome !== 'inactive' && mapping?.project?.status === 'ACTIVE' ? mapping.project : null;
export function ledgerProjectLabel(record: LedgerItem) {
  return ledgerMappedProject(record.mapping)?.code ?? record.normalized.projectCode ?? '—';
}
export function ledgerBarcodes(record: LedgerItem) {
  return record.normalized.barcodes ?? (record.normalized.barcode ? [record.normalized.barcode] : []);
}
type ConflictSide = 'before' | 'latest' | 'local';
export type LedgerConflict = { field: string; before: unknown; latest: unknown; local: unknown; labels?: Partial<Record<ConflictSide, string>> };
export function ledgerChanges<T extends object>(before: T, draft: T): Partial<T> {
  return Object.fromEntries((Object.keys(draft) as (keyof T)[]).filter(key => rawText(draft[key]) !== rawText(before[key])).map(key => [key, draft[key]])) as Partial<T>;
}
export function ledgerConflicts<T extends object>(before: T, draft: T, latest: T): LedgerConflict[] {
  return (Object.keys(ledgerChanges(before, draft)) as (keyof T)[])
    .filter(key => rawText(before[key]) !== rawText(latest[key]) && rawText(draft[key]) !== rawText(latest[key]))
    .map(key => ({ field: String(key), before: before[key], latest: latest[key], local: draft[key] }));
}
const conflictLabels: Record<string, string> = {
  severity: '严重度', followerUserId: '当前跟进人', pcbaNumbers: 'PCBA 编号', returnRequired: '是否涉及退件',
  investigation: '调查情况', courierNumber: '快递单号', receivedOn: '收件日期', customerId: '关联客户',
  analysisUserId: '解析人员', analysisNotes: '分析内容', analysisCompletedOn: '解析完成日期', analysisStatus: '解析状态',
  analysisPriority: '解析优先级', analysisDueOn: '要求完成日期', pcbaNumber: 'PCBA 编号', materialCode: '失效料号',
  supplierProfileId: '供应商', responsibilityCategory: '责任类型', responsibleDepartmentId: '责任部门',
  dispositionNote: '旧件处置意见', dispositionPlan: '旧件处置方案', returnedOn: '故障件退库日期',
};
const responsibilityLabels: Record<string, string> = { MATERIAL: '物料', OPERATION: '作业', EQUIPMENT: '设备', PROCESS: '工艺', DESIGN: '设计',
  NTF: 'NTF', FALSE_POSITIVE: 'NTF', CUSTOMER: '客户责任', OTHER: '其他', PENDING_ANALYSIS: '待分析' };
const unavailableReferenceLabels = { before: '原选项名称不可用', latest: '服务器选项名称不可用', local: '本地选项名称不可用' };
function conflictValue(conflict: LedgerConflict, side: ConflictSide) {
  const { field } = conflict;
  const text = rawText(conflict[side]);
  if (!text) return '（空）';
  if (field === 'returnRequired') return conflict[side] ? '是' : '否';
  if (field === 'pcbaNumbers' && Array.isArray(conflict[side])) return conflict[side].join('、') || '（空）';
  if (field === 'severity') return ledgerSeverityOptions.find(option => option.value === text)?.label ?? '未分级';
  if (field === 'analysisStatus') return analysisStatusLabel(text);
  if (field === 'analysisPriority') return text === 'NORMAL' ? '普通' : text === 'URGENT' ? '紧急' : '优先级待核对';
  if (field === 'complaintType') return typeLabel(text);
  if (field === 'responsibilityCategory') return Object.hasOwn(responsibilityLabels, text) ? responsibilityLabels[text] : '责任类型待核对';
  if (['customerId', 'followerUserId', 'analysisUserId', 'supplierProfileId', 'responsibleDepartmentId'].includes(field)) return conflict.labels?.[side]?.trim() || unavailableReferenceLabels[side];
  return ledgerFields.some(([key]) => key === field) || Object.hasOwn(conflictLabels, field) ? text : '请核对原单';
}
export function LedgerConflicts({ conflicts, confirmed, onConfirm, disabled }: { conflicts: LedgerConflict[]; confirmed: boolean; onConfirm: (value: boolean) => void; disabled: boolean }) {
  if (!conflicts.length) return null;
  return <section aria-label="字段冲突核对"><Alert type="warning" title="同一字段已被修改，请核对原值、服务器新值及本地草稿后明确确认。" /><dl className="customer-ledger-facts">{conflicts.map(conflict => <div key={conflict.field}><dt>{ledgerFields.find(([key]) => key === conflict.field)?.[1] ?? (Object.hasOwn(conflictLabels, conflict.field) ? conflictLabels[conflict.field] : '客诉信息')}</dt><dd className="customer-ledger-raw"><div>原：{conflictValue(conflict, 'before')}</div><div>服务器：{conflictValue(conflict, 'latest')}</div><div>本地：{conflictValue(conflict, 'local')}</div></dd></div>)}</dl><label><input type="checkbox" aria-label="确认保留本地冲突值" checked={confirmed} disabled={disabled} onChange={event => onConfirm(event.target.checked)} />确认保留本地冲突值</label></section>;
}
const warningLabels: Record<string, string> = {
  INVALID_VALUE: '格式无效，规范值为空（不参与计算）', BEFORE_PRODUCTION: '发生日期早于生产日期，不计算服务月数 / MIS',
  QUANTITY_NOT_RECORDED: '件数未记录', CUSTOMER_NOT_RECORDED: '客户未记录', CUSTOMER_UNRESOLVED: '客户待匹配',
  ENGINEER_NOT_CONFIGURED: '未配置可用人员', ENGINEER_NO_LONGER_ELIGIBLE: '原任职已失效，请核对交接',
  MANUAL_ENGINEER_DIFFERS: '人工指定的人员与映射建议不同', ENGINEER_HANDOVER_REQUIRED: '映射人员已变化，待人工交接',
  AGGREGATE_DERIVATION_NOT_APPLICABLE: '汇总或未知件数，不计算单车派生值',
  MAPPING_NOT_FOUND: '未检索到映射关系',
  PROJECT_STAGE_CHANGED: '项目阶段已变化，请核对客诉责任工程师',
  PROJECT_MISMATCH: '原项目号与当前组件映射不一致',
  PROJECT_UNAVAILABLE: '原项目号暂无有效档案',
};
const warningFieldLabels: Record<string, string> = { qualityEngineerId: '客诉责任工程师', stage: '项目状态', barcodes: '追溯码' };
export function ledgerErrorMessage(cause: ApiError) {
  const labels: Record<string, string> = {
    CUSTOMER_LEDGER_MATERIAL_ANALYSIS_ACTIVE: '仍有未完成的物料解析单，请先完成相关解析。',
    CUSTOMER_LEDGER_RETURN_PENDING: '涉及退件，收件后才能关闭。',
    CUSTOMER_LEDGER_ANALYSIS_PENDING: '客诉解析完成或停用后才能关闭。',
    CUSTOMER_LEDGER_PCBA_INVALID: '请检查 PCBA 编号是否重复或未关联。',
    CUSTOMER_LEDGER_FAE_REQUIRED: '请选择 FAE 解析人员并填写要求完成日期。',
    CUSTOMER_LEDGER_STOP_CONFIRM_REQUIRED: '已有分析内容，请核对后确认停用。',
  };
  return labels[cause.code] ?? safeAccountError(cause);
}
export function LedgerError({ cause }: { cause: unknown }) {
  return cause ? <Alert showIcon type={ledgerDenied(cause) ? 'warning' : 'error'} title={cause instanceof ApiError ? ledgerErrorMessage(cause) : cause instanceof Error ? cause.message : '操作失败，请重试。'} description={cause instanceof ApiError ? cause.traceId : undefined} /> : null;
}
export function LedgerWarnings({ warnings, raw, label }: { warnings: LedgerItem['warnings']; raw: LedgerItem['raw']; label: string }) {
  if (!warnings.length) return null;
  return <Tooltip trigger={['hover', 'focus']} title={<ul className="customer-ledger-warning-list">{warnings.map((warning, index) => {
    const field = ledgerFields.find(([key]) => key === warning.field);
    const fieldLabel = field?.[1] ?? (Object.hasOwn(warningFieldLabels, warning.field) ? warningFieldLabels[warning.field] : '客诉信息');
    const reason = Object.hasOwn(warningLabels, warning.code) ? warningLabels[warning.code] : '请核对登记信息';
    return <li key={`${warning.field}-${warning.code}-${index}`}>{fieldLabel}：{reason}{field ? <div className="customer-ledger-raw">原填写：{rawText(raw[field[0]]) || '（空）'}</div> : null}</li>;
  })}</ul>}><button type="button" className="customer-ledger-warning" aria-label={`${label} 待补正说明`}>!</button></Tooltip>;
}
