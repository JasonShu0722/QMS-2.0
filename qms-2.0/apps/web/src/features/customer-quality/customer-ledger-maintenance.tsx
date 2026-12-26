import type { components } from '@qms/contracts';
import { Alert, Button, Input, Modal, Space } from 'antd';
import { useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { categoryOptions } from '../process-quality/process-ledger';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { analysisStatusLabel, LedgerConflicts, LedgerError, ledgerBase, ledgerChanges, ledgerConflicts, scopedLedger, type LedgerConflict, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';
import { useCustomerLedgerWrite } from './customer-ledger-write';

export type LedgerCapabilities = components['schemas']['CustomerLedgerCapabilitiesDto'];
type Maintenance = components['schemas']['CustomerLedgerMaintenanceUpdateDto'];
export type MaintenanceStage = Maintenance['stage'];
export type MaintenanceDraft = Omit<Maintenance, 'stage' | 'organizationId' | 'expectedVersion'>;
type Draft = MaintenanceDraft;

export const maintenanceTitles: Record<MaintenanceStage, string> = { ANALYSIS: '失效分析', RESPONSIBILITY: '责任判断', DISPOSITION: '处置跟进' };
export function responsibilityLabel(value: string | null | undefined) {
  if (value === 'NTF' || value === 'FALSE_POSITIVE') return 'NTF';
  return customerResponsibilityOptions.find(option => option.value === value)?.label ?? '—';
}
export const customerResponsibilityOptions = [...categoryOptions.filter(option => option.value !== 'FALSE_POSITIVE'), { value: 'NTF', label: 'NTF' }, { value: 'CUSTOMER', label: '客户责任' }, { value: 'OTHER', label: '其他' }];

function values(record: LedgerDetail, stage: MaintenanceStage, analysisRecord = false): Draft {
  const details = record.maintenance;
  if (stage === 'RESPONSIBILITY') return { responsibilityCategory: String(record.responsibilityCategory) === 'FALSE_POSITIVE' ? 'NTF' : record.responsibilityCategory ?? null, responsibleDepartmentId: details?.responsibleDepartmentId ?? null };
  if (stage === 'DISPOSITION') return { dispositionNote: details?.dispositionNote ?? null, dispositionPlan: details?.dispositionPlan ?? null, returnedOn: details?.returnedOn ?? null };
  if (analysisRecord) return { analysisUserId: details?.analysisUserId ?? null, analysisNotes: details?.analysisNotes ?? null, analysisCompletedOn: details?.analysisCompletedOn ?? null,
    analysisPriority: details?.analysisPriority ?? null, analysisDueOn: details?.analysisDueOn ?? null, pcbaNumber: details?.pcbaNumber ?? null,
    analysisStatus: record.analysisStatus === 'COMPLETED' ? 'COMPLETED' : undefined };
  return { analysisUserId: details?.analysisUserId ?? null, analysisNotes: details?.analysisNotes ?? null,
    analysisCompletedOn: details?.analysisCompletedOn ?? null, materialCode: details?.materialCode ?? null, supplierProfileId: details?.supplierProfileId ?? null };
}

function maintenanceReferenceName(record: LedgerDetail, field: string, value: unknown) {
  const details = record.maintenance;
  if (!value || !details) return undefined;
  if (field === 'analysisUserId' && details.analysisUserId === value) return details.analysisUserName ?? undefined;
  if (field === 'responsibleDepartmentId' && details.responsibleDepartmentId === value) return details.responsibleDepartmentName ?? undefined;
  if (field === 'supplierProfileId' && details.supplierProfileId === value) return details.supplierName ?? undefined;
  return undefined;
}

export function CustomerLedgerMaintenance({ record, stage, organizationId, allowed, pending, canDispatch, onClose, onDenied, onSaved, refreshDetail, analysisRecord = false }: {
  record: LedgerDetail; stage: MaintenanceStage; organizationId?: string; allowed: boolean; pending: boolean;
  canDispatch: () => boolean; onClose: () => void; onDenied: (cause: unknown) => void; onSaved: (value: LedgerItem) => void;
  refreshDetail: () => Promise<LedgerDetail | undefined>; analysisRecord?: boolean;
}) {
  const writer = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  const [baseline, setBaseline] = useState(() => values(record, stage, analysisRecord));
  const baselineRecord = useRef(record);
  const selectedReferenceNames = useRef(new Map<string, Map<string, string>>());
  const [draft, setDraft] = useState(baseline);
  const [version, setVersion] = useState<number | undefined>(record.version);
  const [error, setError] = useState<unknown>();
  const [refreshing, setRefreshing] = useState(false);
  const [review, setReview] = useState(false);
  const [conflicts, setConflicts] = useState<LedgerConflict[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const dispatch = useRef(canDispatch); dispatch.current = canDispatch;
  const changes = ledgerChanges(baseline, draft);
  const dirty = Object.keys(changes).length > 0;
  const busy = writer.busy || refreshing;
  const locked = busy || writer.uncertain || !allowed;
  useUnsavedChanges(dirty || writer.uncertain);
  useNavigationBusy(busy);

  function change<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft(previous => ({ ...previous, [key]: value }));
    setConfirmed(false);
  }
  function rememberReference(field: string, id: string, label: string) {
    const names = selectedReferenceNames.current.get(field) ?? new Map<string, string>();
    names.set(id, label);
    selectedReferenceNames.current.set(field, names);
  }
  function selectedReferenceName(field: string, value: unknown) {
    return typeof value === 'string' ? selectedReferenceNames.current.get(field)?.get(value) : undefined;
  }
  async function refreshVersion() {
    setRefreshing(true);
    try {
      const latest = await refreshDetail();
      if (!latest || writer.signal().aborted) return;
      const server = values(latest, stage, analysisRecord);
      const old = baselineRecord.current;
      setConflicts(ledgerConflicts(baseline, draft, server).map(conflict => ({ ...conflict, labels: {
        before: maintenanceReferenceName(old, conflict.field, conflict.before) ?? selectedReferenceName(conflict.field, conflict.before),
        latest: maintenanceReferenceName(latest, conflict.field, conflict.latest) ?? selectedReferenceName(conflict.field, conflict.latest),
      } })));
      setDraft({ ...server, ...changes });
      baselineRecord.current = latest;
      setBaseline(server); setVersion(latest.version); setConfirmed(false); setReview(true);
    } catch (cause) {
      if (!writer.signal().aborted) setError(cause);
    } finally {
      if (!writer.signal().aborted) setRefreshing(false);
    }
  }
  async function save() {
    if (version === undefined || !dirty || busy || pending || !allowed || (conflicts.length && !confirmed)) return;
    setError(undefined);
    try {
      const body: Maintenance = { organizationId, expectedVersion: version, stage, ...changes };
      const result = await writer.write<LedgerItem>(`${ledgerBase}/${record.id}/maintenance`, body, 'PUT', () => dispatch.current());
      onSaved(result);
    } catch (cause) {
      if (writer.signal().aborted) return;
      setError(cause);
      if (cause instanceof ApiError && cause.code === 'CONCURRENCY_CONFLICT') {
        setVersion(undefined);
        await refreshVersion();
      }
    }
  }
  const close = () => { if (!busy) requestLeave(onClose, true); };
  return <Modal open title={analysisRecord ? '编辑客诉解析' : `编辑${maintenanceTitles[stage]}`} width={700} onCancel={close} closable={!busy} keyboard={!busy} mask={{ closable: !busy }} footer={<div className="qms-dialog-actions">
    <Button disabled={busy} onClick={close}>取消</Button><Button type="primary" aria-label={writer.uncertain ? '核对并重试原请求' : '保存'} loading={writer.busy} disabled={!dirty || !allowed || refreshing || pending || version === undefined || !!conflicts.length && !confirmed} onClick={() => void save()}>{writer.uncertain ? '核对并重试原请求' : '保存'}</Button>
  </div>}>
    <LedgerError cause={error} />
    {review ? <Alert type="warning" title="已刷新服务器版本，草稿保留。请核对后重新保存。" /> : null}
    <LedgerConflicts conflicts={conflicts.map(conflict => {
      const local = draft[conflict.field as keyof Draft];
      return { ...conflict, local, labels: { ...conflict.labels, local: selectedReferenceName(conflict.field, local) ?? maintenanceReferenceName(record, conflict.field, local) } };
    })} confirmed={confirmed} onConfirm={setConfirmed} disabled={locked} />
    {version === undefined ? <Button loading={refreshing} onClick={() => void refreshVersion()}>重试读取最新版本</Button> : null}
    {writer.uncertain ? <Alert type="warning" title="保存结果未知，输入已锁定。重试会核对原请求。" /> : null}
    <CustomerMaintenanceFields stage={stage} draft={draft} locked={locked} organizationId={organizationId} onDenied={onDenied} change={change} onReferenceSelected={rememberReference} analysisRecord={analysisRecord} analysisStatus={record.analysisStatus} />
  </Modal>;
}

export function CustomerMaintenanceFields({ stage, draft, locked, organizationId, onDenied, change, onReferenceSelected, analysisRecord = false, analysisStatus }: {
  stage: MaintenanceStage; draft: Draft; locked: boolean; organizationId?: string; onDenied: (cause: unknown) => void;
  change: <Key extends keyof Draft>(key: Key, value: Draft[Key]) => void; analysisRecord?: boolean; analysisStatus?: LedgerItem['analysisStatus'];
  onReferenceSelected?: (field: string, id: string, label: string) => void;
}) {
  function reference(key: 'analysisUserId' | 'materialCode' | 'supplierProfileId' | 'responsibleDepartmentId', kind: string, label: string) {
    const id = `customer-maintenance-${key}`;
    return <div className="customer-ledger-reference"><label htmlFor={id}>{label}</label><Space.Compact block>
      <SupplierReferenceSelect id={id} path={scopedLedger(`${ledgerBase}/maintenance-options?kind=${kind}`, organizationId)} value={draft[key] ?? undefined} disabled={locked} placeholder={`选择${label}`} onDenied={onDenied} onChange={value => change(key, value)}
        onSelectOption={onReferenceSelected && (option => onReferenceSelected(key, option.id, option.label))} />
      {draft[key] ? <Button disabled={locked} aria-label={`清除${label}`} onClick={() => change(key, null)}>清除</Button> : null}
    </Space.Compact></div>;
  }
  return <fieldset className="customer-ledger-form" disabled={locked}>
      {stage === 'ANALYSIS' ? <>
        {reference('analysisUserId', 'personnel', analysisRecord ? 'FAE 解析人员' : '分析人员')}
        {analysisRecord && <>
          <label>解析状态<select aria-label="解析状态" value={draft.analysisStatus ?? ''} disabled={analysisStatus === 'COMPLETED'}
            onChange={event => change('analysisStatus', event.target.value === 'COMPLETED' ? 'COMPLETED' : undefined)}>
            {analysisStatus !== 'COMPLETED' && <option value="">{analysisStatusLabel(analysisStatus)}</option>}<option value="COMPLETED">解析完成</option>
          </select></label>
          <label>解析优先级<select value={draft.analysisPriority ?? ''} aria-label="解析优先级" onChange={event => change('analysisPriority', (event.target.value || null) as Draft['analysisPriority'])}>
            <option value="">未填写</option><option value="NORMAL">普通</option><option value="URGENT">紧急</option>
          </select></label>
          <label>要求完成日期<Input aria-label="要求完成日期" type="date" value={draft.analysisDueOn ?? ''} onChange={event => change('analysisDueOn', event.target.value || null)} /></label>
        </>}
        <label>{analysisRecord ? '解析完成日期' : '分析完成日期'}<Input aria-label={analysisRecord ? '解析完成日期' : '分析完成日期'} type="date" value={draft.analysisCompletedOn ?? ''} onChange={event => change('analysisCompletedOn', event.target.value || null)} /></label>
        {analysisRecord ? <label>PCBA 编号<Input aria-label="PCBA 编号" maxLength={200} value={draft.pcbaNumber ?? ''} onChange={event => change('pcbaNumber', event.target.value || null)} /></label> : <>
          {reference('materialCode', 'materials', '失效物料')}{reference('supplierProfileId', 'suppliers', '供应商')}
        </>}
        <label className={analysisRecord ? undefined : 'customer-ledger-form-wide'}>分析内容<Input.TextArea aria-label="分析内容" maxLength={10000} rows={4} value={draft.analysisNotes ?? ''} onChange={event => change('analysisNotes', event.target.value || null)} /></label>
      </> : stage === 'RESPONSIBILITY' ? <><label>责任类型<select aria-label="责任类型" value={String(draft.responsibilityCategory) === 'FALSE_POSITIVE' ? 'NTF' : draft.responsibilityCategory ?? ''} onChange={event => change('responsibilityCategory', (event.target.value || null) as Draft['responsibilityCategory'])}>
        <option value="">未填写</option>{customerResponsibilityOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select></label>{reference('responsibleDepartmentId', 'departments', '责任部门')}</> : <>
        <label className="customer-ledger-form-wide">旧件处置意见<Input.TextArea aria-label="旧件处置意见" maxLength={10000} rows={3} value={draft.dispositionNote ?? ''} onChange={event => change('dispositionNote', event.target.value || null)} /></label>
        <label className="customer-ledger-form-wide">旧件处置方案<Input.TextArea aria-label="旧件处置方案" maxLength={10000} rows={3} value={draft.dispositionPlan ?? ''} onChange={event => change('dispositionPlan', event.target.value || null)} /></label>
        <label>故障件退库日期<Input aria-label="故障件退库日期" type="date" value={draft.returnedOn ?? ''} onChange={event => change('returnedOn', event.target.value || null)} /></label>
      </>}
  </fieldset>;
}
