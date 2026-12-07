import { transferableAbortController } from 'node:util';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { components } from '@qms/contracts';
import type { ReactElement } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { IncomingDefectLedgerPage } from './IncomingDefectLedgerPage';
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
const grants = ['supplier-incoming:defects:read', 'supplier-incoming:defects:write', 'supplier-incoming:key-materials:read', 'supplier-incoming:inspections:read'];

function mount(page: ReactElement, path: string) {
  const router = createMemoryRouter([{ path: '*', element: <LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider>{page}</UnsavedChangesProvider></ConfigProvider></LanguageProvider> }], { initialEntries: [path] });
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubGlobal('AbortController', function () { return transferableAbortController(); });
  localStorage.setItem('qms:locale:v1', 'zh-CN');
  vi.mocked(apiRequest).mockReset();
  vi.mocked(apiRequest).mockImplementation(async (path) => String(path).includes('my-permissions') ? { permissions: grants } : empty);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it.each(['profiles', 'sqes', 'reviewers'] as const)('uses the scoped incoming reference endpoint for %s', kind => {
  expect(referencePath(kind, org)).toBe(`${api}/reference-options?kind=${kind}&organizationId=${org}`);
});

it('saves a manual defect draft without inventing the actual defect count', async () => {
  const record = { id, organizationId: org, materialCode: 'MAT-1', status: 'DRAFT', disposition: 'OPEN', version: 1, evidenceFileIds: [], createdAt: '2026-12-07T00:00:00Z' };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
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
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(detailPath, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ expectedVersion: 5, confirmRequirementVersion: 3, evidence: [] }) })));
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
