import type { components } from '@qms/contracts';
import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { ProcessDefectEditor } from './ProcessDefectEditor';
import { ProcessLedgerAction } from './ProcessLedgerAction';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';

vi.mock('../../api/client', async () => ({ ...(await vi.importActual<typeof import('../../api/client')>('../../api/client')), apiRequest: vi.fn(), csrfToken: vi.fn(), getSession: vi.fn() }));
vi.mock('./ProcessTraceScanner', () => ({ ProcessTraceScanner: ({ onScan, onClose }: { onScan: (value: string) => void; onClose: () => void }) => <div role="dialog" aria-label="测试本地扫码"><button onClick={() => { onScan('SCANNED-0001'); onClose(); }}>回填测试码</button><button onClick={onClose}>取消扫码</button></div> }));
const record: components['schemas']['ProcessDefectDto'] = {
  dispositionPlan: null, dispositionProgress: null, dispositionCompletedAt: null, dispositionHistory: [],
  id: 'defect', organizationId: 'org', description: '原始线索', defectTypeCode: null, defectQuantity: null, occurredAt: null, responsibilityCategory: null, traceCode: 'TRACE', analysisProgress: null, ledgerStatus: 'FOLLOWING', closedAt: null, closedById: null,
  sourceKind: 'MANUAL', factoryCode: 'FACTORY_1', version: 2, materialVerificationHistory: [], ledgerHistory: [], classificationHistory: [], componentProject: null, duplicateCount: 0, issues: [], evidence: [], projectCode: 'MANUAL',
  lineName: null, operationName: null, shift: null, operationSector: null, productCategory: null, productSubcategory: null, projectStage: null, projectName: null, pendingCompletion: true, pendingConfiguration: false, registrationIssues: [], registeredByName: '登记人',
  materials: [{ id: 'material', organizationId: 'org', defectId: 'defect', position: 0, materialCode: 'MAT-1', materialName: '物料一', supplierProfileId: 'profile-a', supplierOrganizationId: 'supplier-a', materialBatch: 'BATCH-1', sqeUserId: 'sqe', notes: '原物料线索', verification: 'NOT_MATERIAL', verificationNotes: '历史结论', verifiedById: 'sqe', verifiedAt: null, verificationHistory: [] }],
};
beforeEach(() => {
  vi.mocked(csrfToken).mockResolvedValue('csrf');
  vi.mocked(getSession).mockResolvedValue({ userId: 'user', organizationId: 'org', accountType: 'INTERNAL', landingPath: '/app/workbench' });
  vi.mocked(apiRequest).mockReset().mockImplementation(async (_path, init) => init?.method ? { ...record, version: 3 } : []);
});
afterEach(() => { vi.unstubAllGlobals(); });
function editor(initial: typeof record | 'new' = record, onDenied = vi.fn()) {
  const onSaved = vi.fn();
  render(<LanguageProvider><MemoryRouter><UnsavedChangesProvider><ProcessDefectEditor record={initial === 'new' ? undefined : initial} onSaved={onSaved} onClose={vi.fn()} onDenied={onDenied} /></UnsavedChangesProvider></MemoryRouter></LanguageProvider>);
  return onSaved;
}
async function chooseFactory(label: string) {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '工厂' }));
  fireEvent.click(await screen.findByText(label, { selector: '.ant-select-item-option-content' }));
}
async function fillRequiredFacts(factory = true) {
  fireEvent.change(screen.getByLabelText('不良描述'), { target: { value: '测试不良' } });
  fireEvent.change(screen.getByLabelText('发生时间'), { target: { value: '2026-11-16T09:30' } });
  fireEvent.change(screen.getByLabelText('成品编码'), { target: { value: '000123' } });
  fireEvent.change(screen.getByLabelText('追溯码'), { target: { value: 'TRACE-1' } });
  if (factory) await chooseFactory('一工厂');
}
it('requires a factory even after entering the other registration facts and submits the selected factory code', async () => {
  const saved = editor('new');
  expect(screen.getByLabelText('不良数量')).toHaveValue('1');
  const header = screen.getByRole('dialog', { name: '登记不良' }).querySelector('.ant-drawer-header')!;
  const submit = within(header as HTMLElement).getByRole('button', { name: '保存登记' });
  fireEvent.click(submit);
  await screen.findByText('请填写不良描述');
  expect(saved).not.toHaveBeenCalled();
  expect(vi.mocked(apiRequest).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  await fillRequiredFacts(false);
  fireEvent.click(submit);
  await screen.findByText('请选择工厂');
  expect(vi.mocked(apiRequest).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  await chooseFactory('二工厂');
  fireEvent.click(screen.getByText('保存登记'));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(screen.queryByText(/已保存 · 版本/)).not.toBeInTheDocument();
  expect(screen.getByLabelText('刷新附件').closest('.ant-drawer-body')).not.toBeNull();
  const call = vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ description: '测试不良', productCode: '000123', traceCode: 'TRACE-1', defectQuantity: 1, factoryCode: 'FACTORY_2' });
  expect(JSON.parse(String(call?.[1]?.body))).not.toHaveProperty('projectCode');
});
it('requires resolving an empty factory on a historical manual record', async () => {
  const saved = editor({ ...record, factoryCode: null });
  fireEvent.click(screen.getByText('保存登记'));
  await screen.findByText('请选择工厂');
  expect(vi.mocked(apiRequest).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  await chooseFactory('一工厂');
  fireEvent.click(screen.getByText('保存登记'));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  const call = vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'PUT');
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ factoryCode: 'FACTORY_1', expectedVersion: 2 });
});
it('keeps associated attachments visible when the registration update omits evidence', async () => {
  const evidence = [{ id: 'existing-file', originalName: 'evidence.png', scanStatus: 'CLEAN', status: 'READY' }];
  vi.mocked(apiRequest).mockImplementation(async (path, init) => path === '/api/v1/files/existing-file' ? { ...evidence[0], sizeBytes: 12, status: 'AVAILABLE' } : init?.method
    ? { ...record, description: '更新后的描述', version: 3, evidence: undefined }
    : []);
  const saved = editor({ ...record, evidence });
  expect(await screen.findByText('evidence.png')).toBeVisible();

  fireEvent.change(screen.getByLabelText('不良描述'), { target: { value: '更新后的描述' } });
  fireEvent.click(screen.getByText('保存登记'));
  await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.objectContaining({ version: 3 })));

  expect(screen.getByText('evidence.png')).toBeVisible();
});
it('allows a missing IMS source identity to be supplemented and preserves its draft on a conflict', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (init?.method) throw new ApiError({ code: 'PROCESS_DEFECT_EXTERNAL_IDENTITY_CONFLICT', message: '' }, 409);
    return path.includes('material-sqes') ? { items: [], total: 0 } : [];
  });
  editor({ ...record, sourceKind: 'IMS', externalRecordKey: null });
  fireEvent.change(screen.getByLabelText('来源明细编号'), { target: { value: '  000099  ' } });
  fireEvent.click(screen.getByText('保存登记'));
  await screen.findByText('来源明细编号已用于另一条台账，请核对；当前记录及输入均保留。');
  expect(screen.getByLabelText('来源明细编号')).toHaveValue('  000099  ');
  const call = vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'PUT');
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ externalRecordKey: '000099', expectedVersion: 2 });
  expect(JSON.parse(String(call?.[1]?.body))).not.toHaveProperty('sourceKind');
});
it('keeps an existing source identity read-only and never resubmits it as a correction', async () => {
  const saved = editor({ ...record, sourceKind: 'IMS', externalRecordKey: '000001' });
  expect(screen.getByLabelText('来源明细编号')).toHaveAttribute('readonly');
  fireEvent.change(screen.getByLabelText('不良描述'), { target: { value: '补充说明' } });
  fireEvent.click(screen.getByText('保存登记'));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  const call = vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'PUT');
  expect(JSON.parse(String(call?.[1]?.body))).not.toHaveProperty('externalRecordKey');
});
it.each([['FACTORY_2', '二工厂'], [null, '/']] as const)('shows IMS factory %s as read-only and sends only changed facts', async (factoryCode, label) => {
  const saved = editor({ ...record, sourceKind: 'IMS', productCode: '000012', factoryCode });
  expect(screen.queryByRole('combobox', { name: '工厂' })).not.toBeInTheDocument();
  expect(screen.getByText('工厂', { selector: '.ant-descriptions-item-label' }).nextElementSibling).toHaveTextContent(label);
  fireEvent.change(screen.getByLabelText('不良描述'), { target: { value: '人工补充' } });
  fireEvent.click(screen.getByText('保存登记'));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  const call = vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'PUT');
  const body = JSON.parse(String(call?.[1]?.body));
  expect(body).toMatchObject({ description: '人工补充', expectedVersion: 2 });
  for (const field of ['factoryCode', 'productCode', 'traceCode', 'occurredAt', 'workOrderCode', 'operationName', 'lineName']) expect(body).not.toHaveProperty(field);
});
it('fills the scanned trace code without saving and keeps other registration drafts after cancellation', async () => {
  const saved = editor('new');
  await fillRequiredFacts(false);
  fireEvent.click(screen.getByText('手机扫码', { selector: 'button span' }));
  fireEvent.click(screen.getByText('回填测试码', { selector: 'button' }));
  expect(screen.getByLabelText('追溯码')).toHaveValue('SCANNED-0001');
  expect(screen.getByLabelText('成品编码')).toHaveValue('000123');
  expect(screen.queryByRole('dialog', { name: '测试本地扫码' })).not.toBeInTheDocument();
  expect(saved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('手机扫码', { selector: 'button span' }));
  fireEvent.click(screen.getByText('取消扫码', { selector: 'button' }));
  expect(screen.getByLabelText('追溯码')).toHaveValue('SCANNED-0001');
  expect(screen.getByLabelText('不良描述')).toHaveValue('测试不良');
  expect(vi.mocked(apiRequest).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});
it('keeps a scanner-gun Enter suffix from submitting the registration', async () => {
  editor('new');
  await fillRequiredFacts(false);
  expect(fireEvent.keyDown(screen.getByLabelText('追溯码'), { key: 'Enter', code: 'Enter' })).toBe(false);
  expect(vi.mocked(apiRequest).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
});
async function stage(name: string) {
  const file = new File(['test'], name, { type: 'text/plain' });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode('test').buffer });
  fireEvent.change(screen.getByLabelText('选择附件'), { target: { files: [file] } });
  await screen.findByText(name);
}
it('protects unsaved attachments and allows removal without uploading or registering', async () => {
  editor('new');
  expect(screen.getByText('拍照上传', { selector: 'button span' }).closest('button')).toBeEnabled();
  await stage('draft.txt');
  fireEvent.click(screen.getByLabelText('关闭', { selector: 'button' }));
  fireEvent.click(await screen.findByText('继续编辑'));
  fireEvent.click(screen.getByLabelText('从本项移除附件 draft.txt'));
  expect(screen.queryByText('draft.txt')).not.toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.some(([, init]) => init?.method)).toBe(false);
});
it('uploads only after registration and retries the remaining file without another defect write', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const put = vi.fn(async () => new Response(null));
  vi.stubGlobal('fetch', put);
  const resource = { resourceType: 'process-defect', resourceId: record.id };
  const file = (id: string) => ({ ...resource, id, originalName: id, sizeBytes: 4, version: 1, status: 'QUARANTINED', scanStatus: 'PENDING' });
  let lost = true;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path === '/api/v1/process-quality/defects') return record;
    if (path === '/api/v1/files/uploads') return { file: file(JSON.parse(String(init?.body)).originalName), uploadUrl: 'https://objects.example.test/file', headers: {} };
    if (path === '/api/v1/files/b.txt/complete' && lost) { lost = false; throw new TypeError('lost response'); }
    if (path.startsWith('/api/v1/files/')) return file(path.split('/')[4]!);
    return [];
  });
  const saved = editor('new');
  await fillRequiredFacts();
  await stage('a.txt');
  await stage('b.txt');
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('/files/'))).toBe(false);
  fireEvent.click(screen.getByText('保存登记'));
  const retry = await screen.findByText('重试附件上传', { selector: 'button span' });
  expect(saved).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('不良描述')).toBeDisabled();
  expect(screen.getByText('b.txt')).toBeVisible();
  expect(screen.queryByText('a.txt')).not.toBeInTheDocument();
  fireEvent.click(retry);
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toContain('/api/v1/files/b.txt'), { timeout: 4000 });
  await waitFor(() => expect(screen.getAllByLabelText('等待安全扫描')).toHaveLength(2));
  expect(screen.getByRole('heading', { name: '附件与扫描' })).toBeVisible();
  expect(screen.getByLabelText('不良描述')).toBeEnabled();
  const requests = vi.mocked(apiRequest).mock.calls;
  const reservations = requests.filter(([path]) => path === '/api/v1/files/uploads');
  expect(reservations).toHaveLength(2);
  for (const [, init] of reservations) expect(JSON.parse(String(init?.body))).toMatchObject(resource);
  expect(put).toHaveBeenCalledTimes(2);
  expect(requests.filter(([path, init]) => path.includes('/defects') && init?.method)).toHaveLength(1);
  expect(requests.filter(([path]) => path.endsWith('/b.txt/complete'))).toHaveLength(2);
});
it('propagates denied attachment writes after a successful registration', async () => {
  vi.stubGlobal('crypto', webcrypto);
  const denial = new ApiError({ code: 'FILE_RESOURCE_DENIED', message: '' }, 403);
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path === '/api/v1/files/uploads') throw denial;
    return init?.method ? record : [];
  });
  const onDenied = vi.fn();
  const saved = editor('new', onDenied);
  await fillRequiredFacts();
  await stage('private.txt');
  fireEvent.click(screen.getByText('保存登记'));
  await waitFor(() => expect(onDenied).toHaveBeenCalledWith(denial));
  expect(saved).toHaveBeenCalledTimes(1);
});

it('retires the original editor after session A to B to A', () => {
  editor();
  const originalScope = useWorkTabsStore.getState().sessionScope;
  act(() => { useWorkTabsStore.getState().bindSession('other'); if (originalScope) useWorkTabsStore.getState().bindSession(originalScope); else useWorkTabsStore.getState().reset(); });
  expect(screen.getByLabelText('不良描述')).toBeDisabled();
  expect(screen.getByText('保存登记').closest('button')).toBeDisabled();
});
it('keeps a manual edit intact after a real 409 instead of replacing it with fetched suggestions', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (init?.method) throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409);
    return path.includes('material-sqes') ? { items: [], total: 0 } : [];
  });
  editor();
  fireEvent.change(screen.getByLabelText('不良描述'), { target: { value: '人工修改保留' } });
  fireEvent.click(screen.getByText('保存登记'));
  await screen.findByText('记录已被其他用户更新，请刷新后重试');
  expect(screen.getByLabelText('不良描述')).toHaveValue('人工修改保留');
});
it('preserves unexpanded registration clues and omits derived or maintenance facts', async () => {
  const saved = editor({ ...record, batchCode: 'BATCH' });
  fireEvent.change(screen.getByLabelText('不良描述'), { target: { value: '只补充现象' } });
  fireEvent.click(screen.getByText('保存登记'));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  const call = vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'PUT');
  const body = JSON.parse(String(call?.[1]?.body));
  expect(body).toMatchObject({ description: '只补充现象', traceCode: 'TRACE', batchCode: 'BATCH' });
  for (const field of ['projectCode', 'materials', 'responsibilityCategory', 'analysisProgress']) expect(body).not.toHaveProperty(field);
});
it('leaves retry available after an unknown save outcome and replays the exact create request', async () => {
  let attempts = 0;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (init?.method && ++attempts === 1) throw new TypeError('network lost');
    return init?.method ? record : path.includes('material-sqes') ? { items: [], total: 0 } : [];
  });
  const saved = editor();
  fireEvent.change(screen.getByLabelText('不良描述'), { target: { value: '原请求' } });
  fireEvent.click(screen.getByText('保存登记'));
  const retry = await screen.findByText('同请求重试保存');
  expect(screen.getByLabelText('不良描述')).toBeDisabled();
  expect(retry.closest('button')).toBeEnabled();
  expect(retry.closest('.ant-drawer-header')).not.toBeNull();
  fireEvent.click(retry);
  await waitFor(() => expect(saved).toHaveBeenCalled());
  const calls = vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(calls).toHaveLength(2);
  expect(calls[0][1]?.body).toBe(calls[1][1]?.body);
  expect(new Headers(calls[0][1]?.headers).get('Idempotency-Key')).toBe(new Headers(calls[1][1]?.headers).get('Idempotency-Key'));
});
it('requires a nonblank reopen reason and preserves the draft after a rejected close capability', async () => {
  const saved = vi.fn();
  const denied = vi.fn();
  vi.mocked(apiRequest).mockRejectedValue(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403));
  render(<LanguageProvider><MemoryRouter><UnsavedChangesProvider><ProcessLedgerAction mode="reopen" record={{ ...record, ledgerStatus: 'CLOSED' }} onSaved={saved} onClose={vi.fn()} onDenied={denied} /></UnsavedChangesProvider></MemoryRouter></LanguageProvider>);
  fireEvent.change(screen.getByLabelText('恢复原因'), { target: { value: '   ' } });
  fireEvent.click(screen.getByText('确认恢复跟进', { selector: 'button span' }));
  await screen.findByText('请说明恢复原因');
  expect(apiRequest).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('恢复原因'), { target: { value: '资料待补充' } });
  fireEvent.click(screen.getByText('确认恢复跟进', { selector: 'button span' }));
  await waitFor(() => expect(denied).toHaveBeenCalled());
  expect(saved).not.toHaveBeenCalled();
});
it.each(['不良属实', '非物料', '协商', '返厂解析'])('records %s as an explicit material verification, without creating tasks', async label => {
  const saved = vi.fn();
  render(<LanguageProvider><MemoryRouter><ProcessLedgerAction mode="verification" materialId="material" record={record} onSaved={saved} onClose={vi.fn()} onDenied={vi.fn()} /></MemoryRouter></LanguageProvider>);
  fireEvent.mouseDown(screen.getByLabelText('复核结论'));
  fireEvent.click(await screen.findByText(label, { selector: '.ant-select-item-option-content' }));
  fireEvent.click(screen.getByText('保存物料复核', { selector: 'button span' }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(apiRequest).toHaveBeenCalledWith('/api/v1/process-quality/defects/defect/materials/material/verification', expect.objectContaining({ method: 'PUT' }), { replayAfterReauthentication: false });
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('/tasks'))).toBe(false);
});
