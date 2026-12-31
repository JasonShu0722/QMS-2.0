import type { components } from '@qms/contracts';
import { Alert, Button, Form, Input, Modal, Radio, Space, Typography } from 'antd';
import { useId, useRef, useState } from 'react';
import { apiRequest, ApiError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { comparedFields, planSharedMaterials, ProcessDefectBoardMaterials, type MaterialConflict, type MaterialDrafts, type SharedMaterialDraft, type Supplier } from './ProcessDefectBoardMaterials';
import { categoryOptions, denied, ProcessError, useProcessWrite, type Defect } from './process-ledger';

type Request = components['schemas']['BulkMaintainProcessDefectsDto'];
type Result = components['schemas']['BulkMaintainProcessDefectsResultDto'];
type Fields = Request['sources'][number]['fields'];
type SyncRecord = Defect & Pick<components['schemas']['ProcessDefectDetailDto'], 'analysisReferences'>;
export type MaintenanceBoard = Request['board'];
export type MaintenanceTarget = { board: MaintenanceBoard; records: Defect[]; materialId?: string; materialEntry?: boolean };
export const materialEntryLabel = '失效物料维护';
export const maintenanceLimit = 100;
export const boardLabels = {
  ANALYSIS: '分析进度维护', RESPONSIBILITY: '责任判定', DISPOSITION: '处置维护', CLOSURE: '关闭判定', MATERIAL_REVIEW: '物料复核',
} satisfies Record<MaintenanceBoard, string>;
export const dispositionLabels = { REWORK: '返修', SCRAP: '报废', CONCESSION: '让步放行' } satisfies Record<NonNullable<Fields['dispositionPlan']>, string>;

function localTime(timestamp: string | Date) {
  const date = new Date(timestamp);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

type ConflictChoices = Record<string, string>;
type MaterialPreflight = { records: Defect[]; drafts: MaterialDrafts; conflicts: MaterialConflict[]; choices: ConflictChoices };

async function readBatchDetails(records: Defect[], organizationId: string, signal: AbortSignal) {
  const results: components['schemas']['ProcessDefectDetailDto'][] = [];
  const query = new URLSearchParams({ organizationId });
  for (let offset = 0; offset < records.length; offset += 8) {
    signal.throwIfAborted();
    const chunk = await Promise.all(records.slice(offset, offset + 8).map(async record => {
      const latest = await apiRequest<components['schemas']['ProcessDefectDetailDto']>(`/api/v1/process-quality/defects/${encodeURIComponent(record.id)}?${query}`, { signal });
      if (latest.id !== record.id || latest.organizationId !== organizationId || latest.archivedAt || !Number.isInteger(latest.version) || latest.version < record.version) {
        throw new Error('台账已变更，无法检查批量物料冲突。');
      }
      return latest;
    }));
    results.push(...chunk);
  }
  return results;
}

export function ProcessDefectBoardDialog({ board, records, materialId, materialEntry, organizationId, userId, suppliers, canReadSuppliers, onClose, onSaved, onDenied }: MaintenanceTarget & {
  organizationId: string; userId?: string; suppliers: Supplier[]; canReadSuppliers: boolean;
  onClose: () => void; onSaved: (result: Result, supplierReferences: Supplier[]) => void; onDenied: (cause?: unknown) => void;
}) {
  const formId = useId();
  const single = records.length === 1 ? records[0] : undefined;
  const initialStatus = single ? single.ledgerStatus === 'CLOSED' ? 'FOLLOWING' : 'CLOSED' : undefined;
  const [draft, setDraft] = useState<Fields>({});
  const [completion, setCompletion] = useState<string>();
  const [status, setStatus] = useState<Fields['status']>(initialStatus);
  const [materials, setMaterials] = useState<MaterialDrafts>({});
  const [resolvedSuppliers, setResolvedSuppliers] = useState<Supplier[]>([]);
  const availableSuppliers = canReadSuppliers ? [...resolvedSuppliers, ...suppliers] : [];
  const [lookupPending, setLookupPending] = useState(false);
  const [incompleteMaterials, setIncompleteMaterials] = useState(false);
  const [sharedDraft, setSharedDraft] = useState<SharedMaterialDraft>();
  const [sqes, setSqes] = useState<SharedMaterialDraft['sqes']>([]);
  const [preflight, setPreflight] = useState<MaterialPreflight>();
  const [sync, setSync] = useState<{ body: Request; records: SyncRecord[] }>();
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<unknown>();
  const submitting = useRef(false);
  const writer = useProcessWrite(onDenied);
  const requestLeave = useNavigationGuard();
  const busy = writer.busy || checking;
  const disabled = busy || writer.uncertain;
  const completionIso = completion ? new Date(completion) : undefined;
  const invalidCompletion = !!completionIso && !Number.isFinite(completionIso.getTime());
  const category = draft.responsibilityCategory === undefined ? single?.responsibilityCategory : draft.responsibilityCategory;
  const showMaterials = board === 'MATERIAL_REVIEW' || board === 'RESPONSIBILITY' && !!materialEntry;
  const sharedMaterials = !single && board === 'RESPONSIBILITY' && !!materialEntry;
  const resolving = !!preflight;
  const currentConflicts = preflight?.conflicts ?? [];

  function buildSources(targets: Defect[], changes: MaterialDrafts, conflicts: MaterialConflict[] = [], choices: ConflictChoices = {}, compareUnchanged = false): Request['sources'] {
    return targets.flatMap(record => {
      if (choices[record.id] === 'skip') return [];
      const fields: Fields = {};
      if (draft.analysisProgress !== undefined && (draft.analysisProgress?.trim() || null) !== (record.analysisProgress ?? null)) fields.analysisProgress = draft.analysisProgress?.trim() || null;
      if (draft.responsibilityCategory !== undefined && draft.responsibilityCategory !== (record.responsibilityCategory ?? null)) fields.responsibilityCategory = draft.responsibilityCategory;
      if (draft.dispositionPlan !== undefined && draft.dispositionPlan !== (record.dispositionPlan ?? null)) fields.dispositionPlan = draft.dispositionPlan;
      if (draft.dispositionProgress !== undefined && (draft.dispositionProgress?.trim() || null) !== (record.dispositionProgress ?? null)) fields.dispositionProgress = draft.dispositionProgress?.trim() || null;
      if (completion !== undefined && !invalidCompletion && completion !== (record.dispositionCompletedAt ? localTime(record.dispositionCompletedAt) : '')) fields.dispositionCompletedAt = completionIso?.toISOString() ?? null;
      if (board === 'CLOSURE' && status && status !== record.ledgerStatus) {
        fields.status = status;
        if (draft.reason?.trim()) fields.reason = draft.reason.trim();
      }
      const materialChanges = showMaterials ? changes[record.id] : undefined;
      if (materialChanges?.materials?.length) fields.materials = materialChanges.materials;
      if (materialChanges?.reviews?.length) fields.reviews = materialChanges.reviews;
      if (materialChanges?.removedMaterialIds?.length) fields.removedMaterialIds = materialChanges.removedMaterialIds;
      const overwrite = choices[record.id];
      if (overwrite) {
        const candidate = conflicts.find(conflict => conflict.defectId === record.id)?.candidates.find(item => item.id === overwrite);
        if (candidate) fields.materials = [candidate.patch];
      }
      const source = { defectId: record.id, expectedVersion: record.version, fields };
      if (Object.keys(fields).length) return [source];
      return compareUnchanged ? [{ ...source, compareOnly: true }] : [];
    });
  }
  const sources = preflight ? buildSources(preflight.records, preflight.drafts, preflight.conflicts, preflight.choices, true) : buildSources(records, materials);
  const versionChanged = error instanceof ApiError && error.code === 'CONCURRENCY_CONFLICT';
  const invalidTargets = preflight ? versionChanged || !sources.length || currentConflicts.some(conflict => !preflight.choices[conflict.defectId]) : sharedMaterials ? !sharedDraft : !sources.length;
  const invalid = invalidTargets || (board === 'CLOSURE' && status === 'FOLLOWING' && !draft.reason?.trim()) || invalidCompletion || showMaterials && (incompleteMaterials || lookupPending);
  useUnsavedChanges(Object.keys(draft).length > 0 || completion !== undefined || status !== initialStatus || Object.keys(materials).length > 0 || incompleteMaterials || writer.uncertain);
  useNavigationBusy(busy);

  async function submit(confirmed = false) {
    if (submitting.current || (invalid && !writer.uncertain)) return;
    submitting.current = true;
    setError(undefined);
    setNotice(undefined);
    const signal = writer.signal();
    let targets: SyncRecord[] = preflight?.records ?? records;
    let body: Request = { organizationId, board, sources };
    try {
      if (confirmed && sync) {
        body = { ...sync.body, confirmMaterialSync: true };
      } else if (sharedMaterials && sharedDraft && !resolving && !writer.uncertain) {
        setChecking(true);
        let latest: Awaited<ReturnType<typeof readBatchDetails>>;
        try {
          latest = await readBatchDetails(records, organizationId, signal);
          signal.throwIfAborted();
        } catch (cause) {
          if (!signal.aborted) {
            if (denied(cause)) onDenied(cause);
            else setNotice('无法读取最新台账，请重试。当前录入已保留。');
          }
          return;
        } finally {
          if (!signal.aborted) setChecking(false);
        }
        const { drafts, conflicts } = planSharedMaterials(latest, sharedDraft, [...availableSuppliers, ...latest.flatMap(record => record.supplierReferences ?? [])]);
        if (conflicts.length) {
          setPreflight({ records: latest, drafts, conflicts, choices: {} });
          return;
        }
        targets = latest;
        body = { organizationId, board, sources: buildSources(latest, drafts, [], {}, true) };
      }
      if (!confirmed && !writer.uncertain && body.sources.some(source => {
        const row = targets.find(item => item.id === source.defectId);
        return source.fields.materials?.some(item => item.id && row?.analysisReferences?.some(ref => ref.materialId === item.id));
      })) {
        setSync({ body, records: targets });
        return;
      }
      const result = await writer.write<Result>('/api/v1/process-quality/defects/bulk-maintenance', body, 'PATCH');
      if (!signal.aborted) onSaved(result, availableSuppliers);
    } catch (cause) {
      if (!signal.aborted) {
        if (cause instanceof ApiError && cause.code === 'MATERIAL_SYNC_CONFIRM_REQUIRED' && !confirmed) setSync({ body, records: targets });
        else { setSync(undefined); setError(cause); }
      }
    } finally { submitting.current = false; }
  }

  const returnToEdit = () => { setPreflight(undefined); setError(undefined); setNotice(undefined); };
  const close = () => {
    if (busy) return;
    if (sync) { setSync(undefined); return; }
    if (resolving && !writer.uncertain) returnToEdit();
    else requestLeave(onClose, true);
  };
  const saveLabel = writer.uncertain ? '同请求重试' : resolving ? '确认保存' : '保存维护';
  function textField(key: 'analysisProgress' | 'dispositionProgress' | 'reason', label: string, initial?: string | null, required = false) {
    return <Form.Item label={label} htmlFor={`${formId}-${key}`} required={required}>
      <Input.TextArea id={`${formId}-${key}`} value={draft[key] ?? initial ?? ''} maxLength={key === 'reason' ? 2000 : 10000} rows={3}
        placeholder={!single && key !== 'reason' ? '填写后更新所选台账' : undefined}
        onChange={event => setDraft(current => ({ ...current, [key]: event.target.value }))} />
      {!single && key !== 'reason' ? <Button size="small" onClick={() => setDraft(current => ({ ...current, [key]: '' }))}>清空{label}</Button> : null}
    </Form.Item>;
  }

  return <Modal open title={materialEntry ? materialEntryLabel : boardLabels[board]} onCancel={close} closable={!busy} keyboard={!busy} mask={{ closable: false }} width={680}
    styles={{ body: { maxHeight: '60vh', overflowY: 'auto' } }} footer={<Space wrap>
      <Button onClick={close} disabled={busy}>{(resolving || sync) && !writer.uncertain ? '返回修改' : '取消'}</Button>
      <Button type="primary" onClick={() => void submit(!!sync)} loading={busy} disabled={busy || invalid && !writer.uncertain}>{sync ? '确认同步' : saveLabel}</Button>
    </Space>}>
    <Typography.Paragraph>{single ? single.description || single.traceCode || '待完善记录' : `已选择 ${records.length} 条台账`}</Typography.Paragraph>
    <ProcessError cause={error} fallback="维护失败，草稿已保留，请重试。" />
    {notice ? <Alert type="info" title={notice} /> : null}
    {versionChanged ? <Alert type="warning" title={resolving ? '台账版本已更新。请返回修改，再次保存以检查最新信息。' : sharedMaterials ? '台账版本已更新。请再次保存以检查最新信息。' : '台账版本已更新。请保留所需输入，关闭后刷新并重新选择台账。'} /> : null}
    {writer.uncertain ? <Alert type="warning" title="维护结果未知，可使用原请求重试。" /> : null}
    {sync && <section className="process-material-conflicts" aria-label="同步物料解析">
      <Alert type="warning" showIcon title="以下变更将同步至关联物料解析" />
      {sync.body.sources.flatMap(source => {
        const row = sync.records.find(item => item.id === source.defectId);
        return source.fields.materials?.map(item => {
          const original = row?.materials.find(material => material.id === item.id);
          if (!original || !row) return null;
          const refs = row.analysisReferences?.filter(ref => ref.materialId === item.id);
          if (!refs?.length && row.analysisReferences?.length) return null;
          const reset = original.verification !== 'UNREVIEWED' && ['materialCode', 'materialName', 'materialBatch', 'supplierProfileId', 'supplierOrganizationId'].some(key => Object.hasOwn(item, key));
          const render = (key: keyof typeof comparedFields, value: unknown) => {
            if (value == null) return '—';
            if (key === 'supplierProfileId') return availableSuppliers.find(supplier => supplier.id === value)?.displayName ?? '供应商名称不可用';
            if (key === 'sqeUserId') return value === original.sqeUserId ? original.sqeName ?? '姓名不可用' : sqes.find(person => person.userId === value)?.name ?? '姓名不可用';
            if (typeof value === 'boolean') return value ? '已核对' : '未核对';
            return String(value);
          };
          return <fieldset key={item.id}><legend>{row.description || row.traceCode} · {original.materialCode} · {refs?.map(ref => ref.number).join('、') || '关联物料解析'}</legend>
            {reset && <p>物料信息调整后将重新复核，保留历史结论。</p>}
            <table><thead><tr><th>字段</th><th>修改前</th><th>修改后</th></tr></thead><tbody>
              {(Object.keys(comparedFields) as (keyof typeof comparedFields)[]).filter(key => item[key] !== undefined).map(key =>
                <tr key={key}><td>{comparedFields[key]}</td><td>{render(key, original[key])}</td><td>{render(key, item[key])}</td></tr>)}
            </tbody></table></fieldset>;
        }) ?? [];
      })}
    </section>}
    {preflight && !sync ? <section className="process-material-conflicts" aria-label="物料冲突确认">
      <Alert type="warning" showIcon title="所选台账有不同的物料信息，请逐条处理。" />
      {currentConflicts.map(conflict => <fieldset key={conflict.defectId} disabled={disabled}>
        <legend>{conflict.label}</legend>
        <Radio.Group aria-label={`${conflict.label}冲突处理`} value={preflight.choices[conflict.defectId]}
          onChange={event => setPreflight(current => current && ({ ...current, choices: { ...current.choices, [conflict.defectId]: event.target.value } }))}>
          {conflict.candidates.map(candidate => <div key={candidate.id}>
            <Radio value={candidate.id}>{conflict.candidates.length === 1 ? '覆盖' : `覆盖 ${candidate.label}`}</Radio>
            <table>
              <thead><tr><th scope="col">冲突字段</th><th scope="col">现值</th><th scope="col">录入值</th></tr></thead>
              <tbody>{candidate.differences.map(item => <tr key={item.field}><td>{item.label}</td><td>{item.before}</td><td>{item.after}</td></tr>)}</tbody>
            </table>
          </div>)}
          <Radio value="skip">跳过本条</Radio>
        </Radio.Group>
      </fieldset>)}
    </section> : null}
    <div hidden={resolving || !!sync}><Form layout="vertical" disabled={disabled || resolving || !!sync}>
      {board === 'ANALYSIS' ? textField('analysisProgress', '分析进度', single?.analysisProgress) : null}
      {board === 'RESPONSIBILITY' && !materialEntry ? <Form.Item label="责任类别">
        <Radio.Group aria-label="责任类别" value={category ?? (single || draft.responsibilityCategory === null ? '' : undefined)}
          onChange={event => setDraft(current => ({ ...current, responsibilityCategory: event.target.value || null }))}>
          <Space wrap>{categoryOptions.map(({ value, label }) => <Radio key={value} value={value}>{label}</Radio>)}<Radio value="">待分析</Radio></Space>
        </Radio.Group>
      </Form.Item> : null}
      {board === 'DISPOSITION' ? <>
        <Form.Item label="处置方案">
          <Radio.Group aria-label="处置方案" defaultValue={single ? single.dispositionPlan ?? '' : undefined}
            onChange={event => setDraft(current => ({ ...current, dispositionPlan: event.target.value || null }))}>
            <Space wrap>{Object.entries(dispositionLabels).map(([value, label]) => <Radio key={value} value={value}>{label}</Radio>)}<Radio value="">清空方案</Radio></Space>
          </Radio.Group>
        </Form.Item>
        {textField('dispositionProgress', '处置进度', single?.dispositionProgress)}
        <Form.Item label="完成时间" htmlFor={`${formId}-completion`} validateStatus={invalidCompletion ? 'error' : undefined} help={invalidCompletion ? '请选择有效日期和时间。' : undefined}>
          <Space wrap>
            <Input id={`${formId}-completion`} type="datetime-local" value={completion ?? (single?.dispositionCompletedAt ? localTime(single.dispositionCompletedAt) : '')}
              onChange={event => setCompletion(event.target.value)} onClick={() => { if (completion === undefined && !single?.dispositionCompletedAt) setCompletion(localTime(new Date())); }} />
            {!completion && !single?.dispositionCompletedAt ? <Button onClick={() => setCompletion(localTime(new Date()))}>填写完成时间</Button> : null}
            <Button onClick={() => setCompletion('')}>清空完成时间</Button>
          </Space>
        </Form.Item>
      </> : null}
      {board === 'CLOSURE' ? <>
        <Form.Item label="台账状态"><Radio.Group aria-label="台账状态" value={status} onChange={event => setStatus(event.target.value)}>
          <Space wrap><Radio value="CLOSED">关闭台账</Radio><Radio value="FOLLOWING">恢复跟进</Radio></Space>
        </Radio.Group></Form.Item>
        {status ? textField('reason', status === 'FOLLOWING' ? '恢复原因' : '关闭说明', undefined, status === 'FOLLOWING') : null}
      </> : null}
      {showMaterials && (board === 'RESPONSIBILITY' || board === 'MATERIAL_REVIEW') ? <ProcessDefectBoardMaterials key={board} board={board} records={records} materialId={materialId} organizationId={organizationId} userId={userId}
        suppliers={availableSuppliers} canReadSuppliers={canReadSuppliers} disabled={disabled || resolving} showMaterials={showMaterials} onChange={setMaterials} onPendingChange={setLookupPending}
        onSupplierResolved={supplier => setResolvedSuppliers(current => [supplier, ...current.filter(item => item.id !== supplier.id)])}
        onIncompleteChange={setIncompleteMaterials} onSharedChange={setSharedDraft} onSqes={setSqes} /> : null}
    </Form></div>
  </Modal>;
}
