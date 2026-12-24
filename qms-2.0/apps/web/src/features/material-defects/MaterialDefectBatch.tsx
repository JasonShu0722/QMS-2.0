import type { components } from '@qms/contracts';
import { Alert, Button, Space } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../api/client';
import { useNavigationGuard } from '../../layouts/UnsavedChanges';
import { ledgerSelectionColumn } from '../../ui/ledger/SelectionColumn';
import { CustomerLedgerBatchDialog, type CustomerBatchStage } from '../customer-quality/CustomerLedgerBatchDialog';
import { maintenanceTitles } from '../customer-quality/customer-ledger-maintenance';
import { ledgerBase, type LedgerItem } from '../customer-quality/customer-ledger-ui';
import { boardLabels, maintenanceLimit, materialEntryLabel, ProcessDefectBoardDialog, type MaintenanceBoard } from '../process-quality/ProcessDefectBoardDialog';
import { IncomingBatchDialog } from '../supplier-incoming/IncomingBatchActions';
import { incomingApi, incomingUrl } from '../supplier-incoming/incomingRoutes';
import { IncomingError, useIncomingGrants, useIncomingRead, useIncomingScope } from '../supplier-incoming/incomingUi';

type Schemas = components['schemas'];
type LedgerRow = Schemas['MaterialDefectLedgerItemDto'];
type Row = LedgerRow | Schemas['MaterialDefectEightDItemDto'];
type Process = Schemas['ProcessDefectDetailDto'];
type Target = { source: 'PROCESS'; board: MaintenanceBoard; records: Process[]; materialEntry?: boolean }
  | { source: 'CUSTOMER'; stage: CustomerBatchStage; records: LedgerItem[] }
  | { source: 'INCOMING'; records: LedgerRow[] };
type Options = { rows: Row[]; enabled: boolean; scope: string; organizationId?: string; refreshing: boolean; reload: () => void };
const processPath = '/api/v1/process-quality/defects';
const incomingPath = incomingApi + '/defects';
const dispositions = [
  { value: 'OPEN', label: '待处置' }, { value: 'CONCESSION', label: '让步接收' }, { value: 'RETURN', label: '退货' },
  { value: 'SORT', label: '挑选' }, { value: 'SCRAP', label: '报废' }, { value: 'CLOSED', label: '关闭' },
] satisfies { value: Schemas['IncomingBulkDispositionDto']['disposition']; label: string }[];
const keyFor = (row: LedgerRow) => row.source + ':' + row.id;

export function useMaterialDefectBatch({ rows, enabled, scope, organizationId, refreshing, reload }: Options) {
  const { organization, userId } = useIncomingScope();
  const process = useIncomingRead<Schemas['ProcessLedgerWorkflowCapabilitiesDto']>(enabled ? incomingUrl('/api/v1/process-quality/ledger-workflow-configuration/capabilities', organizationId) : undefined, true);
  const customer = useIncomingRead<Schemas['CustomerLedgerCapabilitiesDto']>(enabled ? incomingUrl(ledgerBase + '/capabilities', organizationId) : undefined, true);
  const incoming = useIncomingRead<Schemas['IncomingDefectCapabilitiesDto']>(enabled ? incomingUrl(incomingPath + '/capabilities', organizationId) : undefined, true);
  const grants = useIncomingGrants(organizationId, enabled, true);
  const [selection, setSelection] = useState<{ scope: string; items: Map<string, number> }>({ scope, items: new Map() });
  const [target, setTarget] = useState<Target>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();
  const request = useRef<AbortController>(undefined);
  const requestLeave = useNavigationGuard();
  useEffect(() => () => request.current?.abort(), []);
  const boards = (process.data?.boards ?? []).filter((board): board is MaintenanceBoard => board !== 'REGISTRATION');
  const stages = (customer.data?.stages ?? []).filter(stage => stage !== 'REGISTRATION');
  const canIncoming = incoming.data?.canBulkDisposition === true;
  const visible = rows.filter((row): row is LedgerRow => !('sources' in row)).filter(row =>
    row.source === 'PROCESS' ? boards.length > 0 && !!organization : row.source === 'CUSTOMER' ? stages.length > 0 : canIncoming);
  const selected = selection.scope === scope ? visible.filter(row => selection.items.get(keyFor(row)) === row.version) : [];
  const locked = loading || refreshing || !!target;
  const select = (items: LedgerRow[]) => requestLeave(() => setSelection({ scope, items: new Map(items.map(row => [keyFor(row), row.version])) }));
  const selectionColumn = enabled && (boards.length || stages.length || canIncoming) ? ledgerSelectionColumn<Row>({
    label: '选择', all: { label: '选择当前页', checked: !!visible.length && selected.length === visible.length,
      indeterminate: !!selected.length && selected.length < visible.length, disabled: locked || !visible.length,
      onChange: checked => select(checked ? visible : []) },
    row: row => ({ label: '选择 ' + ('sources' in row ? row.reportNumber : row.sourceNumber ?? row.description ?? keyFor(row)),
      checked: !('sources' in row) && selected.includes(row), disabled: locked || 'sources' in row || !visible.includes(row),
      onChange: checked => { if (!('sources' in row)) select(checked ? [...selected, row] : selected.filter(item => item !== row)); } }),
  }) : undefined;
  const close = () => setTarget(undefined);
  const committed = () => { close(); setError(undefined); setSelection({ scope, items: new Map() }); reload(); };
  const denied = () => { committed(); process.reload(); customer.reload(); incoming.reload(); grants.reload(); };
  async function prepare(source: 'PROCESS' | 'CUSTOMER', action: MaintenanceBoard | CustomerBatchStage, items: LedgerRow[], materialEntry = false) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setLoading(true);
    try {
      if (source === 'PROCESS') {
        const records = await readRows<Process>(processPath, items, organizationId, controller.signal);
        if (!controller.signal.aborted) setTarget({ source, board: action as MaintenanceBoard, records, materialEntry });
      } else {
        const records = await readRows<LedgerItem>(ledgerBase, items, organizationId, controller.signal);
        if (!controller.signal.aborted) setTarget({ source, stage: action as CustomerBatchStage, records });
      }
    } catch (cause) { if (!controller.signal.aborted) setError(cause); }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }
  const processSelection = selected.filter(row => row.source === 'PROCESS');
  const customerSelection = selected.filter(row => row.source === 'CUSTOMER');
  const incomingSelection = selected.filter(row => row.source === 'INCOMING');
  const canReadSuppliers = grants.has('supplier-quality:profiles:read');
  const actions = selected.length ? <div className="qms-ledger__floating-actions" role="toolbar" aria-label="一元表批量维护">
    <span role="status">已选 {selected.length} 条</span><Button disabled={locked} onClick={() => select([])}>取消选择</Button>
    {processSelection.length ? <Space wrap><span>制程 {processSelection.length} 条</span>{boards.filter(board => board !== 'MATERIAL_REVIEW' || processSelection.some(row => row.materials.some(material => material.sqeUserId === userId))).map(board =>
      <Button key={board} disabled={locked || processSelection.length > maintenanceLimit} onClick={() => requestLeave(() => { void prepare('PROCESS', board, processSelection); })}>{boardLabels[board]}</Button>)}
      {boards.includes('RESPONSIBILITY') ? <Button disabled={locked || processSelection.length > maintenanceLimit}
        onClick={() => requestLeave(() => { void prepare('PROCESS', 'RESPONSIBILITY', processSelection, true); })}>{materialEntryLabel}</Button> : null}
      {processSelection.length > maintenanceLimit ? <span>制程最多选择 {maintenanceLimit} 条</span> : null}</Space> : null}
    {customerSelection.length ? <Space wrap><span>客诉 {customerSelection.length} 条</span>{stages.map(stage =>
      <Button key={stage} disabled={locked} onClick={() => requestLeave(() => { void prepare('CUSTOMER', stage, customerSelection); })}>{stage === 'CLOSURE' ? '关闭跟进' : maintenanceTitles[stage]}</Button>)}</Space> : null}
    {incomingSelection.length ? <Button disabled={locked} onClick={() => requestLeave(() => setTarget({ source: 'INCOMING', records: incomingSelection }))}>来料批量处置（{incomingSelection.length}）</Button> : null}
  </div> : null;
  const dialog = target?.source === 'PROCESS' && organization && boards.includes(target.board) ? <ProcessDefectBoardDialog {...target} organizationId={organization} userId={userId}
    canReadSuppliers={canReadSuppliers} suppliers={canReadSuppliers ? target.records.flatMap(record => record.supplierReferences ?? []) : []} onClose={close} onSaved={committed} onDenied={denied} />
    : target?.source === 'CUSTOMER' && target.stage !== 'DELETE' && stages.includes(target.stage) ? <CustomerLedgerBatchDialog {...target} organizationId={organizationId}
      allowed onClose={close} onSaved={committed} onDenied={denied} onRefresh={committed} />
    : target?.source === 'INCOMING' && canIncoming ? <IncomingBatchDialog path={incomingPath} organizationId={organizationId}
      items={target.records.map(row => ({ id: row.id, expectedVersion: row.version }))} dispositions={dispositions} close={close} onDenied={denied} onChanged={committed} /> : null;
  return { selectionColumn, actions, dialog, locked, feedback: error ? <IncomingError error={error} retry={committed} fallback="无法读取所选原单，请刷新后重试" /> : null };
}

async function readRows<Detail extends { id: string; version: number }>(path: string, items: LedgerRow[], organizationId: string | undefined, signal: AbortSignal) {
  const records: Detail[] = [];
  for (let offset = 0; offset < items.length; offset += 8) {
    const chunk = items.slice(offset, offset + 8);
    const values = await Promise.all(chunk.map(row => apiRequest<Detail>(incomingUrl(path + '/' + row.id, organizationId), { signal })));
    if (values.some((value, index) => value.id !== chunk[index].id || value.version !== chunk[index].version)) throw new Error('台账有更新，请刷新后重新选择。');
    records.push(...values);
  }
  return records;
}
