import type { components } from '@qms/contracts';
import { Alert, Button, Input, InputNumber, Modal, Space, Tooltip } from 'antd';
import { ChevronRight } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '../../api/client';
import { BusinessPersonSelect } from '../../ui/BusinessPersonSelect';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { MaterialAnalysisSourceActions } from '../material-analysis/MaterialAnalysisSourceActions';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { LedgerError, ledgerBase, scopedLedger, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';
import { useCustomerLedgerWrite } from './customer-ledger-write';

type Material = components['schemas']['CustomerFailureMaterialDto'];
type MaterialInput = components['schemas']['CustomerFailureMaterialWriteDto'];
type Target = { draft: MaterialInput; removing?: boolean; version: number };

export function materialInput(material: Material): MaterialInput {
  const { id, materialCode, supplierProfileId, manufacturer, failurePosition, notes } = material;
  return { id, materialCode, pcbaNumber: material.pcbaNumber, failureQuantity: material.failureQuantity ?? 1, materialBatch: material.materialBatch,
    responsibleSqeId: material.responsibleSqeId, supplierProfileId: supplierProfileId ?? null, manufacturer, failurePosition: failurePosition ?? null, notes: notes ?? null };
}

export function CustomerFailureMaterials({ record, organizationId, canEdit, canLaunch, onDenied, onSaved, refreshDetail }: {
  record: LedgerDetail; organizationId?: string; canEdit: boolean; canLaunch: boolean;
  onDenied: (cause: unknown) => void; onSaved: (value: LedgerItem) => void; refreshDetail: () => Promise<LedgerDetail | undefined>;
}) {
  const materials = record.maintenance?.materials ?? [];
  const numbers = record.maintenance?.pcbaNumbers ?? (record.maintenance?.pcbaNumber ? [record.maintenance.pcbaNumber] : []);
  const [beforeCreate, setBeforeCreate] = useState<Set<Material['id']>>();
  const [syncReview, setSyncReview] = useState(false);
  const [supplierName, setSupplierName] = useState<string>();
  const [sqeName, setSqeName] = useState<string>();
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
  const needsCode = !!target && !target.draft.id && numbers.length > 0 && !target.draft.pcbaNumber;
  const links = record.analysisReferences?.filter(item => item.materialId === target?.draft.id) ?? [];
  const previous = materials.find(material => material.id === target?.draft.id);
  const rowMissing = !!target?.draft.id && !previous;
  const differences = previous && target && !target.removing ? [
    ['物料编码', previous.materialCode, target.draft.materialCode], ['原厂', previous.manufacturer, target.draft.manufacturer],
    ['供应商', previous.supplierName, target.draft.supplierProfileId ? supplierName : null], ['失效位号', previous.failurePosition, target.draft.failurePosition],
    ['PCBA 编号', previous.pcbaNumber, target.draft.pcbaNumber], ['物料批次', previous.materialBatch, target.draft.materialBatch],
    ['失效数量', previous.failureQuantity ?? 1, target.draft.failureQuantity], ['责任 SQE', previous.responsibleSqeName, target.draft.responsibleSqeId ? sqeName : null],
    ['备注', previous.notes, target.draft.notes],
  ].filter(([, from, to]) => String(from ?? '').trim() !== String(to ?? '').trim()) : [];
  const saveLabel = writer.uncertain ? '核对并重试原请求' : target?.removing ? '确认移除' : '保存';
  const reference = (kind: string) => scopedLedger(ledgerBase + '/maintenance-options?kind=' + kind, organizationId);

  function open(material?: Material, removing = false) {
    requestLeave(() => {
      writer.discard(); setError(undefined); setDirty(false); setSyncReview(false);
      setSupplierName(material?.supplierName ?? undefined); setSqeName(material?.responsibleSqeName ?? undefined);
      setTarget({ draft: material ? materialInput(material) : { materialCode: '', failureQuantity: 1, pcbaNumber: numbers.length === 1 ? numbers[0] : null }, removing, version: record.version });
    });
  }
  function close() {
    if (!busy) requestLeave(() => { writer.discard(); setTarget(undefined); setDirty(false); }, true);
  }
  function change(update: Partial<MaterialInput>) {
    setDirty(true); setSyncReview(false);
    setTarget(current => current ? { ...current, draft: { ...current.draft, ...update } } : current);
  }
  async function refresh() {
    setRefreshing(true);
    try { await refreshDetail(); }
    catch (cause) { if (!writer.signal().aborted) setError(cause); }
    finally { if (!writer.signal().aborted) setRefreshing(false); }
  }
  async function save() {
    if (needsCode || !target || !target.draft.materialCode.trim() || !live.current || busy || conflicted || rowMissing) return;
    if ((target.removing || differences.length || previous?.supplierProfileId !== target.draft.supplierProfileId || previous?.responsibleSqeId !== target.draft.responsibleSqeId) && links.length && !syncReview) { setSyncReview(true); return; }
    const draft = { ...target.draft, materialCode: target.draft.materialCode.trim() };
    const next = materials.flatMap(material => material.id !== draft.id ? [materialInput(material)] : target.removing ? [] : [draft]);
    if (!draft.id) next.push(draft);
    setError(undefined);
    try {
      const value = await writer.write<LedgerItem>(ledgerBase + '/' + record.id + '/maintenance', {
        organizationId, expectedVersion: target.version, stage: 'ANALYSIS', materials: next, ...(syncReview ? { confirmMaterialSync: true } : {}),
      }, 'PUT', () => live.current);
      if (!draft.id) setBeforeCreate(new Set(materials.map(item => item.id)));
      setDirty(false); setTarget(undefined); setSyncReview(false); onSaved(value);
    } catch (cause) {
      if (writer.signal().aborted) return;
      const needsReview = cause instanceof ApiError && cause.code === 'MATERIAL_SYNC_CONFIRM_REQUIRED';
      setSyncReview(needsReview); setError(needsReview ? undefined : cause);
    }
  }

  return <>
    {materials.map((material, index) => {
      const renderControls = (status: ReactNode, action: ReactNode) => status || canEdit || action ? <div className="customer-material__footer">
        {status && <div className="customer-material__status">{status}</div>}
        {(canEdit || action) && <div className="customer-material__actions">
          {canEdit && <><Button size="small" disabled={!!target} aria-label={'编辑物料 ' + material.materialCode} onClick={() => open(material)}>编辑</Button>
            <Button size="small" disabled={!!target} aria-label={'移除物料 ' + material.materialCode} onClick={() => open(material, true)}>移除</Button></>}
          {action}
        </div>}
      </div> : null;
      return <MaterialCard key={material.id ?? index} material={material} initiallyOpen={!!beforeCreate && !beforeCreate.has(material.id)}
        warnMissingPcba={numbers.length > 0 && !material.pcbaNumber}>
        {record.archived ? renderControls(null, null) : <MaterialAnalysisSourceActions key={record.version + ':' + material.id} sourceDomain="CUSTOMER" sourceId={record.id}
          materialId={material.id} materialLabel={material.materialCode} organizationId={organizationId} disabled={!canLaunch || !!target} renderControls={renderControls} />}
      </MaterialCard>;
    })}
    {!materials.length && <p className="customer-ledger-raw">暂无失效物料</p>}
    {canEdit && <Button size="small" className="customer-failure-add" disabled={!!target || materials.length >= 100} onClick={() => open()}>新增失效物料</Button>}
    {target && <Modal open title={target.removing ? '移除失效物料' : target.draft.id ? '编辑失效物料' : '新增失效物料'}
      onCancel={close} onOk={() => void save()} okText={saveLabel} cancelText="取消"
      confirmLoading={writer.busy} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}
      cancelButtonProps={{ disabled: busy }} okButtonProps={{ 'aria-label': saveLabel, disabled: needsCode || !canEdit || !target.draft.materialCode.trim() || conflicted || rowMissing || refreshing }}>
      {syncReview && <Modal open title="确认同步失效物料" okText="确认同步" cancelText="返回修改" onCancel={() => setSyncReview(false)} onOk={() => void save()} confirmLoading={busy}>
        <p>{target.draft.materialCode} {target.removing ? '将从客诉移除，保留关联物料解析的历史快照' : '的共用字段将同步至关联物料解析'}{links.map(item => ' · ' + item.number)}。</p>
        {differences.map(([label, from, to]) => <p key={label}>{label}：{from ?? '空白'} → {to ?? '空白'}</p>)}
      </Modal>}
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
            placeholder="检索编码或供应商名称" disabled={frozen} onSelectOption={option => setSupplierName(option.label)} onChange={supplierProfileId => change({ supplierProfileId })} onDenied={onDenied} />
          {target.draft.supplierProfileId && <Button disabled={frozen} aria-label="清除供应商" onClick={() => change({ supplierProfileId: null })}>清除</Button>}
        </Space.Compact></div>
        {numbers.length > 0 && <label>PCBA 编号<select aria-label="PCBA 编号" required={!target.draft.id} value={target.draft.pcbaNumber ?? ''} onChange={event => change({ pcbaNumber: event.target.value || null })}>
          <option value="">请选择编号</option>{numbers.map(code => <option key={code}>{code}</option>)}
        </select></label>}
        <label>失效数量<InputNumber aria-label="失效数量" min={1} max={2147483647} precision={0} disabled={frozen} value={target.draft.failureQuantity} onChange={value => change({ failureQuantity: value ?? 1 })} /></label>
        <label>物料批次<Input maxLength={200} value={target.draft.materialBatch ?? ''} onChange={event => change({ materialBatch: event.target.value || null })} /></label>
        <div className="customer-ledger-reference"><span>责任 SQE</span><BusinessPersonSelect role="SQE" label="责任 SQE" organizationId={organizationId} value={target.draft.responsibleSqeId}
          displayName={sqeName} disabled={frozen} onChange={(id, person) => { setSqeName(person?.name); change({ responsibleSqeId: id }); }} /></div>
        <label>原厂<Input maxLength={240} value={target.draft.manufacturer ?? ''} onChange={event => change({ manufacturer: event.target.value || null })} /></label>
        <label>失效位号<Input maxLength={200} value={target.draft.failurePosition ?? ''} onChange={event => change({ failurePosition: event.target.value || null })} /></label>
        <label className="customer-ledger-form-wide">备注<Input.TextArea maxLength={2000} rows={3} value={target.draft.notes ?? ''} onChange={event => change({ notes: event.target.value || null })} /></label>
      </fieldset>}
    </Modal>}
  </>;
}

function MaterialCard({ material, initiallyOpen, warnMissingPcba, children }: {
  material: Material; initiallyOpen: boolean; warnMissingPcba: boolean; children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  const bodyId = useId();
  const title = [material.materialCode, material.manufacturer || '原厂未记录', material.failurePosition || '位号未记录'].join(' · ');
  return <div className="customer-material">
    <div className="customer-material__header">
      <button type="button" className="customer-material__toggle" aria-controls={bodyId} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <ChevronRight size={16} aria-hidden="true" /><span title={title}>{title}</span>
      </button>
      {warnMissingPcba && <Tooltip title="尚未关联 PCBA 编号" trigger={['hover', 'focus']}>
        <button type="button" className="customer-ledger-warning" aria-label="尚未关联 PCBA 编号" onClick={event => event.currentTarget.focus()}>!</button>
      </Tooltip>}
    </div>
    <div id={bodyId} hidden={!expanded}>
      <dl className="qms-detail-fields">
        <div><dt>物料编码</dt><dd>{material.materialCode}</dd></div>
        <div className="qms-detail-field-wide"><dt>物料名称</dt><dd>{material.materialName || '—'}</dd></div>
        <div className="qms-detail-field-wide"><dt>供应商</dt><dd>{material.supplierName || '—'}</dd></div>
        <div><dt>原厂</dt><dd>{material.manufacturer || '—'}</dd></div>
        <div><dt>失效位号</dt><dd>{material.failurePosition || '—'}</dd></div>
        <div><dt>PCBA 编号</dt><dd>{material.pcbaNumber || '—'}</dd></div>
        <div><dt>失效数量</dt><dd>{material.failureQuantity ?? 1}</dd></div>
        <div><dt>物料批次</dt><dd>{material.materialBatch || '—'}</dd></div>
        <div><dt>责任 SQE</dt><dd>{material.responsibleSqeName || '未分配'}</dd></div>
        {material.notes && <div className="qms-detail-field-wide"><dt>备注</dt><dd className="customer-ledger-raw">{material.notes}</dd></div>}
      </dl>
      {children}
    </div>
  </div>;
}
