import type { Prisma } from '../../generated/prisma/client.js';
import { documentFileIds, type ProcessEightDDocument } from './process-eight-d-document.js';
import type { ProcessEightDFlowRecordDto } from './process-eight-d.dto.js';

const fields: Record<string, string> = {
  title: '标题', description: '问题描述', riskAssessment: '风险评估', okDescription: '合格品描述', ngDescription: '不合格品描述',
  optionalAffectedScope: '可能影响范围', analysisProcess: '分析过程', occurrenceCause: '发生原因', escapeCause: '流出原因',
  systemCause: '系统原因', closureSummary: '关闭总结', lessonsLearned: '经验教训', lessonsLearnedTitle: '经验教训标题',
  lessonsLearnedApplicability: '适用范围', name: '姓名', department: '部门', responsibility: '职责', collaborationScope: '协作范围',
  jobTitle: '岗位', isLeader: '组长', departmentOwner: '责任部门及负责人', introducedAt: '导入日期', group: '分组', location: '地点',
  quantity: '数量', measure: '措施', owner: '责任人', plannedAt: '计划日期', completion: '完成情况', ngQuantity: '不良数量',
  causeKind: '原因类别', action: '措施', verificationMethod: '验证方法', selectionReason: '选择原因', implementationAt: '实施日期',
  implementer: '实施人', verifier: '验证人', result: '结果', beforeState: '实施前', afterState: '实施后', firstBatch: '首批次',
  followUpBatchCount: '跟踪批数', followUpDuration: '跟踪时长', verificationRecord: '验证记录', effective: '是否有效',
  scope: '横展范围', inspectionResult: '排查结果', completed: '是否完成', documentName: '文件名称', needsUpdate: '是否需要更新',
  completedAt: '完成日期', status: '状态', reason: '原因', startDate: '开始日期', startOrderNumber: '起始工单',
  productionQuantity: '生产数量', defectQuantity: '不良数量', judgement: '判定',
};
const groups = { team: '团队', temporaryMeasures: '临时措施', containment: '围堵措施', optionalAffectedContainment: '潜在影响围堵',
  correctiveActions: '纠正措施', horizontalDeployment: '横向展开', standardization: '标准化' } as const;
const causes = new Map([['OCCURRENCE', '发生原因'], ['ESCAPE', '流出原因'], ['SYSTEM', '系统原因']]);
const standardizationStatuses = new Map([['', '待确认'], ['PENDING', '待处理'], ['COMPLETED', '已完成'], ['NOT_APPLICABLE', '不适用']]);
const dates = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium' });
export function deadlineChange(label: string, before: Date, after: Date) {
  return label + '：' + dates.format(before) + ' → ' + dates.format(after);
}
type FlowState = { document: ProcessEightDDocument; analysisCompletedAt?: Date | null; analysisDueAt?: Date | null;
  submissionDueAt?: Date | null; closureDueAt?: Date | null; ownerName?: string | null; responsibleSectionName?: string | null;
  collaboratorNames?: (string | null)[]; professionalReviewerName?: string | null };
type Changes = { details: string[]; added: string[]; removed: string[] };
type Evidence = { originalName: string; downloadable: boolean; resourceType: string };
type Scope = { organizationId: string; resourceId: string; resourceType: string; supplierOrganizationId?: string };
export type FlowProjection = Pick<ProcessEightDFlowRecordDto, 'details' | 'attachments'>;

function value(raw: unknown, key: string) {
  if (key === 'status' && typeof raw === 'string') return standardizationStatuses.get(raw) ?? '历史状态未识别';
  if (raw == null || raw === '') return '未填写';
  if (typeof raw === 'number') return String(raw);
  if (typeof raw === 'boolean') return raw ? '是' : '否';
  if (typeof raw !== 'string') return '未记录';
  if (key === 'causeKind') return causes.get(raw) ?? '未识别';
  return raw;
}

export function flowChanges(before: FlowState, after: FlowState): Changes {
  const details: string[] = [];
  function compare(title: string, prior: unknown, next: unknown, key = '') {
    if ((prior ?? '') !== (next ?? '')) details.push(title + '：' + value(prior, key) + ' → ' + value(next, key));
  }
  function compareFields(prefix: string, prior?: object, next?: object) {
    for (const [key, title] of Object.entries(fields)) {
      const read = (item?: object) => item && Object.hasOwn(item, key) ? (item as Record<string, unknown>)[key] : undefined;
      compare(prefix + title, read(prior), read(next), key);
    }
  }
  const left = before.document, right = after.document;
  compareFields('', left, right);
  compareFields('效果跟踪 · ', left.effectTracking, right.effectTracking);
  for (const key of Object.keys(groups) as (keyof typeof groups)[]) {
    const oldRows: { id: string }[] = left[key] ?? [], newRows: { id: string }[] = right[key] ?? [];
    const previous = new Map(oldRows.map(row => [row.id, row]));
    newRows.forEach((row, index) => {
      const old = previous.get(row.id);
      const title = groups[key] + '第 ' + (index + 1) + ' 项';
      if (!old) details.push('新增' + title);
      compareFields(title + ' · ', old, row);
      previous.delete(row.id);
    });
    for (const row of previous.values()) {
      const title = groups[key] + '第 ' + (oldRows.indexOf(row) + 1) + ' 项';
      details.push('移除' + title);
      compareFields(title + ' · ', row);
    }
  }
  compare('分析状态', before.analysisCompletedAt ? '已完成' : '未完成', after.analysisCompletedAt ? '已完成' : '未完成');
  const deadlines = { analysisDueAt: '分析期限', submissionDueAt: '完整提交期限', closureDueAt: '关闭期限' } as const;
  for (const key of Object.keys(deadlines) as (keyof typeof deadlines)[]) {
    const previous = before[key], current = after[key];
    compare(deadlines[key], previous && dates.format(previous), current && dates.format(current));
  }
  compare('责任人', before.ownerName, after.ownerName);
  compare('责任科室', before.responsibleSectionName, after.responsibleSectionName);
  compare('专业审核人', before.professionalReviewerName, after.professionalReviewerName);
  const people = (names?: (string | null)[]) => names?.map(name => name || '姓名未记录').join('、');
  compare('协作者', people(before.collaboratorNames), people(after.collaboratorNames));
  const prior = new Set(documentFileIds(left)), current = new Set(documentFileIds(right));
  return { details, added: [...current].filter(id => !prior.has(id)), removed: [...prior].filter(id => !current.has(id)) };
}

export function projectFlowChanges(change: Changes, files: ReadonlyMap<string, Evidence>, current: string[]): FlowProjection {
  const attachments = [true, false].flatMap(added => (added ? change.added : change.removed).map(id => {
    const file = files.get(id);
    return { name: file?.originalName || '文件名未记录', added,
      ...(added && file?.downloadable && current.includes(id) ? { fileId: id, resourceType: file.resourceType } : {}) };
  }));
  return { ...(change.details.length ? { details: change.details } : {}), ...(attachments.length ? { attachments } : {}) };
}

export async function storeFlowChanges(tx: Prisma.TransactionClient, scope: Scope, event: unknown, change: Changes) {
  if (!change.details.length && !change.added.length && !change.removed.length) return;
  if (!event || typeof event !== 'object' || !('id' in event) || typeof event.id !== 'string') throw new Error('EIGHT_D_AUDIT_EVENT_REQUIRED');
  await tx.$executeRaw`INSERT INTO eight_d_flow_changes (event_id, organization_id, resource_type, resource_id, supplier_organization_id, details, added, removed)
    VALUES (${event.id}::uuid, ${scope.organizationId}::uuid, ${scope.resourceType}, ${scope.resourceId}::uuid, ${scope.supplierOrganizationId ?? null}::uuid,
      ${JSON.stringify(change.details)}::jsonb, ${change.added}::uuid[], ${change.removed}::uuid[])`;
}

export async function readFlowChanges(tx: Prisma.TransactionClient, scope: Scope, current: string[],
  evidence: (ids: string[]) => Promise<ReadonlyMap<string, Evidence>>) {
  const rows = await tx.$queryRaw<(Changes & { id: string })[]>`SELECT event_id AS id, details, added, removed FROM eight_d_flow_changes
    WHERE organization_id = ${scope.organizationId}::uuid AND resource_type = ${scope.resourceType} AND resource_id = ${scope.resourceId}::uuid
    AND (${scope.supplierOrganizationId ?? null}::uuid IS NULL OR supplier_organization_id = ${scope.supplierOrganizationId ?? null}::uuid)`;
  const ids = [...new Set(rows.flatMap(row => [...row.added, ...row.removed]))];
  const files = ids.length ? await evidence(ids) : new Map<string, Evidence>();
  return new Map(rows.map(row => [row.id, projectFlowChanges(row, files, current)]));
}
