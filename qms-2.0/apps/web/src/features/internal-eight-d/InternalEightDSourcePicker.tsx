import type { InternalEightDSourcePickerProps } from './source-picker';
import type { components } from '@qms/contracts';
import { Alert, Button, Checkbox, Input, Pagination, Radio, Space, Spin } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { eightDDomain } from './domain';
import styles from '../process-eight-d/eight-d.module.css';
import { useEightDStatus } from './eight-d-status';

type Source = components['schemas']['CustomerEightDSourcePreviewInputDto']['sources'][number] & { description: string };
type Preview = components['schemas']['CustomerEightDSourcePreviewDto'];
type Confirmation = NonNullable<components['schemas']['CustomerEightDSourcesDto']['sourceConfirmations']>[number];
const readable = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const sourceDescription = (value: unknown) => readable(value) || '来源描述未记录';

export function InternalEightDSourcePicker({ domain, report, read, disabled, onChange }: InternalEightDSourcePickerProps) {
  const statusOf = useEightDStatus();
  const [keyword, setKeyword] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const projects = new Map<string, string>();
  for (const { snapshot } of report.sources) {
    const id = readable(snapshot.projectId);
    if (id && !projects.get(id)) projects.set(id, readable(snapshot.projectCode) || readable(snapshot.projectName));
  }
  const [projectId, setProjectId] = useState(projects.keys().next().value ?? '');
  const [available, setAvailable] = useState<Source[]>();
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<Source[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const originalPrimary = report.sources.find(source => source.primary)?.sourceId ?? '';
  const [primary, setPrimary] = useState(originalPrimary);
  const [preview, setPreview] = useState<Preview[]>();
  const [confirmations, setConfirmations] = useState<Record<string, Confirmation>>({});
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [searchError, setSearchError] = useState(false);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const closed = !!report.closedRevisionId;
  const remaining = report.sources.filter(source => !removed.includes(source.sourceId));
  function invalidate() { generation.current++; setPreview(undefined); setConfirmations({}); onChange(undefined); }
  function submitSearch() {
    const term = keyword.trim();
    if (!term || disabled || checking) return;
    setSearch(term);
    setPage(1);
    setRevision(value => value + 1);
  }
  useEffect(() => {
    if (!search) return;
    let active = true; setAvailable(undefined); setSearchError(false);
    const query = new URLSearchParams({ organizationId: report.organizationId, page: String(page), pageSize: '20', search });
    void (async () => {
      if (domain === 'customer') {
        const result = await read<components['schemas']['CustomerLedgerPageDto']>(`/api/v1/customer-quality/ledger?${query}`);
        if (active) { setAvailable(result.items.map(row => ({ sourceId: row.id, expectedVersion: row.version, description: `${row.complaintNumber} · ${row.normalized.defectDescription ?? '待补正'}` }))); setTotal(result.total); }
      } else if (projectId) {
        const rows = await read<components['schemas']['NewProductDefectSelectionDto'][]>(`/api/v1/new-product-quality/projects/${encodeURIComponent(projectId)}/defect-selections?organizationId=${encodeURIComponent(report.organizationId)}`);
        const matches = rows.map(row => ({ sourceId: row.id, expectedVersion: row.source_version, description: sourceDescription(row.source_snapshot.description) })).filter(row => row.description.includes(search));
        if (active) { setAvailable(matches.slice((page - 1) * 20, page * 20)); setTotal(matches.length); }
      } else if (active) { setAvailable([]); setTotal(0); }
    })().catch(() => { if (active) setSearchError(true); });
    return () => { active = false; };
  }, [domain, read, report.organizationId, report.version, projectId, search, page, revision]);
  useEffect(() => {
    generation.current++; setSelected([]); setRemoved([]); setPrimary(originalPrimary); setPreview(undefined); setConfirmations({}); setChecking(false); onChange(undefined);
    return () => { generation.current++; };
  }, [domain, report.version, originalPrimary, onChange]);
  useEffect(() => {
    if (!preview) { onChange(undefined); return; }
    const required = preview.filter(row => row.relatedProblems.length || row.hasHiddenRelations);
    if (required.some(row => !confirmations[row.sourceId] || confirmations[row.sourceId].recurrence === 'NOT_RECURRENCE' && !confirmations[row.sourceId].reason?.trim()) || !remaining.length && !selected.length || remaining.length + selected.length > 100 || (!closed && ![...remaining.map(row => row.sourceId), ...selected.map(row => row.sourceId)].includes(primary)) || closed && !selected.length) { onChange(undefined); return; }
    onChange({ add: selected.map(({ sourceId, expectedVersion }) => ({ sourceId, expectedVersion })), removeSourceIds: removed, ...(!closed ? { primarySourceId: primary } : {}), sourceConfirmations: required.map(row => confirmations[row.sourceId]) });
  }, [preview, confirmations, selected, removed, primary, report.sources, closed, onChange]);
  async function check() {
    const version = ++generation.current; setChecking(true); setError(''); onChange(undefined);
    try {
      const body: components['schemas']['CustomerEightDSourcePreviewInputDto'] = { organizationId: report.organizationId, problemId: report.problemId, sources: selected.map(({ sourceId, expectedVersion }) => ({ sourceId, expectedVersion })) };
      const rows = selected.length ? await read<Preview[]>(`${eightDDomain(domain).basePath}/sources/preview`, { method: 'POST', body: JSON.stringify(body) }) : [];
      if (version !== generation.current) return;
      if (rows.length !== selected.length || selected.some(row => !rows.some(item => item.sourceId === row.sourceId))) throw new Error('Invalid preview');
      setPreview(rows); setConfirmations({});
    } catch { if (version === generation.current) { setPreview(undefined); setError('来源预览失败，请重新核对。'); } }
    finally { if (version === generation.current) setChecking(false); }
  }
  const locked = disabled || checking;
  const candidates = available?.filter(row => !report.sources.some(source => source.sourceId === row.sourceId));
  return <section className={styles.modal} aria-label="调整内部8D来源">

    {closed && <Alert type="info" title="关闭后仅补充来源，批准版和原主来源保持不变。" />}
    {domain === 'new-product' && <><label>新品来源项目<select aria-label="新品来源项目" disabled={locked} value={projectId} onChange={event => { setProjectId(event.target.value); setPage(1); }}>{Array.from(projects, ([id, name], index) => <option key={id} value={id}>{name || '项目名称未记录 ' + (index + 1)}</option>)}</select></label></>}
    <Space.Compact>
      <Input aria-label="搜索来源台账" placeholder="输入来源关键词" value={keyword} disabled={locked} maxLength={100} onChange={event => setKeyword(event.target.value)} onPressEnter={event => { event.preventDefault(); submitSearch(); }} />
      <Button aria-label="搜索" disabled={locked || !keyword.trim()} onClick={submitSearch}>搜索</Button>
    </Space.Compact>
    {search && (searchError ? <Alert type="error" title="来源台账加载失败，请重试。" action={<Button disabled={locked} onClick={() => setRevision(value => value + 1)}>重试来源读取</Button>} /> : !candidates ? <Spin aria-label="搜索来源中" /> : <>
      {candidates.length ? candidates.map(row => <div key={row.sourceId}><Checkbox disabled={locked || remaining.length + selected.length >= 100 && !selected.some(item => item.sourceId === row.sourceId)} checked={selected.some(item => item.sourceId === row.sourceId)} onChange={event => { invalidate(); setSelected(previous => event.target.checked ? [...previous, row] : previous.filter(item => item.sourceId !== row.sourceId)); }}>{row.description}</Checkbox></div>) : <p>无匹配来源</p>}
      <Pagination current={page} pageSize={20} total={total} showSizeChanger={false} hideOnSinglePage disabled={locked} onChange={setPage} />
    </>)}
    <h4>当前来源 / 主来源</h4>
    {report.sources.map(row => <Space wrap key={row.sourceId}><Checkbox disabled={locked || closed} checked={!removed.includes(row.sourceId)} onChange={event => { invalidate(); setRemoved(previous => event.target.checked ? previous.filter(id => id !== row.sourceId) : [...previous, row.sourceId]); }}>{sourceDescription(row.snapshot.description)}</Checkbox><Radio aria-label={'主来源 ' + sourceDescription(row.snapshot.description)} disabled={locked || closed || removed.includes(row.sourceId)} checked={primary === row.sourceId} onChange={() => { invalidate(); setPrimary(row.sourceId); }}>主来源</Radio></Space>)}
    {selected.map(row => <Space wrap key={row.sourceId}><span>{row.description}</span><Button disabled={locked} onClick={() => { invalidate(); setSelected(previous => previous.filter(item => item.sourceId !== row.sourceId)); }}>移除待补来源</Button><Radio aria-label={'主来源 ' + row.description} disabled={locked || closed} checked={primary === row.sourceId} onChange={() => { invalidate(); setPrimary(row.sourceId); }}>主来源</Radio></Space>)}
    <div><Button disabled={locked || !remaining.length && !selected.length} loading={checking} onClick={() => void check()}>预览并核对来源关联</Button></div>
    {error && <Alert type="error" title={error} />}
    {preview?.map(row => <section className={styles.modal} key={row.sourceId}><h4>{selected.find(item => item.sourceId === row.sourceId)?.description}</h4>{row.relatedProblems.map(problem => <p key={problem.problemId}>{problem.reportNumber} · {problem.title} · {statusOf(problem.status).label}</p>)}
      {row.hasHiddenRelations && <Alert type="warning" title="另有不可见关联，请核对复发结论。" />}
      {row.relatedProblems.length || row.hasHiddenRelations ? <><label>复发关联结论<select aria-label={'复发关联结论 ' + selected.find(item => item.sourceId === row.sourceId)?.description} disabled={locked} value={confirmations[row.sourceId]?.recurrence ?? ''} onChange={event => { const recurrence = event.target.value as Confirmation['recurrence']; setConfirmations(previous => { const next = { ...previous }; if (!recurrence) delete next[row.sourceId]; else next[row.sourceId] = { sourceId: row.sourceId, recurrence, relatedSetToken: row.relatedSetToken, relatedProblemIds: row.relatedProblems.map(problem => problem.problemId), ...(previous[row.sourceId]?.reason ? { reason: previous[row.sourceId].reason } : {}) }; return next; }); }}><option value="">请明确选择</option><option value="RECURRENCE">复发</option><option value="NOT_RECURRENCE">非复发继续关联</option></select></label>
        {confirmations[row.sourceId] && <label>关联说明（非复发必填）<Input.TextArea aria-label={'关联说明 ' + selected.find(item => item.sourceId === row.sourceId)?.description} disabled={locked} maxLength={2000} value={confirmations[row.sourceId].reason ?? ''} onChange={event => setConfirmations(previous => ({ ...previous, [row.sourceId]: { ...previous[row.sourceId], reason: event.target.value } }))} /></label>}</> : <p>未发现其他关联</p>}
    </section>)}
  </section>;
}
