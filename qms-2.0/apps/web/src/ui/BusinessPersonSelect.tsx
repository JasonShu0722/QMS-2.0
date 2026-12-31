import { useEffect, useState } from 'react';
import { Button, Pagination, Select, Spin } from 'antd';
import type { components, operations } from '@qms/contracts';
import { apiRequest } from '../api/client';
import { useWorkTabsStore } from '../work-tabs/workTabsStore';

type Person = components['schemas']['BusinessPersonDto'];
type Page = components['schemas']['BusinessPersonPageDto'];
type Props = { id?: string; label?: string; role: operations['ProblemWorkflowConfigurationController_candidates']['parameters']['query']['role'];
  organizationId?: string; value?: string | null; displayName?: string | null; disabled?: boolean;
  onChange: (userId: string | null, person?: Person) => void };
export function BusinessPersonSelect(props: Props) {
  const scope = useWorkTabsStore(s => s.sessionScope);
  return <PersonSelect key={JSON.stringify([scope, props.organizationId, props.role])} {...props} />;
}
function PersonSelect({ id, label, role, organizationId, value, displayName, disabled, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page>();
  const [selected, setSelected] = useState<Person>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const selectedId = value && selected?.userId !== value && !displayName ? value : '';
  useEffect(() => {
    if (disabled && !selectedId || !open && !selectedId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({role, limit: '20', offset: String((page - 1) * 20)});
    if (organizationId) params.set('organizationId', organizationId);
    if (search.trim()) params.set('search', search.trim());
    if (selectedId && !open) params.set('userId', selectedId);
    const timer = setTimeout(() => {
      void apiRequest<Page>('/api/v1/problem-workflow-configurations/business-people/candidates?' + params, { signal: controller.signal })
        .then(result => {
          if (controller.signal.aborted) return;
          if (open) setData(result);
          const match = result.items.find(person => person.userId === selectedId);
          if (match) setSelected(match);
        }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, page, selectedId, organizationId, role, open, disabled, revision]);
  const clear = () => { setData(undefined); setFailed(false); };
  const name = (p: Person) => [p.name, ...p.departments].join(' / ');
  const current = selected?.userId === value && selected ? name(selected) : displayName || '姓名不可用';
  return <Select id={id} aria-label={label ?? '责任 SQE'} disabled={disabled} allowClear style={{ width: '100%' }}
    placeholder="搜索姓名或部门" open={open && !disabled} onOpenChange={next => { clear(); setOpen(next); setSearch(''); setPage(1); }}
    showSearch={{ filterOption: false, searchValue: search, onSearch: input => { clear(); setPage(1); setSearch(input.slice(0, 100)); } }}
    value={value || undefined} labelRender={() => current} options={data?.items.map(p => ({ value: p.userId, label: name(p) })) ?? []}
    onChange={next => { const p = data?.items.find(item => item.userId === next); setSelected(p); onChange(next || null, p); }}
    notFoundContent={failed ? <Button size="small" onMouseDown={e => e.preventDefault()} onClick={() => { clear(); setRevision(n => n + 1); }}>加载失败，重试</Button> : data ? '暂无匹配人员' : <Spin size="small" />}
    popupRender={menu => <div style={{ display: 'grid', gap: 'var(--qms-section-gap, 6px)' }}>{menu}
      {data && data.total > 20 && <div onMouseDown={e => e.preventDefault()}><Pagination simple size="small" pageSize={20} current={page}
        total={data.total} onChange={next => { clear(); setPage(next); }} showSizeChanger={false} /></div>}
    </div>} />;
}
