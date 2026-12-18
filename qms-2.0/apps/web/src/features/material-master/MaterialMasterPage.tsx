import { Alert, Button, Form, Input, Modal, Space, Typography } from 'antd';
import { LedgerTable, useLedgerPageSize } from '../../ui/ledger';
import type { components } from '@qms/contracts';
import { useEffect, useRef, useState } from 'react';
import { apiRequest, ApiError, csrfToken, safeAccountError } from '../../api/client';
import { MaterialMasterImport } from './MaterialMasterImport';
import { useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { useLanguage } from '../../i18n/Language';
import { useMasterDataBulkDelete } from '../imports/MasterDataBulkDelete';
import { useLedgerSessionEpoch } from '../../ui/ledger/preferences';
import { readOrganizationPermissions } from '../navigation/organization-permissions';

type Material = components['schemas']['MaterialMasterDto'];
type MaterialPage = components['schemas']['MaterialMasterPageDto'];
type Create = components['schemas']['CreateMaterialMasterDto'];
type Update = components['schemas']['UpdateMaterialMasterDto'];
type Permissions = components['schemas']['PermissionsResponseDto'];
type Props = { organizationId?: string; organizationPermissions?: string[] };
const base = '/api/v1/material-masters';

export function MaterialMasterPage(props: Props = {}) {
  const epoch = useLedgerSessionEpoch();
  return <MaterialMasterContent key={JSON.stringify([props.organizationId, epoch])} {...props} />;
}

function MaterialMasterContent({ organizationId, organizationPermissions }: Props) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useLedgerPageSize('material-master', organizationId, 20);
  const [searchDraft, setSearchDraft] = useState('');
  const [search, setSearch] = useState('');
  const { t } = useLanguage();
  const [materials, setMaterials] = useState<Material[]>([]);
  const [total, setTotal] = useState(0);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [error, setError] = useState<unknown>();
  const [denied, setDenied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setBusy] = useState(false);
  const [selection, setSelection] = useState<Record<string, Pick<Material, 'id' | 'version'>>>({});
  const [exporting, setExporting] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [creating, setCreating] = useState(false);
  const [edit, setEdit] = useState<{ item: Material; materialName: string }>();
  const [form] = Form.useForm<Create>();
  const [modal, contextHolder] = Modal.useModal();
  const mounted = useRef(true);
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const pending = useRef<{ signature: string; key: string } | undefined>(undefined);
  const granted = organizationPermissions ?? permissions;
  const canRead = !denied && granted.includes('material-master:read');
  const canWrite = !denied && granted.includes('material-master:write');
  const canImport = granted.includes('material-master:import');
  const deletion = useMasterDataBulkDelete({ organizationId, allowed: canRead && canWrite, disabled: saving || loading || creating || Boolean(edit), path: `${base}/bulk-delete`, noun: '物料', selection, setSelection, label: id => { const row = materials.find(item => item.id === id); return row ? `${row.materialCode} · ${row.materialName}` : id; }, onDeleted: () => refresh(), onDenied: cause => { setDenied(true); setMaterials([]); setEdit(undefined); setError(cause); } });
  const busy = saving || deletion.busy;
  useUnsavedChanges(busy || dirty || Boolean(edit && edit.materialName !== edit.item.materialName));
  const scoped = (path: string) => organizationId ? `${path}?organizationId=${encodeURIComponent(organizationId)}` : path;
  const listPath = (targetPage = page, size = pageSize, targetSearch = search) => {
    const query = new URLSearchParams(organizationId ? { organizationId } : {});
    query.set('page', String(targetPage)); query.set('pageSize', String(size));
    if (targetSearch) query.set('search', targetSearch);
    return `${base}?${query}`;
  };

  async function refresh(reloadEdit = false, reportFailure = false) {
    const request = ++sequence.current;
    const editedId = reloadEdit ? edit?.item.id : undefined;
    setLoading(true);
    try {
      const response = await apiRequest<MaterialPage | Material[]>(listPath());
      const result: MaterialPage = Array.isArray(response) ? { items: response, total: response.length, page, pageSize } : response;
      if (mounted.current && sequence.current === request) {
        setMaterials(result.items); setTotal(result.total); setError(undefined); setDenied(false); setPage(current => Math.min(current, Math.max(1, Math.ceil(result.total / pageSize))));
        if (reloadEdit) {
          setEdit((current) => {
            if (!current || current.item.id !== editedId) return current;
            const item = result.items.find((row) => row.id === current.item.id);
            return item ? { ...current, item } : current;
          });
          pending.current = undefined;
        }
      }
    } catch (cause) {
      if (!mounted.current || sequence.current !== request) return;
      setMaterials([]); setTotal(0); setError(cause);
      if (cause instanceof ApiError && [401, 403].includes(cause.status ?? 0)) { setDenied(true); setEdit(undefined); }
      else if (cause instanceof ApiError && cause.status === 404) setEdit(undefined);
      if (reportFailure) throw cause;
    } finally { if (mounted.current && sequence.current === request) setLoading(false); }
  }
  useEffect(() => {
    mounted.current = true;
    if (!organizationPermissions) void (organizationId
      ? apiRequest<Permissions>(scoped('/api/v1/system/my-permissions')) : readOrganizationPermissions()).then((result) => {
      if (!mounted.current) return; setPermissions(result.permissions);
    }, (cause) => { if (mounted.current) { setPermissions([]); setMaterials([]); setError(cause); } });
    return () => { mounted.current = false; sequence.current++; };
  }, []);
  useEffect(() => { if (canRead) void refresh(); }, [canRead, page, pageSize, search]);
  useEffect(() => {
    if (!dirty && (!edit || edit.materialName === edit.item.materialName)) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty, edit]);

  async function mutate(path: string, method: 'POST' | 'PATCH', values: Create | Update) {
    const body = { ...values, ...(organizationId ? { organizationId } : {}) };
    const signature = JSON.stringify([path, method, body]);
    if (pending.current?.signature !== signature) pending.current = { signature, key: crypto.randomUUID() };
    const attempt = pending.current;
    await apiRequest<Material>(path, { method, headers: { 'x-csrf-token': await csrfToken(), 'Idempotency-Key': attempt.key }, body: JSON.stringify(body) });
    if (pending.current === attempt) pending.current = undefined;
  }
  async function save(values?: Create) {
    if (!canWrite || inFlight.current || (!values && !edit)) return;
    inFlight.current = true; setBusy(true); setError(undefined);
    try {
      if (values) await mutate(base, 'POST', { materialCode: values.materialCode.trim(), materialName: values.materialName.trim() });
      else if (edit) await mutate(`${base}/${edit.item.id}`, 'PATCH', { materialName: edit.materialName.trim(), expectedVersion: edit.item.version });
      if (!mounted.current) return;
      if (values) { form.resetFields(); setDirty(false); setCreating(false); } else setEdit(undefined);
      if (canRead) await refresh();
    } catch (cause) { if (mounted.current) setError(cause); }
    finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }
  function cancelEdit() {
    if (busy) return;
    if (edit && edit.materialName !== edit.item.materialName) modal.confirm({ title: t('放弃未保存的物料名称？'), okText: t('放弃修改'), cancelText: t('继续编辑'), onOk: () => setEdit(undefined) });
    else setEdit(undefined);
  }
  function cancelCreate() {
    if (busy) return;
    if (dirty) modal.confirm({ title: t('当前草稿尚未保存，继续将放弃修改。'), okText: t('放弃修改'), cancelText: t('继续编辑'), onOk: () => { form.resetFields(); setDirty(false); setCreating(false); } });
    else setCreating(false);
  }
  async function exportCurrent() {
    if (!canRead || loading || exporting || !materials.length) return;
    setExporting(true); setError(undefined);
    try {
      const exported: Material[] = [];
      for (let next = 1; ; next++) {
        const result = await apiRequest<MaterialPage>(listPath(next, 1000));
        if (!mounted.current) return;
        exported.push(...result.items);
        if (exported.length >= result.total || !result.items.length) break;
      }
      const ExcelJS = (await import('exceljs')).default;
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet(t('物料'));
      sheet.addRow([t('物料编码'), t('物料名称')]);
      exported.forEach((item) => sheet.addRow([item.materialCode, item.materialName]));
      sheet.columns.forEach((column) => { column.width = 30; column.numFmt = '@'; });
      const bytes = await workbook.xlsx.writeBuffer();
      if (!mounted.current) return;
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const link = document.createElement('a'); link.href = url; link.download = `${t('物料清单')}.xlsx`; link.click(); URL.revokeObjectURL(url);
    } catch (cause) { if (mounted.current) setError(cause); }
    finally { if (mounted.current) setExporting(false); }
  }

  const actions = <Space wrap>{canWrite ? <Button disabled={busy} onClick={() => setCreating(true)}>{t('新增物料')}</Button> : null}{canImport ? <Form component={false} disabled={busy}><MaterialMasterImport organizationId={organizationId} onImported={canRead ? () => refresh(false, true) : () => undefined} /></Form> : null}</Space>;
  const actionBar = <>
    <Space wrap><Input.Search aria-label={`${t('物料编码')} / ${t('物料名称')}`} placeholder={`${t('物料编码')} / ${t('物料名称')}`} maxLength={200} allowClear value={searchDraft} disabled={busy} onChange={event => setSearchDraft(event.target.value)} onSearch={value => { setSelection({}); setPage(1); setSearch(value.trim()); }} /><Button onClick={() => { setSelection({}); void refresh(true); }} loading={loading} disabled={busy}>{t('刷新物料')}</Button><Button onClick={() => void exportCurrent()} loading={exporting} disabled={loading || busy || !materials.length}>{t('导出当前物料清单')}</Button></Space>
    {actions}
  </>;
  return <section className={`customer-quality-card ${deletion.selectionClass ?? ''}`} aria-label={t('物料主数据')}>
    {contextHolder}<Typography.Title level={3} className="sr-only">{t('物料主数据')}</Typography.Title>
    {deletion.feedback}{deletion.controls}

    {error ? <Alert showIcon type="error" title={t(safeAccountError(error))} action={canRead ? <Button disabled={busy} onClick={() => { setSelection({}); void refresh(true); }}>{t('重试')}</Button> : undefined} /> : null}
    {!canRead && <><Alert type="info" title={t('没有物料查看权限')} />{actions}</>}
    {canWrite ? <Modal title={t('新增物料')} open={creating} footer={null} onCancel={cancelCreate} closable={!busy} keyboard={!busy} mask={{ closable: false }}><Form form={form} layout="vertical" onValuesChange={() => setDirty(true)} onFinish={(values: Create) => void save(values)}>
      <Form.Item name="materialCode" extra={t('区分大小写，保留前导 0')} rules={[{ required: true, whitespace: true }]}><Input aria-label={t('物料编码')} placeholder={t('物料编码')} maxLength={100} disabled={busy} /></Form.Item>
      <Form.Item name="materialName" rules={[{ required: true, whitespace: true }]}><Input aria-label={t('物料名称')} placeholder={t('物料名称')} maxLength={200} disabled={busy} /></Form.Item>
      {error ? <Alert showIcon type="error" title={t(safeAccountError(error))} /> : null}
      <div className="qms-dialog-actions" role="group" aria-label={t('新增物料')}><Button htmlType="submit" loading={busy}>{t('保存')}</Button></div>
    </Form></Modal> : null}
    {canRead ? <LedgerTable<Material> actionBar={actionBar} ledgerId="material-master" organizationId={organizationId} requiredColumnKeys={['materialCode', 'actions']} loading={loading} rowKey="id" size="small" scroll={{ x: true }} dataSource={materials} rowSelection={deletion.rowSelection(materials)} pagination={{ current: page, pageSize, total, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100, 500, 1000], disabled: busy, onChange: (next, size) => { if (!busy) { setSelection({}); setPage(size === pageSize ? next : 1); setPageSize(size); } } }} columns={[{ key: 'materialCode', title: t('物料编码'), dataIndex: 'materialCode' }, { key: 'materialName', title: t('物料名称'), dataIndex: 'materialName' }, ...(canWrite ? [{ key: 'actions', title: t('操作'), render: (_: unknown, item: Material) => <Button disabled={busy} onClick={() => setEdit({ item, materialName: item.materialName })}>{t('改名')}</Button> }] : [])]} /> : null}
    <Modal title={t('修改物料名称')} open={Boolean(edit)} onCancel={cancelEdit} footer={null} destroyOnHidden>
      <Typography.Paragraph>{edit?.item.materialCode}</Typography.Paragraph>
      <Input aria-label={t('编辑物料名称')} maxLength={200} disabled={busy || loading} value={edit?.materialName ?? ''} onChange={(event) => setEdit((current) => current ? { ...current, materialName: event.target.value } : current)} />
      {error ? <Alert type="error" title={t(safeAccountError(error))} description={error instanceof ApiError && error.code === 'CONCURRENCY_CONFLICT' ? t('物料已更新，请重新加载版本后保存。当前名称草稿会保留。') : undefined} /> : null}
      <div className="qms-dialog-actions" role="group" aria-label={t('修改物料名称')}><Button onClick={cancelEdit} disabled={busy}>{t('取消')}</Button>{canRead ? <Button disabled={busy} loading={loading} onClick={() => void refresh(true)}>{t('重新加载物料版本')}</Button> : null}<Button type="primary" onClick={() => void save()} disabled={!edit?.materialName.trim() || loading} loading={busy}>{t('保存')}</Button></div>
    </Modal>
  </section>;
}
