export function complaintFailureAnalysisNumber(complaintNumber: string): string | null {
  return /^ZX-RMA-\d{8}$/.test(complaintNumber) ? complaintNumber.replace('ZX-RMA-', 'ZX-FA-') : null;
}

export function customerFailureMaterialManufacturer(input: { manufacturer?: string | null }, previous?: { manufacturer?: string | null }) {
  const manufacturer = input.manufacturer === undefined ? previous?.manufacturer : input.manufacturer?.trim() || null;
  return manufacturer === undefined ? {} : { manufacturer };
}

const operationLabels: Record<string, string> = {
  FA_REGISTERED: '登记客诉解析', FA_CLOSED: '关闭客诉解析', FA_REOPENED: '重新开启客诉解析',
  ANALYSIS: '更新客诉解析', RESPONSIBILITY: '更新责任判定', DISPOSITION: '更新旧件处置',
  RECEIVING: '更新收件信息', RECEIPT: '更新收件信息', REGISTRATION: '更新客诉登记',
  UPDATE: '更新客诉登记', SUPPLEMENT: '补充客诉登记',
  ENGINEER_ASSIGNMENT: '指派跟进工程师', ENGINEER_REASSIGNMENT: '变更跟进工程师', STALE_ENGINEER_HANDOFF: '交接原跟进工程师',
};

const responsibilityLabels: Record<string, string> = {
  MATERIAL: '物料', OPERATION: '作业', EQUIPMENT: '设备', PROCESS: '工艺', DESIGN: '设计',
  NTF: 'NTF', FALSE_POSITIVE: 'NTF', CUSTOMER: '客户责任', OTHER: '其他',
};

const historyFields: Record<string, string> = {
  analysisUserName: 'FAE解析人员', analysisNotes: '分析内容', analysisCompletedOn: '分析完成日期',
  analysisStatus: '解析状态',
  analysisPriority: '解析优先级', analysisDueOn: '要求完成日期', pcbaNumber: 'PCBA编号',
  materialCode: '失效料号', materialName: '物料名称', supplierName: '供应商',
  responsibilityCategory: '责任类型', responsibleDepartmentName: '责任部门',
  dispositionNote: '旧件处置意见', dispositionPlan: '旧件处置方案', returnedOn: '故障件退库日期',
  receivedOn: '收件日期', courierNumber: '快递单号',
};

const registrationFields: Record<string, string> = {
  complaintType: '客诉类型', customerName: '客户名称', terminalCustomerName: '终端客户',
  componentCode: '成品编码', projectCode: '项目号', productModel: '车型', defectDescription: '详细故障描述',
  quantity: '故障件数', vin: '车辆VIN', barcode: '产品追溯码', barcodes: '产品追溯码', batch: '批次',
  mileage: '故障里程', occurredOn: '发生日期', productionOn: '产品生产日期', purchaseOn: '购买日期',
  vehicleDeliveryOn: '车辆交付日期', vehicleOfflineOn: '车辆下线日期', onlineOn: '上线日期',
  occurredAtLocation: '发生地点', occurredAtRegion: '发生区域', serviceMode: '服务方式',
  interceptionStatus: '拦截状态', investigation: '现场调研', productType: '产品类型',
  faultCategory: '故障类别', subject: '主题',
};
const complaintTypes: Record<string, string> = { ZERO_KM: '零公里', AFTER_SALES: '售后', 零公里: '零公里', 售后: '售后' };
const priorities: Record<string, string> = { NORMAL: '普通', URGENT: '紧急' };
const analysisStatuses: Record<string, string> = { PENDING: '待解析', IN_PROGRESS: '解析中', COMPLETED: '解析完成' };

function parsedRecord(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try { return objectRecord(JSON.parse(raw)); } catch { return undefined; }
}

function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function historyText(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return undefined;
  const safe = value.replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, '').replace(/\s+/g, ' ').trim();
  if (!safe || /^[{[]/.test(safe)) return undefined;
  const chars = Array.from(safe);
  return chars.length > 120 ? chars.slice(0, 120).join('') + '…' : safe;
}

function registrationValue(key: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '空白';
  if (key === 'complaintType') return typeof value === 'string' && Object.hasOwn(complaintTypes, value) ? complaintTypes[value] : undefined;
  if (key === 'barcodes' && Array.isArray(value)) {
    if (!value.length) return '空白';
    const codes = value.slice(0, 3).map(historyText).filter((code): code is string => !!code);
    return codes.length ? historyText(codes.join('、') + (value.length > 3 ? '等 ' + value.length + ' 个' : '')) : undefined;
  }
  return historyText(value);
}

function registrationChanges(event: Record<string, unknown>) {
  const previous = objectRecord(event.previous) ?? {};
  const next = objectRecord(event.next);
  const candidates = Array.isArray(event.changedFields) ? event.changedFields : Object.keys(next ?? {});
  return [...new Set(candidates)].flatMap(key => {
    if (typeof key !== 'string' || !Object.hasOwn(registrationFields, key)) return [];
    const label = registrationFields[key];
    const oldValue = Object.hasOwn(previous, key) ? registrationValue(key, previous[key]) : undefined;
    if (!next || !Object.hasOwn(next, key)) return [oldValue && oldValue !== '空白' ? label + '（原值：' + oldValue + '）' : label];
    if (JSON.stringify(previous[key]) === JSON.stringify(next[key])) return [];
    const newValue = registrationValue(key, next[key]);
    if (oldValue && newValue) return [label + '：' + oldValue + ' → ' + newValue];
    return [newValue ? label + '：' + newValue : label];
  });
}

export function customerLedgerHistoryContent(eventType: string, raw: unknown) {
  const fallback = ({ CLOSED: '关闭客诉跟进', REOPENED: '恢复客诉跟进', REASSIGNED: '变更跟进工程师',
    PROGRESS_RECORDED: '更新客诉', CREATED: '登记客诉', ARCHIVED: '归档客诉' } as Record<string, string>)[eventType] ?? '更新客诉';
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const event = parsedRecord(raw);
  if (!event) {
    const note = historyText(raw);
    return note ? fallback + ' · ' + note : fallback;
  }
  const title = typeof event.operation === 'string' && Object.hasOwn(operationLabels, event.operation) ? operationLabels[event.operation] : fallback;
  const fields = Object.entries(historyFields).flatMap(([key, label]) => {
    const field = event[key];
    if (field === null) return [label + '：已清空'];
    if (typeof field !== 'string') return [];
    const value = key === 'responsibilityCategory' ? Object.hasOwn(responsibilityLabels, field) ? responsibilityLabels[field] : '未分类'
      : key === 'analysisPriority' ? Object.hasOwn(priorities, field) ? priorities[field] : undefined
      : key === 'analysisStatus' ? Object.hasOwn(analysisStatuses, field) ? analysisStatuses[field] : undefined : historyText(field);
    return value ? [label + '：' + value] : [];
  });
  if (Object.hasOwn(event, 'severity') && (event.severity === null || typeof event.severity === 'string' && /^[SABC]$/.test(event.severity))) {
    const previous = typeof event.previousSeverity === 'string' && /^[SABC]$/.test(event.previousSeverity) ? event.previousSeverity : '未分级';
    const next = event.severity ?? '未分级';
    fields.push('严重度：' + (event.operation === 'REGISTRATION' ? next : previous + ' → ' + next));
  }
  if (event.operation === 'UPDATE' || event.operation === 'SUPPLEMENT' || event.operation === 'REGISTRATION') fields.push(...registrationChanges(event));
  if (Array.isArray(event.materials)) fields.push('失效物料明细：' + event.materials.length + ' 条');
  if (typeof event.faNumber === 'string' && /^ZX-FA-\d{8}$/.test(event.faNumber)) fields.unshift(event.faNumber);
  return [title, ...fields].join(' · ');
}

function historyPart(raw: unknown) {
  const event = parsedRecord(raw);
  if (!event || typeof event.changeId !== 'string' || typeof event.part !== 'number' || typeof event.parts !== 'number'
    || !Number.isInteger(event.part) || !Number.isInteger(event.parts) || event.part < 1 || event.parts < 2 || event.part > event.parts
    || typeof event.chunk !== 'string') return undefined;
  return { changeId: event.changeId, part: event.part, parts: event.parts, chunk: event.chunk };
}

export function customerLedgerHistoryContents(history: readonly { eventType: string; note: unknown }[]) {
  const contents: string[] = [];
  for (let index = 0; index < history.length; index++) {
    const entry = history[index]!;
    const start = historyPart(entry.note);
    if (start?.part === 1 && start.parts <= history.length - index) {
      const chunks = [start.chunk];
      for (let offset = 1; offset < start.parts; offset++) {
        const row = history[index + offset]!;
        const next = row.eventType === entry.eventType ? historyPart(row.note) : undefined;
        if (!next || next.changeId !== start.changeId || next.parts !== start.parts || next.part !== offset + 1) break;
        chunks.push(next.chunk);
      }
      if (chunks.length === start.parts) {
        contents.push(customerLedgerHistoryContent(entry.eventType, chunks.join('')));
        for (let offset = 1; offset < start.parts; offset++) contents.push('');
        index += start.parts - 1;
        continue;
      }
    }
    contents.push(customerLedgerHistoryContent(entry.eventType, entry.note));
  }
  return contents;
}
