import type { components } from '@qms/contracts';
import { Button, Form, Input, Select, Spin } from 'antd';
import { useEffect, useId, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { incomingApi, incomingUrl } from './incomingRoutes';

type Material = components['schemas']['MaterialMasterDto'];
type Page = components['schemas']['MaterialMasterPageDto'];

function materialPage(search: string, page: number, organizationId: string | undefined, signal: AbortSignal) {
  const params = new URLSearchParams({ search, page: String(page), pageSize: '20' });
  return apiRequest<Page>(incomingUrl(`${incomingApi}/material-options`, organizationId, params), { signal });
}

export async function findIncomingMaterial(code: string, organizationId: string | undefined, signal: AbortSignal) {
  let seen = 0;
  for (let page = 1; !signal.aborted; page += 1) {
    const result = await materialPage(code, page, organizationId, signal);
    const match = result.items.find(item => item.materialCode === code);
    if (match) return match;
    seen += result.items.length;
    if (!result.items.length || seen >= result.total) return;
  }
}

export function MaterialMasterSelect({ id, value, organizationId, disabled, originalCode, originalName, onChange }: {
  id?: string; value?: string | null; organizationId?: string; disabled?: boolean; originalCode?: string | null; originalName?: string | null;
  onChange?: (value?: string) => void;
}) {
  const nameId = useId();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const [items, setItems] = useState<Material[]>([]);
  const [selected, setSelected] = useState<Material>();
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [lookup, setLookup] = useState<{ code: string; unavailable: boolean }>();
  const [error, setError] = useState<unknown>();
  const resolved = selected?.materialCode === value ? selected : undefined;
  const savedName = value === originalCode ? originalName : undefined;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    const timer = window.setTimeout(() => {
      void materialPage(search.trim(), page, organizationId, controller.signal).then(result => {
        if (controller.signal.aborted) return;
        setItems(current => page === 1 ? result.items : [...new Map([...current, ...result.items].map(item => [item.materialCode, item])).values()]);
        setTotal(result.total);
      }).catch(cause => { if (!controller.signal.aborted) setError(cause); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [open, organizationId, page, search, retry]);

  useEffect(() => {
    if (!value || resolved || savedName) return;
    const controller = new AbortController();
    async function resolve(code: string) {
      try {
        const match = await findIncomingMaterial(code, organizationId, controller.signal);
        if (controller.signal.aborted) return;
        if (match) setSelected(match);
        else setLookup({ code, unavailable: true });
      } catch {
        if (!controller.signal.aborted) setLookup({ code, unavailable: false });
      }
    }
    void resolve(value);
    return () => controller.abort();
  }, [value, organizationId, resolved, savedName, retry]);

  const options = items.map(item => ({ value: item.materialCode, label: `${item.materialCode} · ${item.materialName}` }));
  const lookupStatus = value && !resolved && !savedName && value === lookup?.code ? lookup : undefined;
  return <div className="supplier-incoming-material-select">
    <Select id={id} aria-label="物料编码" showSearch filterOption={false} disabled={disabled} loading={open && loading} value={value ?? undefined} placeholder="搜索物料编码或名称"
      onOpenChange={setOpen} searchValue={search} onSearch={text => { setSearch(text.slice(0, 100)); setPage(1); setItems([]); setTotal(0); }}
      onChange={next => { setSelected(items.find(option => option.materialCode === next)); onChange?.(next); setSearch(''); setPage(1); }} options={options}
      labelRender={() => value} notFoundContent={loading ? <Spin size="small" /> : error instanceof ApiError && error.status === 403 ? '当前账号无物料主数据读取权限' : error ? '物料主数据加载失败' : '没有匹配的物料'}
      popupRender={menu => <>{menu}{error ? <Button block type="text" onClick={() => setRetry(current => current + 1)}>重试查询</Button> : items.length < total ? <Button block type="text" loading={loading} onMouseDown={event => event.preventDefault()} onClick={() => setPage(current => current + 1)}>加载更多</Button> : null}</>} />
    <Form.Item label="物料名称" htmlFor={nameId} help={lookupStatus?.unavailable ? '未匹配主数据，保留原物料编码' : lookupStatus ? <Button size="small" type="link" onClick={() => setRetry(current => current + 1)}>重试查询物料名称</Button> : undefined}>
      <Input id={nameId} value={savedName ?? resolved?.materialName ?? ''} readOnly />
    </Form.Item>
  </div>;
}
