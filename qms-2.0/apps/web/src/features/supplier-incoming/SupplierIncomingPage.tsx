import type { components, operations } from '@qms/contracts';
import { Alert, Button, Descriptions, Drawer, Empty, Form, Input, InputNumber, Modal, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link, useInRouterContext, useSearchParams } from 'react-router-dom';
import { ApiError, apiRequest, csrfToken, safeAccountError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { IncomingHistory } from './IncomingHistory';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import type { Attachment } from '../attachments/attachments';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { MaterialMasterSelect } from './MaterialMasterSelect';
import { IncomingFilters, referencePath, type IncomingFilter } from './IncomingFilters';
import { defectSourceUrl, incomingApi, incomingPath, incomingUrl } from './incomingRoutes';
import { IncomingTable, useIncomingGrants, useIncomingLedger, useIncomingRead } from './incomingUi';
import { useIncomingBatchActions } from './IncomingBatchActions';
import './supplier-incoming.css';

type CreateInput = components['schemas']['CreateIncomingInspectionDto'];
type CompleteInput = components['schemas']['CompleteIncomingInspectionDto'];
type CorrectInput = components['schemas']['CorrectIncomingInspectionDto'];
type Inspection = components['schemas']['IncomingInspectionDto'];
type InspectionQuery = NonNullable<operations['SupplierIncomingController_list']['parameters']['query']>;
type InspectionStatus = Inspection['status'];
type MutationBody = CreateInput | CompleteInput | CorrectInput | { fileId: string; expectedVersion: number; organizationId?: string };

const basePath = '/api/v1/supplier-incoming/inspections';
const statusLabels: Record<InspectionStatus, string> = { DRAFT: '草稿', COMPLETED: '已完成', CORRECTED: '已更正' };
const inspectionFilters: IncomingFilter<InspectionQuery>[] = [
  { key: 'profileId', label: '供应商', reference: 'profiles' }, { key: 'materialCode', label: '物料编码' },
  { key: 'materialName', label: '物料名称' }, { key: 'incomingBatch', label: '来料批次' },
  { key: 'conclusion', label: '结论', options: { PENDING: '未完成', PASS: 'PASS', NG: 'NG' } }, { key: 'status', label: '状态', options: statusLabels },
];

function isDenied(cause: unknown) {
  return cause instanceof ApiError && (cause.status === 403 || cause.code === 'FEATURE_PERMISSION_DENIED' || cause.code === 'ORGANIZATION_SCOPE_DENIED');
}

function statusTag(status: InspectionStatus) {
  return <Tag color={status === 'COMPLETED' ? 'green' : status === 'CORRECTED' ? 'blue' : 'gold'}>{statusLabels[status]}</Tag>;
}

async function mutate<T>(path: string, method: 'POST' | 'PUT', body: MutationBody) {
  const token = await csrfToken();
  return apiRequest<T>(path, { method, headers: { 'x-csrf-token': token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) });
}

function errorTitle(cause: unknown, fallback: string) {
  if (cause instanceof ApiError && cause.code === 'SUPPLIER_INCOMING_MATERIAL_NOT_FOUND') return '物料主数据已不可用，请重新选择物料编码';
  return isDenied(cause) ? '暂无 IQC 台账访问权限' : cause instanceof ApiError ? safeAccountError(cause) : fallback;
}

export function SupplierIncomingPage() {
  const inRouter = useInRouterContext();
  return inRouter ? <RoutedInspectionLedger /> : <InspectionLedger />;
}

function RoutedInspectionLedger() {
  const [query, setQuery] = useSearchParams();
  const organizationId = query.get('organizationId') ?? undefined;
  const initialId = query.get('inspectionId') ?? undefined;
  return <InspectionLedger key={JSON.stringify([organizationId, initialId])} initialId={initialId} organizationId={organizationId} clearInitial={() => {
    const next = new URLSearchParams(query);
    next.delete('inspectionId');
    setQuery(next, { replace: true });
  }} />;
}

function InspectionLedger({ initialId, organizationId, clearInitial }: { initialId?: string; organizationId?: string; clearInitial?: () => void }) {
  const requestLeave = useNavigationGuard();
  const [filters, setFilters] = useState(new URLSearchParams());
  const read = useIncomingLedger<Inspection>('supplier-incoming', basePath, organizationId, filters);
  const [selectedId, setSelectedId] = useState<string | undefined>(initialId);
  const [createOpen, setCreateOpen] = useState(false);
  const grants = useIncomingGrants(organizationId);
  const canDelete = grants.has('supplier-incoming:inspections:write');
  const closeDetail = () => { setSelectedId(undefined); if (initialId) clearInitial?.(); };
  const [detailRevision, setDetailRevision] = useState(0);
  const batch = useIncomingBatchActions({ path: basePath, organizationId,
    scope: JSON.stringify([organizationId, filters.toString(), read.pagination.current, read.pagination.pageSize]),
    rows: read.data?.items ?? [], canDelete, disabled: read.loading || !!read.error,
    label: row => `${row.materialCode} ${row.incomingBatch}`, onDenied: grants.reload,
    onChanged: (ids, deleted) => {
      if (selectedId && deleted && ids.includes(selectedId)) closeDetail();
      else if (selectedId) setDetailRevision(value => value + 1);
      if (deleted) read.refreshAfterDelete(ids.length); else read.reload();
    },
  });

  return <main className="supplier-incoming-page process-quality-compact-ledger">
    <h1 className="sr-only">来料检验台账</h1>
      <IncomingFilters fields={inspectionFilters} organizationId={organizationId} applied={filters} disabled={batch.locked} onApply={next => requestLeave(() => { setFilters(next); read.resetPage(); })}>
      {({ control, header }) => <IncomingTable read={read} ledgerId="supplier-incoming" organizationId={organizationId} requiredColumnKeys={['supplierName']}
        loadError="IQC 台账加载失败，请重试。"
        selectionColumn={batch.selectionColumn} pagination={{ ...read.pagination, disabled: batch.locked }}
        empty={filters.size ? '没有匹配的检验记录' : '暂无来料检验记录'} actionBar={<Space wrap>{control}
          <Button disabled={batch.locked} onClick={() => { batch.clear(); read.reload(); }} loading={read.loading}>刷新</Button><Button type="primary" disabled={batch.locked} onClick={() => setCreateOpen(true)}>新建检验草稿</Button>
        </Space>} columns={[
        { key: 'supplierName', title: header('profileId'), width: 180, dataIndex: 'supplierName', render: (value: string, row) => <button className="process-quality-detail-link" type="button" onClick={() => requestLeave(() => setSelectedId(row.id))}>{value || row.supplierBusinessCode}</button> },
        { key: 'materialCode', title: header('materialCode'), width: 150, dataIndex: 'materialCode', ellipsis: true }, { key: 'materialName', title: header('materialName'), width: 160, dataIndex: 'materialName', ellipsis: true, render: name => name || '—' }, { key: 'incomingBatch', title: header('incomingBatch'), width: 140, dataIndex: 'incomingBatch', ellipsis: true },
        { title: '收货 / 抽检', key: 'quantity', render: (_: unknown, row) => `${row.receivedQuantity} / ${row.sampledQuantity}` },
        { key: 'conclusion', title: header('conclusion'), width: 96, dataIndex: 'conclusion', render: (value: Inspection['conclusion']) => value === 'PENDING' ? '未完成' : value }, { key: 'status', title: header('status'), width: 100, dataIndex: 'status', render: statusTag },
        { key: 'updatedAt', title: '更新时间', width: 165, dataIndex: 'updatedAt', render: (value: string) => new Date(value).toLocaleString('zh-CN') },
      ]} />}
      </IncomingFilters>
    {createOpen ? <CreateInspectionModal organizationId={organizationId} close={() => setCreateOpen(false)} saved={() => { setCreateOpen(false); read.resetPage(); read.reload(); }} /> : null}
    {selectedId ? <InspectionDrawer key={`${selectedId}:${detailRevision}`} id={selectedId} organizationId={organizationId} close={closeDetail} refreshed={read.reload} onDelete={canDelete ? batch.deleteRow : undefined} /> : null}
    {batch.actions}
    {batch.dialog}
  </main>;
}

function CreateInspectionModal({ organizationId, close, saved }: { organizationId?: string; close: () => void; saved: () => void }) {
  const [form] = Form.useForm<CreateInput>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [dirty, setDirty] = useState(false);
  const requestLeave = useNavigationGuard();
  useUnsavedChanges(dirty);
  function cancel() { if (!busy && !pending.current) requestLeave(close, true); }
  useNavigationBusy(busy);
  const [error, setError] = useState<unknown>();
  async function submit(values: CreateInput) {
    if (pending.current) return; pending.current = true;
    setBusy(true); setError(undefined);
    try { await mutate<Inspection>(basePath, 'POST', { ...values, organizationId, sourceSystem: 'MANUAL' }); form.resetFields(); saved(); }
    catch (cause) { setError(cause); }
    finally { pending.current = false; setBusy(false); }
  }
  return <Modal open title="新建来料检验草稿" footer={null} onCancel={cancel} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}>
    {error ? <Alert type={isDenied(error) ? 'warning' : 'error'} showIcon title={errorTitle(error, '草稿创建失败，请检查填写内容。')} description={error instanceof ApiError ? error.traceId : undefined} /> : null}
    <Form form={form} layout="vertical" onValuesChange={() => setDirty(true)} onFinish={submit} disabled={busy} initialValues={{ sourceSystem: 'MANUAL' }}>
      <Form.Item name="profileId" label="供应商" rules={[{ required: true, message: '请选择供应商' }]}><SupplierReferenceSelect path={referencePath('profiles', organizationId)} /></Form.Item>
      <div className="supplier-incoming-form-grid"><Form.Item name="materialCode" label="物料编码" rules={[{ required: true, message: '请选择物料编码' }]}><MaterialMasterSelect organizationId={organizationId} /></Form.Item><Form.Item name="incomingBatch" label="来料批次" rules={[{ required: true, message: '请输入来料批次' }]}><Input maxLength={160} /></Form.Item><Form.Item name="receivedQuantity" label="收货数量" rules={[{ required: true, type: 'number', min: 1, message: '请输入收货数量' }]}><InputNumber min={1} precision={0} style={{ width: '100%' }} /></Form.Item><Form.Item name="sampledQuantity" label="抽检数量" rules={[{ required: true, type: 'number', min: 1, message: '请输入抽检数量' }]}><InputNumber min={1} precision={0} style={{ width: '100%' }} /></Form.Item></div>
      <Form.Item label="来源系统"><Input value="人工登记（MANUAL）" disabled /></Form.Item><Form.Item><Space><Button disabled={busy} onClick={cancel}>取消</Button><Button type="primary" htmlType="submit" loading={busy}>保存草稿</Button></Space></Form.Item>
    </Form>
  </Modal>;
}

function InspectionDrawer({ id, organizationId, close, refreshed, onDelete }: { id: string; organizationId?: string; close: () => void; refreshed: () => void; onDelete?: (record: Inspection) => void }) {
  const inRouter = useInRouterContext();
  const [record, setRecord] = useState<Inspection>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>();
  const [actionError, setActionError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [readyPhoto, setReadyPhoto] = useState<Attachment>();
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<unknown>();
  const pending = useRef(false);
  const requestLeave = useNavigationGuard();
  const locked = busy || photoBusy;
  useNavigationBusy(locked);
  useUnsavedChanges(!!readyPhoto && !(record?.photos ?? []).some(photo => photo.file_id === readyPhoto.id));
  function closeDrawer() { if (!locked && !pending.current) requestLeave(close, true); }

  async function load() {
    setLoading(true); setError(undefined);
    try { setRecord(await apiRequest<Inspection>(incomingUrl(`${basePath}/${encodeURIComponent(id)}`, organizationId))); }
    catch (cause) { setRecord(undefined); setError(cause); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [id]);
  async function complete(conclusion: CompleteInput['conclusion']) {
    if (!record || pending.current) return; pending.current = true; setBusy(true); setActionError(undefined);
    try { await mutate<Inspection>(incomingUrl(`${basePath}/${id}/complete`, organizationId), 'PUT', { expectedVersion: record.version, conclusion }); await load(); refreshed(); }
    catch (cause) { setActionError(cause); }
    finally { pending.current = false; setBusy(false); }
  }
  async function attachPhoto() {
    if (!record || pending.current || !readyPhoto || readyPhoto.status !== 'AVAILABLE' || readyPhoto.scanStatus !== 'CLEAN') return; pending.current = true; setPhotoBusy(true); setPhotoError(undefined);
    try { await mutate(`${basePath}/${id}/photos`, 'POST', { organizationId, fileId: readyPhoto.id, expectedVersion: record.version }); setReadyPhoto(undefined); await load(); refreshed(); }
    catch (cause) { setPhotoError(cause); }
    finally { pending.current = false; setPhotoBusy(false); }
  }
  const linkedProblemId = record?.problemLinks?.[0]?.problem_id;
  const canOfferDefect = record && !linkedProblemId && record.conclusion === 'NG' && record.status !== 'DRAFT';
  const defectCapabilities = useIncomingRead<components['schemas']['IncomingDefectCapabilitiesDto']>(canOfferDefect
    ? incomingUrl(`${incomingApi}/defects/capabilities`, organizationId) : undefined);
  const defectTarget = canOfferDefect && !locked && defectCapabilities.data?.canRegister
    ? defectSourceUrl('IQC', record.id, record.version, organizationId) : undefined;
  return <Drawer open title="来料检验详情" size="min(760px, 100vw)" onClose={closeDrawer} closable={!locked} keyboard={!locked} mask={{ closable: !locked }}
    classNames={{ header: 'process-quality-drawer-header' }} extra={!loading && record ? <Space wrap>
      {onDelete && <Button danger disabled={locked} onClick={() => onDelete(record)}>删除台账</Button>}
      {record.status === 'DRAFT' ? <>
      <Button type="primary" disabled={locked} loading={busy} onClick={() => void complete('PASS')}>完成并判定合格</Button>
      <Button danger disabled={locked} loading={busy} onClick={() => void complete('NG')}>完成并判定不合格</Button>
      </> : <Button disabled={locked} onClick={() => setCorrectionOpen(true)}>发起更正</Button>}
    </Space> : null}>
    {loading ? <div className="supplier-incoming-loading"><Spin /></div> : error ? <Alert type={isDenied(error) ? 'warning' : 'error'} showIcon title={errorTitle(error, '详情加载失败，请重试。')} action={!isDenied(error) ? <Button onClick={() => void load()}>重试</Button> : undefined} /> : record ? <div className="supplier-incoming-detail">
      <Space align="center">{statusTag(record.status)}<Typography.Text type="secondary">版本 {record.version}</Typography.Text></Space>
      {record.materialName && <Descriptions column={1} items={[{ key: 'materialName', label: '物料名称', children: record.materialName }]} />}
      <Descriptions column={{ xs: 1, sm: 2 }} items={[{ key: 'id', label: '检验记录 ID', children: <Typography.Text copyable={{ text: record.id }}>{record.id}</Typography.Text>, span: 2 }, { key: 'supplier', label: '供应商', children: record.supplierName || record.supplierBusinessCode }, { key: 'material', label: '物料编码', children: record.materialCode }, { key: 'batch', label: '来料批次', children: record.incomingBatch }, { key: 'quantity', label: '收货 / 抽检', children: `${record.receivedQuantity} / ${record.sampledQuantity}` }, { key: 'conclusion', label: '结论', children: record.conclusion === 'PENDING' ? '未完成' : record.conclusion }, { key: 'source', label: '来源', children: record.sourceSystem === 'MANUAL' ? '人工登记' : 'MES' }, { key: 'reason', label: '更正原因', children: record.correctionReason ?? '—' }]} />
      {actionError ? <Alert type={isDenied(actionError) ? 'warning' : 'error'} showIcon title={errorTitle(actionError, '操作失败，请刷新后重试。')} description={actionError instanceof ApiError ? actionError.traceId : undefined} /> : null}
      <Space wrap>
        {linkedProblemId ? <a href={incomingUrl(`/app/supplier-quality/problems/${linkedProblemId}`, organizationId)}>查看供应商问题</a> : null}
        {defectTarget ? inRouter ? <Link to={defectTarget}>登记来料不良</Link> : <a href={defectTarget}>登记来料不良</a> : null}
        {inRouter && !locked ? <Link to={incomingUrl(`${incomingPath}/key-materials`, organizationId, new URLSearchParams({ inspectionId: record.id }))}>重点物料检查</Link> : null}
      </Space>
      <section className="supplier-incoming-detail-section"><Typography.Title level={4}>检验项目</Typography.Title><Table<components['schemas']['IncomingInspectionItemDto']> size="small" rowKey={(item) => item.id ?? `${item.order}-${item.name}`} pagination={false} dataSource={record.items ?? []} locale={{ emptyText: '未记录检验项目' }} columns={[{ title: '序号', dataIndex: 'order' }, { title: '项目', dataIndex: 'name' }, { title: '实测值', dataIndex: 'measuredValue', render: (value?: string) => value || '—' }, { title: '结果', dataIndex: 'result' }]} /></section>
      <section className="supplier-incoming-detail-section"><Typography.Title level={4}>检验照片</Typography.Title>{photoError ? <Alert type={isDenied(photoError) ? 'warning' : 'error'} showIcon title={errorTitle(photoError, '照片归档失败，请检查文件状态或刷新版本。')} action={photoError instanceof ApiError && photoError.status === 409 ? <Button onClick={() => void load()}>重新加载</Button> : undefined} /> : null}<AttachmentPanel resource={{ resourceType: 'supplier-incoming', resourceId: record.id }} fileIds={(record.photos ?? []).map((photo) => photo.file_id).filter((value): value is string => Boolean(value))} readOnly={record.status === 'CORRECTED' || locked} onReady={(file) => setReadyPhoto(file)} onRemoved={(fileId) => { if (readyPhoto?.id === fileId) setReadyPhoto(undefined); }} />{readyPhoto && !(record.photos ?? []).some((photo) => (photo.file_id) === readyPhoto.id) ? <Button type="primary" loading={photoBusy} onClick={() => void attachPhoto()}>归档已扫描照片</Button> : null}<Table size="small" rowKey="id" pagination={false} dataSource={record.photos ?? []} locale={{ emptyText: '尚未归档照片' }} columns={[{ title: '照片', render: (_: unknown, photo) => photo.file_id }, { title: '归档时间', dataIndex: 'created_at', render: (value?: string) => value ? new Date(value).toLocaleString('zh-CN') : '—' }]} /></section>
      <IncomingHistory updates={record.updateRecords} resource={{ resourceType: 'supplier-incoming', resourceId: record.id }} />
    </div> : <Empty description="检验记录不存在" />}
    {correctionOpen && record ? <CorrectionModal record={record} organizationId={organizationId} close={() => setCorrectionOpen(false)} saved={() => { setCorrectionOpen(false); void load(); refreshed(); }} /> : null}
  </Drawer>;
}

function CorrectionModal({ record, organizationId, close, saved }: { record: Inspection; organizationId?: string; close: () => void; saved: (record: Inspection) => void }) {
  const [form] = Form.useForm<CorrectInput>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [dirty, setDirty] = useState(false);
  const requestLeave = useNavigationGuard();
  useUnsavedChanges(dirty);
  function cancel() { if (!busy && !pending.current) requestLeave(close, true); }
  useNavigationBusy(busy);
  const [error, setError] = useState<unknown>();
  async function submit(values: CorrectInput) { if (pending.current) return; pending.current = true; setBusy(true); setError(undefined); try { saved(await mutate<Inspection>(incomingUrl(`${basePath}/${record.id}/correct`, organizationId), 'PUT', { ...values, expectedVersion: record.version })); } catch (cause) { setError(cause); } finally { pending.current = false; setBusy(false); } }
  return <Modal open title="更正检验结论" footer={null} onCancel={cancel} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}>{error ? <Alert type={isDenied(error) ? 'warning' : 'error'} showIcon title={errorTitle(error, '更正失败，请重试。')} /> : null}<Form form={form} layout="vertical" onValuesChange={() => setDirty(true)} onFinish={submit} disabled={busy}><Form.Item name="conclusion" label="更正结论" rules={[{ required: true, message: '请选择更正结论' }]}><Select options={[{ value: 'PASS', label: '合格' }, { value: 'NG', label: '不合格' }]} /></Form.Item><Form.Item name="reason" label="更正原因" rules={[{ required: true, min: 1, message: '请填写更正原因' }]}><Input.TextArea rows={4} maxLength={2000} showCount /></Form.Item><Space><Button disabled={busy} onClick={cancel}>取消</Button><Button type="primary" htmlType="submit" loading={busy}>提交更正</Button></Space></Form></Modal>;
}
