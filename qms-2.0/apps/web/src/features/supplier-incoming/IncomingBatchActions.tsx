import type { components } from '@qms/contracts';
import { Button, Modal, Select } from 'antd';
import { useState } from 'react';
import { ApiError } from '../../api/client';
import { useNavigationGuard } from '../../layouts/UnsavedChanges';
import { ledgerSelectionColumn } from '../../ui/ledger/SelectionColumn';
import { IncomingError, useIncomingMutation } from './incomingUi';

type Schemas = components['schemas'];
type Target = Schemas['IncomingBulkDeleteDto']['items'][number];
type Disposition = Schemas['IncomingBulkDispositionDto']['disposition'];
type Versioned = { id: string; version: number };

export function useIncomingBatchActions<Row extends Versioned>({ path, organizationId, scope, rows, disabled, canDelete, label, dispositions, onDenied, onChanged }: {
  path: string;
  organizationId?: string;
  scope: string;
  rows: Row[];
  disabled?: boolean;
  canDelete: boolean;
  label: (row: Row) => string;
  dispositions?: { value: Disposition; label: string }[];
  onDenied: () => void;
  onChanged: (ids: string[], deleted: boolean) => void;
}) {
  const requestLeave = useNavigationGuard();
  const [selection, setSelection] = useState<{ scope: string; versions: Map<string, number> }>({ scope, versions: new Map() });
  const [dialog, setDialog] = useState<{ scope: string; mode: 'delete' | 'disposition'; items: Target[]; label?: string }>();
  if (selection.scope !== scope) setSelection({ scope, versions: new Map() });
  if (dialog && dialog.scope !== scope) setDialog(undefined);
  const activeDialog = dialog?.scope === scope ? dialog : undefined;
  const enabled = canDelete || !!dispositions;
  const visible = rows.filter(row => Number.isInteger(row.version) && row.version > 0);
  const selected = selection.scope === scope ? visible.filter(row => selection.versions.get(row.id) === row.version) : [];
  const locked = disabled || !!activeDialog;
  const clear = () => setSelection({ scope, versions: new Map() });
  const select = (next: Row[]) => setSelection({ scope, versions: new Map(next.map(row => [row.id, row.version])) });
  function open(mode: 'delete' | 'disposition', targets = selected) {
    if (locked || !targets.length || mode === 'delete' && !canDelete || mode === 'disposition' && !dispositions) return;
    requestLeave(() => setDialog({ scope, mode, items: targets.map(row => ({ id: row.id, expectedVersion: row.version })), label: targets.length === 1 ? label(targets[0]) : undefined }));
  }
  const selectionColumn = enabled ? ledgerSelectionColumn<Row>({
    label: '选择',
    all: {
      label: '选择当前页', checked: !!visible.length && visible.length === selected.length,
      indeterminate: !!selected.length && selected.length < visible.length, disabled: locked || !visible.length,
      onChange: checked => requestLeave(() => select(checked ? visible : [])),
    },
    row: record => ({
      label: `选择 ${label(record)}`, checked: selected.includes(record), disabled: locked || !visible.includes(record),
      onChange: checked => requestLeave(() => select(checked ? [...selected, record] : selected.filter(row => row.id !== record.id))),
    }),
  }) : undefined;
  return {
    selectionColumn, selected, clear, locked: !!activeDialog, deleteRow: (row: Row) => open('delete', [row]),
    actions: enabled && selected.length ? <div className="qms-ledger__floating-actions" role="toolbar" aria-label="台账批量操作">
      <span role="status">已选 {selected.length} 条</span>
      <Button disabled={locked} onClick={clear}>取消选择</Button>
      {dispositions ? <Button disabled={locked} onClick={() => open('disposition')}>批量处置</Button> : null}
      {canDelete ? <Button danger disabled={locked} onClick={() => open('delete')}>删除所选</Button> : null}
    </div> : null,
    dialog: activeDialog && (activeDialog.mode === 'delete' ? canDelete : !!dispositions) ? <IncomingBatchDialog key={scope} path={path} organizationId={organizationId} items={activeDialog.items} label={activeDialog.label}
      dispositions={activeDialog.mode === 'disposition' ? dispositions : undefined} close={() => setDialog(undefined)} onDenied={() => { setDialog(undefined); clear(); onDenied(); }}
      onChanged={(ids, deleted) => { setDialog(undefined); clear(); onChanged(ids, deleted); }} /> : null,
  };
}

export function IncomingBatchDialog({ path, organizationId, items, label, dispositions, close, onDenied, onChanged }: {
  path: string; organizationId?: string; items: Target[]; label?: string; dispositions?: { value: Disposition; label: string }[];
  close: () => void; onDenied: () => void; onChanged: (ids: string[], deleted: boolean) => void;
}) {
  const [disposition, setDisposition] = useState<Disposition>();
  const [submitted, setSubmitted] = useState(false);
  const mutation = useIncomingMutation(onDenied);
  const stale = mutation.error instanceof ApiError && [404, 409].includes(mutation.error.status ?? 0);
  const title = dispositions ? '批量处置' : '删除台账';
  function confirm() {
    if (stale) { onChanged([], false); return; }
    setSubmitted(true);
    const input: Schemas['IncomingBulkDeleteDto'] = { organizationId, items };
    if (dispositions) {
      if (!disposition) return;
      void mutation.run<Schemas['IncomingDefectDto'][]>(`${path}/bulk-disposition`, 'POST', { ...input, disposition } satisfies Schemas['IncomingBulkDispositionDto'], result => onChanged(result.map(row => row.id), false));
    } else {
      void mutation.run<Schemas['IncomingBulkDeleteResultDto']>(`${path}/bulk-delete`, 'POST', input, result => onChanged(result.deletedIds, true));
    }
  }
  return <Modal open title={title} onCancel={close} closable={!mutation.busy} keyboard={!mutation.busy} mask={{ closable: !mutation.busy }}
    cancelButtonProps={{ disabled: mutation.busy }} okButtonProps={{ danger: !dispositions && !stale, disabled: !!dispositions && !disposition }}
    confirmLoading={mutation.busy} okText={stale ? '刷新列表' : mutation.error ? '重试原请求' : dispositions ? '保存处置' : '确认删除'} onOk={confirm}>
    <IncomingError error={mutation.error} />
    <p>{dispositions ? `为 ${items.length} 条来料不良记录设置处置。` : label ? `确认删除「${label}」？` : `确认删除 ${items.length} 条台账记录？`}</p>
    {dispositions ? <Select aria-label="批量处置类型" className="supplier-incoming-batch-select" options={dispositions} value={disposition} onChange={setDisposition} disabled={submitted} /> : null}
  </Modal>;
}
