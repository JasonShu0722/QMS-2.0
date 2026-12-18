import type { components } from '@qms/contracts';
import { Alert, Button, Descriptions, Drawer, Empty, Form, Input, InputNumber, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, apiRequest, csrfToken, safeAccountError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { LedgerTable, useLedgerPageSize } from '../../ui/ledger';
import { subscribeSessionSignals } from '../auth/session-invalidation';
import { useInternalAccess } from '../navigation/InternalAccess';
import { readOrganizationPermissions } from '../navigation/organization-permissions';
import './supplier-asn.css';

type Asn = components['schemas']['SupplierAsnDto']; type AsnPage = components['schemas']['SupplierAsnPageDto']; type Profile = components['schemas']['SupplierProfileDto']; type ProfilePage = components['schemas']['SupplierProfilePageDto'];
type Permissions = components['schemas']['PermissionsResponseDto']; type CreateAsn = components['schemas']['CreateSupplierAsnDto'];
function errorText(cause: unknown, fallback: string) { return cause instanceof ApiError ? safeAccountError(cause) : fallback; }
const statusLabels: Record<string, string> = { DRAFT: '草稿', SUBMITTED: '已提交', RECEIVED: '已收货', CANCELLED: '已取消' };

export function SupplierAsnPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useLedgerPageSize('supplier-asn');
  const [total, setTotal] = useState(0);
  const requestLeave = useNavigationGuard();
  const [detailBusy, setDetailBusy] = useState(false);
  const [rows, setRows] = useState<Asn[]>([]); const [permissions, setPermissions] = useState<Permissions>(); const [selectedId, setSelectedId] = useState<string>(); const [selected, setSelected] = useState<Asn>(); const [detailError, setDetailError] = useState<string>(); const [detailLoading, setDetailLoading] = useState(false); const [loading, setLoading] = useState(true); const [error, setError] = useState<string>(); const [revision, setRevision] = useState(0);
  const { snapshot, provided } = useInternalAccess();
  const [readDenied, setReadDenied] = useState(false);
  const hasGrant = (grant: string) => !readDenied && (provided
    ? snapshot.status === 'ready' && snapshot.grants.has(grant)
    : !!permissions?.permissions.includes(grant));
  const canWrite = hasGrant('supplier-asn:write'); const canSubmit = hasGrant('supplier-asn:submit');
  const [keepCreateMounted, setKeepCreateMounted] = useState(canWrite);
  const permissionPending = provided && snapshot.status === 'loading' && !readDenied;
  if (!permissionPending && keepCreateMounted !== canWrite) setKeepCreateMounted(canWrite);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(undefined);
    void Promise.all([
      apiRequest<AsnPage>(`/api/v1/supplier-asn?page=${page}&pageSize=${pageSize}`),
      provided ? undefined : readOrganizationPermissions(undefined, { force: revision > 0 }),
    ]).then(([asn, granted]) => {
      if (!active) return;
      setRows(asn.items);
      setTotal(asn.total);
      setPermissions(granted);
      setReadDenied(false);
    }).catch(cause => {
      if (!active) return;
      setRows([]);
      if (cause instanceof ApiError && [401, 403].includes(cause.status ?? 0)) {
        setSelected(undefined);
        setSelectedId(undefined);
        setPermissions(undefined);
        setReadDenied(true);
      }
      setError(errorText(cause, 'ASN 台账加载失败，请重试'));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [page, pageSize, revision, provided]);
  useEffect(() => { if (!selectedId) return; let active = true; setDetailLoading(true); setDetailError(undefined); void apiRequest<Asn>(`/api/v1/supplier-asn/${selectedId}`).then(value => { if (active) setSelected(value); }).catch(cause => { if (active) { setDetailError(errorText(cause, 'ASN 详情加载失败，请重试')); if (cause instanceof ApiError && [401, 403].includes(cause.status ?? 0)) { setRows([]); setSelected(undefined); setSelectedId(undefined); setPermissions(undefined); setReadDenied(true); } } }).finally(() => { if (active) setDetailLoading(false); }); return () => { active = false; }; }, [selectedId, revision]);
  const refresh = () => setRevision(value => value + 1);
  return <main className="supplier-asn-page">
    <h1 className="sr-only">供应商 ASN</h1>
    <section className="supplier-asn-card" aria-label="ASN 台账">
      <LedgerTable<Asn> ledgerId="supplier-asn" requiredColumnKeys={['asnNumber', 'actions']} rowKey="id" dataSource={rows}
        bodyFallback={loading ? <Spin /> : error ? <Alert type="error" showIcon title={error} action={<Button onClick={refresh}>重试</Button>} /> : undefined}
        actionBar={<Space wrap><Button onClick={refresh} loading={loading}>刷新</Button>{keepCreateMounted && <AsnCreate created={refresh} />}</Space>}
        pagination={loading || error ? false : { current: page, pageSize, total, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100], onChange: (next, size) => { if (!detailBusy) requestLeave(() => { setPage(size === pageSize ? next : 1); setPageSize(size); }); } }} scroll={{ x: 680 }} locale={{ emptyText: error ? '—' : <Empty description="暂无 ASN 记录" /> }} columns={[{ key: 'asnNumber', title: 'ASN 编号', dataIndex: 'asnNumber' }, { key: 'materialCode', title: '物料', dataIndex: 'materialCode' }, { key: 'plannedArrivalDate', title: '计划到货', dataIndex: 'plannedArrivalDate' }, { key: 'quantity', title: '数量', dataIndex: 'quantity' }, { key: 'status', title: '状态', dataIndex: 'status', render: (status: string) => <Tag>{statusLabels[status] ?? status}</Tag> }, { key: 'actions', title: '操作', render: (_, row) => <Button type="link" onClick={() => setSelectedId(row.id)}>查看与提交</Button> }]} />
    </section>
    <Drawer open={!!selectedId} title="ASN 详情" size="large" rootClassName="supplier-asn-drawer" closable={!detailBusy} keyboard={!detailBusy} mask={{ closable: !detailBusy }} onClose={() => { if (!detailBusy) requestLeave(() => { setSelectedId(undefined); setSelected(undefined); }, true); }}>{detailLoading && <Spin />}{detailError && <Alert type="error" showIcon title={detailError} action={<Button onClick={refresh}>重试</Button>} />}{selected && selected.id === selectedId && <AsnDrawer key={selected.id} value={selected} canWrite={canWrite} canSubmit={canSubmit} busyChanged={setDetailBusy} changed={refresh} />}</Drawer>
  </main>;
}

function AsnCreate({ created }: { created: () => void }) {
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm<CreateAsn>();
  const [profileResult, setProfileResult] = useState<{ items: Profile[]; error?: string }>();
  const [profileRevision, setProfileRevision] = useState(0);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const pending = useRef(false);
  const csrfRequest = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => {
    const abort = () => csrfRequest.current?.abort();
    const unsubscribe = subscribeSessionSignals(abort);
    return () => { unsubscribe(); abort(); };
  }, []);
  const requestLeave = useNavigationGuard();
  useUnsavedChanges(open && dirty);
  useNavigationBusy(busy);
  const profilesReady = !!profileResult && !profileResult.error;
  const profilesLoading = open && !profileResult;
  useEffect(() => {
    setProfileResult(undefined);
    if (!open) return;
    const controller = new AbortController();
    void apiRequest<ProfilePage>('/api/v1/supplier-quality/profiles?page=1&pageSize=100', { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) setProfileResult({ items: result.items });
      }).catch(cause => {
        if (!controller.signal.aborted) setProfileResult({ items: [], error: errorText(cause, '供应商资料加载失败，请重试') });
      });
    return () => controller.abort();
  }, [open, profileRevision]);
  function close() {
    if (pending.current) return;
    requestLeave(() => { form.resetFields(); setDirty(false); setError(undefined); setOpen(false); }, true);
  }
  async function submit(values: CreateAsn) {
    if (pending.current || !profilesReady) return;
    pending.current = true;
    const controller = new AbortController();
    csrfRequest.current = controller;
    setBusy(true); setError(undefined);
    try {
      const token = await csrfToken(controller.signal);
      if (controller.signal.aborted) return;
      csrfRequest.current = undefined;
      await apiRequest('/api/v1/supplier-asn', { method: 'POST', headers: { 'x-csrf-token': token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(values) });
      form.resetFields(); setDirty(false); setOpen(false); created();
    } catch (cause) { if (!controller.signal.aborted) setError(errorText(cause, 'ASN 创建失败，请重试')); }
    finally { csrfRequest.current = undefined; pending.current = false; setBusy(false); }
  }
  return <><Button type="primary" onClick={() => setOpen(true)}>新建 ASN</Button><Drawer open={open} title="新建 ASN" size={480} onClose={close} closable={!busy} keyboard={!busy} mask={{ closable: !busy }} extra={<Button type="primary" loading={busy} disabled={!profilesReady} onClick={() => void form.submit()}>创建</Button>}><Form form={form} layout="vertical" disabled={busy} onValuesChange={() => setDirty(true)} onFinish={(values) => void submit(values)}>
    <Form.Item name="profileId" label="供应商资料" rules={[{ required: true }]} extra={profilesLoading ? <span role="status">正在加载供应商资料…</span> : undefined}>
      <Select loading={profilesLoading} disabled={busy || !profilesReady} options={profileResult?.items.map(profile => ({ value: profile.id, label: profile.displayName }))} />
    </Form.Item>
    {profileResult?.error && <Alert type="error" showIcon title={profileResult.error} action={<Button onClick={() => setProfileRevision(value => value + 1)}>重试</Button>} />}
    <Form.Item name="asnNumber" label="ASN 编号" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="materialCode" label="物料编码" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="plannedArrivalDate" label="计划到货日期" rules={[{ required: true }]}><Input type="date" /></Form.Item><Form.Item name="quantity" label="数量" rules={[{ required: true }]}><InputNumber min={1} className="supplier-asn-number" /></Form.Item></Form>{error ? <Alert type="error" showIcon title={error} /> : null}</Drawer></>;
}
function AsnDrawer({ value, canWrite, canSubmit, busyChanged, changed }: { value: Asn; canWrite: boolean; canSubmit: boolean; busyChanged: (busy: boolean) => void; changed: () => void }) {
  const [busy, setBusy] = useState(false); const [bindBusy, setBindBusy] = useState(false); const [error, setError] = useState<string>();
  const [{ fileIds, savedIds }, setEvidence] = useState(() => ({ fileIds: value.evidence.map(item => item.fileId), savedIds: value.evidence.map(item => item.fileId) }));
  useEffect(() => { const next = value.evidence.map(item => item.fileId); setEvidence(current => ({ fileIds: current.fileIds.join('|') === current.savedIds.join('|') ? next : current.fileIds, savedIds: next })); }, [value.evidence]);
  const boundIds = value.evidence.map(item => item.fileId); const evidenceChanged = fileIds.join('|') !== savedIds.join('|');
  const readyToSubmit = boundIds.length > 0 && fileIds.join('|') === boundIds.join('|');
  const pending = useRef(false);
  const locked = busy || bindBusy;
  useUnsavedChanges(evidenceChanged);
  useNavigationBusy(locked);
  useEffect(() => { busyChanged(locked); return () => busyChanged(false); }, [locked, busyChanged]);
  async function bindEvidence() { if (!canWrite || pending.current || !fileIds.length || !evidenceChanged) return; pending.current = true; setBindBusy(true); setError(undefined); try { await apiRequest(`/api/v1/supplier-asn/${value.id}/evidence`, { method: 'POST', headers: { 'x-csrf-token': await csrfToken(), 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ expectedVersion: value.version, fileIds }) }); setEvidence(current => ({ ...current, savedIds: fileIds })); changed(); } catch (cause) { setError(errorText(cause, 'ASN 证据绑定失败，请确认文件已扫描通过')); } finally { pending.current = false; setBindBusy(false); } }
  async function submit() { if (!canSubmit || pending.current || !readyToSubmit || evidenceChanged) return; pending.current = true; setBusy(true); setError(undefined); try { await apiRequest(`/api/v1/supplier-asn/${value.id}/submit`, { method: 'POST', headers: { 'x-csrf-token': await csrfToken(), 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ expectedVersion: value.version }) }); changed(); } catch (cause) { setError(errorText(cause, 'ASN 提交失败，请确认规范、PPAP 和证据状态')); } finally { pending.current = false; setBusy(false); } }
  return <><Descriptions bordered column={{ xs: 1, sm: 2 }} items={[{ key: 'number', label: 'ASN 编号', children: value.asnNumber }, { key: 'date', label: '计划到货', children: value.plannedArrivalDate }, { key: 'status', label: '状态', children: statusLabels[value.status] ?? value.status }]} />{error && <Alert type="error" showIcon title={error} />}
    <Typography.Title level={4}>物料明细（1 项）</Typography.Title><Table rowKey="materialCode" dataSource={[{ materialCode: value.materialCode, quantity: value.quantity }]} pagination={false} scroll={{ x: 400 }} columns={[{ title: '物料编码', dataIndex: 'materialCode' }, { title: '数量', dataIndex: 'quantity' }]} />
    <Typography.Title level={4}>扫描证据</Typography.Title><Table rowKey="fileId" dataSource={value.evidence} pagination={false} scroll={{ x: 500 }} locale={{ emptyText: <Empty description="尚未绑定扫描证据" /> }} columns={[{ title: '证据文件', dataIndex: 'fileId' }, { title: '文件版本', dataIndex: 'fileVersion' }, { title: '扫描时间', dataIndex: 'scannedAt' }]} />
    {value.status === 'DRAFT' ? <><AttachmentPanel resource={{ resourceType: 'supplier-asn-record', resourceId: value.id }} fileIds={fileIds} readOnly={!canWrite || locked} onReady={file => setEvidence(current => ({ ...current, fileIds: current.fileIds.includes(file.id) ? current.fileIds : [...current.fileIds, file.id] }))} onRemoved={id => setEvidence(current => ({ ...current, fileIds: current.fileIds.filter(fileId => fileId !== id) }))} /><div className="supplier-asn-actions">{!boundIds.length && <Alert type="warning" showIcon title="请先绑定已扫描通过的证据" />}{evidenceChanged && <Alert type="info" showIcon title="证据选择已变化，请先绑定再提交" />}<Space wrap>{canWrite && <Button loading={bindBusy} disabled={locked || !fileIds.length || !evidenceChanged} onClick={() => void bindEvidence()}>绑定扫描证据</Button>}{canSubmit && <Button type="primary" loading={busy} disabled={locked || !readyToSubmit || evidenceChanged} onClick={() => void submit()}>提交 ASN</Button>}</Space></div></> : <AttachmentPanel resource={{ resourceType: 'supplier-asn-record', resourceId: value.id }} fileIds={boundIds} readOnly />}</>;
}
