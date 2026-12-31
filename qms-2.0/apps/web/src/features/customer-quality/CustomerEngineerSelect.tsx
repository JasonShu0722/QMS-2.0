import { useEffect, useRef, useState } from 'react';
import { Button, Pagination, Select, Spin } from 'antd';
import type { components } from '@qms/contracts';
import { apiRequest } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { candidateLabel, LedgerError, ledgerBase, scopedLedger, type LedgerCandidate } from './customer-ledger-ui';
import { ledgerDenied } from './customer-ledger-write';

type Props = {
  label: string; value: string; candidates: LedgerCandidate[]; onChange: (value: string) => void; onOpenChange?: (open: boolean) => void; loading?: boolean; failed?: boolean;
  organizationId?: string; componentCode?: string; stage?: components['schemas']['CustomerLedgerItemDto']['stage']; disabled?: boolean;
  onDenied: (cause: unknown) => void;
};

export function CustomerEngineerSelect(props: Props) {
  const scope = useWorkTabsStore(state => state.sessionScope);
  return <EngineerSelectScope key={JSON.stringify([scope, props.organizationId, props.componentCode, props.stage])} {...props} scope={scope} />;
}

function EngineerSelectScope({ label, value, candidates, onChange, onOpenChange, loading: initialLoading, failed, organizationId, componentCode, stage, disabled, onDenied, scope }: Props & { scope?: string }) {
  const [query, setQuery] = useState<{ search: string; page: number }>();
  const [result, setResult] = useState<components['schemas']['CustomerLedgerCandidatesDto']>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [invalidated, setInvalidated] = useState(false);
  const retired = useRef(false);
  const selected = useRef<LedgerCandidate | undefined>(undefined);
  const denied = useRef(onDenied); denied.current = onDenied;
  useEffect(() => useWorkTabsStore.subscribe(state => {
    if (state.sessionScope === scope) return;
    retired.current = true; selected.current = undefined; setInvalidated(true); setResult(undefined); setLoading(false); setError(undefined);
  }), [scope]);
  useEffect(() => {
    if (!query || invalidated) return;
    const controller = new AbortController();
    const current = () => !retired.current && !controller.signal.aborted && scope === useWorkTabsStore.getState().sessionScope;
    setLoading(true); setResult(undefined); setError(undefined);
    const params = new URLSearchParams({ search: query.search, limit: '20', offset: String((query.page - 1) * 20) });
    if (componentCode) params.set('componentCode', componentCode);
    if (stage) params.set('stage', stage);
    void apiRequest<components['schemas']['CustomerLedgerCandidatesDto']>(scopedLedger(`${ledgerBase}/candidates?${params}`, organizationId), { signal: controller.signal })
      .then(next => { if (current()) setResult(next); })
      .catch(cause => { if (current()) { setError(cause); if (ledgerDenied(cause)) denied.current(cause); } })
      .finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
  }, [query, organizationId, componentCode, stage, scope, revision, invalidated]);
  const items = invalidated ? [] : query ? result?.items ?? [] : candidates.slice(0, 20);
  const matching = invalidated ? undefined : [...items, ...candidates].find(candidate => candidate.userId === value);
  if (matching) selected.current = matching;
  const preserved = selected.current?.userId === value ? selected.current : undefined;
  const total = invalidated ? 0 : query ? result?.total ?? 0 : candidates.length;
  return <div className="customer-ledger-reference">
    <Select aria-label={label} allowClear placeholder="搜索姓名或部门" virtual={false} style={{ width: '100%' }}
      disabled={disabled || invalidated} loading={loading || initialLoading} value={value || undefined}
      onOpenChange={open => { if (!open) setQuery(undefined); onOpenChange?.(open); }}
      showSearch={{ filterOption: false, onSearch: input => setQuery({ search: input.slice(0, 200), page: 1 }) }}
      options={items.map(candidate => ({ value: candidate.userId, label: candidateLabel(candidate) }))}
      labelRender={() => preserved ? candidateLabel(preserved) : '姓名不可用'}
      onChange={next => { selected.current = items.find(item => item.userId === next); onChange(next ?? ''); }}
      notFoundContent={loading || initialLoading ? <Spin size="small" /> : failed ? '读取失败，请重新打开下拉框' : '无匹配工程师'}
      popupRender={menu => <div className="customer-ledger-reference">{menu}
        <div onMouseDown={event => event.preventDefault()}>
          <Pagination hideOnSinglePage size="small" current={query?.page ?? 1} pageSize={20} total={total} showSizeChanger={false}
            disabled={disabled || invalidated || loading || !!error} onChange={page => setQuery({ search: query?.search ?? '', page })} />
        </div>
      </div>} />
    <LedgerError cause={error} />
    {error ? <Button disabled={disabled || loading} onClick={() => setRevision(current => current + 1)}>重试候选人员</Button> : null}
  </div>;
}
