import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiRequest, csrfToken } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { supportsEvidencePhotoCompression } from '../attachments/evidence-image';
import { MaterialAnalysisSourceActions, ProcessMaterialAnalysisSourceActions } from './MaterialAnalysisSourceActions';
import { MaterialAnalysisPage } from './MaterialAnalysisPage';

vi.mock('../../api/client', async load => ({ ...await load<typeof import('../../api/client')>(), apiRequest: vi.fn(), csrfToken: vi.fn() }));

const organizationId = 'b4f73cd9-55f5-4959-a1ce-f46614445bec';
const sourceId = '8f3dae12-6888-47d8-8b04-87910ccd8fa8';
const previousId = '5b649fb1-aa3a-4475-aa93-a55c50a94a93';
const endpoint = '/api/v1/material-analysis';

beforeEach(() => {
  vi.mocked(csrfToken).mockReset().mockResolvedValue('test');
  vi.mocked(apiRequest).mockReset().mockImplementation(async path => {
    if (path.startsWith(endpoint + '/source?')) return { sourceVersion: 3, eligible: true, analysisCompleted: true, canCreate: true, responsibleSqeId: 'sqe',
      sourceComplete: true, materialCode: 'M-01', supplierId: 'supplier', defectDescription: '不良描述', latestRequestId: previousId, latestRequestNumber: 'MA-241', latestRequestStatus: 'TERMINATED' };
    if (path === endpoint) return { id: 'next-analysis' };
    return { organizationId, permissions: ['material-analysis:requests:read'] };
  });
});

it('carries the last closed request and a required reason into the new application', async () => {
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisSourceActions sourceDomain="INCOMING" sourceId={sourceId} organizationId={organizationId} />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  const previous = await screen.findByText('MA-241');
  expect(previous.closest('a')?.getAttribute('href')).toContain('id=' + previousId);
  expect(screen.getByText('已终止')).toBeVisible();
  fireEvent.click(screen.getByText('再次发起物料解析'));
  fireEvent.change(await screen.findByLabelText('计划完成日期'), { target: { value: '2027-01-06' } });
  fireEvent.click(screen.getByText('提交申请'));
  expect(await screen.findByText('请填写再次发起原因')).toBeVisible();
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path === endpoint)).toBe(false);
  fireEvent.change(screen.getByLabelText('再次发起原因'), { target: { value: '追加批次样品' } });
  fireEvent.click(screen.getByText('提交申请'));
  await waitFor(() => {
    const request = vi.mocked(apiRequest).mock.calls.find(([path]) => path === endpoint)?.[1];
    expect(request?.method).toBe('POST');
    expect(JSON.parse(String(request?.body))).toMatchObject({ previousId, reason: '追加批次样品' });
  });
});

it('enables evidence photo conversion for analysis photos', () => {
  expect(supportsEvidencePhotoCompression('material-analysis-photo')).toBe(true);
});

it('allows submission when a complete source has a redacted supplier', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.startsWith(endpoint + '/source?')) return { sourceVersion: 3, eligible: true, analysisCompleted: true, canCreate: true,
      sourceComplete: true, materialCode: 'M-RED', defectDescription: '已校验的不良描述', supplierId: null, supplierName: null, responsibleSqeId: 'sqe' };
    if (path === endpoint) return { id: 'next-analysis' };
    return { organizationId, permissions: ['material-analysis:requests:read'] };
  });
  render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisSourceActions sourceDomain="INCOMING" sourceId={sourceId} organizationId={organizationId} />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: '发起物料解析' }));
  const application = within(await screen.findByRole('dialog', { name: '基础信息补充' }));
  expect(application.queryByText('供应商', { exact: true })).not.toBeInTheDocument();
  fireEvent.change(application.getByLabelText('计划完成日期'), { target: { value: '2027-01-06' } });
  fireEvent.click(application.getByRole('button', { name: '提交申请' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'POST' })));
});

it('opens the saved facts and submits the selected process material directly from its row', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.startsWith(endpoint + '/source?')) {
      const materialId = new URL(path, 'http://localhost').searchParams.get('materialId');
      return { sourceVersion: 3, eligible: true, analysisCompleted: true, canCreate: !!materialId, sourceComplete: true,
        sourceLabel: 'PROCESS-01', defectDescription: '电容异常', materialCode: materialId === 'second' ? 'CAP-02' : 'CAP-01',
        materialName: '电容', materialBatch: 'LOT-01', supplierId: 'supplier', supplierName: '联创电子', traceCode: 'TRACE-01',
        responsibleSqeId: 'sqe', responsibleSqeName: '测试 SQE', latestRequestId: null };
    }
    if (path === endpoint) return { id: 'next-analysis' };
    return { organizationId, permissions: ['material-analysis:requests:read'] };
  });
  render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <ProcessMaterialAnalysisSourceActions sourceId={sourceId} organizationId={organizationId}
      materials={[{ id: 'first', materialCode: 'CAP-01' }, { id: 'second', materialCode: 'CAP-02' }]} />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: '发起物料解析 CAP-02' }));
  const application = within(await screen.findByRole('dialog', { name: '基础信息补充' }));
  await waitFor(() => {
    for (const fact of ['PROCESS-01', '电容异常', 'CAP-02', '电容', 'LOT-01', 'TRACE-01', '联创电子', '测试 SQE']) expect(application.getByText(fact)).toBeVisible();
  });
  expect(application.queryByText('CAP-01')).not.toBeInTheDocument();
  fireEvent.change(application.getByLabelText('计划完成日期'), { target: { value: '2027-01-06' } });
  fireEvent.click(application.getByRole('button', { name: '提交申请' }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path, options]) => path === endpoint &&
    JSON.parse(String(options?.body)).materialId === 'second')).toBe(true));
});

it('reopens the applied progress filter from the toolbar and restores column focus', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path.startsWith(endpoint)
    ? { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'IN_ANALYSIS', dueOn: '2026-12-26',
      updatedAt: '2026-12-23T21:40:00.000Z', overdue: true }], total: 1 }
    : { organizationId, permissions: [] });
  const { container } = render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-241');
  expect(screen.getByText('已逾期')).toBeVisible();
  const trigger = within(container.querySelector('thead')!).getByLabelText('按解析进度筛选', { selector: 'button' });
  fireEvent.click(trigger);
  const panel = await screen.findByLabelText('解析筛选', { selector: '[role="dialog"]' });
  fireEvent.change(within(panel).getByLabelText('进度'), { target: { value: 'PENDING' } });
  fireEvent.click(within(panel).getByText('应用筛选'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('status=PENDING'))).toBe(true));
  await waitFor(() => expect(within(container.querySelector('thead')!).getByLabelText('按解析进度筛选', { selector: 'button' })).toHaveFocus());
  fireEvent.click(screen.getByLabelText('解析筛选', { selector: 'button' }));
  expect(within(await screen.findByLabelText('解析筛选', { selector: '[role="dialog"]' })).getByLabelText('进度')).toHaveValue('PENDING');
});

it('accepts selected pending analysis requests in one batch', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'PENDING', version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false }], total: 1 };
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-241');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  fireEvent.click(screen.getByRole('button', { name: '批量受理' }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path, options]) => path === endpoint + '/' + previousId && options?.method === 'PATCH')).toBe(true));
  const call = vi.mocked(apiRequest).mock.calls.find(([path, options]) => path === endpoint + '/' + previousId && options?.method === 'PATCH');
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ organizationId, action: 'ACCEPT', expectedVersion: 2 });
});

it('keeps the selection and reports an error when CSRF acquisition fails', async () => {
  vi.mocked(csrfToken).mockRejectedValueOnce(new Error('csrf unavailable'));
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'PENDING', version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false }], total: 1 };
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider><MaterialAnalysisPage /></UnsavedChangesProvider></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-241');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  fireEvent.click(screen.getByRole('button', { name: '批量受理' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('批量操作未执行');
  expect(screen.getByRole('status')).toHaveTextContent('已选 1 条');
  expect(vi.mocked(apiRequest).mock.calls.some(([path, options]) => path === endpoint + '/' + previousId && options?.method === 'PATCH')).toBe(false);
});

it('retains only failed rows after a partial batch failure', async () => {
  const failedId = previousId;
  const succeededId = '6f4c4ca7-1b15-4db0-81d1-e891a2ec5c77';
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [
      { id: failedId, number: 'MA-FAIL', sourceDomain: 'INCOMING', status: 'PENDING', version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false },
      { id: succeededId, number: 'MA-OK', sourceDomain: 'INCOMING', status: 'PENDING', version: 4, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false },
    ], total: 2 };
    if (path === endpoint + '/' + failedId && options?.method === 'PATCH') throw new Error('version conflict');
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider><MaterialAnalysisPage /></UnsavedChangesProvider></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-FAIL');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  fireEvent.click(screen.getByRole('button', { name: '批量受理' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('已完成 1 条，1 条失败');
  expect(screen.getByRole('status')).toHaveTextContent('已选 1 条');
  expect(screen.getByText('MA-FAIL')).toBeVisible();
});

it('blocks unload while a material analysis batch is in flight', async () => {
  let resolvePatch!: (value: unknown) => void;
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'PENDING', version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false }], total: 1 };
    if (path === endpoint + '/' + previousId && options?.method === 'PATCH') return new Promise(resolve => { resolvePatch = resolve; });
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider><MaterialAnalysisPage /></UnsavedChangesProvider></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-241');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  fireEvent.click(screen.getByRole('button', { name: '批量受理' }));
  await waitFor(() => expect(screen.getByRole('button', { name: '批量受理' })).toBeDisabled());
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  await act(async () => resolvePatch({}));
  await waitFor(() => expect(screen.queryByRole('button', { name: '批量受理' })).not.toBeInTheDocument());
  const cleanUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(cleanUnload);
  expect(cleanUnload.defaultPrevented).toBe(false);
});

