import type { components } from '@qms/contracts';
import { Button, Checkbox, Form, Input, Radio, Space } from 'antd';
import { useEffect, useId, useRef, useState } from 'react';
import { BusinessPersonSelect } from '../../ui/BusinessPersonSelect';
import { initialPcba, ProcessPcbaWarning } from './ProcessPcba';
import { FailureMaterialRow } from '../../ui/FailureMaterialRow';
import { ProcessMaterialEntry } from './ProcessMaterialEntry';
import { verificationLabels, type Defect } from './process-ledger';

type Fields = components['schemas']['BulkMaintainProcessDefectsDto']['sources'][number]['fields'];
type Material = NonNullable<Fields['materials']>[number];
type Review = NonNullable<Fields['reviews']>[number];
type MaterialView = Defect['materials'][number];
export type Supplier = components['schemas']['SupplierProfileDto'];
export type MaterialDrafts = Record<string, Pick<Fields, 'materials' | 'reviews' | 'removedMaterialIds'>>;
export const comparedFields = {
  materialCode: '物料编码', materialName: '物料名称', supplierProfileId: '供应商名称', manufacturer: '原厂', materialBatch: '物料批次', sqeUserId: '责任 SQE', notes: '补充信息',
  failureLocation: '失效位号', failureQuantity: '失效数量', pcbaNumber: 'PCBA 编号', pcbaConfirmed: 'PCBA 核对',
} as const satisfies Partial<Record<keyof Material, string>>;
type ComparedField = keyof typeof comparedFields;
type MaterialDifference = { field: ComparedField; label: string; before: string; after: string };
export type MaterialConflict = {
  defectId: string;
  label: string;
  candidates: { id: string; label: string; patch: Material; differences: MaterialDifference[] }[];
};
type Sqes = Pick<components['schemas']['BusinessPersonDto'], 'userId' | 'name'>[];
export type SharedMaterialDraft = { values: Material; sqes: Sqes; checked?: Record<string, string> };
type Line = { key: string; defectId: string; original?: MaterialView; material?: Material; review?: Partial<Review> };
const sharedKey = 'shared-material';
const reviewOptions = Object.entries(verificationLabels).filter(([value]) => value !== 'UNREVIEWED').map(([value, label]) => ({ value, label }));

function changedMaterial(material?: Material, original?: MaterialView): Material | undefined {
  const patch: Material = Object.fromEntries(Object.entries(material ?? {}).flatMap(([field, raw]) => {
    if (raw === undefined) return [];
    const value = typeof raw === 'string' ? raw.trim() || null : raw;
    if (field === 'pcbaConfirmed' && value && material?.pcbaNumber !== original?.pcbaNumber) return [[field, true]];
    if (field === 'pcbaConfirmed' && !value && !original?.pcbaConfirmed) return [];
    const before = original?.[field as keyof Material];
    if (field === 'pcbaNumber' && value === null && !original) return [[field, value]];
    return value === (field === 'manufacturer' ? before : before ?? null) ? [] : [[field, value]];
  }));
  return Object.keys(patch).length ? { ...patch, id: original?.id } : undefined;
}

function incompleteMaterial(value?: Material) {
  return !value?.materialCode?.trim() || value.failureQuantity !== undefined && (!Number.isInteger(value.failureQuantity) || value.failureQuantity < 1 || value.failureQuantity > 2147483647);
}

function recordLabel(record: Defect) {
  return record.description || record.traceCode || '待完善记录';
}

function materialLabel(material: MaterialView, index?: number) {
  return [material.materialCode, material.materialName, material.materialBatch].filter(Boolean).join(' / ') || (index === undefined ? '物料明细' : `物料明细 ${index + 1}`);
}

function pcbaContext(record: Defect, value?: string | null) {
  return JSON.stringify([record.operationSector, record.traceCode, value?.trim()]);
}

export function planSharedMaterials(records: Defect[], { values: material, sqes, checked }: SharedMaterialDraft, suppliers: Supplier[]) {
  const drafts: MaterialDrafts = {};
  const conflicts: MaterialConflict[] = [];
  const supplierProfileId = (item: Material | MaterialView) => item.supplierProfileId ?? (item.supplierOrganizationId
    ? suppliers.find(supplier => supplier.supplierOrganizationId === item.supplierOrganizationId)?.id
    : undefined);
  const format = (field: ComparedField, item: Material | MaterialView) => {
    if (field === 'supplierProfileId') {
      const id = supplierProfileId(item);
      if (!id) return item.supplierOrganizationId ? '供应商名称不可用' : '—';
      const supplier = suppliers.find(candidate => candidate.id === id);
      return supplier ? `${supplier.displayName}（${supplier.businessCode}）` : '供应商名称不可用';
    }
    const value = item[field];
    if (typeof value === 'boolean') return value ? '已核对' : '未核对';
    if (!value) return '—';
    if (field === 'sqeUserId') {
      return sqes.find(item => item.userId === value)?.name ?? ('sqeName' in item && item.sqeName || '姓名不可用');
    }
    return String(value);
  };
  const code = material.materialCode?.trim();
  const batch = material.materialBatch?.trim() || null;
  const matchesSupplier = (item: MaterialView) => !!material.supplierProfileId && supplierProfileId(item) === material.supplierProfileId;
  for (const record of records) {
    const items = (record.materials ?? []).filter(item => !!item.id);
    if (!items.length) {
      const pcbaNumber = material.pcbaNumber ?? initialPcba(record);
      const confirmed = checked?.[record.id] === pcbaContext(record, pcbaNumber);
      const patch = changedMaterial(confirmed ? { ...material, pcbaConfirmed: true } : material);
      if (patch) drafts[record.id] = { materials: [patch] };
      continue;
    }

    const sameCode = items.filter(item => item.materialCode === code);
    const sameSupplier = sameCode.filter(matchesSupplier);
    const sameIdentity = sameSupplier.filter(item => (item.materialBatch ?? null) === batch);
    const targets = [sameIdentity, sameSupplier, sameCode, items].find(rows => rows.length)!;
    const candidates: MaterialConflict['candidates'] = [];
    for (const original of targets) {
      const next = { ...material, ...(material.materialBatch !== undefined ? { materialBatch: batch } : {}) };
      if (material.pcbaNumber !== undefined && checked?.[original.id!] === pcbaContext(record, material.pcbaNumber)) next.pcbaConfirmed = true;
      if (matchesSupplier(original)) {
        delete next.supplierProfileId;
        delete next.supplierOrganizationId;
      }
      if (original.materialCode === code && !next.materialName) delete next.materialName;
      const patch = changedMaterial(next, original);
      if (!patch) break;
      const differences = (Object.keys(comparedFields) as ComparedField[]).flatMap(field => patch[field] === undefined ? [] : [{
        field, label: comparedFields[field], before: format(field, original), after: format(field, patch),
      }]);
      candidates.push({ id: original.id!, label: materialLabel(original), patch, differences });
    }
    if (candidates.length === targets.length) conflicts.push({ defectId: record.id, label: recordLabel(record), candidates });
  }
  return { drafts, conflicts };
}

function revision(line: Line) {
  const original = line.original;
  const verification = line.review?.verification ?? (original?.verification === 'UNREVIEWED' ? undefined : original?.verification);
  const notes = line.review?.verificationNotes;
  const notesChanged = notes !== undefined && notes !== (original?.verificationNotes ?? null);
  const changed = notesChanged || (verification !== undefined && verification !== original?.verification);
  const review: Review | undefined = changed && verification && original?.id ? { materialId: original.id, verification, ...(notesChanged ? { verificationNotes: notes } : {}) } : undefined;
  return { review, incomplete: changed && !verification };
}

export function ProcessDefectBoardMaterials({ board, records, materialId, organizationId, userId, suppliers, canReadSuppliers, disabled, showMaterials, onChange, onPendingChange, onIncompleteChange, onSharedChange, onSupplierResolved, onSqes }: {
  board: 'RESPONSIBILITY' | 'MATERIAL_REVIEW'; records: Defect[]; materialId?: string; organizationId: string; userId?: string;
  suppliers: Supplier[]; canReadSuppliers: boolean; disabled: boolean; showMaterials: boolean; onChange: (drafts: MaterialDrafts) => void;
  onPendingChange: (pending: boolean) => void; onIncompleteChange: (incomplete: boolean) => void; onSharedChange: (draft?: SharedMaterialDraft) => void;
  onSupplierResolved?: (supplier: Supplier) => void;
  onSqes?: (options: Sqes) => void;
}) {
  const formId = useId();
  const reviewOnly = board === 'MATERIAL_REVIEW';
  const shared = !reviewOnly && records.length > 1;
  const direct = !!materialId;
  const canRemove = !reviewOnly && !shared && !direct;
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const [activeMaterial, setActiveMaterial] = useState<string>();
  const [lines, setLines] = useState<Line[]>(() => {
    if (shared) return [{ key: sharedKey, defectId: sharedKey }];
    if (!materialId) return [];
    const record = records[0];
    const original = record?.materials?.find(item => item.id === materialId && (!reviewOnly || userId && item.sqeUserId === userId));
    return original ? [{ key: materialId, defectId: record.id, original }] : [];
  });
  const pending = useRef(new Set<string>());
  const [sqes, setSqes] = useState<SharedMaterialDraft['sqes']>([]);
  const [checked, setChecked] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!showMaterials) {
      onChange({});
      onSharedChange(undefined);
      onIncompleteChange(false);
      return;
    }
    if (shared) {
      const material = lines[0]?.material;
      onSharedChange(material && !incompleteMaterial(material) ? { values: material, sqes, checked } : undefined);
      onIncompleteChange(incompleteMaterial(material));
      return;
    }
    const drafts: MaterialDrafts = {};
    let incomplete = false;
    for (const line of lines) {
      if (reviewOnly) {
        const { review, incomplete: missing } = revision(line);
        incomplete ||= missing;
        if (review) (drafts[line.defectId] ??= { reviews: [] }).reviews!.push(review);
      } else {
        if (removedIds.includes(line.key)) continue;
        const patch = changedMaterial(line.material, line.original);
        const requiresCompleteIdentity = !line.original || patch?.materialCode !== undefined;
        if ((requiresCompleteIdentity || patch?.failureQuantity !== undefined) && incompleteMaterial({ ...line.original, ...line.material })) incomplete = true;
        if (patch) (drafts[line.defectId] ??= { materials: [] }).materials!.push(patch);
      }
    }
    if (canRemove && removedIds.length) (drafts[records[0].id] ??= {}).removedMaterialIds = removedIds;
    onChange(drafts);
    onIncompleteChange(incomplete);
  }, [lines, reviewOnly, shared, showMaterials, canRemove, removedIds, records, sqes, checked, onChange, onIncompleteChange, onSharedChange]);

  function update(key: string, update: (line: Line) => Line) {
    setLines(current => current.map(line => line.key === key ? update(line) : line));
  }
  function remove(key: string) {
    setLines(current => current.filter(line => line.key !== key));
    setActiveMaterial(current => current === key ? undefined : current);
    pending.current.delete(key);
    onPendingChange(pending.current.size > 0);
  }
  function renderReview(line: Line, index: number) {
    const original = line.original!;
    const initial = original.verification === 'UNREVIEWED' ? undefined : original.verification;
    const remaining = revision(line).incomplete;
    const notesId = `${formId}-notes-${index}`;
    return <>
      <Form.Item label="复核结论" required validateStatus={remaining ? 'error' : undefined} help={remaining ? '请选择复核结论。' : undefined}>
        <Radio.Group aria-label="复核结论" value={line.review?.verification ?? initial} onChange={event => update(line.key, current => ({ ...current, review: { ...current.review, verification: event.target.value } }))}>
          <Space wrap>{reviewOptions.map(option => <Radio key={option.value} value={option.value}>{option.label}</Radio>)}</Space>
        </Radio.Group>
      </Form.Item>
      <Form.Item label="复核说明" htmlFor={notesId}>
        <Input.TextArea id={notesId} defaultValue={original.verificationNotes ?? ''} maxLength={2000} rows={2}
          onChange={event => { const verificationNotes = event.target.value.trim() || null; update(line.key, current => ({ ...current, review: { ...current.review, verificationNotes } })); }} />
      </Form.Item>
    </>;
  }

  function renderMaterial(line: Line, number: number) {
    const value = { ...line.original, ...line.material };
    const change = (patch: Material) => update(line.key, current => ({ ...current, material: { ...current.material, ...patch } }));
    const sqeId = `${formId}-sqe-${line.key}`;
    const record = records.find(row => row.id === line.defectId);
    const pcba = value.pcbaNumber === undefined && !line.original && record ? initialPcba(record) : value.pcbaNumber;
    return <>
      <ProcessMaterialEntry number={number} value={value} suppliers={suppliers} canReadSuppliers={canReadSuppliers} organizationId={organizationId} disabled={disabled} onChange={change} onSupplierResolved={onSupplierResolved}
        onLookupPendingChange={active => { if (active) pending.current.add(line.key); else pending.current.delete(line.key); onPendingChange(pending.current.size > 0); }} />
      <div className="process-material-entry-grid">
        <Form.Item label={'失效位号 ' + number} htmlFor={sqeId + '-location'}>
          <Input id={sqeId + '-location'} value={value.failureLocation ?? ''} maxLength={100} onChange={event => change({ failureLocation: event.target.value })} />
        </Form.Item>
        <Form.Item label={'失效数量 ' + number} htmlFor={sqeId + '-quantity'}>
          <Input type="number" min={1} max={2147483647} step={1} id={sqeId + '-quantity'} value={value.failureQuantity === 0 ? '' : value.failureQuantity ?? (shared ? '' : 1)}
            placeholder={shared ? '新增时默认为 1' : undefined} onChange={event => change({ failureQuantity: !event.target.value && shared ? undefined : Number(event.target.value) })} />
        </Form.Item>
        <Form.Item label={'PCBA 编号 ' + number} htmlFor={sqeId + '-pcba'}>
          <div className="process-pcba-input">
            <Input id={sqeId + '-pcba'} value={pcba ?? ''} maxLength={200} placeholder={shared ? '留空时按原单分别带入' : undefined}
              onChange={event => {
                if (shared) setChecked({});
                change({ pcbaNumber: shared && !event.target.value ? undefined : event.target.value, pcbaConfirmed: shared ? undefined : false });
              }} />
            {record && <ProcessPcbaWarning record={record} label={String(number)} value={pcba} confirmed={value.pcbaConfirmed}
              onConfirm={disabled ? undefined : () => change({ pcbaConfirmed: true })} />}
          </div>
        </Form.Item>
        <Form.Item label={'责任 SQE ' + number} htmlFor={sqeId}>
          <BusinessPersonSelect id={sqeId} role="SQE" label={'责任 SQE ' + number} organizationId={organizationId} value={value.sqeUserId} disabled={disabled}
            displayName={sqes.find(person => person.userId === value.sqeUserId)?.name ?? value.sqeName}
            onChange={(sqeUserId, person) => {
              change({ sqeUserId });
              if (person) {
                const options = [person, ...sqes.filter(item => item.userId !== person.userId)];
                setSqes(options);
                onSqes?.(options);
              }
            }} />
        </Form.Item>
        <Form.Item label={'补充信息 ' + number} htmlFor={sqeId + '-notes'}>
          <Input.TextArea id={sqeId + '-notes'} value={value.notes ?? ''} rows={2} maxLength={2000} placeholder="如失效工况、单板用量、应用环境等" onChange={event => change({ notes: event.target.value })} />
        </Form.Item>
      </div>
    </>;
  }

  if (!showMaterials) return null;
  if (shared) return <>{renderMaterial(lines[0], 1)}{records.flatMap(record => {
    const custom = lines[0].material?.pcbaNumber;
    const value = custom ?? initialPcba(record);
    const context = pcbaContext(record, value);
    const targets = record.materials?.length ? custom ? record.materials : [] : [undefined];
    return targets.map(item => {
      const key = item?.id ?? record.id;
      const label = [recordLabel(record), item?.materialCode, item?.materialBatch].filter(Boolean).join(' · ');
      return <div key={key} className="process-pcba-input">
        <span>{label} · PCBA 编号 {value || '—'}</span>
        <ProcessPcbaWarning record={record} label={label} value={value} confirmed={checked[key] === context}
          onConfirm={disabled ? undefined : () => setChecked(current => ({ ...current, [key]: context }))} />
      </div>;
    });
  })}</>;
  if (direct) return <>{lines[0] ? reviewOnly ? renderReview(lines[0], 0) : renderMaterial(lines[0], 1) : null}</>;
  return <>
    {records.map(record => {
      const items = (record.materials ?? []).filter(item => item.id && (!reviewOnly || !!userId && item.sqeUserId === userId));
      const added = lines.filter(line => line.defectId === record.id && !line.original);
      if (reviewOnly && !items.length) return null;
      return <Form.Item key={record.id}>
        <fieldset className="process-material-rows">
          <legend>{recordLabel(record)}</legend>
          {items.map((item, index) => {
            const line = lines.find(candidate => candidate.key === item.id);
            const id = item.id!;
            const removed = removedIds.includes(id);
            const label = materialLabel(item, index);
            return <FailureMaterialRow key={id} summary={<Checkbox name="material-edit" checked={reviewOnly ? !!line : activeMaterial === id} disabled={disabled || removed} onChange={event => {
                if (event.target.checked) {
                  if (!line) setLines(current => [...current, { key: id, defectId: record.id, original: item }]);
                  if (!reviewOnly) setActiveMaterial(id);
                } else if (reviewOnly) remove(id);
                else setActiveMaterial(undefined);
              }}>{label}</Checkbox>} actions={<>
                {canRemove ? <Checkbox checked={removed} disabled={disabled} aria-label={`移除物料 ${label}`} onChange={event => {
                  const checked = event.target.checked;
                  if (checked) remove(id);
                  setRemovedIds(current => checked ? [...current, id] : current.filter(value => value !== id));
                }}>保存时移除</Checkbox> : null}
              </>}>{line && (reviewOnly || activeMaterial === id) ? reviewOnly ? renderReview(line, lines.indexOf(line)) : renderMaterial(line, index + 1) : null}</FailureMaterialRow>;
          })}
          {added.map((line, index) => <FailureMaterialRow key={line.key} summary={materialLabel({ ...line.original, ...line.material } as MaterialView, items.length + index)} actions={<>
            <Button size="small" disabled={disabled || activeMaterial === line.key} onClick={() => setActiveMaterial(line.key)}>编辑</Button>
            <Button size="small" disabled={disabled} onClick={() => remove(line.key)}>移除新增明细</Button>
          </>}>{activeMaterial === line.key ? renderMaterial(line, items.length + index + 1) : null}</FailureMaterialRow>)}
          {!reviewOnly ? <Button disabled={disabled || (record.materials?.length ?? 0) + added.length >= 100} onClick={() => {
            const key = crypto.randomUUID();
            setLines(current => [...current, { key, defectId: record.id }]);
            setActiveMaterial(key);
          }}>新增物料明细</Button> : null}
        </fieldset>
      </Form.Item>;
    })}
  </>;
}
