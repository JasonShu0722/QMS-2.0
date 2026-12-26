import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiRequest, csrfToken } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { supportsEvidencePhotoCompression } from '../attachments/evidence-image';
import { MaterialAnalysisSourceActions, ProcessMaterialAnalysisSourceActions } from './MaterialAnalysisSourceActions';
import { MaterialAnalysisPage } from './MaterialAnalysisPage';

vi.mock('../../api/client', async load => ({ ...await load<typeof import('../../api/client')>(), apiRequest: vi.fn(), csrfToken: vi.fn() }));

const organizationId = 'b4f73cd9-55f5-4959-a1ce-f46614445bec';
const sourceId = '8f3dae12-6888-47d8-8b04-87910ccd8fa8';
const previousId = '5b649fb1-aa3a-4475-aa93-a55c50a94a93';
const engineerId = '86cf4427-7eaa-41b1-ba1c-5e18108575b5';
const endpoint = '/api/v1/material-analysis';

function Destination() {
  const location = useLocation();
  return <output aria-label="解析跳转目标">{location.pathname + location.search}</output>;
}

beforeEach(() => {
  useWorkTabsStore.getState().bindSession('INTERNAL:' + organizationId + ':' + engineerId);
  vi.mocked(csrfToken).mockReset().mockResolvedValue('test');
  vi.mocked(apiRequest).mockReset().mockImplementation(async path => {
    if (path.startsWith(endpoint + '/source?')) return { sourceVersion: 3, eligible: true, analysisCompleted: true, canCreate: true, responsibleSqeId: 'sqe',
      sourceComplete: true, materialCode: 'M-01', supplierId: 'supplier', defectDescription: '不良描述', latestRequestId: previousId, latestRequestNumber: 'MA-241', latestRequestStatus: 'TERMINATED' };
    if (path === endpoint) return { id: 'next-analysis', number: 'ZX-MFA-20260002', status: 'PENDING' };
    return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:create'] };
  });
});

it('allows requesting another analysis without entering additional facts', async () => {
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisSourceActions sourceDomain="CUSTOMER" sourceId={sourceId} materialId={previousId} organizationId={organizationId} />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  const previous = await screen.findByText('MA-241');
  expect(previous.closest('a')?.getAttribute('href')).toContain('id=' + previousId);
  expect(screen.getByText('已终止')).toBeVisible();
  const create = screen.getByRole('button', { name: '再次发起物料解析' });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
  await waitFor(() => {
    const request = vi.mocked(apiRequest).mock.calls.find(([path]) => path === endpoint)?.[1];
    expect(request?.method).toBe('POST');
    expect(JSON.parse(String(request?.body))).toEqual({ organizationId, sourceDomain: 'CUSTOMER', sourceId, materialId: previousId, sourceVersion: 3 });
  });
});

it('enables evidence photo conversion for analysis photos', () => {
  expect(supportsEvidencePhotoCompression('material-analysis-photo')).toBe(true);
});

it('creates a pending analysis from a saved customer material without supplier or a completed analysis', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.startsWith(endpoint + '/source?')) return { sourceVersion: 3, eligible: true, analysisCompleted: false, canCreate: true,
      sourceComplete: true, materialCode: 'M-RED', supplierId: null, supplierName: null, responsibleSqeId: null };
    if (path === endpoint) return { id: 'next-analysis', number: 'ZX-MFA-20260001', status: 'PENDING' };
    return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:create'] };
  });
  render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisSourceActions sourceDomain="CUSTOMER" sourceId={sourceId} materialId={previousId} organizationId={organizationId} />
    <Destination />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  const create = await screen.findByRole('button', { name: '发起物料解析' });
  await waitFor(() => {
    expect(create).toBeEnabled();
    expect(create).not.toHaveClass('ant-btn-loading');
  });
  fireEvent.click(create);
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path, options]) => path === endpoint && options?.method === 'POST')).toBe(true));
  const request = vi.mocked(apiRequest).mock.calls.find(([path, options]) => path === endpoint && options?.method === 'POST');
  expect(JSON.parse(String(request?.[1]?.body))).toEqual({ sourceDomain: 'CUSTOMER', sourceId, materialId: previousId, organizationId, sourceVersion: 3 });
  expect(await screen.findByRole('link', { name: '查看解析 ZX-MFA-20260001' })).toHaveAttribute('href', expect.stringContaining('id=next-analysis'));
  expect(screen.getByText('待解析')).toBeVisible();
  await waitFor(() => expect(screen.getByLabelText('解析跳转目标')).toHaveTextContent(/\/app\/material-analysis\?.*id=next-analysis/));
  expect(screen.getByRole('button', { name: '发起物料解析' })).toBeDisabled();
});

it('submits only the selected process material directly from its row', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.startsWith(endpoint + '/source?')) {
      const materialId = new URL(path, 'http://localhost').searchParams.get('materialId');
      return { sourceVersion: 3, eligible: true, analysisCompleted: false, canCreate: !!materialId, sourceComplete: true,
        sourceLabel: 'PROCESS-01', defectDescription: '电容异常', materialCode: materialId === 'second' ? 'CAP-02' : 'CAP-01',
        materialName: '电容', materialBatch: 'LOT-01', supplierId: 'supplier', supplierName: '联创电子', traceCode: 'TRACE-01',
        responsibleSqeId: 'sqe', responsibleSqeName: '测试 SQE', latestRequestId: null };
    }
    if (path === endpoint) return { id: 'next-analysis' };
    return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:create'] };
  });
  render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <ProcessMaterialAnalysisSourceActions sourceId={sourceId} organizationId={organizationId}
      materials={[{ id: 'first', materialCode: 'CAP-01' }, { id: 'second', materialCode: 'CAP-02' }]} />
    <Destination />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  const create = await screen.findByRole('button', { name: '发起物料解析 CAP-02' });
  await waitFor(() => {
    expect(create).toBeEnabled();
    expect(create).not.toHaveClass('ant-btn-loading');
  });
  fireEvent.click(create);
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path, options]) => path === endpoint &&
    options?.method === 'POST' && JSON.parse(String(options.body)).materialId === 'second')).toBe(true));
  await waitFor(() => expect(screen.getByLabelText('解析跳转目标')).toHaveTextContent(/\/app\/material-analysis\?.*id=next-analysis/));
});

it('never queries or starts an analysis from incoming defects', () => {
  render(<MemoryRouter><LanguageProvider><MaterialAnalysisSourceActions sourceDomain="INCOMING" sourceId={sourceId} organizationId={organizationId} /></LanguageProvider></MemoryRouter>);
  expect(screen.queryByRole('button', { name: /物料解析|确认分析完成/ })).not.toBeInTheDocument();
  expect(apiRequest).not.toHaveBeenCalled();
});

it('keeps a disabled creation action in the saved row while loading its status', async () => {
  let complete!: (value: unknown) => void;
  const delayed = new Promise(resolve => { complete = resolve; });
  vi.mocked(apiRequest).mockImplementation(async path => path.startsWith(endpoint + '/source?') ? delayed
    : { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:create'] });
  render(<MemoryRouter><LanguageProvider><MaterialAnalysisSourceActions sourceDomain="CUSTOMER" sourceId={sourceId} materialId={previousId} materialLabel="M-01" organizationId={organizationId} /></LanguageProvider></MemoryRouter>);
  expect(await screen.findByRole('button', { name: /发起物料解析 M-01/ })).toBeDisabled();
  await act(async () => complete({ sourceVersion: 3, materialCode: 'M-01', canCreate: true }));
  await waitFor(() => expect(screen.getByRole('button', { name: /发起物料解析 M-01/ })).toBeEnabled());
});

it('shows a started analysis but withholds creation from read-only roles', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path.startsWith(endpoint + '/source?')
    ? { sourceVersion: 3, materialCode: 'M-01', canCreate: true, latestRequestId: previousId, latestRequestNumber: 'MA-241', latestRequestStatus: 'TERMINATED' }
    : { organizationId, permissions: ['material-analysis:requests:read'] });
  render(<MemoryRouter><LanguageProvider><MaterialAnalysisSourceActions sourceDomain="CUSTOMER" sourceId={sourceId} materialId={previousId} materialLabel="M-01" organizationId={organizationId} /></LanguageProvider></MemoryRouter>);
  expect(await screen.findByText('MA-241')).toBeVisible();
  expect(screen.queryByRole('button', { name: /发起物料解析/ })).not.toBeInTheDocument();
});

it('directly assigns a pending analysis and renders known and unknown history in business language', async () => {
  const detail = { id: previousId, organizationId, number: 'ZX-MFA-20260001', version: 4, sourceDomain: 'PROCESS', status: 'PENDING', materialCode: 'PART-01', dueOn: null, assigneeUserId: null,
    sourceId, sourceLabel: 'FCT 不良', allowedActions: ['ASSIGN'], updatedAt: '2026-12-23T21:40:00.000Z', photoFileIds: [], recordFileIds: [], reportFileIds: [],
    events: [{ id: 'event1', action: 'CREATE', createdAt: '2026-12-23T21:40:00.000Z' }, { id: 'event2', action: 'NEW_ACTION', createdAt: '2026-12-23T21:40:00.000Z' }] };
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path.startsWith(endpoint + '/' + previousId)) return options?.method === 'PATCH' ? { ...detail, assigneeUserId: 'sqe' } : detail;
    if (path.startsWith(endpoint + '/assignees?')) return [{ id: engineerId, name: '跟进人员甲' }];
    if (path.startsWith(endpoint + '?')) return { items: [detail], total: 1 };
    return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:assign'] };
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?id=' + previousId + '&organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  expect(await screen.findByText(/创建解析单/)).toBeVisible();
  expect(screen.getByText(/未知操作/)).toBeVisible();
  expect(screen.queryByText(/NEW_ACTION|CREATE/)).not.toBeInTheDocument();
  expect(screen.getByText('FCT 不良')).toHaveAttribute('href', expect.stringContaining('defectId=' + sourceId));
  expect(screen.queryByText(/^认\s*领$|^受\s*理$/)).not.toBeInTheDocument();
  fireEvent.click(await screen.findByText('配置跟进工程师', { selector: 'button span' }));
  fireEvent.mouseDown(await screen.findByLabelText('跟进工程师', { selector: 'input' }));
  fireEvent.click(await screen.findByText('跟进人员甲'));
  fireEvent.click(screen.getByText(/^保\s*存$/, { selector: 'button span' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(endpoint + '/' + previousId, expect.objectContaining({ method: 'PATCH',
    body: JSON.stringify({ organizationId, action: 'ASSIGN', expectedVersion: 4, assigneeUserId: engineerId }) })));
});

it.each([true, false])('edits the request for the current actor with follow-up permission %s', async (handler) => {
  const detail = { id: previousId, organizationId, number: 'ZX-MFA-20260001', version: 4, sourceDomain: 'PROCESS', status: 'PENDING', materialCode: 'PART-01',
    allowedActions: handler ? ['UPDATE', 'START', 'REJECT'] : ['SUPPLEMENT', 'WITHDRAW'], updatedAt: '2026-12-23T21:40:00.000Z', photoFileIds: [], recordFileIds: [], reportFileIds: [], events: [] };
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.startsWith(endpoint + '/' + previousId)) return detail;
    if (path.startsWith(endpoint + '?')) return { items: [detail], total: 1 };
    return { organizationId, permissions: ['material-analysis:requests:read'] };
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?id=' + previousId + '&organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  fireEvent.change(await screen.findByLabelText('工况'), { target: { value: '振动中' } });
  if (handler) {
    fireEvent.mouseDown(screen.getByLabelText('解析进度', { selector: 'input' }));
    fireEvent.click(await screen.findByText('解析中'));
  } else expect(screen.queryByLabelText('解析进度', { selector: 'input' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByText(handler ? '保存解析进度' : '保存补充资料', { selector: 'button span' }));
  await waitFor(() => {
    const call = vi.mocked(apiRequest).mock.calls.find(([path, options]) => path === endpoint + '/' + previousId && options?.method === 'PATCH');
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ action: handler ? 'START' : 'SUPPLEMENT', operatingCondition: '振动中' });
  });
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

async function rejectSelection() {
  fireEvent.click(screen.getByText('批量拒绝', { selector: 'button span' }));
  fireEvent.change(await screen.findByLabelText('批量操作说明'), { target: { value: '样品未到' } });
  fireEvent.click(screen.getByText(/^确\s*认$/, { selector: 'button span' }));
}

it('rejects selected pending analysis requests in one batch with reasons', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false }], total: 1 };
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-241');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  expect(screen.queryByText('批量受理', { selector: 'button span' })).not.toBeInTheDocument();
  await rejectSelection();
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path, options]) => path === endpoint + '/' + previousId && options?.method === 'PATCH')).toBe(true));
  const call = vi.mocked(apiRequest).mock.calls.find(([path, options]) => path === endpoint + '/' + previousId && options?.method === 'PATCH');
  expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ organizationId, action: 'REJECT', expectedVersion: 2, reason: '样品未到' });
});

it('keeps the selection and reports an error when CSRF acquisition fails', async () => {
  vi.mocked(csrfToken).mockRejectedValueOnce(new Error('csrf unavailable'));
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false }], total: 1 };
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider><MaterialAnalysisPage /></UnsavedChangesProvider></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-241');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  await rejectSelection();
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
      { id: failedId, number: 'MA-FAIL', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false },
      { id: succeededId, number: 'MA-OK', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 4, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false },
    ], total: 2 };
    if (path === endpoint + '/' + failedId && options?.method === 'PATCH') throw new Error('version conflict');
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider><MaterialAnalysisPage /></UnsavedChangesProvider></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-FAIL');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  await rejectSelection();
  expect(await screen.findByRole('alert')).toHaveTextContent('已完成 1 条，1 条失败');
  expect(screen.getByRole('status')).toHaveTextContent('已选 1 条');
  expect(screen.getByText('MA-FAIL')).toBeVisible();
});

it('blocks unload while a material analysis batch is in flight', async () => {
  let resolvePatch!: (value: unknown) => void;
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false }], total: 1 };
    if (path === endpoint + '/' + previousId && options?.method === 'PATCH') return new Promise(resolve => { resolvePatch = resolve; });
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider><MaterialAnalysisPage /></UnsavedChangesProvider></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-241');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  await rejectSelection();
  await waitFor(() => expect(screen.getByText('批量拒绝', { selector: 'button span' }).closest('button')).toBeDisabled());
  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
  await act(async () => resolvePatch({}));
  await waitFor(() => expect(screen.queryByText('批量拒绝', { selector: 'button span' })).not.toBeInTheDocument());
  const cleanUnload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(cleanUnload);
  expect(cleanUnload.defaultPrevented).toBe(false);
});
