import type { components } from '@qms/contracts';
import { Alert, Button, Input, Modal, Select, Space } from 'antd';
import { useState } from 'react';
import { ApiError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { CustomerMaintenanceFields, maintenanceTitles, type MaintenanceDraft, type MaintenanceStage } from './customer-ledger-maintenance';
import { LedgerError, ledgerBase, type LedgerItem } from './customer-ledger-ui';
import { useCustomerLedgerWrite } from './customer-ledger-write';

export type CustomerBatchStage = MaintenanceStage | 'CLOSURE' | 'DELETE';
type BulkMaintenance = components['schemas']['CustomerLedgerBulkMaintenanceDto'];
type DeleteResult = components['schemas']['CustomerLedgerDeleteResultDto'];
const clearableFields = {
  ANALYSIS: [['analysisUserId', '分析人员'], ['analysisCompletedOn', '分析完成日期'], ['materialCode', '失效物料'], ['supplierProfileId', '供应商'], ['analysisNotes', '分析内容'], ['dispositionNote', '旧件处置意见']],
  RESPONSIBILITY: [['responsibilityCategory', '责任类型']],
  DISPOSITION: [['dispositionPlan', '旧件处置方案']],
} as const;

export function CustomerLedgerBatchDialog({ stage, records, single, organizationId, allowed, onClose, onDenied, onRefresh, onSaved }: {
  stage: CustomerBatchStage; records: LedgerItem[]; single?: boolean; organizationId?: string; allowed: boolean;
  onClose: () => void; onDenied: (cause: unknown) => void; onRefresh: () => void; onSaved: (ids: string[]) => void;
}) {
  const [draft, setDraft] = useState<MaintenanceDraft>({});
  const [note, setNote] = useState('');
  const [error, setError] = useState<unknown>();
  const writer = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  const deleting = stage === 'DELETE';
  const closing = stage === 'CLOSURE';
  const changed = Object.keys(draft).length > 0;
  const conflicted = error instanceof ApiError && error.status === 409;
  const locked = writer.busy || writer.uncertain || conflicted || !allowed;
  const canSave = allowed && !conflicted && (deleting || (closing ? !!note.trim() : changed));
  const title = deleting ? '删除客诉台账' : `批量${closing ? '关闭跟进' : maintenanceTitles[stage]}`;
  const clearOptions = stage !== 'DELETE' && stage !== 'CLOSURE' ? clearableFields[stage] : [];
  useUnsavedChanges(changed || !!note || writer.uncertain);
  useNavigationBusy(writer.busy);

  function change<Key extends keyof MaintenanceDraft>(key: Key, value: MaintenanceDraft[Key]) {
    setDraft(previous => {
      const next = { ...previous };
      if (value === null) delete next[key];
      else next[key] = value;
      return next;
    });
  }
  async function save() {
    if (!canSave || writer.busy) return;
    setError(undefined);
    const items = records.map(({ id, version }) => ({ id, expectedVersion: version }));
    try {
      if (deleting) {
        const result = single
          ? await writer.write<DeleteResult>(`${ledgerBase}/${encodeURIComponent(items[0].id)}`, { organizationId, expectedVersion: items[0].expectedVersion }, 'DELETE')
          : await writer.write<DeleteResult>(`${ledgerBase}/bulk-delete`, { organizationId, items }, 'POST');
        onSaved(result.deletedIds);
      } else {
        const body: BulkMaintenance = { organizationId, items, stage, ...(closing ? { note: note.trim() } : draft) };
        const result = await writer.write<components['schemas']['CustomerLedgerBulkMaintenanceResultDto']>(`${ledgerBase}/bulk-maintenance`, body, 'PATCH');
        onSaved(result.updatedIds);
      }
    } catch (cause) {
      if (!writer.signal().aborted) setError(cause);
    }
  }
  const close = () => { if (!writer.busy) requestLeave(onClose, true); };
  return <Modal open title={title} onCancel={close} closable={!writer.busy} keyboard={!writer.busy} mask={{ closable: !writer.busy }}
    footer={<Space wrap><Button disabled={writer.busy} onClick={close}>取消</Button><Button type="primary" danger={deleting} aria-label={writer.uncertain ? '核对并重试原请求' : deleting ? '确认删除' : '保存'} loading={writer.busy} disabled={!canSave} onClick={() => void save()}>{writer.uncertain ? '核对并重试原请求' : deleting ? '确认删除' : '保存'}</Button></Space>}>
    <p>{deleting && single ? `确认删除「${records[0].normalized.defectDescription || '待补正记录'}」？` : `已选择 ${records.length} 条客诉`}</p>
    <LedgerError cause={error} />
    {conflicted ? <Alert type="warning" title="所选记录的状态或版本已变化。" action={<Button onClick={() => requestLeave(onRefresh, true)}>刷新台账并重新选择</Button>} /> : null}
    {writer.uncertain ? <Alert type="warning" title="操作结果未知，重试会核对原请求。" /> : null}
    {closing ? <Input.TextArea aria-label="调查结论 / 关闭结果" placeholder="调查结论 / 关闭结果" rows={4} maxLength={10000} disabled={locked} value={note} onChange={event => setNote(event.target.value)} /> : null}
    {stage !== 'DELETE' && stage !== 'CLOSURE' ? <>
      <CustomerMaintenanceFields stage={stage} draft={draft} locked={locked} organizationId={organizationId} onDenied={onDenied} change={change} />
      <Select mode="multiple" aria-label="清空指定字段" placeholder="清空指定字段" style={{ width: '100%' }} disabled={locked}
        options={clearOptions.map(([value, label]) => ({ value, label, disabled: draft[value] !== undefined && draft[value] !== null }))}
        value={clearOptions.filter(([key]) => draft[key] === null).map(([key]) => key)}
        onChange={(keys: (keyof MaintenanceDraft)[]) => setDraft(previous => {
          const next = { ...previous };
          for (const [key] of clearOptions) {
            if (keys.includes(key)) next[key] = null;
            else if (next[key] === null) delete next[key];
          }
          return next;
        })} />
    </> : null}
  </Modal>;
}
