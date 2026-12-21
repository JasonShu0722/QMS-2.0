import type { components } from '@qms/contracts';
import { apiRequest } from '../../api/client';
import { findIncomingMaterial } from '../supplier-incoming/MaterialMasterSelect';
import { incomingUrl } from '../supplier-incoming/incomingRoutes';
import type { DefectRow } from './defect-import';

type Schemas = components['schemas'];
export const paths = { process: '/api/v1/process-quality/defects', incoming: '/api/v1/supplier-incoming/defects' };

export async function previewReferences(rows: DefectRow[], signal: AbortSignal) {
  const materials = new Set<string>();
  const refs = new Map<string,string>();
  const checked = new Map<string,boolean>();
  let types: Schemas['ProcessDefectTypeDto'][] | undefined;
  for (const row of rows) {
    signal.throwIfAborted();
    const { body, supplier, sqe, line } = row;
    const { organizationId } = body;
    const prefix = '第 ' + line + ' 行，';
    const params = new URLSearchParams({ pageSize: '1' });
    let path: string;
    if ('traceCode' in body) {
      if (body.defectTypeCode) {
        types ??= await apiRequest<Schemas['ProcessDefectTypeDto'][]>(incomingUrl('/api/v1/process-quality/defect-types', organizationId), { signal });
        if (!types.some(item => item.active && item.code === body.defectTypeCode)) throw new Error(prefix + '失效类型编码未启用或不存在');
      }
      params.set('projection', 'summary'); params.set('traceCode', body.traceCode);
      path = paths.process;
    } else {
      const code = body.materialCode!;
      if (!materials.has(code)) {
        if (!await findIncomingMaterial(code, organizationId, signal)) throw new Error(prefix + '物料编码无匹配项');
        materials.add(code);
      }
      for (const [kind, value] of [['profiles', supplier], ['sqes', sqe]] as const) {
        if (!value) continue;
        const key = kind + ':' + value;
        let id = refs.get(key);
        if (!id) {
          const query = new URLSearchParams({kind, [kind === 'profiles' ? 'businessCode' : 'search']: value});
          let seen = 0;
          for (let page = 1; !id; page++) {
            query.set('page', String(page));
            const url = incomingUrl('/api/v1/supplier-incoming/reference-options', organizationId, query);
            const result = await apiRequest<Schemas['SupplierReferenceOptionsDto']>(url,{signal});
            if (kind === 'profiles') {
              if (result.total === 1) id = result.items[0]?.id;
              break;
            }
            id = result.items.find(item => item.label.split(' · ').at(-1) === value)?.id;
            seen += result.items.length;
            if (!result.items.length || seen >= result.total) break;
          }
          if (!id) throw new Error(prefix + (kind === 'profiles' ? '供应商编码' : '责任 SQE 用户名') + '无唯一匹配项');
          refs.set(key, id);
        }
        if (kind === 'profiles') body.profileId = id;
        else body.responsibleSqeId = id;
      }
      params.set('materialCode',code);
      for (const field of ['incomingBatch','reelCode','oaNumber'] as const) if (body[field]) params.set(field,body[field]);
      path = paths.incoming;
    }
    const url = incomingUrl(path, organizationId, params);
    if (!checked.has(url)) {
      const records = await apiRequest<Schemas['ProcessDefectSummaryPageDto'] | Schemas['IncomingDefectPageDto']>(url, {signal});
      checked.set(url, records.total > 0);
    }
    row.duplicate ||= checked.get(url) === true;
  }
  return rows;
}
