import type { components, operations } from '@qms/contracts';
import { Alert, Button, Descriptions, Drawer, Form, Input, InputNumber, Modal, Select, Space, Spin, Tag } from 'antd';
import { EightDRecurrenceFields, type EightDRecurrence } from '../internal-eight-d/EightDRecurrenceFields';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { IncomingHistory } from './IncomingHistory';
import { ApiError, apiRequest } from '../../api/client';
import { useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { parseMaterialBatchLabel } from '../process-quality/materialBatchLabel';
import { ProcessTraceScanner } from '../process-quality/ProcessTraceScanner';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { incomingApi, incomingPath, incomingUrl } from './incomingRoutes';
import { IncomingError, IncomingTable, incomingCalendarLabel, isIncomingDenied, useIncomingGrants, useIncomingLedger, useIncomingMutation, useIncomingRead, useIncomingScope, uuid } from './incomingUi';
import { IncomingFilters, referencePath, type IncomingFilter } from './IncomingFilters';
import { findIncomingMaterial, MaterialMasterSelect } from './MaterialMasterSelect';
import { useIncomingBatchActions } from './IncomingBatchActions';
import { LedgerImportAction } from '../../ui/ledger';
import { DefectImportPanel } from '../imports/DefectImportPanel';
import { arrivalLabels, materialLabels, severityLabels, dispositionLabels } from '../imports/defect-import';
export { arrivalLabels, materialLabels, severityLabels };

type Schemas = components['schemas'];
type Defect = Schemas['IncomingDefectDto'];
type CreateDefect = Schemas['CreateIncomingDefectDto'];
type UpdateDefect = Schemas['UpdateIncomingDefectDto'];
type Source = Schemas['IncomingSourceRefDto'];
type FormValues = Omit<CreateDefect, 'organizationId' | 'source' | 'evidenceFileIds'>;
type Query = NonNullable<operations['IncomingDefectController_list']['parameters']['query']>;
type ReelSupplierQuery = operations['IncomingDefectIssueController_references']['parameters']['query'];
const reelFields = ['profileId', 'materialCode', 'incomingBatch'] as const;
const base = `${incomingApi}/defects`;
const id = 'incoming-defects';
const statusLabels = { DRAFT: '草稿', SUBMITTED: '已提交' };
const sourceLabels = { IQC: 'IQC 检验', KEY_MATERIAL_CHECK: '重点物料检查' };
const issueReasons: Record<string, string> = {
  SUPPLIER_INCOMING_AUTO_ISSUE_DISABLED: '当前组织未启用自动发单',
  SUPPLIER_INCOMING_ISSUE_INCOMPLETE: '请补齐供应商、物料类别、严重度、责任 SQE、实际不良数量及回复期限',
  SUPPLIER_INCOMING_PROFESSIONAL_REVIEWER_REQUIRED: '请在流程管理中配置专业审核人',
  SUPPLIER_INCOMING_ISSUE_RESUBMIT_REQUIRED: '请核对并保存修订，或由有权限的人员手动发单',
  SUPPLIER_INCOMING_ISSUE_SOURCE_CHANGED: '检验来源已变更，请检查新版本并确认是否采用',
  SUPPLIER_EIGHT_D_SQE_ASSIGNMENT_INVALID: '责任 SQE 的任职或办理资格无效',
  SUPPLIER_WORKFLOW_CONFIGURATION_INVALID: '请核对内部 8D 流程绑定和专业审核配置',
  SUPPLIER_WORKFLOW_CONFIGURATION_REQUIRED: '当前组织缺少适用的内部 8D 流程绑定',
  SUPPLIER_RECORD_NOT_FOUND: '供应商资料已不可用，请重新选择',
};
export const options = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
const filters: IncomingFilter<Query>[] = [
  { key: 'createdOn', label: '登记日期', date: true }, { key: 'oaNumber', label: 'OA 单号' },
  { key: 'profileId', label: '供应商', reference: 'profiles' }, { key: 'materialCode', label: '物料编码' },
  { key: 'materialName', label: '物料名称' }, { key: 'defectDescription', label: '不良描述' }, { key: 'defectQuantity', label: '不良数', number: true },
  { key: 'incomingBatch', label: '来料批次' }, { key: 'reelCode', label: 'Reel / 追溯码' },
  { key: 'arrivalCategory', label: '到料分类', options: arrivalLabels }, { key: 'materialCategory', label: '物料类别', options: materialLabels },
  { key: 'severity', label: '严重度', options: severityLabels }, { key: 'responsibleSqeId', label: '责任 SQE', reference: 'sqes' },
  { key: 'reportReplyDueOn', label: '报告要求回复时间', date: true }, { key: 'disposition', label: '处置', options: dispositionLabels },
  { key: 'status', label: '状态', options: statusLabels },
];

export function IncomingDefectLedgerPage() {
  const scope = useIncomingScope();
  const { query } = scope;
  const sourceType = query.get('sourceType');
  const sourceId = query.get('sourceId');
  const sourceVersion = Number(query.get('sourceVersion'));
  const source: Source | undefined = (sourceType === 'IQC' || sourceType === 'KEY_MATERIAL_CHECK') && sourceId && uuid.test(sourceId) && Number.isSafeInteger(sourceVersion) && sourceVersion > 0
    ? { type: sourceType, id: sourceId, version: sourceVersion } : undefined;
  const defectId = query.get('defectId') ?? undefined;
  if (scope.invalid || ((sourceType || sourceId || query.has('sourceVersion')) && !source) || (defectId && !uuid.test(defectId))) return <Alert type="error" title="来料不良链接参数无效" showIcon />;
  return <DefectLedger key={scope.key} organizationId={scope.organizationId} source={source} defectId={defectId} />;
}

function DefectLedger({ organizationId, source, defectId }: { organizationId?: string; source?: Source; defectId?: string }) {
  const { query, setQuery } = useIncomingScope();
  const grants = useIncomingGrants(organizationId, !!defectId);
  const capabilities = useIncomingRead<Schemas['IncomingDefectCapabilitiesDto']>(incomingUrl(`${base}/capabilities`, organizationId));
  const canEdit = capabilities.data?.canRegister === true;
  const canIssue = capabilities.data?.canIssue === true;
  const refreshAccess = () => { grants.reload(); capabilities.reload(); };
  const [search, setSearch] = useState(query.get('search') ?? '');
  const [filterParams, setFilterParams] = useState(new URLSearchParams());
  const [manual, setManual] = useState(false);
  const [importing, setImporting] = useState(false);
  const requestLeave = useNavigationGuard();
  const read = useIncomingLedger<Defect>(id, base, organizationId, filterParams);
  const detail = useIncomingRead<Defect>(defectId ? incomingUrl(`${base}/${defectId}`, organizationId) : undefined);
  const [snapshot, setSnapshot] = useState<Defect>();
  const record = detail.data && detail.data.version >= (snapshot?.version ?? 0) ? detail.data : !detail.error && snapshot?.id === defectId ? snapshot : undefined;
  const select = (recordId?: string) => {
    const next = new URLSearchParams(query);
    ['sourceType', 'sourceId', 'sourceVersion', 'defectId'].forEach(key => next.delete(key));
    if (recordId) next.set('defectId', recordId);
    setQuery(next, { replace: true });
    setManual(false);
    setSnapshot(undefined);
  };
  const saved = (value: Defect) => { select(value.id); setSnapshot(value); if (value.id === defectId) detail.reload(); read.reload(); };
  const canOpen = !isIncomingDenied(read.error) && !isIncomingDenied(detail.error);
  const batch = useIncomingBatchActions({ path: base, organizationId,
    scope: JSON.stringify([organizationId, filterParams.toString(), read.pagination.current, read.pagination.pageSize]),
    rows: read.data?.items ?? [], disabled: read.loading || !!read.error, canDelete: canOpen && capabilities.data?.canDelete === true,
    dispositions: canOpen && capabilities.data?.canBulkDisposition ? Object.entries(dispositionLabels).map(([value, label]) => ({ value: value as NonNullable<Defect['disposition']>, label })) : undefined,
    label: row => row.defectDescription || row.materialCode || '来料不良记录', onDenied: refreshAccess,
    onChanged: (ids, deleted) => {
      if (defectId && ids.includes(defectId) && deleted) select();
      else if (defectId) { setSnapshot(undefined); detail.reload(); }
      if (deleted) read.refreshAfterDelete(ids.length); else read.reload();
    },
  });
  return <main className="supplier-incoming-page process-quality-compact-ledger">
    <h1 className="sr-only">来料不良台账</h1>
    <IncomingError error={grants.error} retry={grants.reload} />
    <IncomingError error={capabilities.error} retry={capabilities.reload} />
    {batch.actions}
    <IncomingFilters fields={filters} applied={filterParams} organizationId={organizationId} disabled={batch.locked}
      onApply={values => { setFilterParams(values); read.resetPage(); }}>
      {({ control, header }) => <IncomingTable read={read} empty="暂无符合条件的来料不良记录" ledgerId={id} organizationId={organizationId} requiredColumnKeys={['materialCode']}
        selectionColumn={batch.selectionColumn} pagination={{ ...read.pagination, disabled: batch.locked }}
        actionBar={<Space wrap>
          <Input.Search aria-label="搜索来料不良" placeholder="OA 单号、供应商、物料或描述" allowClear maxLength={160} value={search} disabled={batch.locked} onChange={event => setSearch(event.target.value)} onSearch={value => { const next = new URLSearchParams(filterParams); if (value.trim()) next.set('search', value.trim()); else next.delete('search'); setFilterParams(next); batch.clear(); read.resetPage(); }} />
          {canEdit && canOpen ? <Button type="primary" disabled={batch.locked} onClick={() => setManual(true)}>登记来料不良</Button> : null}
          {canEdit && canOpen ? <LedgerImportAction disabled={batch.locked} onClick={() => requestLeave(() => setImporting(true))} /> : null}
          {control}<Button disabled={batch.locked} onClick={() => { batch.clear(); read.reload(); }}>刷新</Button>
        </Space>} columns={[
          { key: 'createdOn', title: header('createdOn'), render: (_, row) => incomingCalendarLabel(row.createdAt), width: 120 },
          { key: 'oaNumber', dataIndex: 'oaNumber', title: header('oaNumber'), width: 130 },
          { key: 'profileId', title: header('profileId'), render: (_, row) => row.supplierName || row.supplierBusinessCode || '—', width: 180 },
          { key: 'materialCode', title: header('materialCode'), width: 150, render: (_, row) => row.materialCode || '未填写物料' },
          { key: 'materialName', title: header('materialName'), dataIndex: 'materialName', width: 160, render: name => name || '—' },
          { key: 'defectDescription', title: header('defectDescription'), align: 'left', ellipsis: true, width: 210, render: (_, row) => <button type="button" className="process-quality-detail-link" onClick={() => requestLeave(() => select(row.id))}>{row.defectDescription || '查看来料不良'}</button> },
          { key: 'incomingBatch', dataIndex: 'incomingBatch', title: header('incomingBatch'), width: 130, ellipsis: true },
          { key: 'reelCode', dataIndex: 'reelCode', title: header('reelCode'), width: 140, ellipsis: true },
          { key: 'arrivalCategory', title: header('arrivalCategory'), render: (_, row) => row.arrivalCategory ? arrivalLabels[row.arrivalCategory] : '—', width: 105 },
          { key: 'materialCategory', title: header('materialCategory'), render: (_, row) => row.materialCategory ? materialLabels[row.materialCategory] : '—', width: 105 },
          { key: 'defectQuantity', title: header('defectQuantity'), dataIndex: 'defectQuantity', width: 80, render: value => value ?? '—' },
          { key: 'severity', title: header('severity'), render: (_, row) => row.severity ? severityLabels[row.severity] : '—', width: 90 },
          { key: 'reportReplyDueOn', title: header('reportReplyDueOn'), dataIndex: 'reportReplyDueOn', width: 170 },
          { key: 'disposition', title: header('disposition'), render: (_, row) => row.disposition ? dispositionLabels[row.disposition] : '—', width: 90 },
          { key: 'status', title: header('status'), render: (_, row) => <Tag>{statusLabels[row.status]}</Tag>, width: 90 },
          { key: 'problem', title: '关联问题', width: 125, render: (_, row) => row.problemId ? <Link to={incomingUrl(`/app/supplier-quality/eight-d/${row.problemId}`, organizationId)}>查看 8D</Link> : row.legacyProblemId ? <Link to={incomingUrl(`/app/supplier-quality/problems/${row.legacyProblemId}`, organizationId)}>查看原单</Link> : '—' },
        ]} />}
    </IncomingFilters>
    {defectId && !record ? <Drawer open title="来料不良详情" onClose={() => select()}>{detail.loading ? <Spin /> : <IncomingError error={detail.error} retry={detail.reload} />}</Drawer> : null}
    {canOpen && record ? <DefectEditor key={`${record.id}:${record.version}:${canEdit}`} organizationId={organizationId} record={record} canEdit={canEdit} canIssue={canIssue}
      onDelete={capabilities.data?.canDelete ? () => batch.deleteRow(record) : undefined}
      canReadSource={record.source?.type === 'IQC' ? grants.has('supplier-incoming:inspections:read') : grants.has('supplier-incoming:key-materials:read')}
      close={() => select()} saved={saved} onDenied={refreshAccess} /> : null}
    {canOpen && canEdit && !defectId && (source || manual) ? <DefectEditor key={source?.id ?? 'manual'} organizationId={organizationId} source={source} canEdit close={() => select()} saved={saved} onDenied={refreshAccess} /> : null}
    {source && capabilities.data?.canRegister === false ? <Alert type="warning" showIcon title="当前账号无权登记来料不良" /> : null}
    {canOpen && canEdit && importing && <DefectImportPanel kind="incoming" organizationId={organizationId} onClose={() => setImporting(false)}
      onCommitted={() => { batch.clear(); read.reload(); }} onDenied={() => { setImporting(false); refreshAccess(); read.reload(); }} />}
    {batch.dialog}
  </main>;
}

function sharedChanges(record: Defect, body: UpdateDefect, labels: Record<string, string>) {
  const fields = { materialCode: '物料编码', incomingBatch: '来料批次', profileId: '供应商', responsibleSqeId: '责任 SQE' } as const;
  return (Object.keys(fields) as (keyof typeof fields)[]).flatMap(key => {
    const before = record[key] || null;
    const after = body[key]?.trim() || null;
    if (body[key] === undefined || before === after) return [];
    const display = (value: string | null) => {
      if (!value) return '未填写';
      if (key === 'profileId') return value === before ? record.supplierName || '原供应商' : labels[value] || '新供应商';
      if (key === 'responsibleSqeId') return labels[value] || (value === before ? '原责任 SQE' : '新责任 SQE');
      return value;
    };
    return [fields[key] + '：' + display(before) + ' → ' + display(after)];
  });
}

export function DefectEditor({ organizationId, record, source, canEdit, canIssue, canReadSource, close, saved, onDenied, onDelete, onEmbeddedCloseLockedChange }: {
  onDelete?: () => void;
  onEmbeddedCloseLockedChange?: (locked: boolean) => void;
  organizationId?: string; record?: Defect; source?: Source; canEdit: boolean; canIssue?: boolean; canReadSource?: boolean; close: () => void; saved: (value: Defect) => void; onDenied: () => void;
}) {
  const [form] = Form.useForm<FormValues>();
  const [dirty, setDirty] = useState(false);
  const [files, setFiles] = useState(record?.evidenceFileIds ?? []);
  const [uploadPending, setUploadPending] = useState(false);
  const [sync, setSync] = useState<{ body: UpdateDefect; changes: string[] }>();
  const [selectedLabels, setSelectedLabels] = useState<Record<string, string>>({});
  const rememberLabel = (item: Schemas['SupplierReferenceOptionsDto']['items'][number]) => setSelectedLabels(labels => ({ ...labels, [item.id]: item.label }));
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueTitle, setIssueTitle] = useState('');
  const [recurrence, setRecurrence] = useState<EightDRecurrence>();
  const [reason, setReason] = useState('');
  const [receipt, setReceipt] = useState<Schemas['IncomingIssueResultDto']>();
  const [compareSource, setCompareSource] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [resolvingReel, setResolvingReel] = useState(false);
  const [reelNotice, setReelNotice] = useState<string>();
  const [reelCandidate, setReelCandidate] = useState<{ fields: Pick<FormValues, 'profileId' | 'materialCode' | 'incomingBatch'>; supplier: string; material: string }>();
  const reelLookup = useRef<AbortController>(undefined);
  const requestLeave = useNavigationGuard();
  const mutation = useIncomingMutation(onDenied);
  const path = record ? `${base}/${record.id}` : base;
  useUnsavedChanges(dirty || uploadPending);
  useLayoutEffect(() => () => reelLookup.current?.abort(), [organizationId, canEdit]);
  const origin = record?.source;
  const sourceSnapshot = origin?.snapshot;
  const initial = record ? Object.fromEntries(filters.filter(field => field.key !== 'status' && field.key !== 'createdOn').map(field => [field.key, record[field.key as keyof Defect]])) : { disposition: 'OPEN' };
  function complete(value: Defect) { setDirty(false); saved(value); }
  function update(body: UpdateDefect, changes: string[]) {
    void mutation.run<Defect>(incomingUrl(path, organizationId), 'PUT', body, complete, cause => {
      if (!body.confirmMaterialSync && cause instanceof ApiError && cause.code === 'MATERIAL_SYNC_CONFIRM_REQUIRED') {
        mutation.clearError();
        setSync({ body, changes });
      }
    });
  }
  function save(values: FormValues) {
    if (reelLookup.current) return;
    const normalized = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value === '' ? null : value]));
    if (record) {
      const body: UpdateDefect = { ...normalized, expectedVersion: record.version, evidenceFileIds: files };
      const changes = sharedChanges(record, body, selectedLabels);
      if (record.analysisReferences?.length && changes.length) setSync({ body, changes });
      else update(body, changes);
    } else {
      const body: CreateDefect = { ...normalized, organizationId, source };
      void mutation.run<Defect>(base, 'POST', body, complete);
    }
  }
  function applyReel(fields: NonNullable<typeof reelCandidate>['fields']) {
    form.setFieldsValue(fields);
    setDirty(true);
    setReelCandidate(undefined);
  }
  function resetReelLookup() {
    reelLookup.current?.abort();
    reelLookup.current = undefined;
    setResolvingReel(false);
    setReelNotice(undefined);
    setReelCandidate(undefined);
  }
  async function resolveReel(raw?: string) {
    if (!canEdit || mutation.busy || uploadPending) return;
    resetReelLookup();
    if (raw !== undefined) {
      if (raw.length > 160) { setReelNotice('条码超过 160 字符，请核对标签。'); return; }
      form.setFieldValue('reelCode', raw);
      setDirty(true);
    }
    const reel = form.getFieldValue('reelCode') as string | undefined;
    const label = reel && parseMaterialBatchLabel(reel);
    if (!label) { setReelNotice('未识别为批次标签，可手工填写物料信息。'); return; }
    const controller = new AbortController();
    reelLookup.current = controller;
    setResolvingReel(true);
    try {
      const { signal } = controller;
      const supplierQuery = { kind: 'profiles', businessCode: label.supplierCode } satisfies ReelSupplierQuery;
      const [material, suppliers] = await Promise.all([
        findIncomingMaterial(label.materialCode, organizationId, signal),
        apiRequest<Schemas['SupplierReferenceOptionsDto']>(`${referencePath(supplierQuery.kind, organizationId)}&businessCode=${encodeURIComponent(supplierQuery.businessCode)}`, { signal }),
      ]);
      if (signal.aborted) return;
      const supplier = suppliers.total === 1 ? suppliers.items[0] : undefined;
      if (!material || !supplier) {
        setReelNotice(!material ? `物料「${label.materialCode}」未匹配，请核对编码或手工选择。` : `供应商「${label.supplierCode}」未匹配，请核对编码或手工选择。`);
        return;
      }
      rememberLabel(supplier);
      const fields = { profileId: supplier.id, materialCode: material.materialCode, incomingBatch: label.materialBatch };
      if (reelFields.some(key => {
        const prior = form.getFieldValue(key);
        return !!prior && prior !== fields[key];
      })) setReelCandidate({ fields, supplier: supplier.label, material: `${material.materialCode} · ${material.materialName}` });
      else applyReel(fields);
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (isIncomingDenied(cause)) onDenied();
        setReelNotice('条码查档失败，请重试或手工填写。');
      }
    } finally {
      if (reelLookup.current === controller) { reelLookup.current = undefined; setResolvingReel(false); }
    }
  }
  const lock = mutation.busy || uploadPending;
  useLayoutEffect(() => {
    onEmbeddedCloseLockedChange?.(lock || scanning);
    return () => onEmbeddedCloseLockedChange?.(false);
  }, [lock, scanning, onEmbeddedCloseLockedChange]);
  const refreshable = canEdit && canReadSource && record && origin && record.disposition !== 'CLOSED' && !record.problemId && !record.legacyProblemId && !receipt;
  const content = <div className="supplier-incoming-detail">
      <IncomingError error={mutation.error} />
      {source && !record ? <Space orientation="vertical">
        <Descriptions column={1} items={[{ key: 'source', label: '来源', children: sourceLabels[source.type] }, { key: 'version', label: '检验版本', children: source.version }]} />
        <Button type="primary" loading={mutation.busy} onClick={() => void mutation.run<Defect>(base, 'POST', { organizationId, source } satisfies CreateDefect, complete)}>从检验来源登记</Button>
      </Space> : <>
        {origin ? <Descriptions bordered size="small" column={{ xs: 1, sm: 2 }} items={[
          { key: 'type', label: '来源', children: sourceLabels[origin.type] },
          { key: 'version', label: '检验版本', children: origin.version },
          { key: 'reference', label: '来源编号', children: String(sourceSnapshot?.mesInspectionCode ?? sourceSnapshot?.external_record_key ?? '未记录') },
          { key: 'number', label: '来源照片 / 附件', children: origin.evidenceFileIds.length },
        ]} /> : null}
        {origin?.evidenceFileIds.length ? <AttachmentPanel resource={{ resourceType: origin.type === 'IQC' ? 'supplier-incoming' : 'supplier-key-material-check', resourceId: origin.id }} heading="来源证据" fileIds={origin.evidenceFileIds} readOnly /> : null}
        {refreshable && <Space orientation="vertical" align="start">
          <Button disabled={dirty || lock || resolvingReel} onClick={() => setCompareSource(true)}>检查来源新版本</Button>
          {compareSource && <IncomingSourceComparison origin={origin} organizationId={organizationId} submitted={record.status === 'SUBMITTED'} disabled={dirty || lock || resolvingReel} close={() => setCompareSource(false)}
            confirm={version => {
              setCompareSource(false);
              const body: Schemas['IncomingSourceRefreshDto'] = { expectedVersion: record.version, source: { version } };
              void mutation.run<Defect>(incomingUrl(`${path}/source-refresh`, organizationId), 'PUT', body, complete);
            }} />}
        </Space>}
        {record?.legacyProblemId ? <Link to={incomingUrl(`/app/supplier-quality/problems/${record.legacyProblemId}`, organizationId)}>查看原供应商问题</Link> : null}
        <Form form={form} layout="vertical" disabled={!canEdit || mutation.busy} onValuesChange={changed => {
          setDirty(true);
          if ('reelCode' in changed) resetReelLookup();
          else if (reelFields.some(key => key in changed)) setReelCandidate(undefined);
        }} onFinish={save}
          initialValues={{ ...initial, defectDescription: record?.defectDescription, receivedQuantity: record?.receivedQuantity, sampledQuantity: record?.sampledQuantity, defectQuantity: record?.defectQuantity }}>
          <Form.Item label="Reel / 追溯码" htmlFor="incoming-reel">
            <Space wrap>
              <Form.Item name="reelCode" noStyle><Input id="incoming-reel" maxLength={160} onPressEnter={event => { event.preventDefault(); void resolveReel(); }} /></Form.Item>
              {canEdit && <><Button loading={resolvingReel} onClick={() => void resolveReel()}>识别条码</Button><Button disabled={resolvingReel} onClick={() => setScanning(true)}>扫描批次标签</Button></>}
            </Space>
          </Form.Item>
          {reelNotice && <Alert type="warning" showIcon title={reelNotice} />}
          {reelCandidate && <Alert type="warning" showIcon title="条码信息与已填写内容不同" description={`${reelCandidate.material} / ${reelCandidate.supplier} / 批次 ${reelCandidate.fields.incomingBatch}`}
            action={<Space wrap><Button onClick={() => setReelCandidate(undefined)}>保留原值</Button><Button type="primary" onClick={() => applyReel(reelCandidate.fields)}>采用条码信息</Button></Space>} />}
          <div className="supplier-incoming-form-grid">
            <Form.Item name="oaNumber" label="OA 单号"><Input maxLength={160} /></Form.Item>
            <Form.Item name="profileId" label="供应商" extra={record?.supplierName ? `原登记供应商：${record.supplierName}` : undefined}><SupplierReferenceSelect path={referencePath('profiles', organizationId)} onSelectOption={rememberLabel} onResolved={rememberLabel} /></Form.Item>
            <Form.Item name="materialCode" label="物料编码" rules={record ? undefined : [{ required: true, message: '请选择物料编码' }]}><MaterialMasterSelect organizationId={organizationId} originalCode={record?.materialCode} originalName={record?.materialName} /></Form.Item>
            <Form.Item name="incomingBatch" label="来料批次"><Input maxLength={160} /></Form.Item>
            <Form.Item name="arrivalCategory" label="到料分类"><Select allowClear options={options(arrivalLabels)} onClear={() => form.setFieldValue('arrivalCategory', null)} /></Form.Item>
            <Form.Item name="materialCategory" label="物料类别"><Select allowClear options={options(materialLabels)} onClear={() => form.setFieldValue('materialCategory', null)} /></Form.Item>
            <Form.Item name="receivedQuantity" label="到货数量"><InputNumber min={1} max={2147483647} precision={0} /></Form.Item>
            <Form.Item name="sampledQuantity" label="抽检数量"><InputNumber min={1} max={2147483647} precision={0} /></Form.Item>
            <Form.Item name="defectQuantity" label="实际不良数量"><InputNumber min={1} max={2147483647} precision={0} /></Form.Item>
            <Form.Item name="severity" label="严重度"><Select allowClear options={options(severityLabels)} onClear={() => form.setFieldValue('severity', null)} /></Form.Item>
            <Form.Item name="responsibleSqeId" label="责任 SQE"><SupplierReferenceSelect path={referencePath('sqes', organizationId)} onSelectOption={rememberLabel} onResolved={rememberLabel} /></Form.Item>
            <Form.Item name="reportReplyDueOn" label="报告要求回复时间" extra="分析与对策制定完成期限"><Input type="date" /></Form.Item>
            <Form.Item name="disposition" label="处置"><Select options={options(dispositionLabels)} /></Form.Item>
          </div>
          <Form.Item name="defectDescription" label="不良描述"><Input.TextArea maxLength={10000} rows={4} /></Form.Item>
          {record ? <AttachmentPanel resource={{ resourceType: 'supplier-incoming-defect', resourceId: record.id }} heading="不良照片" fileIds={files} imagesOnly readOnly={!canEdit || mutation.busy}
            onLocalPendingChange={setUploadPending} onReady={file => { setFiles(current => [...new Set([...current, file.id])]); setDirty(true); }}
            onDetach={fileId => { setFiles(current => current.filter(value => value !== fileId)); setDirty(true); }} /> : null}
          <Space wrap>
            {canEdit ? <Button type="primary" htmlType="submit" loading={mutation.busy} disabled={uploadPending || resolvingReel}>{record?.status === 'SUBMITTED' ? '保存修订' : '保存草稿'}</Button> : null}
            {canEdit && record?.status === 'DRAFT' ? <Button disabled={dirty || lock || resolvingReel} onClick={() => void mutation.run<Defect>(incomingUrl(`${path}/submit`, organizationId), 'PUT', { expectedVersion: record.version } satisfies Schemas['IncomingVersionDto'], complete)}>提交不良记录</Button> : null}
            {canIssue && record?.status === 'SUBMITTED' && !record.problemId && !receipt ? <><Button disabled={dirty || lock || resolvingReel} onClick={() => { setRecurrence(undefined); setReason(''); setIssueTitle((record.defectDescription?.trim() ?? '').slice(0, 200).replace(/[\uD800-\uDBFF]$/, '')); setIssueOpen(true); }}>手动发单</Button>
              <Modal open={issueOpen} title="发起来料 8D" okText="确认发起8D" cancelText="取消" confirmLoading={mutation.busy}
                okButtonProps={{ disabled: !recurrence || !issueTitle.trim() || lock }} cancelButtonProps={{ disabled: lock }} keyboard={!lock} closable={!lock} mask={{ closable: !lock }}
                onCancel={() => { if (!lock) setIssueOpen(false); }} onOk={() => {
                  if (!recurrence || !issueTitle.trim() || lock) return;
                  void mutation.run<Schemas['IncomingIssueResultDto']>(incomingUrl(`${path}/issue`, organizationId), 'POST',
                    { expectedVersion: record.version, recurrence, issueTitle: issueTitle.trim(), ...(reason.trim() ? { reason: reason.trim() } : {}) } satisfies Schemas['ManualIncomingIssueDto'],
                    result => { setReceipt(result); setIssueOpen(false); });
                }}>
                <p>已选择 1 条来源 · {record.materialCode}</p>
                <IncomingError error={mutation.error} />
                <Form.Item label="问题标题" required htmlFor="incoming-eight-d-title">
                  <Input id="incoming-eight-d-title" maxLength={200} disabled={lock} value={issueTitle} onChange={event => setIssueTitle(event.target.value)} />
                </Form.Item>
                <EightDRecurrenceFields value={recurrence} reason={reason} disabled={lock} onChange={setRecurrence} onReasonChange={setReason} />
              </Modal></> : null}
          </Space>
        </Form>
        {record && sync && canEdit && <Modal open title="确认同步物料解析" okText="确认同步" cancelText="返回修改"
          onCancel={() => setSync(undefined)} okButtonProps={{ disabled: lock || resolvingReel }}
          onOk={() => { setSync(undefined); update({ ...sync.body, confirmMaterialSync: true }, sync.changes); }}>
          <p>本次修改将同步至{record.analysisReferences?.map(item => item.number).join('、') || '关联物料解析单'}</p>
          {sync.changes.map(change => <div key={change}>{change}</div>)}
        </Modal>}
        {record && <IncomingHistory updates={record.updateRecords} references={record.analysisReferences} organizationId={organizationId}
          resource={{ resourceType: 'supplier-incoming-defect', resourceId: record.id }} />}
        {scanning && canEdit && <ProcessTraceScanner purpose="material-batch" onScan={raw => void resolveReel(raw)} onClose={() => setScanning(false)} />}
        {receipt ? <Alert type="success" showIcon title={`已发单 ${receipt.reportNumber}`} action={<Link to={incomingUrl(`/app/supplier-quality/eight-d/${receipt.id}`, organizationId)}>打开 8D</Link>} /> : null}
        {record?.status === 'SUBMITTED' ? <IssueStatus path={path} organizationId={organizationId} /> : null}
      </>}
    </div>;
  if (onEmbeddedCloseLockedChange) return content;
  return <Drawer open title={record ? '来料不良详情' : '登记来料不良'} size="min(760px, 100vw)" classNames={{ header: 'process-quality-drawer-header' }} mask={{ closable: !lock && !scanning }} closable={!lock} keyboard={!lock && !scanning} onClose={() => { if (!lock && !scanning) requestLeave(close, true); }}
    extra={onDelete ? <Button danger disabled={lock || scanning} onClick={onDelete}>删除台账</Button> : undefined}>{content}</Drawer>;
}

function IncomingSourceComparison({ origin, organizationId, submitted, disabled, close, confirm }: {
  origin: NonNullable<Defect['source']>; organizationId?: string; submitted: boolean; disabled: boolean; close: () => void; confirm: (version: number) => void;
}) {
  const collection = origin.type === 'IQC' ? 'inspections' : 'key-material-checks';
  const latest = useIncomingRead<Schemas['IncomingInspectionDto'] | Schemas['KeyMaterialCheckDto']>(incomingUrl(`${incomingApi}/${collection}/${origin.id}`, organizationId));
  const candidate = latest.data?.id === origin.id && latest.data.organizationId === origin.organizationId ? latest.data : undefined;
  const label = candidate?.conclusion === 'NG' ? '不合格' : candidate?.conclusion === 'PASS' ? '合格' : '待判定';
  const eligibleStatus = origin.type === 'IQC' ? candidate?.status === 'COMPLETED' || candidate?.status === 'CORRECTED'
    : candidate?.status === 'PENDING_REVIEW' || candidate?.status === 'CONFIRMED' || candidate?.status === 'AWAITING_ASSIGNMENT';
  const linked = candidate && 'problemLinks' in candidate && !!candidate.problemLinks?.length;
  const available = candidate && candidate.version > origin.version && candidate.conclusion === 'NG' && eligibleStatus && !linked;
  return <Space orientation="vertical" align="start">
    {latest.loading ? <Spin /> : null}
    <IncomingError error={latest.error} retry={latest.reload} />
    {latest.data && !candidate ? <Alert type="warning" title="无法核对来源记录" /> : null}
    {candidate ? <>
      <Descriptions bordered size="small" column={1} items={[
        { key: 'saved', label: '已确认来源版本', children: origin.version },
        { key: 'latest', label: '最新来源版本', children: candidate.version },
        { key: 'conclusion', label: '最新检验结论', children: label },
        { key: 'material', label: '来源物料编码', children: candidate.materialCode },
        { key: 'reference', label: '来料批次 / MES 单号', children: 'incomingBatch' in candidate ? candidate.incomingBatch : candidate.mesInspectionCode || '—' },
      ]} />
      {available ? <Alert type="info" showIcon title="确认后将更新来源快照，已登记的台账事实和历史快照继续保留。"
        description={submitted ? '系统将重新评估自动发单。' : undefined} />
        : <Alert type="warning" showIcon title={linked ? '最新来源已关联供应商问题' : candidate.conclusion === 'PASS' ? '最新来源已判定合格' : candidate.version <= origin.version ? '当前已是最新确认版本' : '最新来源暂不符合不良登记条件'} />}
    </> : null}
    <Space wrap>
      {available ? <Button type="primary" disabled={disabled} onClick={() => confirm(candidate.version)}>确认采用新版本</Button> : null}
      <Button onClick={close}>关闭版本对照</Button>
    </Space>
  </Space>;
}

function IssueStatus({ path, organizationId }: { path: string; organizationId?: string }) {
  const response = useIncomingRead<Schemas['IncomingIssueStatusDto']>(incomingUrl(`${path}/issue-status`, organizationId));
  if (response.error) return <IncomingError error={response.error} retry={response.reload} />;
  if (!response.data) return null;
  const labels = { NOT_APPLICABLE: '可手动判断是否发单', PENDING: '待系统发单', BLOCKED: '发单待处理', ISSUED: '已发单', LEGACY: '已有关联原单' };
  return <Space wrap><Tag>{labels[response.data.status]}</Tag>{response.data.reason ? <span>{issueReasons[response.data.reason] ?? '发单未完成，请核对记录和流程配置'}</span> : null}<Button size="small" onClick={response.reload}>刷新发单状态</Button></Space>;
}
