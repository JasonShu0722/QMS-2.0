import type { components } from '@qms/contracts';
import { Alert, Button, Input, Modal, Space } from 'antd';
import { useRef, useState } from 'react';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { FailureMaterialRow } from '../../ui/FailureMaterialRow';
import { MaterialAnalysisSourceActions } from '../material-analysis/MaterialAnalysisSourceActions';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { LedgerError, ledgerBase, scopedLedger, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';
import { useCustomerLedgerWrite } from './customer-ledger-write';

type Material = components['schemas']['CustomerFailureMaterialDto'];
type MaterialInput = components['schemas']['CustomerFailureMaterialWriteDto'];
type Target = { draft: MaterialInput; removing?: boolean; version: number };

function input(material: Material): MaterialInput {
  const { id, materialCode, supplierProfileId, manufacturer, failurePosition, notes } = material;
  return { id, materialCode, supplierProfileId: supplierProfileId ?? null, manufacturer, failurePosition: failurePosition ?? null, notes: notes ?? null };
}

export function CustomerFailureMaterials({ record, organizationId, canEdit, canLaunch, onDenied, onSaved, refreshDetail }: {
  record: LedgerDetail; organizationId?: string; canEdit: boolean; canLaunch: boolean;
  onDenied: (cause: unknown) => void; onSaved: (value: LedgerItem) => void; refreshDetail: () => Promise<LedgerDetail | undefined>;
}) {
  const materials = record.maintenance?.materials ?? [];
  const writer = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  const live = useRef(canEdit); live.current = canEdit;
  const [target, setTarget] = useState<Target>();
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>();
  const [refreshing, setRefreshing] = useState(false);
  useUnsavedChanges(dirty || writer.uncertain);
  useNavigationBusy(writer.busy || refreshing);
  const busy = writer.busy || refreshing;
  const frozen = busy || writer.uncertain || !canEdit;
  const conflicted = !!target && target.version !== record.version;
  const rowMissing = !!target?.draft.id && !materials.some(material => material.id === target.draft.id);
  const saveLabel = writer.uncertain ? '核对并重试原请求' : target?.removing ? '确认移除' : '保存';
  const reference = (kind: string) => scopedLedger(ledgerBase + '/maintenance-options?kind=' + kind, organizationId);

  function open(material?: Material, removing = false) {
    requestLeave(() => {
      writer.discard(); setError(undefined); setDirty(false);
      setTarget({ draft: material ? input(material) : { materialCode: '' }, removing, version: record.version });
    });
  }
  function close() {
    if (!busy) requestLeave(() => { writer.discard(); setTarget(undefined); setDirty(false); }, true);
  }
  function change(update: Partial<MaterialInput>) {
    setDirty(true);
    setTarget(current => current ? { ...current, draft: { ...current.draft, ...update } } : current);
  }
  async function refresh() {
    setRefreshing(true);
    try { await refreshDetail(); }
    catch (cause) { if (!writer.signal().aborted) setError(cause); }
    finally { if (!writer.signal().aborted) setRefreshing(false); }
  }
  async function save() {
    if (!target || !target.draft.materialCode.trim() || !live.current || busy || conflicted || rowMissing) return;
    const draft = { ...target.draft, materialCode: target.draft.materialCode.trim() };
    const next = materials.flatMap(material => material.id !== draft.id ? [input(material)] : target.removing ? [] : [draft]);
    if (!draft.id) next.push(draft);
    setError(undefined);
    try {
      const value = await writer.write<LedgerItem>(ledgerBase + '/' + record.id + '/maintenance', {
        organizationId, expectedVersion: target.version, stage: 'ANALYSIS', materials: next,
      }, 'PUT', () => live.current);
      setDirty(false); setTarget(undefined); onSaved(value);
    } catch (cause) { if (!writer.signal().aborted) setError(cause); }
  }

  return <>
    {materials.map(material => <FailureMaterialRow key={material.id}
      separateActions summary={<dl className="qms-failure-material-row__facts">
        <div><dt>物料编码</dt><dd>{material.materialCode}</dd></div>
        <div><dt>物料名称</dt><dd>{material.materialName || '—'}</dd></div>
        <div><dt>供应商</dt><dd>{material.supplierName || '—'}</dd></div>
        <div><dt>原厂</dt><dd>{material.manufacturer || '—'}</dd></div>
        <div><dt>失效位号</dt><dd>{material.failurePosition || '—'}</dd></div>
        {material.notes && <div className="qms-failure-material-row__wide"><dt>备注</dt><dd>{material.notes}</dd></div>}
      </dl>}
      actions={<>
        {canEdit && <><Button size="small" disabled={!!target} aria-label={'编辑物料 ' + material.materialCode} onClick={() => open(material)}>编辑</Button>
          <Button size="small" disabled={!!target} aria-label={'移除物料 ' + material.materialCode} onClick={() => open(material, true)}>移除</Button></>}
        {!record.archived && <MaterialAnalysisSourceActions key={record.version + ':' + material.id} sourceDomain="CUSTOMER" sourceId={record.id}
          materialId={material.id} materialLabel={material.materialCode} organizationId={organizationId} disabled={!canLaunch || !!target} />}
      </>} />)}
    {!materials.length && <p className="customer-ledger-raw">暂无失效物料</p>}
    {canEdit && <Button size="small" className="customer-failure-add" disabled={!!target || materials.length >= 100} onClick={() => open()}>新增失效物料</Button>}
    {target && <Modal open title={target.removing ? '移除失效物料' : target.draft.id ? '编辑失效物料' : '新增失效物料'}
      onCancel={close} onOk={() => void save()} okText={saveLabel} cancelText="取消"
      confirmLoading={writer.busy} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}
      cancelButtonProps={{ disabled: busy }} okButtonProps={{ 'aria-label': saveLabel, disabled: !canEdit || !target.draft.materialCode.trim() || conflicted || rowMissing || refreshing }}>
      <LedgerError cause={error} />
      {Boolean(error) && !writer.uncertain && !conflicted && <Button size="small" loading={refreshing} onClick={() => void refresh()}>读取最新记录</Button>}
      {conflicted && <Alert type="warning" title={rowMissing ? '该物料已被移除' : '解析记录已更新，请核对后继续'}
        action={rowMissing ? undefined : <Button size="small" disabled={frozen} onClick={() => setTarget({ ...target, version: record.version })}>确认使用当前草稿</Button>} />}
      {target.removing ? <p>{target.draft.materialCode}</p> : <fieldset className="customer-ledger-form" disabled={frozen}>
        <div className="customer-ledger-reference"><label htmlFor="customer-failure-material-code">失效物料</label>
          <SupplierReferenceSelect id="customer-failure-material-code" path={reference('materials')} value={target.draft.materialCode || undefined}
            placeholder="检索料号或物料名称" disabled={frozen} onChange={materialCode => change({ materialCode })} onDenied={onDenied} /></div>
        <div className="customer-ledger-reference"><label htmlFor="customer-failure-material-supplier">供应商</label><Space.Compact block>
          <SupplierReferenceSelect id="customer-failure-material-supplier" path={reference('suppliers')} value={target.draft.supplierProfileId ?? undefined}
            placeholder="检索编码或供应商名称" disabled={frozen} onChange={supplierProfileId => change({ supplierProfileId })} onDenied={onDenied} />
          {target.draft.supplierProfileId && <Button disabled={frozen} aria-label="清除供应商" onClick={() => change({ supplierProfileId: null })}>清除</Button>}
        </Space.Compact></div>
        <label>原厂<Input maxLength={240} value={target.draft.manufacturer ?? ''} onChange={event => change({ manufacturer: event.target.value || null })} /></label>
        <label>失效位号<Input maxLength={200} value={target.draft.failurePosition ?? ''} onChange={event => change({ failurePosition: event.target.value || null })} /></label>
        <label className="customer-ledger-form-wide">备注<Input.TextArea maxLength={2000} rows={3} value={target.draft.notes ?? ''} onChange={event => change({ notes: event.target.value || null })} /></label>
      </fieldset>}
    </Modal>}
  </>;
}
