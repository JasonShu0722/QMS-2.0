import { transferableAbortController } from 'node:util';
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { components } from '@qms/contracts';
import type { ReactElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { DefectEditor, IncomingDefectLedgerPage } from './IncomingDefectLedgerPage';
import { referencePath } from './IncomingFilters';
import { KeyMaterialInspectionPage } from './KeyMaterialInspectionPage';
import { IncomingProblemFollowupPage } from './IncomingProblemFollowupPage';

vi.mock('../../api/client', async () => ({
  ...await vi.importActual<typeof import('../../api/client')>('../../api/client'),
  apiRequest: vi.fn(), csrfToken: vi.fn().mockResolvedValue('csrf-token'),
}));

const api = '/api/v1/supplier-incoming';
const org = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const empty = { items: [], total: 0, page: 1, pageSize: 20 };
const registrationCapabilities = { canRegister: true, canIssue: false };
const grants = ['supplier-incoming:defects:read', 'supplier-incoming:defects:write', 'supplier-incoming:key-materials:read', 'supplier-incoming:inspections:read'];
const routers: ReturnType<typeof createMemoryRouter>[] = [];

function mount(page: ReactElement, path: string) {
  const router = createMemoryRouter([{ path: '*', element: <LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider>{page}</UnsavedChangesProvider></ConfigProvider></LanguageProvider> }], { initialEntries: [path] });
  routers.push(router);
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubGlobal('AbortController', function () { return transferableAbortController(); });
  localStorage.setItem('qms:locale:v1', 'zh-CN');
  vi.mocked(apiRequest).mockReset();
  vi.mocked(apiRequest).mockImplementation(async (path) => String(path).includes('my-permissions') ? { permissions: grants } : String(path).includes('/defects/capabilities') ? registrationCapabilities : empty);
});
afterEach(() => {
  cleanup();
  for (const router of routers.splice(0)) router.dispose();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each(['profiles', 'sqes', 'reviewers'] as const)('uses the scoped incoming reference endpoint for %s', kind => {
  expect(referencePath(kind, org)).toBe(`${api}/reference-options?kind=${kind}&organizationId=${org}`);
});

const editableDefect: components['schemas']['IncomingDefectDto'] = {
  id, organizationId: org, version: 3, incomingBatch: 'A-10', status: 'DRAFT', disposition: 'OPEN', evidenceFileIds: [],
  materialName: null, supplierName: null, supplierBusinessCode: null, source: null, problemId: null, legacyProblemId: null,
  createdAt: '2026-12-29T01:00:00Z', updatedAt: '2026-12-29T01:00:00Z', submittedAt: null,
};
function mountDefect(record: typeof editableDefect) {
  mount(<DefectEditor record={record} canEdit organizationId={org} close={vi.fn()} saved={vi.fn()} onDenied={vi.fn()}
    onEmbeddedCloseLockedChange={vi.fn()} />, '/app/supplier-incoming/defects');
}

it('shows incoming update details and confirms only changes that affect linked analysis', async () => {
  const record = { ...editableDefect,
    analysisReferences: [{ id: org, number: 'FA-802', materialId: id }],
    updateRecords: [{ id: '2', occurredAt: '2026-12-29T01:00:00Z', actorName: '陈工', summary: '更新来料不良', content: '来料批次：A-09 → A-10', syncNumbers: ['FA-802'] }] };
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path.includes('/defects/capabilities')) return registrationCapabilities;
    if (path.includes('my-permissions')) return { organizationId: org, permissions: grants };
    if (path.includes('/defects/' + id)) return record;
    return empty;
  });
  mountDefect(record);
  fireEvent.click(await screen.findByText('更新记录'));
  fireEvent.click(screen.getByText('更新来料不良'));
  expect(screen.getByText('来料批次：A-09 → A-10')).toBeVisible();
  expect(screen.getByText('FA-802', { selector: 'a' })).toHaveAttribute('href', expect.stringContaining('id=' + org));
  fireEvent.change(screen.getByLabelText('来料批次'), { target: { value: 'B-11' } });
  fireEvent.click(screen.getByText('保存草稿'));
  const dialog = await screen.findByRole('dialog', { name: '确认同步物料解析' });
  expect(dialog).toHaveTextContent('FA-802');
  expect(dialog).toHaveTextContent('来料批次：A-10 → B-11');
  fireEvent.click(within(dialog).getByRole('button', { name: '返回修改' }));
  expect(vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(0);
  expect(screen.getByLabelText('来料批次')).toHaveValue('B-11');
  fireEvent.click(screen.getByText('保存草稿'));
  fireEvent.click(await screen.findByText('确认同步'));
  await waitFor(() => expect(JSON.parse(String(vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'PUT')?.[1]?.body)))
    .toMatchObject({ expectedVersion: 3, incomingBatch: 'B-11', confirmMaterialSync: true }));
});

it('keeps unshared edits local and asks for confirmation on a hidden analysis reference without exposing it', async () => {
  const record = { ...editableDefect, responsibleSqeId: org, analysisReferences: [] };
  const writes: Array<Record<string, unknown>> = [];
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/defects/capabilities')) return registrationCapabilities;
    if (path.includes('my-permissions')) return { organizationId: org, permissions: grants };
    if (path.includes('/defects/' + id)) {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        if (body.incomingBatch !== 'A-10' && !body.confirmMaterialSync) {
          throw new ApiError({ code: 'MATERIAL_SYNC_CONFIRM_REQUIRED', message: 'FA-PRIVATE' }, 409);
        }
      }
      return record;
    }
    return empty;
  });
  mountDefect(record);
  fireEvent.change(await screen.findByLabelText('不良描述'), { target: { value: '刮伤' } });
  expect(document.body).not.toHaveTextContent(org);
  fireEvent.click(screen.getByText('保存草稿'));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toMatchObject({ expectedVersion: 3, defectDescription: '刮伤' });
  expect(writes[0]).not.toHaveProperty('confirmMaterialSync');
  fireEvent.change(await screen.findByLabelText('来料批次'), { target: { value: 'C-21' } });
  fireEvent.click(screen.getByText('保存草稿'));
  const dialog = await screen.findByRole('dialog', { name: '确认同步物料解析' });
  expect(dialog).toHaveTextContent('关联物料解析单');
  expect(dialog).toHaveTextContent('来料批次：A-10 → C-21');
  expect(document.body).not.toHaveTextContent('FA-PRIVATE');
  expect(writes[1]).not.toHaveProperty('confirmMaterialSync');
  fireEvent.click(within(dialog).getByRole('button', { name: '确认同步' }));
  await waitFor(() => expect(writes[2]).toEqual({ ...writes[1], confirmMaterialSync: true }));
});

it('resolves Reel master records, keeps conflicting manual input until confirmation and saves the raw Reel', async () => {
  const reel = 'part&date&SUP-1&LOT-1&MAT-1&qty';
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (String(path).includes('/defects/capabilities')) return registrationCapabilities;
    if (String(path).includes('my-permissions')) return { organizationId: org, permissions: grants };
    if (String(path).includes('/material-options')) return { ...empty, total: 1, items: [{ materialCode: 'MAT-1', materialName: '端子' }] };
    if (String(path).includes('/reference-options?kind=profiles')) return { total: 1, items: [{ id, label: 'SUP-1 · 测试供应商' }] };
    if (init?.method === 'POST') return { id, organizationId: org, materialCode: 'MAT-1', status: 'DRAFT', version: 1, evidenceFileIds: [] };
    return empty;
  });
  mount(<IncomingDefectLedgerPage />, `/app/supplier-incoming/defects?organizationId=${org}`);
  fireEvent.click(await screen.findByRole('button', { name: '登记来料不良' }));
  const dialog = within(screen.getByRole('dialog', { name: '登记来料不良' }));
  const batch = dialog.getByLabelText('来料批次');
  fireEvent.change(batch, { target: { value: 'MANUAL' } });
  fireEvent.change(screen.getByRole('textbox', { name: 'Reel / 追溯码' }), { target: { value: reel } });
  fireEvent.click(screen.getByRole('button', { name: '识别条码' }));
  const confirm = await screen.findByRole('button', { name: '采用条码信息' });
  expect(apiRequest).toHaveBeenCalledWith(`${referencePath('profiles', org)}&businessCode=SUP-1`, expect.objectContaining({ signal: expect.anything() }));
  expect(dialog.getByLabelText('来料批次')).toHaveValue('MANUAL');
  fireEvent.click(confirm);
  expect(dialog.getByLabelText('来料批次')).toHaveValue('LOT-1');
  await waitFor(() => expect(screen.getByRole('textbox', { name: '物料名称' })).toHaveValue('端子'));
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(JSON.parse(String(vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'POST')?.[1]?.body))).toMatchObject({ materialCode: 'MAT-1', profileId: id, incomingBatch: 'LOT-1', reelCode: reel }));
}, 120000);

it('uses the unsaved state when closing an incoming registration from its mask', async () => {
  mount(<IncomingDefectLedgerPage />, '/app/supplier-incoming/defects');
  const register = await screen.findByRole('button', { name: '登记来料不良' });
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path).sort()).toEqual([
    `${api}/defects/capabilities`,
    `${api}/defects?page=1&pageSize=20`,
  ]);
  fireEvent.click(register);
  const dialog = screen.getByRole('dialog', { name: '登记来料不良' });
  fireEvent.change(within(dialog).getByRole('textbox', { name: '来料批次' }), { target: { value: 'LOT-1' } });
  fireEvent.click(dialog.closest('.ant-drawer')!.querySelector('.ant-drawer-mask')!);
  await screen.findByRole('button', { name: '继续编辑' });
  fireEvent.click(screen.getByRole('button', { name: '放弃修改并关闭' }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
}, 120000);

it('uploads selected PNG guidance, replays the original write and confirms the latest requirement after a conflict', async () => {
  const fileId = '33333333-3333-4333-8333-333333333333';
  const path = `${api}/key-material-requirements`;
  let scanStatus: 'PENDING' | 'ERROR' | 'CLEAN' = 'PENDING';
  let body = {};
  let writes = 0;
  let canConfigure = true;
  const file = { id: fileId, version: 1, originalName: '外观样本.png', contentType: 'image/png', sizeBytes: 3, resourceType: 'supplier-key-material-requirement', resourceId: id, status: 'QUARANTINED', scanStatus: 'PENDING' };
  const latest = { id, materialCode: 'MAT-1', responsibleSqeId: null, version: 2, requirements: [{ kind: 'APPEARANCE', parameters: '他人修订后的检查参数' }] };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
  vi.stubGlobal('crypto', webcrypto);
  vi.mocked(apiRequest).mockImplementation(async (url, init) => {
    if (String(url).includes('my-permissions')) return { permissions: canConfigure ? [...grants, 'supplier-incoming:key-materials:configure'] : grants };
    if (String(url).includes('/material-options')) return { ...empty, total: 1, items: [{ materialCode: 'MAT-1', materialName: '端子' }] };
    if (url === path && init?.method === 'POST') { body = JSON.parse(String(init.body)); return { ...body, id, version: 1 }; }
    if (url === '/api/v1/files/uploads') return { file: { ...file, scanStatus: 'WAITING_UPLOAD' }, uploadUrl: 'https://example.invalid/file', headers: {} };
    if (url === `/api/v1/files/${fileId}/complete`) return file;
    if (url === `/api/v1/files/${fileId}/retry-scan`) { scanStatus = 'CLEAN'; return file; }
    if (url === `/api/v1/files/${fileId}`) return { ...file, status: scanStatus === 'CLEAN' ? 'AVAILABLE' : file.status, scanStatus, version: scanStatus === 'CLEAN' ? 2 : 1 };
    if (url === `${path}/${id}` && init?.method === 'PUT') {
      body = JSON.parse(String(init.body));
      writes += 1;
      if (writes === 1) throw new TypeError('Network connection lost');
      if (writes === 2) throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '版本冲突' }, 409);
      return { ...body, id, version: 3 };
    }
    if (url === `${path}/${id}`) return writes < 3 ? latest : { ...body, id, version: 3 };
    return empty;
  });
  const router = mount(<KeyMaterialInspectionPage />, '/app/supplier-incoming/key-materials?view=requirements');
  fireEvent.click(await screen.findByRole('button', { name: '新建检查要求' }));
  const material = screen.getByRole('combobox', { name: '物料编码' });
  fireEvent.mouseDown(material);
  fireEvent.click((await screen.findAllByText('MAT-1 · 端子')).at(-1)!);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '适用检查项' }));
  fireEvent.click((await screen.findAllByText('外观', { exact: true })).at(-1)!);
  fireEvent.change(screen.getByRole('textbox', { name: '外观检查参数' }), { target: { value: '按样本检查' } });
  const image = new File(['png'], '外观样本.png', { type: 'image/png' });
  Object.defineProperty(image, 'arrayBuffer', { value: async () => new TextEncoder().encode('png').buffer });
  fireEvent.change(screen.getByLabelText('外观指导图片'), { target: { files: [image] } });
  expect(await screen.findByText(image.name)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '保存检查要求' }));
  await waitFor(() => {
    expect(screen.queryByText(/上传或读取失败/)).not.toBeInTheDocument();
    expect(apiRequest).toHaveBeenCalledWith(`/api/v1/files/${fileId}/complete`, expect.objectContaining({ method: 'POST' }));
  }, { timeout: 12000 });
  expect(body).toMatchObject({ requirements: [{ kind: 'APPEARANCE', parameters: '按样本检查' }] });
  expect(apiRequest).not.toHaveBeenCalledWith(`${path}/${id}`, expect.objectContaining({ method: 'PUT' }));
  scanStatus = 'ERROR';
  expect(await screen.findByText(/扫描服务暂不可用/, {}, { timeout: 6000 })).toBeVisible();
  expect(apiRequest).not.toHaveBeenCalledWith(`${path}/${id}`, expect.objectContaining({ method: 'PUT' }));
  fireEvent.click(screen.getByRole('button', { name: '完成图片关联' }));
  await waitFor(() => expect(body).toMatchObject({ expectedVersion: 1, requirements: [{ kind: 'APPEARANCE', guidanceFileIds: [fileId] }] }), { timeout: 6000 });
  expect(apiRequest).toHaveBeenCalledWith(`/api/v1/files/${fileId}/retry-scan`, expect.objectContaining({ method: 'POST' }));
  const retry = await screen.findByRole('button', { name: '重放原保存请求' }, { timeout: 6000 });
  expect(screen.getByLabelText('外观指导图片')).toBeDisabled();
  const associationCalls = () => vi.mocked(apiRequest).mock.calls.filter(([url, init]) => url === `${path}/${id}` && init?.method === 'PUT');
  await act(async () => { fireEvent.click(retry); });
  expect(associationCalls()).toHaveLength(2);
  expect(associationCalls()[1]).toEqual(associationCalls()[0]);
  expect(apiRequest).toHaveBeenCalledWith(`${path}/${id}`, expect.objectContaining({ signal: expect.anything() }));
  const editor = within(screen.getByRole('dialog', { name: '适用物料与检查要求' }));
  expect(editor.getByText('他人修订后的检查参数')).toBeVisible();
  await act(async () => { fireEvent.click(editor.getByRole('button', { name: '确认按新版要求关联图片' })); });
  await waitFor(() => expect(new URLSearchParams(router.state.location.search).get('recordId')).toBe(id), { timeout: 8000 });
  expect(body).toMatchObject({ expectedVersion: 2, requirements: [{ kind: 'APPEARANCE', parameters: '他人修订后的检查参数', guidanceFileIds: [fileId] }] });
  expect(associationCalls()).toHaveLength(3);
  expect(vi.mocked(apiRequest).mock.calls.filter(([url]) => url === '/api/v1/files/uploads')).toHaveLength(1);
  cleanup();
  canConfigure = false;
  mount(<KeyMaterialInspectionPage />, `/app/supplier-incoming/key-materials?view=requirements&recordId=${id}`);
  const detail = await screen.findByRole('dialog', { name: '适用物料与检查要求' }, { timeout: 8000 });
  expect(await within(detail).findByRole('button', { name: `预览附件 ${file.originalName}` }, { timeout: 8000 })).toBeVisible();
  expect(within(detail).queryByRole('group', { name: '上传附件' })).not.toBeInTheDocument();
}, 120000);

it('saves a manual defect draft without inventing the actual defect count', async () => {
  const record = { id, organizationId: org, materialCode: 'MAT-1', status: 'DRAFT', disposition: 'OPEN', version: 1, evidenceFileIds: [], createdAt: '2026-12-07T00:00:00Z' };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (String(path).includes('/defects/capabilities')) return registrationCapabilities;
    if (String(path).includes('my-permissions')) return { organizationId: org, permissions: grants };
    if (String(path).includes('/material-options')) return { ...empty, total: 1, items: [{ id, materialCode: 'MAT-1', materialName: '端子', version: 1 }] };
    if (init?.method === 'POST' || String(path).includes(`/defects/${id}`)) return record;
    return empty;
  });
  mount(<IncomingDefectLedgerPage />, `/app/supplier-incoming/defects?organizationId=${org}`);
  fireEvent.click(await screen.findByRole('button', { name: '登记来料不良' }));
  const picker = within(screen.getByRole('dialog', { name: '登记来料不良' })).getByRole('combobox', { name: '物料编码' });
  fireEvent.mouseDown(picker);
  fireEvent.change(picker, { target: { value: '端子' } });
  fireEvent.click((await screen.findAllByText('MAT-1 · 端子', undefined, { timeout: 8000 })).at(-1)!);
  expect(screen.getByRole('textbox', { name: '物料名称' })).toHaveAttribute('readonly');
  expect(screen.getByRole('textbox', { name: '物料名称' })).toHaveValue('端子');
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => String(path).includes(`${api}/material-options?search=`))).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(`${api}/defects`, expect.objectContaining({ method: 'POST', body: expect.stringContaining('"materialCode":"MAT-1"') })));
  const create = vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({ organizationId: org });
  expect(JSON.parse(String(create?.[1]?.body)).defectQuantity).toBeUndefined();
  expect(JSON.parse(String(create?.[1]?.body)).materialName).toBeUndefined();
}, 60000);

it('reuses the record returned by the versioned IQC source registration', async () => {
  const source = { type: 'IQC', id: '33333333-3333-4333-8333-333333333333', version: 7 };
  const record = { id, organizationId: org, materialCode: 'MAT-IQC', incomingBatch: 'IQC-LOT', receivedQuantity: 100, sampledQuantity: 5, status: 'DRAFT', disposition: 'OPEN', version: 3, evidenceFileIds: [], createdAt: '2026-12-07T00:00:00Z', source: { ...source, organizationId: org, snapshot: {}, evidenceFileIds: [] } };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (String(path).includes('/defects/capabilities')) return registrationCapabilities;
    if (String(path).includes('my-permissions')) return { organizationId: org, permissions: grants };
    if (init?.method === 'POST' || String(path).includes(`/defects/${id}`)) return record;
    return empty;
  });
  const router = mount(<IncomingDefectLedgerPage />, `/app/supplier-incoming/defects?organizationId=${org}&sourceType=IQC&sourceId=${source.id}&sourceVersion=7`);
  const register = await screen.findByRole('button', { name: '从检验来源登记' });
  expect(apiRequest).not.toHaveBeenCalledWith(`${api}/defects`, expect.objectContaining({ method: 'POST' }));
  fireEvent.click(register);
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(`${api}/defects`, expect.objectContaining({ method: 'POST', body: JSON.stringify({ organizationId: org, source }) })));
  await waitFor(() => expect(new URLSearchParams(router.state.location.search).get('defectId')).toBe(id));
  const detail = await screen.findByRole('dialog', { name: '来料不良详情' }, { timeout: 5000 });
  expect(within(detail).getByText('MAT-IQC')).toBeVisible();
  expect(within(detail).getByRole('spinbutton', { name: '实际不良数量' })).toHaveValue('');
}, 30000);

it.each(['NG', 'PASS'] as const)('requires explicit confirmation for a newer IQC revision with conclusion %s', async conclusion => {
  const sourceId = '33333333-3333-4333-8333-333333333333';
  const source = { type: 'IQC', id: sourceId, version: 7, organizationId: org, snapshot: { conclusion: 'NG' }, evidenceFileIds: [] };
  const record = { id, organizationId: org, materialCode: 'MAT-IQC', defectDescription: '已核实的台账事实', status: 'SUBMITTED', disposition: 'OPEN', version: 3, evidenceFileIds: [], createdAt: '2026-12-07T00:00:00Z', source };
  let confirmed = false;
  const updated = { ...record, version: 4, source: { ...source, version: 8 } };
  const refreshPath = `${api}/defects/${id}/source-refresh?organizationId=${org}`;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (String(path).includes('/defects/capabilities')) return registrationCapabilities;
    if (String(path).includes('my-permissions')) return { organizationId: org, permissions: grants };
    if (String(path) === `${api}/defects/${id}?organizationId=${org}`) return confirmed ? updated : record;
    if (String(path).includes('/issue-status')) return confirmed ? { status: 'PENDING' } : { status: 'BLOCKED', reason: 'SUPPLIER_INCOMING_ISSUE_SOURCE_CHANGED' };
    if (String(path).includes(`/inspections/${sourceId}`)) return { id: sourceId, organizationId: org, version: 8, conclusion, status: 'CORRECTED', materialCode: 'MAT-IQC', incomingBatch: 'IQC-LOT', photos: [] };
    if (path === refreshPath && init?.method === 'PUT') { confirmed = true; return updated; }
    return empty;
  });
  mount(<IncomingDefectLedgerPage />, `/app/supplier-incoming/defects?organizationId=${org}&defectId=${id}`);
  fireEvent.click(await screen.findByRole('button', { name: '检查来源新版本' }, { timeout: 8000 }));
  await screen.findByText('最新来源版本', undefined, { timeout: 8000 });
  const confirm = screen.queryByRole('button', { name: '确认采用新版本' });
  expect(apiRequest).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'PUT' }));
  if (conclusion === 'PASS') {
    expect(confirm).not.toBeInTheDocument();
    expect(screen.getByText('最新来源已判定合格')).toBeVisible();
  } else {
    fireEvent.click(confirm!);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(refreshPath,
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ expectedVersion: 3, source: { version: 8 } }) })), { timeout: 5000 });
    await screen.findByText('待系统发单', undefined, { timeout: 10000 });
    expect(screen.getByRole('textbox', { name: '不良描述' })).toHaveValue(record.defectDescription);
  }
}, 120000);

it('presents the distinct barcode, evidence and review states for a key material check', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => String(path).includes('key-material-checks') ? {
    ...empty, total: 1, items: [{ id, materialCode: 'MAT-2', barcodeStatus: 'MISMATCH', missingEvidence: ['DYNE'], conclusion: 'NG', status: 'AWAITING_ASSIGNMENT' }],
  } : { permissions: grants });
  mount(<KeyMaterialInspectionPage />, '/app/supplier-incoming/key-materials');
  expect(await screen.findByText('MAT-2')).toBeVisible();
  expect(screen.getByText('条码不符')).toBeVisible();
  expect(screen.getByText('缺少达因值')).toBeVisible();
  expect(screen.getByText('待指派')).toBeVisible();
}, 30000);

it('previews newer requirements after a rejected draft submission and keeps the recorded evidence', async () => {
  const requirementId = '33333333-3333-4333-8333-333333333333';
  const timestamp = '2026-12-07T00:00:00Z';
  const check = {
    id, organizationId: org, requirementId, requirementVersion: 2, version: 5, status: 'DRAFT', materialCode: 'MAT-2', materialName: '端子', inspectionId: null, profileId: null,
    requirements: [{ kind: 'APPEARANCE', parameters: '原外观标准' }], evidence: [{ kind: 'APPEARANCE', observation: '原始外观记录', fileIds: [] }], missingEvidence: [],
    inspectedOn: '2026-12-07', mesInspectionCode: 'MES-001', barcode: 'LOT-1', expectedBarcode: 'LOT-1', barcodeStatus: 'MATCH', conclusion: 'PASS',
    responsibleSqeId: null, reviewNote: null, createdAt: timestamp, updatedAt: timestamp,
  } satisfies components['schemas']['KeyMaterialCheckDto'];
  const latest = {
    id: requirementId, organizationId: org, version: 3, materialCode: check.materialCode, materialName: check.materialName, updatedAt: timestamp,
    requirements: [{ kind: 'APPEARANCE', parameters: '新版外观标准' }, { kind: 'DYNE', parameters: '达因值至少 38' }],
  } satisfies components['schemas']['KeyMaterialRequirementDto'];
  const checkPath = `${api}/key-material-checks/${id}`;
  const detailPath = `${checkPath}?organizationId=${org}`;
  const submitPath = `${checkPath}/submit?organizationId=${org}`;
  const latestPath = `${api}/key-material-requirements/${requirementId}?organizationId=${org}`;
  const adopted: components['schemas']['KeyMaterialCheckDto'] = { ...check, requirements: latest.requirements, requirementVersion: latest.version, version: check.version + 1, evidence: [], missingEvidence: ['APPEARANCE', 'DYNE'] };
  let current: components['schemas']['KeyMaterialCheckDto'] = check;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId: org, permissions: [...grants, 'supplier-incoming:key-materials:inspect'] };
    if (path === latestPath) return latest;
    if (path === detailPath) {
      if (init?.method === 'PUT') current = adopted;
      return current;
    }
    if (path === submitPath && init?.method === 'PUT') {
      if (current === adopted) return { ...adopted, status: 'AWAITING_ASSIGNMENT', version: adopted.version + 1 };
      throw new ApiError({ code: 'SUPPLIER_KEY_MATERIAL_REQUIREMENT_CHANGED', message: 'Requirement changed' }, 409);
    }
    return empty;
  });
  mount(<KeyMaterialInspectionPage />, `/app/supplier-incoming/key-materials?organizationId=${org}&recordId=${id}`);
  fireEvent.click(await screen.findByRole('button', { name: '提交核对' }));
  fireEvent.click(await screen.findByRole('button', { name: '查看最新检查要求' }));
  expect(await screen.findByText('新版外观标准')).toBeVisible();
  expect(screen.getByText('达因值至少 38')).toBeVisible();
  expect(screen.getByText('原外观标准')).toBeVisible();
  expect(screen.getByRole('textbox', { name: '外观检查记录' })).toHaveValue('原始外观记录');
  expect(screen.getByRole('textbox', { name: 'MES 检验单编码' })).toHaveValue('MES-001');
  const confirm = screen.getByRole('button', { name: '确认采用新版要求' });
  expect(confirm).toBeEnabled();
  expect(screen.getByRole('button', { name: '提交核对' })).toBeDisabled();
  expect(vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method === 'PUT').map(([path]) => path)).toEqual([submitPath]);
  fireEvent.click(confirm);
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(detailPath, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ expectedVersion: 5, confirmRequirementVersion: 3 }) })));
  expect(await screen.findByText('检查要求版本 3')).toBeVisible();
  expect(screen.getByRole('textbox', { name: '外观检查记录' })).toHaveValue('');
  expect(screen.getByRole('textbox', { name: '达因值检查记录' })).toHaveValue('');
  expect(screen.getByRole('textbox', { name: 'MES 检验单编码' })).toHaveValue('MES-001');
  fireEvent.click(screen.getByRole('button', { name: '提交核对' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(submitPath, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ expectedVersion: 6 }) })));
}, 90000);

it('keeps the selected organization in the follow-up request and 8D link', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ ...empty, total: 1, items: [{ id, reportNumber: 'ZX8D-IQ0-2612-001', title: '来料异常', supplierName: '测试供应商', materialCode: 'MAT-3', phase: '分析', stage: 'ANALYSIS' }] });
  mount(<IncomingProblemFollowupPage />, `/app/supplier-incoming/problems?organizationId=${org}`);
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => String(path).startsWith(`${api}/problems?`) && String(path).includes(`organizationId=${org}`))).toBe(true));
  expect(await screen.findByRole('link', { name: 'ZX8D-IQ0-2612-001' })).toHaveAttribute('href', `/app/supplier-quality/eight-d/${id}?organizationId=${org}`);
}, 30000);
