import type { components } from '@qms/contracts';
import { Alert, Button, ConfigProvider, Descriptions, Drawer, Form, Input, Modal, Popover, Select, Space, Spin, Tag } from 'antd';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiRequest, csrfToken } from '../../api/client';
import { Link } from 'react-router-dom';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { LedgerRefreshAction } from '../../ui/ledger';
import { ledgerSelectionColumn } from '../../ui/ledger/SelectionColumn';
import { LedgerFilterHeader, LedgerFilterPanel, LedgerFilterPopover } from '../../ui/ledger/FilterPopover';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { incomingUrl } from '../supplier-incoming/incomingRoutes';
import { IncomingError, IncomingTable, incomingCalendarLabel, useIncomingGrants, useIncomingLedger, useIncomingMutation, useIncomingRead, useIncomingScope, uuid } from '../supplier-incoming/incomingUi';
import { materialAnalysisStatuses as statuses } from './material-analysis-labels';

type Schemas = components['schemas'];
type Row = Schemas['MaterialAnalysisItemDto'];
type Detail = Schemas['MaterialAnalysisDetailDto'];
type Command = Schemas['MaterialAnalysisMutationDto'];

export const materialAnalysisApi = '/api/v1/material-analysis';
export const materialAnalysisPath = '/app/material-analysis';

const sourceNames = { PROCESS: '制程', CUSTOMER: '客诉', INCOMING: '来料' } satisfies Record<Row['sourceDomain'], string>;
const sourceLocations = {
  PROCESS: ['/app/process-quality', 'defectId'],
  CUSTOMER: ['/app/customer-quality/analyses', 'complaintId'],
  INCOMING: ['/app/supplier-incoming/defects', 'defectId'],
} as const;
const actions = { CLAIM: '认领', ACCEPT: '受理', REJECT: '拒绝', WITHDRAW: '撤回', UPDATE: '保存进度', COMPLETE: '确认结论', TERMINATE: '终止' } satisfies Record<Command['action'], string>;
const conclusions = { CONFIRMED_DEFECT: '物料失效属实', NOT_REPRODUCED: '未复现', NOT_MATERIAL: '非物料原因', INSUFFICIENT_EVIDENCE: '证据不足' };
const views = [{ value: '', label: '全部' }, { value: 'MINE', label: '我的在办' }, { value: 'OVERDUE', label: '已逾期' }, { value: 'ENDED', label: '已结束' }];
const logistics = [{ value: 'NOT_SHIPPED', label: '未寄出' }, { value: 'SHIPPED', label: '已寄出' }, { value: 'RECEIVED', label: '已收件' }];
const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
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
  const [filterOwner, setFilterOwner] = useState<'toolbar' | 'status'>();
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const filterAnchor = useRef<HTMLElement | undefined>(undefined);
  const filterPanel = useRef<HTMLDivElement>(null);
  const activeFilterOwner = useRef<'toolbar' | 'status'>(undefined);
  const ledgerRegion = useRef<HTMLDivElement>(null);
  const restoreHeaderFocus = useRef(false);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [selectedRows, setSelectedRows] = useState<Record<string, Row>>({});
  const [batchAction, setBatchAction] = useState<Extract<Command['action'], 'REJECT' | 'TERMINATE'>>();
  const [batchReason, setBatchReason] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchFeedback, setBatchFeedback] = useState<{ success: number; failed: string[]; error?: string }>();
  const grants = useIncomingGrants(organizationId, true, true);
  const canPickSupplier = ['supplier-incoming:defects:read', 'supplier-incoming:key-materials:read', 'supplier-incoming:inspections:read'].some(grants.has);
  const applied = new URLSearchParams(Object.entries({ ...filters, view, search }).filter(([, value]) => value));
  const ledger = useIncomingLedger<Row>('material-analysis', materialAnalysisApi, organizationId, applied, true);
  const selectedBatchRows = Object.values(selectedRows);
  const visibleRows = ledger.data?.items ?? [];
  const selectedOnPage = visibleRows.filter(row => selectedRows[row.id]);
  const canBatch = grants.has('material-analysis:requests:handle');
  const pendingSelection = selectedBatchRows.length > 0 && selectedBatchRows.every(row => row.status === 'PENDING' && row.assigneeUserId !== null);
  const analyzingSelection = selectedBatchRows.length > 0 && selectedBatchRows.every(row => row.status === 'IN_ANALYSIS');
  const hasUnassigned = selectedBatchRows.some(row => row.status === 'PENDING' && row.assigneeUserId === null);
  useNavigationBusy(batchBusy);
  const selectionColumn = canBatch ? ledgerSelectionColumn<Row>({
    label: '选择',
    all: { label: '选择当前页物料解析', checked: !!visibleRows.length && selectedOnPage.length === visibleRows.length, indeterminate: !!selectedOnPage.length && selectedOnPage.length < visibleRows.length, disabled: batchBusy || !visibleRows.length, onChange: checked => setSelectedRows(current => { const next = { ...current }; visibleRows.forEach(row => { if (checked) next[row.id] = row; else delete next[row.id]; }); return next; }) },
    row: row => ({ label: '选择物料解析 ' + row.number, checked: !!selectedRows[row.id], disabled: batchBusy, onChange: checked => setSelectedRows(current => { const next = { ...current }; if (checked) next[row.id] = row; else delete next[row.id]; return next; }) }),
  }) : undefined;
  useEffect(() => { setSelectedRows({}); setBatchFeedback(undefined); }, [organizationId, view, search, JSON.stringify(filters)]);
  const clearSelection = () => { setSelectedRows({}); setBatchFeedback(undefined); };
  async function runBatch(action: Extract<Command['action'], 'ACCEPT' | 'REJECT' | 'TERMINATE'>, reason = '') {
    if (!selectedBatchRows.length || batchBusy || ((action === 'REJECT' || action === 'TERMINATE') && !reason.trim())) return false;
    setBatchBusy(true); setBatchFeedback(undefined);
    const success: string[] = []; const failed: string[] = []; const failedRows: Row[] = [];
    let token: string;
    try {
      token = await csrfToken();
    } catch {
      setBatchBusy(false);
      setBatchFeedback({ success: 0, failed: selectedBatchRows.map(row => row.number), error: '批量操作未执行，安全令牌获取失败，请重试' });
      return false;
    }
    for (const row of selectedBatchRows) {
      try {
        await apiRequest(materialAnalysisApi + '/' + row.id, { method: 'PATCH', headers: { 'x-csrf-token': token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ organizationId, action, expectedVersion: row.version, ...(reason.trim() ? { reason: reason.trim() } : {}) }) });
        success.push(row.number);
      } catch { failed.push(row.number); failedRows.push(row); }
    }
    setBatchBusy(false);
    setBatchFeedback({ success: success.length, failed });
    setSelectedRows(failedRows.reduce<Record<string, Row>>((next, row) => { next[row.id] = row; return next; }, {}));
    ledger.reload();
    return true;
  }
  const batchActions = selectedBatchRows.length ? <div className="qms-ledger__floating-actions" role="toolbar" aria-label="物料解析批量操作">
    <span role="status">已选 {selectedBatchRows.length} 条</span><Button disabled={batchBusy} onClick={clearSelection}>取消选择</Button>
    {pendingSelection ? <><Button type="primary" disabled={batchBusy} onClick={() => void runBatch('ACCEPT')}>批量受理</Button><Button disabled={batchBusy} onClick={() => { setBatchAction('REJECT'); setBatchReason(''); }}>批量拒绝</Button></> : null}
    {analyzingSelection ? <Button disabled={batchBusy} onClick={() => { setBatchAction('TERMINATE'); setBatchReason(''); }}>批量终止</Button> : null}
    {!pendingSelection && !analyzingSelection ? <span>{hasUnassigned ? '未指派的解析单请在详情中认领' : '仅支持选择同一进度的解析单'}</span> : null}
  </div> : null;
  useLayoutEffect(() => {
    if (!restoreHeaderFocus.current || ledger.loading) return;
    restoreHeaderFocus.current = false;
    if (!document.activeElement || document.activeElement === document.body || document.activeElement === filterAnchor.current) {
      ledgerRegion.current?.querySelector<HTMLElement>('thead [aria-label="按解析进度筛选"]')?.focus();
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
  const openFilters = (element: HTMLElement, owner: 'toolbar' | 'status' = 'toolbar') => {
    filterAnchor.current = element;
    activeFilterOwner.current = owner;
    setDraft(filters);
    setFilterOwner(owner);
  };
  const dismissFilters = (owner: 'toolbar' | 'status' | undefined, restoreFocus: boolean) => {
    if (activeFilterOwner.current !== owner) return;
    activeFilterOwner.current = undefined;
    setFilterOwner(undefined);
    if (restoreFocus) filterAnchor.current?.focus();
  };
  const filter = (key: string, value?: string) => setDraft(current => ({ ...current, [key]: value ?? '' }));
  function applyFilters(value: Record<string, string>) {
    requestLeave(() => {
      restoreHeaderFocus.current = filterOwner === 'status' && (value.status !== filters.status || ledger.pagination.current !== 1);
      setFilters(value);
      ledger.resetPage();
      dismissFilters(filterOwner, true);
    });
  }
  const focusFilters = () => filterPanel.current?.querySelector<HTMLElement>('input, [role="combobox"]')?.focus();
  const localPopup = (element?: HTMLElement) => filterPanel.current ?? element?.parentElement ?? document.body;
  const statusFilter = <Form.Item label="进度" htmlFor="analysis-status"><select id="analysis-status" value={draft.status ?? ''} onChange={event => filter('status', event.target.value)}>
    <option value="">全部</option>{options(statuses).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </select></Form.Item>;
  const filterContents = filterOwner ? <LedgerFilterPanel anchor={filterAnchor} trigger={filterTrigger} label="解析筛选" title="筛选条件" closeLabel="关闭筛选"
    onDismiss={restore => dismissFilters(filterOwner, restore)}>
    <div ref={filterPanel}>
      <Form layout="vertical" onFinish={() => applyFilters(draft)}>
        {filterOwner === 'toolbar' ? <>
          <Form.Item label="解析编号" htmlFor="analysis-number"><Input id="analysis-number" maxLength={100} value={draft.number ?? ''} onChange={event => filter('number', event.target.value)} /></Form.Item>
          <Form.Item label="来源编号" htmlFor="analysis-source"><Input id="analysis-source" maxLength={160} value={draft.sourceLabel ?? ''} onChange={event => filter('sourceLabel', event.target.value)} /></Form.Item>
          <Form.Item label="物料编码" htmlFor="analysis-code"><Input id="analysis-code" maxLength={100} value={draft.materialCode ?? ''} onChange={event => filter('materialCode', event.target.value)} /></Form.Item>
          <Form.Item label="来源"><Select aria-label="来源" allowClear getPopupContainer={localPopup} value={draft.sourceDomain || undefined} options={options(sourceNames)} onChange={value => filter('sourceDomain', value)} /></Form.Item>
          {canPickSupplier ? <Form.Item label="供应商" htmlFor="analysis-supplier"><Space.Compact block>
            <ConfigProvider getPopupContainer={localPopup}>
              <SupplierReferenceSelect id="analysis-supplier" path={incomingUrl('/api/v1/supplier-incoming/reference-options', organizationId, new URLSearchParams({ kind: 'profiles' }))}
                value={draft.supplierId || undefined} onChange={value => filter('supplierId', value)} />
            </ConfigProvider>
            {draft.supplierId && <Button onClick={() => filter('supplierId')}>清除供应商</Button>}
          </Space.Compact></Form.Item> : null}
          {statusFilter}
          <Form.Item label="样品"><Select aria-label="样品" allowClear getPopupContainer={localPopup} value={draft.logistics || undefined} options={logistics} onChange={value => filter('logistics', value)} /></Form.Item>
          <Space wrap>
            <Form.Item label="计划完成起始日" htmlFor="analysis-due-from"><Input id="analysis-due-from" type="date" value={draft.dueFrom ?? ''} max={draft.dueTo || undefined} onChange={event => filter('dueFrom', event.target.value)} /></Form.Item>
            <Form.Item label="计划完成结束日" htmlFor="analysis-due-to"><Input id="analysis-due-to" type="date" value={draft.dueTo ?? ''} min={draft.dueFrom || undefined} onChange={event => filter('dueTo', event.target.value)} /></Form.Item>
          </Space>
        </> : statusFilter}
        <Space><Button onClick={() => applyFilters(filterOwner === 'status' ? { ...filters, status: '' } : {})}>重置</Button><Button htmlType="submit" type="primary">应用筛选</Button></Space>
      </Form>
    </div>
  </LedgerFilterPanel> : null;
  const batchFeedbackView = batchFeedback ? <Alert type={batchFeedback.error ? 'error' : batchFeedback.failed.length ? 'warning' : 'success'} showIcon title={batchFeedback.error ?? (batchFeedback.failed.length ? ('已完成 ' + batchFeedback.success + ' 条，' + batchFeedback.failed.length + ' 条失败') : ('已完成 ' + batchFeedback.success + ' 条批量操作'))} description={batchFeedback.error ? '请确认会话仍有效后重试，已选记录已保留。' : batchFeedback.failed.length ? ('失败解析单：' + batchFeedback.failed.join('、')) : undefined} /> : null;
  return <>
    {batchFeedbackView}
    <div ref={ledgerRegion}><IncomingTable<Row> read={ledger} ledgerId="material-analysis" organizationId={organization} requiredColumnKeys={['number']}
      empty={applied.size ? '没有符合条件的解析单' : '暂无解析单'}
      toolbarContent={<Space wrap>
        <Select aria-label="解析视图" options={views} value={view} onChange={value => requestLeave(() => { setView(value); ledger.resetPage(); })} />
        <Input.Search aria-label="搜索物料解析" placeholder="解析编号、来源、料号或供应商" maxLength={160} allowClear onSearch={value => requestLeave(() => { setSearch(value.trim()); ledger.resetPage(); })} />
        <LedgerFilterPopover open={filterOwner === 'toolbar'} trigger={filterTrigger}
          label="解析筛选" count={Object.values(filters).filter(Boolean).length} onOpen={openFilters} onDismiss={restore => dismissFilters('toolbar', restore)}
          onFocus={focusFilters}>
          {filterOwner === 'toolbar' ? filterContents : <span />}
        </LedgerFilterPopover>
        <LedgerRefreshAction loading={ledger.loading} onClick={() => requestLeave(ledger.reload)} />
      </Space>}
      columns={[
        { key: 'number', title: '解析编号', width: 155, render: (_, row) => <Button type="link" onClick={() => requestLeave(() => choose(row.id))}>{row.number}</Button> },
        { key: 'sourceLabel', title: '来源', width: 165, render: (_, row) => row.sourceLabel ? sourceNames[row.sourceDomain] + ' · ' + row.sourceLabel : '—' },
        { key: 'materialCode', title: '物料', width: 180, render: (_, row) => [row.materialCode, row.materialName].filter(Boolean).join(' · ') },
        { key: 'materialBatch', title: '物料批次', width: 125, dataIndex: 'materialBatch' },
        { key: 'supplierName', title: '供应商 / 原厂', width: 185, render: (_, row) => [row.supplierName, row.manufacturer].filter(Boolean).join(' / ') || '—' },
        { key: 'assigneeName', title: '责任 SQE', width: 115, render: (_, row) => row.assigneeName ?? (row.assigneeUserId ? '—' : '未指派') },
        { key: 'status', title: <LedgerFilterHeader aria-label="进度" triggerLabel="按解析进度筛选" active={!!filters.status} expanded={filterOwner === 'status'}
          onOpen={element => openFilters(element, 'status')} wrapTrigger={button => <Popover open={filterOwner === 'status'} trigger="click" placement="bottomLeft"
            content={filterOwner === 'status' ? filterContents : undefined} onOpenChange={next => { if (!next) dismissFilters('status', false); }}
            afterOpenChange={next => { if (next) focusFilters(); }} destroyOnHidden>{button}</Popover>} />, width: 118,
          render: (_, row) => <Tag color={row.overdue ? 'error' : undefined}>{statuses[row.status]}</Tag> },
        { key: 'dueOn', title: '计划完成日期', width: 155, render: (_, row) => <Space wrap>{row.dueOn ?? '—'}{row.overdue && <Tag color="error">已逾期</Tag>}</Space> },
        { key: 'completedAt', title: '实际完成日期', width: 135, render: (_, row) => row.completedAt ? incomingCalendarLabel(row.completedAt) : '—' },
        { key: 'updatedAt', title: '最近更新', width: 118, render: (_, row) => incomingCalendarLabel(row.updatedAt) },
      ]} selectionColumn={selectionColumn} /></div>
    {batchActions}
    <Modal open={!!batchAction} title={batchAction === 'REJECT' ? '批量拒绝物料解析' : '批量终止物料解析'} okText="确认" cancelText="取消" okButtonProps={{ disabled: !batchReason.trim() || batchBusy, loading: batchBusy }} onCancel={() => { if (!batchBusy) setBatchAction(undefined); }} onOk={() => { if (batchAction) void runBatch(batchAction, batchReason).then(completed => { if (completed) setBatchAction(undefined); }); }}><Input.TextArea aria-label="批量操作说明" rows={4} maxLength={2000} value={batchReason} onChange={event => setBatchReason(event.target.value)} placeholder="请输入本次批量操作说明" /></Modal>
    {selected && <Drawer open title={read.data?.number ?? '解析详情'} width="min(760px, 100vw)" onClose={() => requestLeave(() => choose())}>
      {read.loading ? <Spin /> : null}
      <IncomingError error={read.error} retry={read.reload} />
      {read.data && <MaterialAnalysisDetail key={read.data.id + ':' + read.data.version} record={read.data} onChanged={() => { ledger.reload(); read.reload(); }} />}
    </Drawer>}
  </>;
}

type EditFields = Omit<Command, 'expectedVersion' | 'action' | 'organizationId'>;

function MaterialAnalysisDetail({ record, onChanged }: { record: Detail; onChanged: () => void }) {
  const [form] = Form.useForm<EditFields>();
  const [dirty, setDirty] = useState(false);
  const [denied, setDenied] = useState(false);
  const [fileIds, setFileIds] = useState({ photoFileIds: record.photoFileIds, recordFileIds: record.recordFileIds, reportFileIds: record.reportFileIds });
  const [scanning, setScanning] = useState<Record<string, boolean>>({});
  const mutation = useIncomingMutation(() => setDenied(true));
  const canUpdate = record.allowedActions.includes('UPDATE');
  const canComplete = record.allowedActions.includes('COMPLETE');
  const busy = mutation.busy || Object.values(scanning).some(Boolean);
  const setPending = useCallback((key: EvidenceKey, pending: boolean) => {
    setScanning(current => !!current[key] === pending ? current : { ...current, [key]: pending });
  }, []);
  const photoPending = useCallback((pending: boolean) => setPending('photoFileIds', pending), [setPending]);
  const recordPending = useCallback((pending: boolean) => setPending('recordFileIds', pending), [setPending]);
  const reportPending = useCallback((pending: boolean) => setPending('reportFileIds', pending), [setPending]);
  const pendingCallbacks = { photoFileIds: photoPending, recordFileIds: recordPending, reportFileIds: reportPending };
  useUnsavedChanges(dirty || Object.values(scanning).some(Boolean));
  if (denied) return <IncomingError error={mutation.error} />;
  const changeFiles = (key: EvidenceKey, update: (current: string[]) => string[]) => {
    setDirty(true);
    setFileIds(current => ({ ...current, [key]: update(current[key]) }));
  };
  const [path, param] = record.sourceDomain === 'CUSTOMER' && !record.materialId ? ['/app/customer-quality', 'complaintId'] : sourceLocations[record.sourceDomain];
  async function submit(action: Command['action']) {
    const fields = await form.validateFields().catch(() => undefined);
    if (!fields) return;
    const editing = action === 'UPDATE' || action === 'COMPLETE';
    const payload: Command = { organizationId: record.organizationId, action, expectedVersion: record.version, reason: fields.reason,
      ...(editing ? { dueOn: fields.dueOn || undefined, plan: fields.plan, shippedOn: fields.shippedOn || null, trackingNumber: fields.trackingNumber,
        receivedOn: fields.receivedOn || null, expectedResponseOn: fields.expectedResponseOn || null, interimSummary: fields.interimSummary, ...fileIds } : {}),
      ...(action === 'COMPLETE' ? { conclusion: fields.conclusion, conclusionSummary: fields.conclusionSummary, noReportReason: fields.noReportReason } : {}),
    };
    await mutation.run<Detail>(materialAnalysisApi + '/' + record.id, 'PATCH', payload, () => { setDirty(false); onChanged(); });
  }
  return <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
    {record.sourceChanged && <Alert showIcon type="warning" title="原台账已变更，本单保留申请时的信息" />}
    <Descriptions size="small" column={{ xs: 1, sm: 2 }} items={[
      { key: 'source', label: '原单', children: record.sourceId && record.sourceLabel ? <Link to={incomingUrl(path, record.organizationId, new URLSearchParams({ [param]: record.sourceId }))}>{record.sourceLabel}</Link> : '—' },
      { key: 'status', label: '当前进度', children: statuses[record.status] },
      { key: 'due', label: '计划完成日期', children: <Space wrap>{record.dueOn ?? '—'}{record.overdue && <Tag color="error">已逾期</Tag>}</Space> },
      { key: 'completed', label: '实际完成日期', children: record.completedAt ? incomingCalendarLabel(record.completedAt) : '—' },
      { key: 'assignee', label: '责任 SQE', children: record.assigneeName ?? (record.assigneeUserId ? '—' : '未指派') },
      { key: 'material', label: '物料', children: [record.materialCode, record.materialName, record.materialBatch].filter(Boolean).join(' · ') },
      { key: 'facts', label: '失效描述', children: record.defectDescription, span: 2 },
      { key: 'condition', label: '工况与样品数量', children: [record.operatingCondition, record.sampleQuantity].filter(Boolean).join(' · ') || '—', span: 2 },
    ]} />
    <IncomingError error={mutation.error} />
    <Form<EditFields> form={form} layout="vertical" initialValues={record} onValuesChange={() => setDirty(true)} disabled={busy}>
      {canUpdate ? <>
        <Form.Item name="dueOn" label="计划完成日期"><Input type="date" /></Form.Item>
        <Form.Item name="plan" label="解析计划"><Input.TextArea rows={2} maxLength={10000} /></Form.Item>
        <Space wrap align="start">
          <Form.Item name="shippedOn" label="寄出日期"><Input type="date" /></Form.Item>
          <Form.Item name="trackingNumber" label="寄出单号"><Input maxLength={160} /></Form.Item>
          <Form.Item name="receivedOn" label="收件日期"><Input type="date" /></Form.Item>
          <Form.Item name="expectedResponseOn" label="预计回报日期"><Input type="date" /></Form.Item>
        </Space>
        <Form.Item name="interimSummary" label="阶段性结论"><Input.TextArea rows={2} maxLength={10000} /></Form.Item>
      </> : <Descriptions size="small" column={1} items={[
        { key: 'plan', label: '解析计划', children: record.plan ?? '—' },
        { key: 'shipping', label: '样品流转', children: [record.shippedOn, record.trackingNumber, record.receivedOn].filter(Boolean).join(' · ') || '—' },
        { key: 'summary', label: '阶段性结论', children: record.interimSummary ?? '—' },
        { key: 'conclusion', label: '解析结论', children: record.conclusion ? conclusions[record.conclusion] + ' · ' + (record.conclusionSummary ?? '') : '—' },
      ]} />}
      {canComplete && <>
        <Form.Item name="conclusion" label="结论"><Select allowClear options={options(conclusions)} /></Form.Item>
        <Form.Item name="conclusionSummary" label="结论摘要"><Input.TextArea rows={2} maxLength={10000} /></Form.Item>
        <Form.Item name="noReportReason" label="无报告时说明原因"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
      </>}
      {record.allowedActions.some(action => action === 'REJECT' || action === 'WITHDRAW' || action === 'TERMINATE' || action === 'UPDATE') &&
        <Form.Item name="reason" label="操作说明"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>}
    </Form>
    {evidenceFields.map(([key, resourceType, heading]) => <AttachmentPanel key={key} heading={heading} resource={{ resourceId: record.id, resourceType }}
      imagesOnly={key === 'photoFileIds'} readOnly={!canUpdate || mutation.busy} fileIds={fileIds[key]}
      onReady={file => changeFiles(key, current => current.includes(file.id) ? current : [...current, file.id])}
      onRemoved={id => changeFiles(key, current => current.filter(fileId => fileId !== id))}
      onPendingChange={pendingCallbacks[key]} />)}
    <Space wrap>{record.allowedActions.map(action => <Button type={action === 'UPDATE' || action === 'CLAIM' || action === 'ACCEPT' ? 'primary' : 'default'} key={action}
      disabled={busy} loading={mutation.busy} onClick={() => void submit(action)}>{actions[action]}</Button>)}</Space>
    {record.events.length > 0 && <section aria-label="解析流程日志">
      <h3>流程日志</h3>{record.events.map(event => <p key={event.id}>{actions[event.action as Command['action']] ?? event.action} · {new Date(event.createdAt).toLocaleString()}{event.reason ? ' · ' + event.reason : ''}</p>)}
    </section>}
  </Space>;
}
