import type { components } from '@qms/contracts';
import { Alert, Button, Descriptions, Drawer, Empty, Form, Input, InputNumber, Modal, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, apiRequest, csrfToken, safeAccountError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { LedgerTable, useLedgerPageSize } from '../../ui/ledger';
import { subscribeSessionSignals } from '../auth/session-invalidation';
import { useInternalAccess } from '../navigation/InternalAccess';
import { readOrganizationPermissions } from '../navigation/organization-permissions';
import './supplier-ppap.css';

type Package = components['schemas']['SupplierPpapDto'];
type PackagePage = components['schemas']['SupplierPpapPageDto'];
type Profile = components['schemas']['SupplierProfileDto'];
type ProfilePage = components['schemas']['SupplierProfilePageDto'];
type Permissions = components['schemas']['PermissionsResponseDto'];
function errorText(cause: unknown, fallback: string) { return cause instanceof ApiError ? safeAccountError(cause) : fallback; }
const statusLabels: Record<string, string> = { DRAFT: '草稿', SUBMITTED: '待审核', APPROVED: '已批准', REJECTED: '已退回' };

export function SupplierPpapPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useLedgerPageSize('supplier-ppap');
  const [total, setTotal] = useState(0);
  const [detailBusy, setDetailBusy] = useState(false);
  const requestLeave = useNavigationGuard();
  const [rows, setRows] = useState<Package[]>([]); const [permissions, setPermissions] = useState<Permissions>(); const [selectedId, setSelectedId] = useState<string>(); const [selected, setSelected] = useState<Package>(); const [detailLoading, setDetailLoading] = useState(false); const [detailError, setDetailError] = useState<string>(); const [loading, setLoading] = useState(true); const [error, setError] = useState<string>(); const [revision, setRevision] = useState(0);
  const { snapshot, provided } = useInternalAccess();
  const [readDenied, setReadDenied] = useState(false);
  const hasGrant = (grant: string) => !readDenied && (provided
    ? snapshot.status === 'ready' && snapshot.grants.has(grant)
    : !!permissions?.permissions.includes(grant));
  const canWrite = hasGrant('supplier-ppap:write'); const canReview = hasGrant('supplier-ppap:review');
  const [editorAccess, setEditorAccess] = useState({ canWrite, canReview, epoch: 0 });
  const permissionPending = provided && snapshot.status === 'loading' && !readDenied;
  if (!permissionPending && (editorAccess.canWrite !== canWrite || editorAccess.canReview !== canReview)) {
    const revoked = (editorAccess.canWrite && !canWrite) || (editorAccess.canReview && !canReview);
    setEditorAccess({ canWrite, canReview, epoch: editorAccess.epoch + (revoked ? 1 : 0) });
  }
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(undefined);
    void Promise.all([
      apiRequest<PackagePage>(`/api/v1/supplier-ppap?page=${page}&pageSize=${pageSize}`),
      provided ? undefined : readOrganizationPermissions(undefined, { force: revision > 0 }),
    ]).then(([packages, granted]) => {
      if (!active) return;
      setRows(packages.items);
      setTotal(packages.total);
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
      setError(errorText(cause, 'PPAP 台账加载失败，请重试'));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [page, pageSize, revision, provided]);
  useEffect(() => { if (!selectedId) return; let active = true; setDetailLoading(true); setDetailError(undefined); void apiRequest<Package>(`/api/v1/supplier-ppap/${selectedId}`).then(pack => { if (active) setSelected(pack); }).catch(cause => { if (active) { setDetailError(errorText(cause, 'PPAP 详情加载失败，请重试')); if (cause instanceof ApiError && [401, 403].includes(cause.status ?? 0)) { setRows([]); setSelected(undefined); setSelectedId(undefined); setPermissions(undefined); setReadDenied(true); } } }).finally(() => { if (active) setDetailLoading(false); }); return () => { active = false; }; }, [selectedId, revision]);
  const refresh = () => setRevision(value => value + 1);
  return <main className="supplier-ppap-page">
    <h1 className="sr-only">PPAP 资料包</h1>
    <section className="supplier-ppap-card" aria-label="PPAP 资料包台账">
      <LedgerTable<Package> ledgerId="supplier-ppap" requiredColumnKeys={['title', 'actions']} rowKey="id" dataSource={rows}
        bodyFallback={loading ? <Spin /> : error ? <Alert type="error" showIcon title={error} action={<Button onClick={refresh}>重试</Button>} /> : undefined}
        actionBar={<Space wrap><Button onClick={refresh} loading={loading}>刷新</Button>{editorAccess.canWrite && <PpapCreate created={refresh} />}</Space>}
        pagination={loading || error ? false : { current: page, pageSize, total, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100], onChange: (next, size) => { if (!detailBusy) requestLeave(() => { setPage(size === pageSize ? next : 1); setPageSize(size); }); } }} scroll={{ x: 680 }} locale={{ emptyText: error ? '—' : <Empty description="暂无 PPAP 资料包" /> }} columns={[{ key: 'title', title: '资料包', dataIndex: 'title' }, { key: 'partNumber', title: '零件号', dataIndex: 'partNumber' }, { key: 'level', title: '等级', render: (_, row) => `Level ${row.level}` }, { key: 'items', title: '条目', render: (_, row) => `${row.items.filter(item => ['PROVIDED', 'ACCEPTED'].includes(item.status)).length}/${row.items.length}` }, { key: 'status', title: '状态', dataIndex: 'status', render: (value: string) => <Tag>{statusLabels[value] ?? value}</Tag> }, { key: 'actions', title: '操作', render: (_, row) => <Button type="link" onClick={() => setSelectedId(row.id)}>查看与审核</Button> }]} />
    </section>
    <Drawer open={!!selectedId} title="PPAP 资料包详情" size="large" rootClassName="supplier-ppap-drawer" closable={!detailBusy && !permissionPending} keyboard={!detailBusy && !permissionPending} mask={{ closable: !detailBusy && !permissionPending }} onClose={() => { if (!detailBusy && !permissionPending) requestLeave(() => { setSelectedId(undefined); setSelected(undefined); }, true); }}>{detailLoading && <Spin />}{detailError && <Alert type="error" showIcon title={detailError} action={<Button onClick={refresh}>重试</Button>} />}{selected && selected.id === selectedId && <PpapDrawer key={`${selected.id}:${editorAccess.epoch}`} value={selected} canWrite={editorAccess.canWrite} canReview={editorAccess.canReview} permissionPending={!!permissionPending} busyChanged={setDetailBusy} changed={refresh} />}</Drawer>
  </main>;
}

function PpapCreate({ created }: { created: () => void }) {
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm();
  const [profileResult, setProfileResult] = useState<{ items: Profile[]; error?: string }>();
  const [profileRevision, setProfileRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string>();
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
  function cancel() {
    if (pending.current) return;
    requestLeave(() => { form.resetFields(); setDirty(false); setError(undefined); setOpen(false); }, true);
  }
  async function submit(values: { profileId: string; level: number; title: string; partNumber: string }) {
    if (pending.current || !profilesReady) return;
    pending.current = true;
    const controller = new AbortController();
    csrfRequest.current = controller;
    setBusy(true); setError(undefined);
    try {
      const token = await csrfToken(controller.signal);
      if (controller.signal.aborted) return;
      csrfRequest.current = undefined;
      await apiRequest('/api/v1/supplier-ppap', { method: 'POST', headers: { 'x-csrf-token': token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(values) });
      form.resetFields(); setDirty(false); setOpen(false); created();
    } catch (cause) { if (!controller.signal.aborted) setError(errorText(cause, 'PPAP 创建失败，请重试')); }
    finally { csrfRequest.current = undefined; pending.current = false; setBusy(false); }
  }
  return <><Button type="primary" onClick={() => setOpen(true)}>新建 PPAP</Button><Modal open={open} title="新建 PPAP 资料包" onCancel={cancel} closable={!busy} keyboard={!busy} mask={{ closable: !busy }} cancelButtonProps={{ disabled: busy }} okText="创建" onOk={() => void form.submit()} confirmLoading={busy} okButtonProps={{ disabled: !profilesReady }}><Form form={form} layout="vertical" disabled={busy} onValuesChange={() => setDirty(true)} onFinish={(values) => void submit(values)}>
    <Form.Item name="profileId" label="供应商资料" rules={[{ required: true, message: '请选择供应商资料' }]} extra={profilesLoading ? <span role="status">正在加载供应商资料…</span> : undefined}>
      <Select loading={profilesLoading} disabled={busy || !profilesReady} options={profileResult?.items.map(profile => ({ value: profile.id, label: profile.displayName }))} />
    </Form.Item>
    {profileResult?.error && <Alert type="error" showIcon title={profileResult.error} action={<Button onClick={() => setProfileRevision(value => value + 1)}>重试</Button>} />}
    <Form.Item name="level" label="PPAP 等级" initialValue={3} rules={[{ required: true }]}><InputNumber min={1} max={5} /></Form.Item><Form.Item name="title" label="资料包名称" rules={[{ required: true }]}><Input /></Form.Item><Form.Item name="partNumber" label="零件号" rules={[{ required: true }]}><Input /></Form.Item></Form>{error ? <Alert type="error" showIcon title={error} /> : null}</Modal></>;
}
function PpapDrawer({ value, canWrite, canReview, permissionPending, busyChanged, changed }: { value: Package; canWrite: boolean; canReview: boolean; permissionPending: boolean; busyChanged: (busy: boolean) => void; changed: () => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string>(); const [reviewOpen, setReviewOpen] = useState(false); const [itemReviewOpen, setItemReviewOpen] = useState(false); const [requalifyOpen, setRequalifyOpen] = useState(false); const [reviewItem, setReviewItem] = useState<Package['items'][number]>(); const [itemOpen, setItemOpen] = useState(false); const [itemForm] = Form.useForm(); const [note, setNote] = useState(''); const [itemNote, setItemNote] = useState(''); const [requalifyNote, setRequalifyNote] = useState(''); const [itemDecision, setItemDecision] = useState<'ACCEPTED' | 'REJECTED'>('ACCEPTED'); const [decision, setDecision] = useState<'APPROVED' | 'REJECTED'>('APPROVED');
  const editable = canWrite && ['DRAFT', 'REJECTED'].includes(value.status);
  const locked = busy || permissionPending;
  const [itemDirty, setItemDirty] = useState(false);
  const pending = useRef(false);
  const requestLeave = useNavigationGuard();
  useUnsavedChanges(itemDirty || !!note || (itemReviewOpen && (itemNote !== (reviewItem?.reviewNote ?? '') || itemDecision !== (reviewItem?.status === 'REJECTED' ? 'REJECTED' : 'ACCEPTED'))) || (requalifyOpen && !!requalifyNote) || decision !== 'APPROVED');
  useNavigationBusy(busy);
  useEffect(() => { busyChanged(busy); return () => busyChanged(false); }, [busy, busyChanged]);
  function cancel(action: () => void) { if (!locked && !pending.current) requestLeave(action, true); }
  const missing = value.items.filter(item => item.required && (!['PROVIDED', 'ACCEPTED'].includes(item.status) || !item.evidenceFileIds.length)).length;
  async function action(path: string, body: object) { if (locked || pending.current) return false; pending.current = true; setBusy(true); setError(undefined); try { await apiRequest(path, { method: 'POST', headers: { 'x-csrf-token': await csrfToken(), 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) }); changed(); return true; } catch (cause) { setError(errorText(cause, 'PPAP 操作失败，请重试')); return false; } finally { pending.current = false; setBusy(false); } }
  async function reviewItemAction() { if (!reviewItem || !itemNote.trim()) return; const success = await action(`/api/v1/supplier-ppap/${value.id}/items/${reviewItem.id}/review`, { expectedVersion: reviewItem.version, decision: itemDecision, note: itemNote.trim() }); if (success) { setItemReviewOpen(false); setReviewItem(undefined); setItemNote(''); } }
  return <><Descriptions bordered column={{ xs: 1, sm: 2 }} items={[{ key: 'title', label: '资料包', children: value.title }, { key: 'part', label: '零件号', children: value.partNumber }, { key: 'level', label: '等级', children: `Level ${value.level}` }, { key: 'status', label: '状态', children: statusLabels[value.status] ?? value.status }, { key: 'note', label: '上次审核意见', children: typeof value.reviewNote === 'string' ? value.reviewNote : '—' }, { key: 'requal', label: '年度再鉴定', children: value.requalificationDueAt ? `下次到期：${new Date(value.requalificationDueAt).toLocaleDateString('zh-CN')}` : '尚未完成' }]} />{error && <Alert type="error" showIcon title={error} />}<div className="supplier-ppap-section-heading"><Typography.Title level={4}>资料检查项</Typography.Title>{editable && <Button disabled={locked} onClick={() => setItemOpen(true)}>新增检查项</Button>}{value.status === 'APPROVED' && canReview && <Button disabled={locked} onClick={() => setRequalifyOpen(true)}>完成年度再鉴定</Button>}</div><Table rowKey="id" dataSource={value.items} pagination={false} scroll={{ x: 900 }} columns={[{ title: '条目', dataIndex: 'itemCode' }, { title: '名称', dataIndex: 'title' }, { title: '是否必需', dataIndex: 'required', render: (required: boolean) => required ? '是' : '否' }, { title: '状态', dataIndex: 'status', render: (status: string) => <Tag>{({ PENDING: '待提供', PROVIDED: '已提供', ACCEPTED: '已接受', REJECTED: '已退回' } as Record<string, string>)[status] ?? status}</Tag> }, { title: '审核意见', dataIndex: 'reviewNote', render: (reviewNote: string | null) => reviewNote || '—' }, { title: '证据', render: (_, item) => editable ? <PpapEvidenceCell key={item.id} item={item} disabled={permissionPending} bound={changed} /> : <AttachmentPanel resource={{ resourceType: 'supplier-ppap-item', resourceId: item.id }} fileIds={item.evidenceFileIds} readOnly /> }, ...(value.status === 'SUBMITTED' && canReview ? [{ title: '逐项审核', render: (_: unknown, item: Package['items'][number]) => <Button size="small" disabled={permissionPending} onClick={() => { setReviewItem(item); setItemDecision(item.status === 'REJECTED' ? 'REJECTED' : 'ACCEPTED'); setItemNote(item.reviewNote ?? ''); setItemReviewOpen(true); }}>审核</Button> }] : [])]} />
    {editable && <div className="supplier-ppap-actions">{missing > 0 && <Alert type="warning" showIcon title={`${missing} 个必需检查项缺少扫描证据`} />}<Button type="primary" loading={busy} disabled={permissionPending || missing > 0 || !value.items.length} onClick={() => void action(`/api/v1/supplier-ppap/${value.id}/submit`, { expectedVersion: value.version })}>提交审核</Button></div>}
    {value.status === 'SUBMITTED' && canReview && <Space className="supplier-ppap-actions" wrap><Select disabled={locked} aria-label="审核结论" value={decision} onChange={setDecision} options={[{ value: 'APPROVED', label: '批准' }, { value: 'REJECTED', label: '退回' }]} /><Input disabled={locked} aria-label="审核意见" placeholder="审核意见" maxLength={2000} value={note} onChange={event => setNote(event.target.value)} /><Button loading={busy} disabled={permissionPending || !note.trim()} onClick={() => setReviewOpen(true)}>提交审核结论</Button></Space>}
    {canReview && <>
      <Modal closable={!locked} keyboard={!locked} mask={{ closable: !locked }} cancelButtonProps={{ disabled: locked }} open={reviewOpen} title="确认审核结论" onCancel={() => cancel(() => { setReviewOpen(false); setNote(''); setDecision('APPROVED'); })} onOk={() => void action(`/api/v1/supplier-ppap/${value.id}/review`, { expectedVersion: value.version, decision, note: note.trim() }).then(success => { if (success) { setReviewOpen(false); setNote(''); setDecision('APPROVED'); } })} okButtonProps={{ loading: busy, disabled: permissionPending }}>将资料包标记为「{decision === 'APPROVED' ? '批准' : '退回'}」？</Modal>
      <Modal closable={!locked} keyboard={!locked} mask={{ closable: !locked }} cancelButtonProps={{ disabled: locked }} open={itemReviewOpen} title={`审核检查项${reviewItem ? `：${reviewItem.title}` : ''}`} onCancel={() => cancel(() => { setItemReviewOpen(false); setReviewItem(undefined); setItemNote(''); })} onOk={() => void reviewItemAction()} okButtonProps={{ loading: busy, disabled: permissionPending || !itemNote.trim() }}><Select disabled={locked} aria-label="检查项审核结论" value={itemDecision} onChange={setItemDecision} options={[{ value: 'ACCEPTED', label: '接受' }, { value: 'REJECTED', label: '退回' }]} /><Input.TextArea disabled={locked} aria-label="检查项审核意见" value={itemNote} onChange={event => setItemNote(event.target.value)} placeholder="审核意见" maxLength={2000} rows={4} style={{ marginTop: 12 }} /></Modal>
      <Modal closable={!locked} keyboard={!locked} mask={{ closable: !locked }} cancelButtonProps={{ disabled: locked }} open={requalifyOpen} title="完成年度再鉴定" onCancel={() => cancel(() => { setRequalifyOpen(false); setRequalifyNote(''); })} onOk={() => void action(`/api/v1/supplier-ppap/${value.id}/requalify`, { expectedVersion: value.version, note: requalifyNote.trim() }).then(success => { if (success) { setRequalifyOpen(false); setRequalifyNote(''); } })} okButtonProps={{ loading: busy, disabled: permissionPending || !requalifyNote.trim() }}><Typography.Paragraph type="secondary">确认当前批准资料包年度再鉴定通过，系统将记录本次审核并顺延一年到期日。</Typography.Paragraph><Input.TextArea disabled={locked} aria-label="年度再鉴定意见" value={requalifyNote} onChange={event => setRequalifyNote(event.target.value)} placeholder="再鉴定意见" maxLength={2000} rows={4} /></Modal>
    </>}
    {canWrite && <Modal closable={!locked} keyboard={!locked} mask={{ closable: !locked }} cancelButtonProps={{ disabled: locked }} open={itemOpen} title="新增检查项" onCancel={() => cancel(() => { itemForm.resetFields(); setItemDirty(false); setItemOpen(false); })} footer={null}><Form form={itemForm} layout="vertical" disabled={locked} onValuesChange={() => setItemDirty(true)} onFinish={values => void action(`/api/v1/supplier-ppap/${value.id}/items`, { itemCode: String(values.itemCode).trim(), title: String(values.title).trim(), description: values.description?.trim(), required: values.required ?? true, content: {} }).then(success => { if (success) { itemForm.resetFields(); setItemDirty(false); setItemOpen(false); } })}><Form.Item name="itemCode" label="检查项编码" rules={[{ required: true, whitespace: true }]}><Input maxLength={80} /></Form.Item><Form.Item name="title" label="检查项名称" rules={[{ required: true, whitespace: true }]}><Input maxLength={300} /></Form.Item><Form.Item name="description" label="说明"><Input.TextArea maxLength={2000} /></Form.Item><Form.Item name="required" label="必需" initialValue={true}><Select options={[{ value: true, label: '是' }, { value: false, label: '否' }]} /></Form.Item><Button type="primary" htmlType="submit" loading={busy}>保存检查项</Button></Form></Modal>}</>;
}

function PpapEvidenceCell({ item, disabled, bound }: { item: Package['items'][number]; disabled: boolean; bound: () => void }) {
  const [{ ids, savedIds }, setEvidence] = useState({ ids: item.evidenceFileIds, savedIds: item.evidenceFileIds }); const [busy, setBusy] = useState(false); const [error, setError] = useState<string>();
  useEffect(() => { setEvidence(current => ({ ids: current.ids.join('|') === current.savedIds.join('|') ? item.evidenceFileIds : current.ids, savedIds: item.evidenceFileIds })); }, [item.evidenceFileIds]);
  useUnsavedChanges(ids.join('|') !== savedIds.join('|'));
  useNavigationBusy(busy);
  async function save() { if (disabled || busy || !ids.length) return; setBusy(true); setError(undefined); try { await apiRequest(`/api/v1/supplier-ppap/${item.packageId}/items/${item.id}/evidence`, { method: 'POST', headers: { 'x-csrf-token': await csrfToken(), 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ expectedVersion: item.version, evidenceFileIds: ids }) }); setEvidence(current => ({ ...current, savedIds: ids })); bound(); } catch (cause) { setError(errorText(cause, '证据绑定失败，请确认文件已扫描通过')); } finally { setBusy(false); } }
  return <Space orientation="vertical" size={4}>{error ? <Typography.Text type="danger">{error}</Typography.Text> : null}<AttachmentPanel resource={{ resourceType: 'supplier-ppap-item', resourceId: item.id }} fileIds={ids} readOnly={disabled || busy} onReady={(file) => setEvidence(current => ({ ...current, ids: current.ids.includes(file.id) ? current.ids : [...current.ids, file.id] }))} onRemoved={(id) => setEvidence(current => ({ ...current, ids: current.ids.filter(fileId => fileId !== id) }))} /><Button size="small" loading={busy} disabled={disabled || !ids.length || ids.join('|') === savedIds.join('|')} onClick={() => void save()}>绑定扫描证据</Button></Space>;
}
