import type { components } from '@qms/contracts';
import { Alert, Button, Input, Modal, Space } from 'antd';
import { useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { categoryOptions } from '../process-quality/process-ledger';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { LedgerConflicts, LedgerError, ledgerBase, ledgerChanges, ledgerConflicts, scopedLedger, type LedgerConflict, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';
import { useCustomerLedgerWrite } from './customer-ledger-write';

export type LedgerCapabilities = components['schemas']['CustomerLedgerCapabilitiesDto'];
type Maintenance = components['schemas']['CustomerLedgerMaintenanceUpdateDto'];
export type MaintenanceStage = Maintenance['stage'];
export type MaintenanceDraft = Omit<Maintenance, 'stage' | 'organizationId' | 'expectedVersion'>;
type Draft = MaintenanceDraft;

export const maintenanceTitles: Record<MaintenanceStage, string> = { ANALYSIS: '失效分析', RESPONSIBILITY: '责任判断', DISPOSITION: '处置跟进' };
export function responsibilityLabel(value: string | null | undefined) {
  if (value === 'NTF' || value === 'FALSE_POSITIVE') return 'NTF';
  return categoryOptions.find(option => option.value === value)?.label ?? '—';
}
export const customerResponsibilityOptions = [...categoryOptions.filter(option => option.value !== 'FALSE_POSITIVE'), { value: 'NTF', label: 'NTF' }];

function values(record: LedgerDetail, stage: MaintenanceStage): Draft {
  const details = record.maintenance;
  if (stage === 'RESPONSIBILITY') return { responsibilityCategory: String(record.responsibilityCategory) === 'FALSE_POSITIVE' ? 'NTF' : record.responsibilityCategory ?? null };
  if (stage === 'DISPOSITION') return { dispositionNote: details?.dispositionNote ?? null };
  return { analysisUserId: details?.analysisUserId ?? null, analysisNotes: details?.analysisNotes ?? null,
    analysisCompletedOn: details?.analysisCompletedOn ?? null, materialCode: details?.materialCode ?? null, supplierProfileId: details?.supplierProfileId ?? null };
}

export function CustomerLedgerMaintenance({ record, stage, organizationId, allowed, pending, canDispatch, onClose, onDenied, onSaved, refreshDetail }: {
  record: LedgerDetail; stage: MaintenanceStage; organizationId?: string; allowed: boolean; pending: boolean;
  canDispatch: () => boolean; onClose: () => void; onDenied: (cause: unknown) => void; onSaved: (value: LedgerItem) => void;
  refreshDetail: () => Promise<LedgerDetail | undefined>;
}) {
  const writer = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  const [baseline, setBaseline] = useState(() => values(record, stage));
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
  async function refreshVersion() {
    setRefreshing(true);
    try {
      const latest = await refreshDetail();
      if (!latest || writer.signal().aborted) return;
      const server = values(latest, stage);
      setConflicts(ledgerConflicts(baseline, draft, server));
      setDraft({ ...server, ...changes });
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
  return <Modal open title={`编辑${maintenanceTitles[stage]}`} width={700} onCancel={close} closable={!busy} keyboard={!busy} mask={{ closable: !busy }} footer={<div className="qms-dialog-actions">
    <Button disabled={busy} onClick={close}>取消</Button><Button type="primary" aria-label={writer.uncertain ? '核对并重试原请求' : '保存'} loading={writer.busy} disabled={!dirty || !allowed || refreshing || pending || version === undefined || !!conflicts.length && !confirmed} onClick={() => void save()}>{writer.uncertain ? '核对并重试原请求' : '保存'}</Button>
  </div>}>
    <LedgerError cause={error} />
    {review ? <Alert type="warning" title="已刷新服务器版本，草稿保留。请核对后重新保存。" /> : null}
    <LedgerConflicts conflicts={conflicts} confirmed={confirmed} onConfirm={setConfirmed} disabled={locked} />
    {version === undefined ? <Button loading={refreshing} onClick={() => void refreshVersion()}>重试读取最新版本</Button> : null}
    {writer.uncertain ? <Alert type="warning" title="保存结果未知，输入已锁定。重试会核对原请求。" /> : null}
    <CustomerMaintenanceFields stage={stage} draft={draft} locked={locked} organizationId={organizationId} onDenied={onDenied} change={change} />
  </Modal>;
}

export function CustomerMaintenanceFields({ stage, draft, locked, organizationId, onDenied, change }: {
  stage: MaintenanceStage; draft: Draft; locked: boolean; organizationId?: string; onDenied: (cause: unknown) => void;
  change: <Key extends keyof Draft>(key: Key, value: Draft[Key]) => void;
}) {
  function reference(key: 'analysisUserId' | 'materialCode' | 'supplierProfileId', kind: string, label: string) {
    const id = `customer-maintenance-${key}`;
    return <div className="customer-ledger-reference"><label htmlFor={id}>{label}</label><Space.Compact block>
      <SupplierReferenceSelect id={id} path={scopedLedger(`${ledgerBase}/maintenance-options?kind=${kind}`, organizationId)} value={draft[key] ?? undefined} disabled={locked} placeholder={`选择${label}`} onDenied={onDenied} onChange={value => change(key, value)} />
      {draft[key] ? <Button disabled={locked} aria-label={`清除${label}`} onClick={() => change(key, null)}>清除</Button> : null}
    </Space.Compact></div>;
  }
  return <fieldset className="customer-ledger-form" disabled={locked}>
      {stage === 'ANALYSIS' ? <>
        {reference('analysisUserId', 'personnel', '分析人员')}
        <label>分析完成日期<Input aria-label="分析完成日期" type="date" value={draft.analysisCompletedOn ?? ''} onChange={event => change('analysisCompletedOn', event.target.value || null)} /></label>
        {reference('materialCode', 'materials', '失效物料')}
        {reference('supplierProfileId', 'suppliers', '供应商')}
        <label className="customer-ledger-form-wide">分析内容<Input.TextArea aria-label="分析内容" maxLength={10000} rows={4} value={draft.analysisNotes ?? ''} onChange={event => change('analysisNotes', event.target.value || null)} /></label>
      </> : stage === 'RESPONSIBILITY' ? <label>责任类型<select aria-label="责任类型" value={String(draft.responsibilityCategory) === 'FALSE_POSITIVE' ? 'NTF' : draft.responsibilityCategory ?? ''} onChange={event => change('responsibilityCategory', (event.target.value || null) as Draft['responsibilityCategory'])}>
        <option value="">未填写</option>{customerResponsibilityOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      </select></label> : <label className="customer-ledger-form-wide">处置记录<Input.TextArea aria-label="处置记录" maxLength={10000} rows={4} value={draft.dispositionNote ?? ''} onChange={event => change('dispositionNote', event.target.value || null)} /></label>}
  </fieldset>;
}
