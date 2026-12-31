import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Pagination, Radio, Space, Spin } from 'antd';
import type { components } from '@qms/contracts';
import { EightDField } from './EightDDocumentEditor';
import { aborted, useEightDText, type EightDRead } from './eight-d';
import { useEightDStatus } from '../internal-eight-d/eight-d-status';
import styles from './eight-d.module.css';

type Defect = components['schemas']['ProcessDefectDto'];
type Defects = components['schemas']['ProcessDefectPageDto'];
type SourceChange = Pick<components['schemas']['ProcessEightDSourcesDto'], 'add' | 'removeDefectIds' | 'primaryDefectId' | 'sourceConfirmations'>;
type Preview = components['schemas']['ProcessEightDSourcePreviewDto'];
type Confirmation = components['schemas']['ProcessEightDSourceConfirmationDto'];
export function EightDSourcePicker({ report, read, disabled, onChange }: { report: components['schemas']['ProcessEightDReportDto']; read: EightDRead; disabled: boolean; onChange: (value?: SourceChange) => void }) {
  const text = useEightDText();
  const statusOf = useEightDStatus();
  const [keyword, setKeyword] = useState('');
  const [search, setSearch] = useState('');
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ query: string; result: Defects }>();
  const [selected, setSelected] = useState<Defect[]>([]);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [removed, setRemoved] = useState<string[]>([]);
  const [primary, setPrimary] = useState(report.sources.find(source => source.primary)?.defectId ?? '');
  const [preview, setPreview] = useState<Preview[]>();
  const [confirmations, setConfirmations] = useState<Record<string, Confirmation>>({});
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [searchError, setSearchError] = useState(false);
  const currentSourcesLabel = useId();
  const generation = useRef(0);
  const query = new URLSearchParams({ organizationId: report.organizationId, page: String(page), pageSize: '20', search }).toString();
  const defects = data?.query === query ? data.result : undefined;
  const closed = !!report.closedRevisionId;
  const remaining = report.sources.filter(source => !removed.includes(source.defectId));
  const candidates = defects?.items.filter(item => !report.sources.some(source => source.defectId === item.id));
  const sourcesWithRelations = preview?.filter(item => item.relatedProblems.length || item.hasHiddenRelations).length ?? 0;
  const locked = disabled || checking;
  const invalidated = () => { generation.current++; setError(''); setPreview(undefined); setConfirmations({}); onChange(undefined); };
  function submitSearch() {
    const term = keyword.trim();
    if (locked || !term) return;
    setData(undefined);
    setSelectedOnly(false);
    setSearch(term);
    setPage(1);
    setSearchAttempt(attempt => attempt + 1);
  }
  useEffect(() => {
    if (!search) return;
    let active = true;
    setSearchError(false);
    read<Defects>(`/api/v1/process-quality/defects?${query}`).then(result => { if (active) setData({ query, result }); })
      .catch(cause => { if (active && !aborted(cause)) setSearchError(true); });
    return () => { active = false; };
  }, [query, read, report.version, search, searchAttempt]);
  useEffect(() => {
    generation.current++; setPreview(undefined); setConfirmations({}); setChecking(false); onChange(undefined);
  }, [report.version, onChange]);
  useEffect(() => () => { generation.current++; }, []);
  useEffect(() => {
    const required = preview?.filter(item => item.relatedProblems.length || item.hasHiddenRelations) ?? [];
    const complete = preview && required.every(item => !!confirmations[item.defectId] && (confirmations[item.defectId].recurrence !== 'NOT_RECURRENCE' || !!confirmations[item.defectId].reason?.trim()));
    const ids = [...remaining.map(item => item.defectId), ...selected.map(item => item.id)];
    if (!complete || !ids.length || !primary || !ids.includes(primary)) { onChange(undefined); return; }
    if (closed && !selected.length) { onChange(undefined); return; }
    onChange({ add: selected.map(item => ({ defectId: item.id, expectedVersion: item.version })), removeDefectIds: removed, ...(!closed ? { primaryDefectId: primary } : {}), sourceConfirmations: required.map(item => confirmations[item.defectId]) });
  }, [preview, confirmations, selected, removed, primary, onChange]);
  async function check() {
    invalidated();
    const version = generation.current;
    setChecking(true);
    try {
      const input: components['schemas']['ProcessEightDSourcePreviewInputDto'] = { organizationId: report.organizationId, problemId: report.problemId, sources: selected.map(item => ({ defectId: item.id, expectedVersion: item.version })) };
      const result = selected.length ? await read<Preview[]>('/api/v1/process-quality/eight-d/sources/preview', { method: 'POST', body: JSON.stringify(input) }) : [];
      if (version !== generation.current) return;
      if (result.length !== selected.length || selected.some(item => !result.some(entry => entry.defectId === item.id))) throw new Error('Invalid source preview');
      setPreview(result); setConfirmations({});
    } catch (cause) { if (version === generation.current && !aborted(cause)) setError(text('来源预览失败，请重新核对', 'Source preview failed. Check again.')); }
    finally { if (version === generation.current) setChecking(false); }
  }
  function candidateRow(item: Defect) {
    const selectedItem = selected.some(source => source.id === item.id);
    const label = `${item.description} · ${item.traceCode ?? '—'}`;
    return <Space wrap key={item.id}>
      <Checkbox disabled={locked || !selectedItem && remaining.length + selected.length >= 100} checked={selectedItem} onChange={event => {
        invalidated();
        if (event.target.checked) setSelected(previous => [...previous, item]);
        else {
          setSelected(previous => previous.filter(source => source.id !== item.id));
          if (selected.length === 1) setSelectedOnly(false);
          if (primary === item.id) setPrimary(remaining.find(source => source.primary)?.defectId ?? '');
        }
      }}>{label}</Checkbox>
      {selectedItem && !closed && <Radio aria-label={`${text('主来源', 'Primary source')} ${label}`} disabled={locked} checked={primary === item.id} onChange={() => { invalidated(); setPrimary(item.id); }}>{text('主来源', 'Primary source')}</Radio>}
    </Space>;
  }
  const previewSummary = preview?.length
    ? sourcesWithRelations
      ? text(`已核对 ${preview.length} 条，${sourcesWithRelations} 条存在其他关联，请确认`, `Checked ${preview.length}; confirm ${sourcesWithRelations} with other relationships`)
      : text(`已核对 ${preview.length} 条，未发现其他关联`, `Checked ${preview.length}; no other relationships found`)
    : text('核对完成，无待添加来源', 'Check complete; no sources to add');
  return <div className={styles.modal}>

    {closed ? <Alert type="info" title={text('关闭后仅补充来源，批准版不随关闭后来源补充改变。', 'Only sources may be supplemented after closure. The approved report stays unchanged.')} /> : null}
    <Space align="end" wrap>
      <EightDField label={text('搜索来源台账', 'Search source ledger')}><input disabled={locked} value={keyword} maxLength={100} onChange={event => setKeyword(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submitSearch(); } }} /></EightDField>
      <Button aria-label={text('搜索', 'Search')} disabled={locked || !keyword.trim()} onClick={submitSearch}>{text('搜索', 'Search')}</Button>
      {selected.length > 0 && <Checkbox disabled={locked} checked={selectedOnly} onChange={event => setSelectedOnly(event.target.checked)}>{text(`仅看已选（${selected.length}）`, `Selected only (${selected.length})`)}</Checkbox>}
    </Space>
    {selectedOnly ? selected.map(candidateRow) : search && (searchError ? <Alert type="error" title={text('台账加载失败，请重新搜索', 'Ledger could not be loaded. Search again.')} /> : !defects || !candidates ? <Spin aria-label={text('搜索来源中', 'Searching sources')} /> : <>
      {candidates.length ? candidates.map(candidateRow) : <p>{text('无匹配台账', 'No matching ledger records')}</p>}
      <Pagination size="small" current={page} pageSize={20} showSizeChanger={false} hideOnSinglePage total={defects.total} disabled={locked} onChange={setPage} />
    </>)}
    <div role="group" aria-labelledby={currentSourcesLabel} className={styles.modal}>
      <h4 id={currentSourcesLabel}>{text('当前来源 / 主来源', 'Current / primary sources')}</h4>
      {report.sources.map(source => {
        const label = [String(source.snapshot.description ?? '').trim() || text('来源描述未记录', 'Source description unavailable'), source.snapshot.traceCode].filter(Boolean).join(' · ');
        return <Space wrap key={source.defectId}><Checkbox disabled={locked || closed} checked={!removed.includes(source.defectId)} onChange={event => { invalidated(); setRemoved(previous => event.target.checked ? previous.filter(id => id !== source.defectId) : [...previous, source.defectId]); }}>{label}</Checkbox><Radio aria-label={`${text('主来源', 'Primary source')} ${label}`} disabled={locked || closed || removed.includes(source.defectId)} checked={primary === source.defectId} onChange={() => { invalidated(); setPrimary(source.defectId); }}>{text('主来源', 'Primary source')}</Radio></Space>;
      })}
    </div>
    {!remaining.length && !selected.length ? <Alert type="warning" title={text('至少保留一条来源', 'At least one source is required')} /> : null}
    <Button disabled={disabled || checking || !remaining.length && !selected.length} loading={checking} onClick={() => void check()}>{text('预览并核对来源关联', 'Preview source relationships')}</Button>
    {error && <Alert type="error" title={error} />}
    {preview && <details><summary>{previewSummary}</summary>{preview.map(item => <div key={item.defectId} className={styles.row}><p>{text('来源关联核对', 'Source relationship check')} · {selected.find(source => source.id === item.defectId)?.description}</p>
      {item.relatedProblems.map(related => <p key={related.problemId}>{related.reportNumber} · {related.title} · {statusOf(related.status).label}</p>)}
      {item.hasHiddenRelations && <Alert type="warning" title={text('另有不可见关联，请核对复发结论。', 'Additional restricted relationships exist. Review the recurrence decision.')} />}
      {(item.relatedProblems.length > 0 || item.hasHiddenRelations) ? <><EightDField label={text('复发关联结论', 'Recurrence conclusion')}><select disabled={disabled} value={confirmations[item.defectId]?.recurrence ?? ''} onChange={event => {
        const recurrence = event.target.value as Confirmation['recurrence'];
        setConfirmations(previous => { const next = { ...previous }; if (!recurrence) delete next[item.defectId]; else next[item.defectId] = { defectId: item.defectId, relatedProblemIds: item.relatedProblems.map(related => related.problemId), relatedSetToken: item.relatedSetToken, recurrence, reason: previous[item.defectId]?.reason ?? '' }; return next; });
      }}><option value="">{text('请明确选择', 'Choose explicitly')}</option><option value="RECURRENCE">{text('复发', 'Recurrence')}</option><option value="NOT_RECURRENCE">{text('非复发继续关联', 'Link without recurrence')}</option></select></EightDField>
        {confirmations[item.defectId] && <EightDField label={text('关联说明（非复发必填）', 'Relationship reason (required if not recurring)')}><textarea disabled={disabled} value={confirmations[item.defectId].reason ?? ''} onChange={event => setConfirmations(previous => ({ ...previous, [item.defectId]: { ...previous[item.defectId], reason: event.target.value } }))} /></EightDField>}</> : <p>{text('未发现其他关联', 'No other relationships found')}</p>}
    </div>)}</details>}
  </div>;
}
