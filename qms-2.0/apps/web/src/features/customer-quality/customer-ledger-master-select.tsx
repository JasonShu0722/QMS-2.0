import type { components } from '@qms/contracts';
import { Select, Spin } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { ledgerBase, scopedLedger } from './customer-ledger-ui';
import { ledgerDenied } from './customer-ledger-write';

type MasterOption = components['schemas']['CustomerLedgerMasterOptionDto'];
type MasterOptions = components['schemas']['CustomerLedgerMasterOptionsDto'];

export function CustomerLedgerMasterSelect({ kind, label, value, disabled, organizationId, onChange, onDenied }: {
  kind: 'component' | 'project'; label: string; value: string; disabled: boolean; organizationId?: string;
  onChange: (item?: MasterOption, register?: boolean) => void; onDenied: (cause: unknown) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [response, setResponse] = useState<{ search: string; scope?: string; organizationId?: string; options?: MasterOptions }>();
  const scope = useWorkTabsStore(state => state.sessionScope);
  const denied = useRef(onDenied); denied.current = onDenied;
  const term = search.trim();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && useWorkTabsStore.getState().sessionScope === scope;
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ search: term });
      void apiRequest<MasterOptions>(scopedLedger(`${ledgerBase}/${kind}-options?${query}`, organizationId), { signal: controller.signal }).then(options => {
        if (current()) setResponse({ search: term, scope, organizationId, options });
      }).catch(cause => {
        if (!current()) return;
        setResponse({ search: term, scope, organizationId });
        if (ledgerDenied(cause)) denied.current(cause);
      });
    }, term ? 200 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, kind, term, organizationId, scope]);
  const result = response?.search === term && response.scope === scope && response.organizationId === organizationId ? response : undefined;
  const options = result?.options;
  const pending = kind === 'component' && term && options && !options.exactMatch;
  function close(nextOpen: boolean) {
    setOpen(nextOpen);
    if (!nextOpen) { setSearch(''); setResponse(undefined); }
  }
  return <Select aria-label={label} allowClear disabled={disabled} value={value || undefined} placeholder={`搜索${label}`}
    showSearch={{ filterOption: false, searchValue: search, onSearch: text => setSearch(text.slice(0, 100)) }}
    onOpenChange={close} virtual={false}
    notFoundContent={!result ? <Spin size="small" /> : !options ? '读取失败，请重新打开下拉框' : '无匹配记录'}
    options={[
      ...(options?.items ?? []).map(item => ({ value: item.code, label: item.name ? `${item.code} · ${item.name}` : item.code })),
      ...(pending ? [{ value: '\0pending', label: `新建待配置组件「${term}」` }] : []),
    ]}
    onChange={(next?: string) => {
      if (next === '\0pending') onChange({ code: term, name: null, projectCode: null, stage: null }, true);
      else if (!next) onChange();
      else {
        const item = options?.items.find(option => option.code === next);
        if (item) onChange(item);
      }
      close(false);
    }} />;
}
