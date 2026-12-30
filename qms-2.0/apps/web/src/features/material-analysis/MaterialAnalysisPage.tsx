import { PcbaCheck } from '../process-quality/ProcessPcba';
import type { components } from '@qms/contracts';
import { Alert, Button, ConfigProvider, Drawer, Form, Input, InputNumber, Modal, Popover, Select, Space, Spin, Tag, Typography } from 'antd';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ApiError, apiRequest, csrfToken } from '../../api/client';
import { Link } from 'react-router-dom';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { LedgerRefreshAction } from '../../ui/ledger';
import { DetailUpdateHistory } from '../../ui/DetailUpdateHistory';
import { ledgerSelectionColumn } from '../../ui/ledger/SelectionColumn';
import { LedgerFilterCondition, LedgerFilterHeader, LedgerFilterPanel, LedgerFilterPopover } from '../../ui/ledger/FilterPopover';
import { BusinessPersonSelect } from '../../ui/BusinessPersonSelect';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { sessionSignalVersion, subscribeSessionSignals } from '../auth/session-invalidation';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { incomingUrl } from '../supplier-incoming/incomingRoutes';
import { IncomingError, IncomingTable, incomingCalendarLabel, useIncomingGrants, useIncomingLedger, useIncomingMutation, useIncomingRead, useIncomingScope, uuid } from '../supplier-incoming/incomingUi';
import { materialAnalysisEventLabel, materialAnalysisStatusLabel, materialAnalysisStatuses as statuses } from './material-analysis-labels';
import '../process-quality/process-quality.css';
import './material-analysis.css';

type Schemas = components['schemas'];
type Row = Schemas['MaterialAnalysisItemDto'];
type Detail = Schemas['MaterialAnalysisDetailDto'];
type Command = Schemas['MaterialAnalysisMutationDto'];

export const materialAnalysisApi = '/api/v1/material-analysis';
export const materialAnalysisPath = '/app/material-analysis';

const sourceNames = { PROCESS: '制程', CUSTOMER: '客诉', INCOMING: '来料' } satisfies Record<Row['sourceDomain'], string>;
const sourceTypes = { PROCESS: '制程不良', CUSTOMER: '客诉不良', INCOMING: '来料不良' } satisfies Record<Row['sourceDomain'], string>;
const sourceLocations = {
  PROCESS: ['/app/process-quality', 'defectId'],
  CUSTOMER: ['/app/customer-quality/analyses', 'complaintId'],
  INCOMING: ['/app/supplier-incoming/defects', 'defectId'],
} as const;
const recordActions = { REJECT: '拒绝', WITHDRAW: '撤回', TERMINATE: '终止', REOPEN: '重新打开', DELETE: '删除' } as const;
const batchActionLabels = { REJECT: '批量拒绝', TERMINATE: '批量终止', REOPEN: '批量重新打开', DELETE: '删除所选' } as const;
type RecordAction = keyof typeof recordActions;
type BatchAction = keyof typeof batchActionLabels;
const batchActionNames = Object.keys(batchActionLabels) as BatchAction[];
const requiresReason = (action: RecordAction) => action === 'REJECT' || action === 'WITHDRAW' || action === 'TERMINATE';
const conclusions = { CONFIRMED_DEFECT: '物料失效属实', NOT_REPRODUCED: '未复现', NOT_MATERIAL: '非物料原因', INSUFFICIENT_EVIDENCE: '证据不足' } satisfies Record<NonNullable<Detail['conclusion']>, string>;
const views = [{ value: '', label: '全部' }, { value: 'MINE', label: '我的在办' }, { value: 'OVERDUE', label: '已逾期' }, { value: 'ENDED', label: '已结束' }];
const logistics = [{ value: 'NOT_SHIPPED', label: '未寄出' }, { value: 'SHIPPED', label: '已寄出' }, { value: 'RECEIVED', label: '已收件' }];
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
const filterFields = [
  ['number', '解析编号', '包含'], ['sourceLabel', '来源编号', '包含'], ['materialCode', '物料编码', '包含'],
  ['materialName', '物料名称', '包含'], ['materialBatch', '物料批次', '包含'],
  ['sourceDomain', '类型', '等于'], ['supplierName', '供应商', '包含'], ['supplierId', '供应商档案', '等于'],
  ['manufacturer', '原厂', '包含'], ['manufacturerPresence', '原厂填写状态', '等于'], ['assigneeName', '责任 SQE', '包含'], ['status', '进度', '等于'],
  ['logistics', '样品', '等于'], ['dueFrom', '计划完成起始日', '不早于'], ['dueTo', '计划完成结束日', '不晚于'],
  ['completedFrom', '实际完成起始日', '不早于'], ['completedTo', '实际完成结束日', '不晚于'],
  ['updatedFrom', '最近更新起始日', '不早于'], ['updatedTo', '最近更新结束日', '不晚于'],
] as const;
type FilterKey = typeof filterFields[number][0];
type Filters = Partial<Record<FilterKey, string>>;
const dateFilters = [['dueFrom', 'dueTo'], ['completedFrom', 'completedTo'], ['updatedFrom', 'updatedTo']] as const;
const columnFilters = {
  number: ['number'], sourceDomain: ['sourceDomain'], materialCode: ['materialCode'], materialName: ['materialName'], materialBatch: ['materialBatch'],
  supplierName: ['supplierName', 'supplierId'], manufacturer: ['manufacturer', 'manufacturerPresence'], assigneeName: ['assigneeName'], status: ['status'],
  dueOn: ['dueFrom', 'dueTo'], completedAt: ['completedFrom', 'completedTo'], updatedAt: ['updatedFrom', 'updatedTo'],
} as const satisfies Record<string, readonly FilterKey[]>;
type ColumnFilter = keyof typeof columnFilters;
type FilterOwner = 'toolbar' | ColumnFilter;

function analysisActionError(cause: unknown) {
  if (!(cause instanceof ApiError)) return '操作失败，请重试';
  if (cause.status === 403 || cause.status === 401) return '当前账号无权执行该操作';
  if (cause.status === 404) return '解析单已不可用';
  if (cause.code === 'MATERIAL_ANALYSIS_ALREADY_ACTIVE') return cause.message.startsWith('该失效物料已有在办解析单') ? cause.message : '该失效物料已有在办解析单';
  if (cause.status === 409) return '解析单已变更，请刷新后重试';
  return '操作失败，请重试';
}
const evidenceFields = [
  ['photoFileIds', 'material-analysis-photo', '失效照片'],
  ['recordFileIds', 'material-analysis-record', '解析记录'],
  ['reportFileIds', 'material-analysis-report', '供应商 / 原厂报告'],
] as const;
type EvidenceKey = typeof evidenceFields[number][0];

export function MaterialAnalysisPage() {
  const scope = useIncomingScope();
  if (scope.invalid) return <Alert type="warning" title="组织参数无效" showIcon />;
  return <MaterialAnalysisLedger key={scope.key} scope={scope} />;
}

function MaterialAnalysisLedger({ scope }: { scope: ReturnType<typeof useIncomingScope> }) {
  const { query, setQuery, organizationId, organization } = scope;
  const requestLeave = useNavigationGuard();
  const [view, setView] = useState('');
  const [search, setSearch] = useState('');
  const [filterOwner, setFilterOwner] = useState<FilterOwner>();
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const filterAnchor = useRef<HTMLElement | undefined>(undefined);
  const filterPanel = useRef<HTMLFormElement>(null);
  const activeFilterOwner = useRef<FilterOwner>(undefined);
  const ledgerRegion = useRef<HTMLDivElement>(null);
  const restoreHeaderFocus = useRef<ColumnFilter>(undefined);
  const [filters, setFilters] = useState<Filters>({});
  const [draft, setDraft] = useState<Filters>({});
  const [draftFields, setDraftFields] = useState<FilterKey[]>([]);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [batchTarget, setBatchTarget] = useState<{ action: BatchAction; rows: Row[]; total: number }>();
  const [batchReason, setBatchReason] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const batchLock = useRef(false);
  const batchController = useRef<AbortController | null>(null);
  const batchAttempts = useRef(new Map<string, string>());
  const [batchFeedback, setBatchFeedback] = useState<{ success: number; failed: string[]; error?: string; skipped?: number }>();
  const grants = useIncomingGrants(organizationId, true, true);
  const canReadSupplier = grants.has('supplier-quality:profiles:read');
  const canPickSupplier = canReadSupplier && ['supplier-incoming:defects:read', 'supplier-incoming:key-materials:read', 'supplier-incoming:inspections:read'].some(grants.has);
  const canFilter = (key: string) => key === 'supplierId' ? canPickSupplier : key !== 'supplierName' || canReadSupplier;
  const applied = new URLSearchParams(Object.entries({ ...filters, view, search }).filter(([key, value]) => value && canFilter(key)));
  const ledger = useIncomingLedger<Row>('material-analysis', materialAnalysisApi, organizationId, applied, true);
  const visibleRows = ledger.data?.items ?? [];
  const selectableRows = visibleRows.filter(row => batchActionNames.some(action => row.allowedActions?.includes(action)));
  const selectedBatchRows = selectableRows.filter(row => selectedIds.has(row.id));
  useNavigationBusy(batchBusy);
  useEffect(() => {
    const unsubscribe = subscribeSessionSignals(signal => {
      if (signal !== 'invalidate') return;
      batchController.current?.abort();
      batchAttempts.current.clear();
      setSelectedIds(new Set());
      setBatchTarget(undefined);
      setBatchFeedback(undefined);
    });
    return () => { unsubscribe(); batchController.current?.abort(); batchController.current = null; };
  }, []);
  useEffect(() => {
    if (!ledger.data || batchBusy) return;
    const lastPage = Math.max(1, Math.ceil(ledger.data.total / ledger.pagination.pageSize));
    if (ledger.pagination.current > lastPage) ledger.pagination.onChange(lastPage, ledger.pagination.pageSize);
  }, [ledger.data, batchBusy, ledger.pagination.current, ledger.pagination.pageSize, ledger.pagination.onChange]);
  const selectionColumn = selectableRows.length ? ledgerSelectionColumn<Row>({
    label: '选择',
    all: { label: '选择当前页物料解析', checked: selectedBatchRows.length === selectableRows.length, indeterminate: !!selectedBatchRows.length && selectedBatchRows.length < selectableRows.length, disabled: batchBusy || ledger.loading, onChange: checked => setSelectedIds(new Set(checked ? selectableRows.map(row => row.id) : [])) },
    row: row => ({ label: '选择物料解析 ' + row.number, checked: selectedIds.has(row.id), disabled: batchBusy || ledger.loading || !batchActionNames.some(action => row.allowedActions?.includes(action)), onChange: checked => setSelectedIds(current => { const next = new Set(current); if (checked) next.add(row.id); else next.delete(row.id); return next; }) }),
  }) : undefined;
  useEffect(() => { setSelectedIds(new Set()); setBatchTarget(undefined); batchAttempts.current.clear(); }, [organizationId, view, search, JSON.stringify(filters), ledger.pagination.current, ledger.pagination.pageSize]);
  const clearSelection = () => { setSelectedIds(new Set()); setBatchFeedback(undefined); batchAttempts.current.clear(); };
  async function runBatch(target: NonNullable<typeof batchTarget>, reason: string) {
    const { action, rows } = target;
    if (!rows.length || batchLock.current || ledger.loading || requiresReason(action) && !reason.trim()) return false;
    batchLock.current = true;
    const controller = new AbortController();
    batchController.current = controller;
    const sessionVersion = sessionSignalVersion();
    const sameSession = () => !controller.signal.aborted && sessionSignalVersion() === sessionVersion;
    setBatchBusy(true); setBatchFeedback(undefined);
    const success: string[] = []; const failed: string[] = [];
    let attempted = 0;
    let stopped = false;
    try {
      let token: string;
      try {
        token = await csrfToken(controller.signal);
      } catch {
        if (sameSession()) setBatchFeedback({ success: 0, failed: [], error: '批量操作未执行，安全令牌获取失败，请重试' });
        return false;
      }
      for (const row of rows) {
        if (!sameSession()) return false;
        const payload: Command = { organizationId, action, expectedVersion: row.version, ...(requiresReason(action) ? { reason: reason.trim() } : {}) };
        const body = JSON.stringify(payload);
        const signature = JSON.stringify([row.id, body]);
        const key = batchAttempts.current.get(signature) ?? crypto.randomUUID();
        batchAttempts.current.set(signature, key);
        attempted++;
        try {
          await apiRequest(materialAnalysisApi + '/' + row.id, { method: 'PATCH', signal: controller.signal, headers: { 'x-csrf-token': token, 'Idempotency-Key': key }, body }, { handleForbiddenLocally: true });
          batchAttempts.current.delete(signature);
          success.push(row.id);
        } catch (cause) {
          failed.push(row.number + ' · ' + analysisActionError(cause));
          if (cause instanceof ApiError && cause.status === 401 || typeof cause === 'object' && cause !== null && 'name' in cause && cause.name === 'AbortError') { stopped = true; break; }
        }
      }
      if (!sameSession()) return false;
      setBatchFeedback({ success: success.length, failed, skipped: stopped ? rows.length - attempted : undefined });
      setSelectedIds(current => new Set([...current].filter(id => !success.includes(id))));
      ledger.reload();
      return true;
    } finally {
      batchLock.current = false;
      if (batchController.current === controller) {
        batchController.current = null;
        setBatchBusy(false);
      }
    }
  }
  const batchActions = selectedBatchRows.length ? <div className="qms-ledger__floating-actions" role="toolbar" aria-label="物料解析批量操作">
    <span role="status">已选 {selectedBatchRows.length} 条</span><Button disabled={batchBusy} onClick={clearSelection}>取消选择</Button>
    {batchActionNames.map(action => {
      const rows = selectedBatchRows.filter(row => row.allowedActions?.includes(action));
      return rows.length ? <Button key={action} danger={action === 'DELETE'} disabled={batchBusy || ledger.loading} onClick={() => { setBatchTarget({ action, rows, total: selectedBatchRows.length }); setBatchReason(''); }}>{batchActionLabels[action]}</Button> : null;
    })}
  </div> : null;
  useLayoutEffect(() => {
    if (!restoreHeaderFocus.current || ledger.loading) return;
    const column = restoreHeaderFocus.current;
    restoreHeaderFocus.current = undefined;
    if (!document.activeElement || document.activeElement === document.body || document.activeElement === filterAnchor.current) {
      ledgerRegion.current?.querySelector<HTMLElement>(`thead [data-analysis-filter="${column}"] button`)?.focus();
    }
  }, [ledger.loading, ledger.data]);
  const selection = query.get('id');
  const selected = selection && uuid.test(selection) ? selection : undefined;
  const read = useIncomingRead<Detail>(selected ? incomingUrl(materialAnalysisApi + '/' + selected, organizationId) : undefined);
  const choose = (id?: string) => {
    const next = new URLSearchParams(query);
    if (id) next.set('id', id);
    else next.delete('id');
    setQuery(next, { replace: true });
  };
  const keysFor = (owner: FilterOwner | undefined): readonly FilterKey[] => !owner || owner === 'toolbar' ? filterFields.map(([key]) => key) : columnFilters[owner];
  const availableKeys = (owner: FilterOwner | undefined) => keysFor(owner).filter(canFilter);
  const initialFields = (owner: FilterOwner | undefined, value: Filters) => {
    const keys = availableKeys(owner);
    const active = keys.filter(key => !!value[key]);
    return active.length || !owner || owner === 'toolbar' ? active : keys.slice(0, 1);
  };
  const openFilters = (element: HTMLElement, owner: FilterOwner = 'toolbar') => {
    filterAnchor.current = element;
    activeFilterOwner.current = owner;
    setDraft(filters);
    setDraftFields(initialFields(owner, filters));
    setFilterOwner(owner);
  };
  const dismissFilters = (owner: FilterOwner | undefined, restoreFocus: boolean) => {
    if (activeFilterOwner.current !== owner) return;
    activeFilterOwner.current = undefined;
    setFilterOwner(undefined);
    if (restoreFocus) filterAnchor.current?.focus();
  };
  const filter = (key: FilterKey, value = '') => setDraft(current => ({ ...current, [key]: value }));
  function applyFilters(value: Filters) {
    requestLeave(() => {
      if (filterOwner && filterOwner !== 'toolbar' && (JSON.stringify(value) !== JSON.stringify(filters) || ledger.pagination.current !== 1)) restoreHeaderFocus.current = filterOwner;
      setFilters(value);
      ledger.resetPage();
      dismissFilters(filterOwner, true);
    });
  }
  const focusFilters = () => filterPanel.current?.querySelector<HTMLElement>('input, select:not(:disabled), [data-add-filter]')?.focus({ preventScroll: true });
  const localPopup = (element?: HTMLElement) => filterPanel.current ?? element?.parentElement ?? document.body;
  const availableFields = filterFields.filter(([key]) => availableKeys(filterOwner).includes(key));
  const fieldsToAdd = availableFields.filter(([key]) => !draftFields.includes(key));
  const invalidRange = dateFilters.some(([from, to]) => !!draft[from] && !!draft[to] && draft[from] > draft[to]);
  const removeCondition = (key: FilterKey) => { setDraftFields(current => current.filter(field => field !== key)); filter(key); };
  const clearFilters = (): Filters => filterOwner && filterOwner !== 'toolbar'
    ? Object.fromEntries(Object.entries(filters).filter(([key]) => !availableKeys(filterOwner).includes(key as FilterKey))) : {};
  const resetDraft = () => { const value = clearFilters(); setDraft(value); setDraftFields(initialFields(filterOwner, value)); };
  function filterValue(key: FilterKey, label: string) {
    if (key === 'supplierId') return <Space.Compact block className="material-analysis-filter-reference">
      <ConfigProvider getPopupContainer={localPopup}>
        <SupplierReferenceSelect id="analysis-supplier" placeholder="搜索供应商名称或编码" path={incomingUrl('/api/v1/supplier-incoming/reference-options', organizationId, new URLSearchParams({ kind: 'profiles' }))}
          value={draft.supplierId || undefined} onChange={value => filter('supplierId', value)} />
      </ConfigProvider>
      {draft.supplierId && <Button onClick={() => filter('supplierId')}>清除</Button>}
    </Space.Compact>;
    if (key === 'sourceDomain' || key === 'status' || key === 'logistics' || key === 'manufacturerPresence') {
      const choices = key === 'sourceDomain' ? options(sourceTypes) : key === 'status' ? options(statuses) : key === 'logistics' ? logistics : [{ value: 'EMPTY', label: '未填写' }];
      return <select aria-label={label} value={draft[key] ?? ''} onChange={event => filter(key, event.target.value)}>
        <option value="">请选择</option>{choices.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>;
    }
    const range = dateFilters.find(([from, to]) => key === from || key === to);
    if (range) return <Input type="date" aria-label={label} value={draft[key] ?? ''}
      max={key === range[0] ? draft[range[1]] || undefined : undefined} min={key === range[1] ? draft[range[0]] || undefined : undefined} onChange={event => filter(key, event.target.value)} />;
    return <Input aria-label={label} maxLength={key === 'sourceLabel' || key === 'materialBatch' ? 160 : ['materialName', 'supplierName', 'manufacturer'].includes(key) ? 240 : 100}
      value={draft[key] ?? ''} onChange={event => filter(key, event.target.value)} />;
  }
  const filterContents = filterOwner ? <LedgerFilterPanel anchor={filterAnchor} trigger={filterTrigger} label="解析筛选" title="筛选条件" closeLabel="关闭筛选"
    onDismiss={restore => dismissFilters(filterOwner, restore)}>
    <form ref={filterPanel} className="material-analysis-filter" onSubmit={event => {
      event.preventDefault();
      if (invalidRange) return;
      applyFilters(Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value)));
    }}>
      {draftFields.length > 0 && <div className="process-quality-filter-rows material-analysis-filter-rows">
        {draftFields.map((key, index) => {
          const field = availableFields.find(([name]) => name === key);
          if (!field) return null;
          const [, label, operator] = field;
          return <LedgerFilterCondition key={key} index={index} field={key} fields={availableFields.filter(([name]) => name === key || !draftFields.includes(name)).map(([name, text]) => [name, text])}
            operator={operator} operators={[[operator, operator]]} onFieldChange={name => {
              const next = availableFields.find(([fieldName]) => fieldName === name)?.[0];
              if (next && next !== key) { setDraftFields(current => current.map(fieldKey => fieldKey === key ? next : fieldKey)); filter(key); }
            }} onRemove={() => removeCondition(key)}>{filterValue(key, label)}</LedgerFilterCondition>;
        })}
      </div>}
      {invalidRange && <span role="alert">起始日期应早于或等于结束日期</span>}
      <Space wrap>
        <Button data-add-filter disabled={!fieldsToAdd.length} onClick={() => { if (fieldsToAdd.length) setDraftFields(current => [...current, fieldsToAdd[0][0]]); }}>添加条件</Button>
        <Button onClick={resetDraft}>清空</Button>
        <Button onClick={() => applyFilters(clearFilters())}>恢复默认</Button>
        <Button htmlType="submit" type="primary" disabled={invalidRange}>应用筛选</Button>
      </Space>
    </form>
  </LedgerFilterPanel> : null;
  function filterHeader(column: ColumnFilter, label: string) {
    const open = filterOwner === column;
    if (column === 'supplierName' && !canReadSupplier) return { onHeaderCell: () => ({ 'aria-label': label }), title: label };
    return { onHeaderCell: () => ({ 'aria-label': label }), title: <span aria-label={label} data-analysis-filter={column}><LedgerFilterHeader aria-label={label} triggerLabel={'按' + (column === 'status' ? '解析进度' : label) + '筛选'}
      active={keysFor(column).some(key => !!filters[key])} expanded={open} onOpen={element => openFilters(element, column)}
      onEscape={() => dismissFilters(column, true)}
      wrapTrigger={button => <Popover open={open} trigger="click" placement="bottomLeft" align={{ overflow: { shiftX: true } }}
        content={open ? filterContents : undefined} onOpenChange={next => { if (!next) dismissFilters(column, false); }}
        afterOpenChange={next => { if (next) focusFilters(); }} destroyOnHidden>{button}</Popover>} /></span> };
  }
  const batchResult = batchFeedback ? batchFeedback.failed.length ? '已完成 ' + batchFeedback.success + ' 条，' + batchFeedback.failed.length + ' 条失败' : '已完成 ' + batchFeedback.success + ' 条批量操作' : '';
  const batchFeedbackView = batchFeedback ? <Alert type={batchFeedback.error ? 'error' : batchFeedback.failed.length ? 'warning' : 'success'} showIcon
    title={batchFeedback.error ?? (batchFeedback.skipped ? '批量操作已中断，剩余 ' + batchFeedback.skipped + ' 条未执行' : batchResult)}
    description={batchFeedback.failed.length ? <>{!!batchFeedback.skipped && <p>{batchResult}</p>}<ul>{batchFeedback.failed.map(failure => <li key={failure}>{failure}</li>)}</ul></> : undefined} /> : null;
  return <>
    {!batchTarget && batchFeedbackView}
    <div ref={ledgerRegion}><IncomingTable<Row> read={ledger} ledgerId="material-analysis" organizationId={organization} requiredColumnKeys={['number']} insertNewColumnsBefore={[[ 'materialName', 'materialBatch', true ], ['manufacturer', 'assigneeName', true], ['assigneeName', 'analysisUserName', true]]}
      empty={applied.size ? '没有符合条件的解析单' : '暂无解析单'}
      toolbarContent={<Space wrap>
        <Select aria-label="解析视图" options={views} value={view} onChange={value => requestLeave(() => { setView(value); ledger.resetPage(); })} />
        <Input.Search aria-label="搜索物料解析" placeholder={canReadSupplier ? '解析编号、来源、物料、供应商或原厂' : '解析编号、来源、物料或原厂'} maxLength={160} allowClear onSearch={value => requestLeave(() => { setSearch(value.trim()); ledger.resetPage(); })} />
        <LedgerFilterPopover open={filterOwner === 'toolbar'} trigger={filterTrigger}
          label="解析筛选" count={Object.entries(filters).filter(([key, value]) => value && canFilter(key)).length} onOpen={openFilters} onDismiss={restore => dismissFilters('toolbar', restore)}
          onFocus={focusFilters}>
          {filterOwner === 'toolbar' ? filterContents : <span />}
        </LedgerFilterPopover>
        <LedgerRefreshAction loading={ledger.loading} onClick={() => requestLeave(ledger.reload)} />
      </Space>}
      columns={[
        { key: 'number', ...filterHeader('number', '解析编号'), width: 155, render: (_, row) => <Button type="link" onClick={() => requestLeave(() => choose(row.id))}>{row.number}</Button> },
        { key: 'sourceLabel', ...filterHeader('sourceDomain', '类型'), width: 125, render: (_, row) => <Tag>{sourceTypes[row.sourceDomain] ?? '未知类型'}</Tag> },
        { key: 'materialCode', ...filterHeader('materialCode', '物料编码'), width: 175, render: (_, row) => row.materialCode ?? '—', ellipsis: true },
        { key: 'materialName', ...filterHeader('materialName', '物料名称'), width: 185, align: 'left', render: (_, row) => row.materialName || '—', ellipsis: true },
        { key: 'materialBatch', ...filterHeader('materialBatch', '物料批次'), width: 125, render: (_, row) => row.materialBatch || '—', ellipsis: true },
        { key: 'supplierName', ...filterHeader('supplierName', '供应商'), width: 185, render: (_, row) => row.supplierName || '—', ellipsis: true },
        { key: 'manufacturer', ...filterHeader('manufacturer', '原厂'), width: 155, render: (_, row) => row.manufacturer || '—', ellipsis: true },
        { key: 'analysisUserName', title: 'FAE 解析人员', width: 148, render: (_, row) => row.analysisUserName || '—' },
        { key: 'assigneeName', ...filterHeader('assigneeName', '责任 SQE'), width: 145, render: (_, row) => row.assigneeName ?? (row.assigneeUserId ? '姓名不可用' : '未指派') },
        { key: 'status', ...filterHeader('status', '进度'), width: 118, render: (_, row) => <Tag color={row.overdue ? 'error' : undefined}>{materialAnalysisStatusLabel(row.status)}</Tag> },
        { key: 'dueOn', ...filterHeader('dueOn', '计划完成日期'), width: 155, render: (_, row) => <Space wrap>{row.dueOn ?? '—'}{row.overdue && <Tag color="error">已逾期</Tag>}</Space> },
        { key: 'completedAt', ...filterHeader('completedAt', '实际完成日期'), width: 145, render: (_, row) => row.completedAt ? incomingCalendarLabel(row.completedAt) : '—' },
        { key: 'updatedAt', ...filterHeader('updatedAt', '最近更新'), width: 118, render: (_, row) => incomingCalendarLabel(row.updatedAt) },
      ]} selectionColumn={selectionColumn} /></div>
    {batchActions}
    {batchTarget && <Modal open title={batchTarget.action === 'DELETE' ? '删除物料解析' : batchActionLabels[batchTarget.action] + '物料解析'} okText="确认" cancelText="取消"
      closable={!batchBusy} keyboard={!batchBusy} mask={{ closable: !batchBusy }} cancelButtonProps={{ disabled: batchBusy }}
      okButtonProps={{ disabled: requiresReason(batchTarget.action) && !batchReason.trim(), loading: batchBusy, danger: batchTarget.action === 'DELETE' }}
      onCancel={() => { if (!batchLock.current) setBatchTarget(undefined); }} onOk={() => { void runBatch(batchTarget, batchReason).then(completed => { if (completed) setBatchTarget(undefined); }); }}>
      <Typography.Paragraph>已选 {batchTarget.total} 条，本次将{recordActions[batchTarget.action]} {batchTarget.rows.length} 条。</Typography.Paragraph>
      {batchTarget.action === 'DELETE' && <Typography.Paragraph>所选解析单将从台账与待办移除，原台账、失效物料、附件和历史记录保留。</Typography.Paragraph>}
      {batchTarget.action === 'REOPEN' && <Typography.Paragraph>所选解析单将恢复至解析中。</Typography.Paragraph>}
      {batchFeedback?.error && <Alert type="error" title={batchFeedback.error} />}
      {requiresReason(batchTarget.action) && <Input.TextArea aria-label="批量操作说明" rows={4} maxLength={2000} value={batchReason} onChange={event => setBatchReason(event.target.value)} placeholder="请输入本次批量操作说明" />}
    </Modal>}
    {selected && <Drawer open title={read.data?.number ?? '解析详情'} size="min(760px, 100vw)" onClose={() => requestLeave(() => choose())}>
      {read.loading ? <Spin /> : null}
      <IncomingError error={read.error} retry={read.reload} />
      {read.data && <MaterialAnalysisDetail key={read.data.id + ':' + read.data.version} record={read.data} onChanged={action => { if (action === 'DELETE') choose(); else read.reload(); ledger.reload(); }} />}
    </Drawer>}
  </>;
}

type EditFields = Omit<Command, 'expectedVersion' | 'action' | 'organizationId'> & { progress?: Detail['status'] };

function AnalysisSection({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return <section className="process-quality-detail-section process-quality-registration" aria-label={title}>
    <header className="process-quality-registration-header"><Typography.Title level={5}>{title}</Typography.Title>{actions}</header>
    {children}
  </section>;
}

function AnalysisFact({ label, children, wide }: { label: string; children?: ReactNode; wide?: boolean }) {
  return <div className={wide ? 'qms-detail-field-wide' : undefined}><dt>{label}</dt><dd>{children ?? '—'}</dd></div>;
}

function MaterialAnalysisDetail({ record, onChanged }: { record: Detail; onChanged: (action: Command['action']) => void }) {
  const [form] = Form.useForm<EditFields>();
  const requestLeave = useNavigationGuard();
  const [editing, setEditing] = useState(false);
  const [evidenceRevision, setEvidenceRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [editingBasic, setEditingBasic] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [confirming, setConfirming] = useState<RecordAction>();
  const [reason, setReason] = useState('');
  const [denied, setDenied] = useState(false);
  const [fileIds, setFileIds] = useState({ photoFileIds: record.photoFileIds, recordFileIds: record.recordFileIds, reportFileIds: record.reportFileIds });
  const [scanning, setScanning] = useState<Record<string, boolean>>({});
  const mutation = useIncomingMutation(() => setDenied(true));
  const canUpdate = record.allowedActions.includes('UPDATE');
  const canEdit = canUpdate || record.allowedActions.includes('SUPPLEMENT');
  const canStart = record.allowedActions.includes('START');
  const canComplete = record.allowedActions.includes('COMPLETE');
  const progress = Form.useWatch('progress', form);
  const busy = mutation.busy || Object.values(scanning).some(Boolean);
  const setPending = useCallback((key: EvidenceKey, pending: boolean) => {
    setScanning(current => !!current[key] === pending ? current : { ...current, [key]: pending });
  }, []);
  const photoPending = useCallback((pending: boolean) => setPending('photoFileIds', pending), [setPending]);
  const recordPending = useCallback((pending: boolean) => setPending('recordFileIds', pending), [setPending]);
  const reportPending = useCallback((pending: boolean) => setPending('reportFileIds', pending), [setPending]);
  const pendingCallbacks = { photoFileIds: photoPending, recordFileIds: recordPending, reportFileIds: reportPending };
  useUnsavedChanges(dirty || Object.values(scanning).some(Boolean));
  useNavigationBusy(Object.values(scanning).some(Boolean));
  if (denied) return <IncomingError error={mutation.error} />;
  const changeFiles = (key: EvidenceKey, update: (current: string[]) => string[]) => {
    setDirty(true);
    setFileIds(current => ({ ...current, [key]: update(current[key]) }));
  };
  const sourceLocation = record.sourceDomain === 'CUSTOMER' && !record.materialId ? ['/app/customer-quality', 'complaintId'] : sourceLocations[record.sourceDomain];
  const sourceName = sourceNames[record.sourceDomain] ?? '原单';
  async function submit(action: Command['action'], values?: EditFields) {
    const fields = values ?? {};
    const handling = action === 'START' || action === 'UPDATE' || action === 'COMPLETE';
    const editing = handling || action === 'SUPPLEMENT';
    const payload: Command = { organizationId: record.organizationId, action, expectedVersion: record.version, reason: fields.reason,
      ...(editing ? { sampleQuantity: fields.sampleQuantity ?? null, ...((fields.operatingCondition?.trim() || '') !== (record.operatingCondition || '') ? { operatingCondition: fields.operatingCondition } : {}), ...(record.sourceDomain === 'INCOMING' && !record.manufacturerFromSource ? { manufacturer: fields.manufacturer } : {}), ...fileIds } : {}),
      ...(handling ? { dueOn: fields.dueOn || undefined, plan: fields.plan, shippedOn: fields.shippedOn || null, trackingNumber: fields.trackingNumber,
        receivedOn: fields.receivedOn || null, expectedResponseOn: fields.expectedResponseOn || null, interimSummary: fields.interimSummary } : {}),
      ...(action === 'COMPLETE' ? { conclusion: fields.conclusion, conclusionSummary: fields.conclusionSummary, noReportReason: fields.noReportReason } : {}),
      ...(action === 'ASSIGN' ? { assigneeUserId: fields.assigneeUserId, ...(record.sourceVersion ? { sourceVersion: record.sourceVersion, confirmMaterialSync: true } : {}) } : {}),
    };
    if (editing && record.sourceVersion && fields.operatingCondition !== undefined && record.sourceDomain !== 'INCOMING' &&
        (fields.operatingCondition?.trim() || '') !== (record.operatingCondition || '')) {
      payload.sourceVersion = record.sourceVersion;
      payload.confirmMaterialSync = true;
      const confirm = await new Promise<boolean>(resolve => Modal.confirm({ title: '同步补充信息到原单？', content: record.sourceLabel,
        okText: '确认同步', cancelText: '返回修改', onOk: () => resolve(true), onCancel: () => resolve(false) }));
      if (!confirm) return;
    }
    await mutation.run<Detail>(materialAnalysisApi + '/' + record.id, 'PATCH', payload, () => { setDirty(false); setAssigning(false); setEditing(false); setConfirming(undefined); onChanged(action); });
  }
  const closeEditor = () => requestLeave(() => {
    form.resetFields();
    setFileIds({ photoFileIds: record.photoFileIds, recordFileIds: record.recordFileIds, reportFileIds: record.reportFileIds });
    setEvidenceRevision(value => value + 1);
    setEditing(false);
    setDirty(false);
  });
  const editable = editing && canEdit;
  const plannedActions = (Object.keys(recordActions) as RecordAction[]).filter(action => record.allowedActions.includes(action));
  function saveEditor() {
    void form.validateFields().then(values => submit(!canUpdate ? 'SUPPLEMENT' : canStart && values.progress === 'IN_ANALYSIS' ? 'START' : canComplete && values.progress === 'COMPLETED' ? 'COMPLETE' : 'UPDATE', values), () => {});
  }
  return <div className="process-quality-detail-sections material-analysis-detail">
    {record.sourceChanged && <Alert showIcon type="warning" title="部分原台账关联信息不可用，缺失部分显示申请时的记录" />}
    {!assigning && !confirming && <IncomingError error={mutation.error} />}
    {editingBasic && <MaterialBasicEditor record={record} onCancel={() => setEditingBasic(false)} onSaved={() => { setEditingBasic(false); onChanged('UPDATE'); }} />}
    <AnalysisSection title="基本信息" actions={<Space wrap>
      {record.canEditBasic && <Button size="small" disabled={busy || editing || assigning} onClick={() => setEditingBasic(true)}>编辑基本信息</Button>}
      {record.allowedActions.includes('ASSIGN') ? <Button size="small" disabled={busy || editing} onClick={() => setAssigning(true)}>配置责任 SQE</Button> : null}</Space>}>
      <dl className="qms-detail-fields">
        <AnalysisFact label="原单" wide>{record.sourceId && sourceLocation ? <Link to={incomingUrl(sourceLocation[0], record.organizationId, new URLSearchParams({ [sourceLocation[1]]: record.sourceId, ...(record.materialId ? { materialId: record.materialId } : {}) }))}>{record.sourceLabel ?? ('查看' + sourceName + '原单')}</Link> : '—'}</AnalysisFact>
        <AnalysisFact label="类型"><Tag>{sourceTypes[record.sourceDomain] ?? '未知类型'}</Tag></AnalysisFact>
        <AnalysisFact label="责任 SQE">{record.assigneeName ?? (record.assigneeUserId ? '姓名不可用' : '未指派')}</AnalysisFact>
        {record.sourceDomain === 'CUSTOMER' && <AnalysisFact label="FAE 解析人员">{record.analysisUserName || '—'}</AnalysisFact>}
        {record.sourceDomain !== 'INCOMING' && <><AnalysisFact label="PCBA 编号">{record.pcbaNumber}</AnalysisFact>
          <AnalysisFact label="失效位号">{record.failurePosition}</AnalysisFact><AnalysisFact label="失效数量">{record.failureQuantity}</AnalysisFact></>}
        <AnalysisFact label="物料编码">{record.materialCode}</AnalysisFact>
        <AnalysisFact label="物料名称">{record.materialName}</AnalysisFact>
        <AnalysisFact label="物料批次">{record.materialBatch}</AnalysisFact>
        <AnalysisFact label="供应商">{record.supplierName}</AnalysisFact>
        {(!editable || record.manufacturerFromSource || record.sourceDomain !== 'INCOMING') && <AnalysisFact label="原厂">{record.manufacturer}</AnalysisFact>}
        {!editable && <>
          <AnalysisFact label="样品数量">{record.sampleQuantity}</AnalysisFact>
          <AnalysisFact label="补充信息" wide>{record.operatingCondition}</AnalysisFact>
        </>}
        <AnalysisFact label="失效描述" wide>{record.defectDescription || '—'}</AnalysisFact>
      </dl>
    </AnalysisSection>
    <AnalysisSection title="解析信息" actions={<Space wrap>
      {canEdit && !editing && <Button size="small" disabled={busy || assigning} onClick={() => setEditing(true)}>{canUpdate ? '维护解析进度' : '补充资料'}</Button>}
      {!editing && plannedActions.map(action => <Button key={action} size="small" danger={action === 'DELETE'} disabled={busy || assigning} onClick={() => { setReason(''); setConfirming(action); }}>{recordActions[action]}</Button>)}
    </Space>}>
      <dl className="qms-detail-fields">
        <AnalysisFact label="当前进度"><Tag color={record.overdue ? 'error' : undefined}>{materialAnalysisStatusLabel(record.status)}</Tag></AnalysisFact>
        {(!editable || !canUpdate) && <AnalysisFact label="计划完成日期"><Space wrap>{record.dueOn ?? '—'}{record.overdue && <Tag color="error">已逾期</Tag>}</Space></AnalysisFact>}
        <AnalysisFact label="实际完成日期">{record.completedAt ? incomingCalendarLabel(record.completedAt) : '—'}</AnalysisFact>
        {(!editable || !canUpdate) && <>
          <AnalysisFact label="解析计划" wide>{record.plan}</AnalysisFact>
          <AnalysisFact label="寄出日期">{record.shippedOn}</AnalysisFact>
          <AnalysisFact label="寄出单号">{record.trackingNumber}</AnalysisFact>
          <AnalysisFact label="收件日期">{record.receivedOn}</AnalysisFact>
          <AnalysisFact label="预计回报日期">{record.expectedResponseOn}</AnalysisFact>
          <AnalysisFact label="阶段性结论" wide>{record.interimSummary}</AnalysisFact>
        </>}
        {(!editable || progress !== 'COMPLETED') && <AnalysisFact label="解析结论" wide>{record.conclusion ? [Object.hasOwn(conclusions, record.conclusion) ? conclusions[record.conclusion] : '未知结论', record.conclusionSummary].filter(Boolean).join(' · ') : '—'}</AnalysisFact>}
      </dl>
      {editable && <Form<EditFields> form={form} className="material-analysis-editor" layout="vertical" initialValues={{ ...record, progress: record.status }} onValuesChange={() => setDirty(true)} disabled={busy}>
        <Form.Item name="sampleQuantity" label="样品数量"><InputNumber min={1} max={2147483647} precision={0} /></Form.Item>
        {record.sourceDomain === 'INCOMING' && !record.manufacturerFromSource && <Form.Item name="manufacturer" label="原厂"><Input maxLength={240} /></Form.Item>}
        <Form.Item name="operatingCondition" className="material-analysis-editor-wide" label="补充信息"><Input.TextArea placeholder="如失效工况、单板用量、应用环境等" rows={2} maxLength={2000} /></Form.Item>
        {canUpdate && <>
        {(canStart || canComplete) && <Form.Item name="progress" label="解析进度">
          <Select options={[record.status, ...(canStart ? ['IN_ANALYSIS'] : []), ...(canComplete ? ['COMPLETED'] : [])].map(value => ({ value, label: materialAnalysisStatusLabel(value) }))} />
        </Form.Item>}
        <Form.Item name="dueOn" label="计划完成日期"><Input type="date" /></Form.Item>
        <Form.Item name="plan" className="material-analysis-editor-wide" label="解析计划"><Input.TextArea rows={2} maxLength={10000} /></Form.Item>
        <Form.Item name="shippedOn" label="寄出日期"><Input type="date" /></Form.Item>
        <Form.Item name="trackingNumber" label="寄出单号"><Input maxLength={160} /></Form.Item>
        <Form.Item name="receivedOn" label="收件日期"><Input type="date" /></Form.Item>
        <Form.Item name="expectedResponseOn" label="预计回报日期"><Input type="date" /></Form.Item>
        <Form.Item name="interimSummary" className="material-analysis-editor-wide" label="阶段性结论"><Input.TextArea rows={2} maxLength={10000} /></Form.Item>
        </>}
        {canComplete && progress === 'COMPLETED' && <>
          <Form.Item name="conclusion" label="结论"><Select allowClear options={options(conclusions)} /></Form.Item>
          <Form.Item name="conclusionSummary" className="material-analysis-editor-wide" label="结论摘要"><Input.TextArea rows={2} maxLength={10000} /></Form.Item>
          <Form.Item name="noReportReason" className="material-analysis-editor-wide" label="无报告时说明原因"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
        </>}
        <Form.Item name="reason" className="material-analysis-editor-wide" label="操作说明"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
      </Form>}
    </AnalysisSection>
    <AnalysisSection title="附件">
      <div className="material-analysis-attachments">
        {evidenceFields.map(([key, resourceType, heading]) => <AttachmentPanel key={key + ':' + evidenceRevision} heading={heading} resource={{ resourceId: record.id, resourceType }}
          imagesOnly={key === 'photoFileIds'} readOnly={!editable || mutation.busy} fileIds={fileIds[key]}
          onReady={file => changeFiles(key, current => current.includes(file.id) ? current : [...current, file.id])}
          onDetach={id => changeFiles(key, current => current.filter(fileId => fileId !== id))}
          onPendingChange={pendingCallbacks[key]} />)}
      </div>
      {editable && <Space wrap className="material-analysis-editor-actions"><Button disabled={busy} onClick={closeEditor}>取消</Button>
        <Button type="primary" disabled={busy} loading={mutation.busy} onClick={saveEditor}>{canUpdate ? '保存解析进度' : '保存补充资料'}</Button>
      </Space>}
    </AnalysisSection>
    <DetailUpdateHistory entries={[...record.events].sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.version - left.version).map(event => ({
      id: event.id, occurredAt: event.createdAt, actorName: event.actorName,
      summary: event.synchronized && event.action === 'UPDATE' ? '更新基本信息并同步至原单' : materialAnalysisEventLabel(event.action),
      content: <>{event.synchronized && record.sourceId && <div><Link to={incomingUrl(sourceLocation[0], record.organizationId,
          new URLSearchParams({ [sourceLocation[1]]: record.sourceId, ...(record.materialId ? { materialId: record.materialId } : {}) }))}>{record.sourceLabel || '查看原单'}</Link></div>}
        {event.files?.map((file, index) => <div key={index}>{file.label}　{file.fileId ? <AttachmentPanel variant="standard" resource={{ resourceType: file.resourceType, resourceId: record.id }} fileIds={[file.fileId]} readOnly /> : file.fileName}</div>)}
        {event.details?.map((line, index) => <div key={index}>{line}</div>)}{event.previousStatus && event.status && event.previousStatus !== event.status && <div>{materialAnalysisStatusLabel(event.previousStatus)} → {materialAnalysisStatusLabel(event.status)}</div>}
        {event.reason && <div className="material-analysis-history-reason">{event.reason}</div>}</>,
    }))} />
    {assigning && <MaterialAnalysisAssignment record={record} busy={busy} error={mutation.error} onClose={() => setAssigning(false)} onAssign={assigneeUserId => void submit('ASSIGN', { assigneeUserId })} />}
    {confirming && <Modal open title={recordActions[confirming] + '物料解析'} okText="确认" cancelText="取消" confirmLoading={mutation.busy}
      closable={!busy} keyboard={!busy} mask={{ closable: !busy }} cancelButtonProps={{ disabled: busy }}
      okButtonProps={{ danger: confirming === 'DELETE', disabled: requiresReason(confirming) && !reason.trim() }}
      onCancel={() => { if (!busy) setConfirming(undefined); }} onOk={() => { void submit(confirming, requiresReason(confirming) ? { reason: reason.trim() } : undefined); }}>
      {mutation.error != null && <Alert type="error" showIcon title={analysisActionError(mutation.error)} />}
      <Typography.Paragraph>确认{recordActions[confirming]} {record.number}？</Typography.Paragraph>
      {confirming === 'DELETE' && <Typography.Paragraph>该解析单将从台账与待办移除，原台账、失效物料、附件和历史记录保留。</Typography.Paragraph>}
      {confirming === 'REOPEN' && <Typography.Paragraph>原解析单将恢复至解析中。</Typography.Paragraph>}
      {requiresReason(confirming) && <Input.TextArea aria-label="操作说明" rows={3} maxLength={2000} value={reason} onChange={event => setReason(event.target.value)} />}
    </Modal>}
  </div>;
}

function MaterialAnalysisAssignment({ record, busy, error, onClose, onAssign }: { record: Detail; busy: boolean; error: unknown; onClose: () => void; onAssign: (id: string | null) => void }) {
  const [assignee, setAssignee] = useState<string | null>(record.assigneeUserId);
  const [name, setName] = useState(record.assigneeName);
  useUnsavedChanges(assignee !== record.assigneeUserId);
  return <Modal open title="配置责任 SQE" okText="保存" cancelText="取消" confirmLoading={busy} closable={!busy} mask={{ closable: !busy }}
    okButtonProps={{ disabled: assignee === record.assigneeUserId }} onCancel={() => { if (!busy) onClose(); }} onOk={() => { onAssign(assignee); }}>
    <IncomingError error={error} />
    <Form layout="vertical"><Form.Item label="责任 SQE" htmlFor="analysis-sqe">
      <BusinessPersonSelect id="analysis-sqe" role="SQE" organizationId={record.organizationId} value={assignee}
        displayName={name} disabled={busy} onChange={(id, person) => { setAssignee(id); setName(person?.name ?? null); }} />
    </Form.Item></Form>
    {record.sourceVersion && <p>保存后同步更新{record.sourceLabel}的责任 SQE，{record.assigneeName ?? '未指派'} → {name ?? '未指派'}。未完成的复核和解析待办随之调整。</p>}
  </Modal>;
}

type BasicFields = Schemas['AnalysisSharedFieldsDto'];
function MaterialBasicEditor({ record, onCancel, onSaved }: { record: Detail; onCancel: () => void; onSaved: () => void }) {
  const mutation = useIncomingMutation();
  const initial: BasicFields = { materialCode: record.materialCode ?? undefined, materialName: record.materialName,
    materialBatch: record.materialBatch, supplierId: record.supplierId, manufacturer: record.manufacturer,
    pcbaNumber: record.pcbaNumber, pcbaConfirmed: record.pcbaConfirmed, failureQuantity: record.failureQuantity ?? 1,
    failurePosition: record.failurePosition, notes: record.operatingCondition };
  const [draft, setDraft] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const [supplier, setSupplier] = useState('');
  const process = record.sourceDomain === 'PROCESS';
  const incoming = record.sourceDomain === 'INCOMING';
  const labels: Record<keyof BasicFields, string> = { materialCode: '物料编码', materialName: '物料名称', supplierId: '供应商', manufacturer: '原厂',
    materialBatch: '物料批次', pcbaNumber: 'PCBA 编号', failurePosition: '失效位号', failureQuantity: '失效数量', notes: '补充信息', pcbaConfirmed: '已核对编号' };
  const changes = (Object.keys(initial) as (keyof BasicFields)[]).filter(key => (initial[key] ?? null) !== (draft[key] ?? null) || (process && key === 'pcbaConfirmed' && draft.pcbaNumber !== initial.pcbaNumber));
  const reset = process && changes.some(k => ['materialCode','materialName','supplierId','materialBatch'].includes(k));
  useUnsavedChanges(changes.length > 0);
  const pcbaWarning = process && draft.pcbaNumber && !draft.pcbaConfirmed && (record.operationSector === '装配' && draft.pcbaNumber === record.traceCode
    ? '当前带入的是装配追溯码，请修改为实际 PCBA 编号。若编号无误，可直接确认。' : record.operationSector === 'PCBA' && record.traceCode && record.traceCode !== draft.pcbaNumber ? 'PCBA 编号与制程追溯码不一致，请核对。' : '');
  function field(key: keyof BasicFields, maxLength = 100) {
    return <Form.Item label={labels[key]} htmlFor={'analysis-' + key}><Input id={'analysis-' + key} maxLength={maxLength} value={String(draft[key] ?? '')}
      onChange={event => setDraft({ ...draft, [key]: event.target.value || null, ...(key === 'pcbaNumber' && process ? { pcbaConfirmed: false } : {}) })}
      suffix={key === 'pcbaNumber' && pcbaWarning && <PcbaCheck message={pcbaWarning}
        onConfirm={() => setDraft({ ...draft, pcbaConfirmed: true })} />} /></Form.Item>;
  }
  function save() {
    if (!confirming) { setConfirming(true); return; }
    if (!record.sourceVersion) return;
    const payload: Schemas['MaterialBasicEditDto'] = { organizationId: record.organizationId, expectedVersion: record.version,
      sourceVersion: record.sourceVersion, confirmMaterialSync: true, fields: Object.fromEntries(changes.map(key => [key, draft[key]])) };
    void mutation.run<Detail>(materialAnalysisApi + '/' + record.id + '/basic', 'PATCH', payload, onSaved);
  }
  const display = (value: unknown) => value === true ? '是' : value === false ? '否' : String(value || '—');
  return <Modal open title={confirming ? '确认同步到原单' : '编辑基本信息'} onOk={save} okText={confirming ? '确认同步' : '保存'}
    cancelText={confirming ? '返回修改' : '取消'} confirmLoading={mutation.busy} mask={{ closable: false }} closable={!mutation.busy}
    okButtonProps={{disabled: !changes.length || !draft.materialCode?.trim()}} onCancel={() => { if (!mutation.busy) { if (confirming) setConfirming(false); else onCancel(); } }}>
    <IncomingError error={mutation.error} />
    {confirming ? <Space orientation="vertical" style={{overflowWrap:'anywhere'}}>
      <strong>{sourceNames[record.sourceDomain]} · {record.sourceLabel}</strong>
      {changes.map(k => <div key={k}>{labels[k]}　{display(k === 'supplierId' ? record.supplierName : initial[k])} → {display(k === 'supplierId' ? supplier : draft[k])}</div>)}
      {changes.includes('pcbaNumber') && record.sourceDomain === 'CUSTOMER' && record.pcbaNumber && <Alert type="warning" showIcon title={
        (draft.pcbaNumber ? '同步更正' : '同步删除') + '原编号及全部对应引用，保留物料和解析单。涉及物料 ' + (record.affectedMaterials?.join('、') || record.materialCode) + (record.affectedNumbers?.length ? '，涉及解析单 ' + record.affectedNumbers.join('、') : '')} />}
      {reset && <Alert type="warning" title="制程物料将重新进入未复核状态，原复核历史保留。" />}
    </Space> : <Form layout="vertical" disabled={mutation.busy} className="material-analysis-editor">
      {field('materialCode')}{!incoming && field('materialName',process ? 200 : 240)}{field('materialBatch',record.sourceDomain === 'CUSTOMER' ? 200 : 100)}
      {record.canEditSupplier && <Form.Item label="供应商"><Space.Compact block><SupplierReferenceSelect value={draft.supplierId || undefined} placeholder="搜索供应商"
        path={incomingUrl('/api/v1/supplier-incoming/reference-options',record.organizationId,new URLSearchParams({kind:'profiles'}))}
        onChange={value => setDraft({ ...draft, supplierId: value })} onSelectOption={option => setSupplier(option.label)} />
        <Button onClick={() => { setDraft({ ...draft,supplierId:null }); setSupplier(''); }}>清空</Button></Space.Compact></Form.Item>}
      {!incoming && <>{field('manufacturer',240)}{field('pcbaNumber',200)}{field('failurePosition',process ? 100 : 200)}
        <Form.Item label="失效数量"><InputNumber min={1} max={2147483647} precision={0} value={draft.failureQuantity} onChange={value => setDraft({ ...draft, failureQuantity:value ?? 1 })} /></Form.Item>
        <Form.Item label="补充信息" className="material-analysis-editor-wide"><Input.TextArea rows={2} maxLength={2000} placeholder="如失效工况、单板用量、应用环境等" value={draft.notes ?? ''}
          onChange={event => setDraft({ ...draft, notes:event.target.value || null })} /></Form.Item></>}
    </Form>}
  </Modal>;
}
