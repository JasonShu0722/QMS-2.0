import type { components } from '@qms/contracts';
import { factoryChoices } from '../process-quality/process-factory';

type Schemas = components['schemas'];
export type Kind = 'process' | 'incoming';
export const arrivalLabels = { MASS_PRODUCTION: '量产', NEW_PRODUCT: '新品' };
export const materialLabels = { STRUCTURE: '结构料', ELECTRONIC: '电子料' };
export const severityLabels = { LOW: '低', MEDIUM: '中', HIGH: '高', CRITICAL: '严重' };
export const dispositionLabels = { OPEN: '待处置', CONCESSION: '特采', RETURN: '退货', SORT: '挑选', SCRAP: '报废', CLOSED: '已结束' };
export const defectHeaders = {
  process: ['发生时间','工厂','成品编码','追溯码','不良数量','不良描述','批次','工序编码','生产线编码','失效类型编码','工单号','生产线名称','工序名称'],
  incoming: ['物料编码','来料批次','不良描述','实际不良数量','供应商编码','OA 单号','Reel / 追溯码','到料分类','物料类别','到货数量','抽检数量','严重度','责任 SQE 用户名','报告要求回复时间','处置'],
};
export const defectNotes = {
  process: ['必填前六列。发生时间按本地时间填写 YYYY-MM-DD HH:mm，工厂填写一工厂或二工厂。','不良数量为正整数，失效类型填写已启用的编码。'],
  incoming: ['物料编码必填，填写有效主数据编码。供应商使用业务编码，责任 SQE 使用用户名。','数量填写正整数，报告要求回复时间填写 YYYY-MM-DD。到料分类为量产或新品，物料类别为结构料或电子料。','严重度可填低、中、高、严重。处置可填 ' + Object.values(dispositionLabels).join('、') + '。导入后保存草稿。'],
};
export type DefectRow = {
  line: number; body: Schemas['CreateProcessDefectDto'] | Schemas['CreateIncomingDefectDto'];
  supplier?: string; sqe?: string; duplicate: boolean; values: Record<string,string>;
};

export function parseDefects(kind: Kind, sheet: readonly (readonly unknown[])[], organizationId?: string) {
  const headers = Array.from(sheet[0] ?? [], h => typeof h === 'string' ? h.trim() : '');
  if (!headers.length || headers.some(h => !defectHeaders[kind].includes(h)) || new Set(headers).size !== headers.length)
    throw new Error('表头为空、重复或不匹配，请下载当前台账的模板。');
  const rows: DefectRow[] = [];
  const seen = new Set<string>();
  for (let i = 1; i < sheet.length; i++) {
    const cells = sheet[i] ?? [];
    const line = i + 1;
    const values: Record<string,string> = {};
    function fail(label: string, reason: string): never { throw new Error('第 ' + line + ' 行，' + label + reason); }
    cells.forEach((value, j) => {
      if (value == null || (typeof value === 'string' && !value.trim())) return;
      const h = headers[j];
      if (!h) return fail('第 ' + (j+1) + ' 列','缺少表头');
      if (value instanceof Date && Number.isFinite(value.getTime()) && ['发生时间','报告要求回复时间'].includes(h)) {
        values[h] = value.toISOString().slice(0, h === '发生时间' ? 19 : 10);
      } else if (typeof value === 'number' && Number.isSafeInteger(value) || typeof value === 'string' && !value.includes('\0')) {
        values[h] = String(value).trim();
      } else fail(h, '请使用原始文本或整数，长编码请设为文本格式');
    });
    if (!Object.keys(values).length) continue;
    if (rows.length >= 100) throw new Error('每次最多 100 条非空数据行');
    function field(h: string, max = 100, required = false) {
      const v = values[h] ?? '';
      if (required && !v) fail(h, '不能为空');
      if (v.length > max) fail(h, '最多 ' + max + ' 个字符');
      return v;
    }
    function quantity(h: string) {
      const n = Number(values[h]);
      if (!/^\d+$/.test(values[h] ?? '') || n < 1 || n > 2147483647) fail(h,'应为 1 至 2147483647 的整数');
      return n;
    }
    function choice<T extends string>(h: string, options: Record<T,string>) {
      if (!values[h]) return undefined;
      return (Object.keys(options) as T[]).find(k => options[k] === values[h] || k === values[h]) ?? fail(h, '选项无效');
    }
    function date(h: string, time = false) {
      const s = field(h, 19, true).replace(' ', 'T');
      const dt = new Date(s);
      if (!(time ? /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/ : /^\d{4}-\d\d-\d\d$/).test(s) || !Number.isFinite(dt.getTime()) ||
        new Date(dt.getTime() - (time ? dt.getTimezoneOffset()*60000 : 0)).toISOString().slice(0,s.length) !== s) fail(h, '日期或时间无效');
      return time ? dt.toISOString() : s;
    }
    let body: DefectRow['body'];
    let key: string;
    if (kind === 'process') {
      const factoryCode = factoryChoices.find(([code,label]) => [code,label].includes(values['工厂'] ?? ''))?.[0] ?? fail('工厂','请填写一工厂或二工厂');
      body = { organizationId, factoryCode, occurredAt: date('发生时间',true), productCode:field('成品编码',100,true), traceCode:field('追溯码',200,true),
        description:field('不良描述',10000,true), defectQuantity:quantity('不良数量'), batchCode:field('批次') || undefined,
        operationCode:field('工序编码') || undefined, lineCode:field('生产线编码') || undefined, defectTypeCode:field('失效类型编码',64) || undefined,
        workOrderCode:field('工单号') || undefined, lineName:field('生产线名称',200) || undefined, operationName:field('工序名称',200) || undefined };
      key = body.traceCode;
    } else {
      const receivedQuantity = values['到货数量'] ? quantity('到货数量') : undefined;
      const sampledQuantity = values['抽检数量'] ? quantity('抽检数量') : undefined;
      const defectQuantity = values['实际不良数量'] ? quantity('实际不良数量') : undefined;
      if (receivedQuantity && (sampledQuantity ?? 0) > receivedQuantity) fail('抽检数量','超过到货数量');
      if (receivedQuantity && (defectQuantity ?? 0) > receivedQuantity) fail('实际不良数量','超过到货数量');
      body = { organizationId, materialCode:field('物料编码',100,true), oaNumber:field('OA 单号',160) || undefined,
        incomingBatch:field('来料批次',160) || undefined, reelCode:field('Reel / 追溯码',160) || undefined,
        defectDescription:field('不良描述',10000) || undefined, receivedQuantity, sampledQuantity, defectQuantity,
        severity:choice('严重度',severityLabels), arrivalCategory:choice('到料分类',arrivalLabels), materialCategory:choice('物料类别',materialLabels),
        disposition:choice('处置',dispositionLabels) ?? 'OPEN', reportReplyDueOn:values['报告要求回复时间'] ? date('报告要求回复时间') : undefined };
      key = JSON.stringify([body.materialCode,body.incomingBatch,body.reelCode,body.oaNumber]);
    }
    rows.push({line, values, body, supplier:field('供应商编码') || undefined, sqe:field('责任 SQE 用户名') || undefined, duplicate:seen.has(key)});
    seen.add(key);
  }
  if (!rows.length) throw new Error('请填写至少一条数据');
  return rows;
}
