import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken } from '../../api/client';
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
  fireEvent.click(await screen.findByRole('button', { name: '确认发起' }));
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
  fireEvent.click(await screen.findByRole('button', { name: '确认发起' }));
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
  fireEvent.click(await screen.findByRole('button', { name: '确认发起' }));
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
    events: [{ id: 'event1', action: 'CREATE', createdAt: '2026-12-23T21:40:00.000Z', actorName: '登记人员' }, { id: 'event2', action: 'NEW_ACTION', createdAt: '2026-12-23T21:41:00.000Z' }] };
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path.startsWith(endpoint + '/' + previousId)) return options?.method === 'PATCH' ? { ...detail, assigneeUserId: 'sqe' } : detail;
    if (path.includes('business-people/candidates')) return {items: [{ userId: engineerId, name: '跟进人员甲', departments: [] }], total: 1};
    if (path.startsWith(endpoint + '?')) return { items: [detail], total: 1 };
    return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:assign'] };
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?id=' + previousId + '&organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  const updateToggle = await screen.findByText('更新记录', { selector: 'button' });
  expect(updateToggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByLabelText('更新记录', {selector:'table'})).not.toBeInTheDocument();
  fireEvent.click(updateToggle);
  const history = await screen.findByLabelText('更新记录', {selector:'table'});
  expect(within(history).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['时间', '更新内容', '更新人']);
  const [, latest, first] = within(history).getAllByRole('row');
  expect(latest).toHaveTextContent('未知操作');
  expect(latest).toHaveTextContent('未记录');
  expect(first).toHaveTextContent('创建解析单');
  expect(first).toHaveTextContent('登记人员');
  expect(first.querySelector('time')).toHaveTextContent('2026-12-24');
  expect(screen.queryByText(/NEW_ACTION|CREATE/)).not.toBeInTheDocument();
  expect(screen.getByText('FCT 不良')).toHaveAttribute('href', expect.stringContaining('defectId=' + sourceId));
  expect(screen.queryByText(/^认\s*领$|^受\s*理$/)).not.toBeInTheDocument();
  fireEvent.click(await screen.findByText('配置责任 SQE', { selector: 'button span' }));
  fireEvent.mouseDown(await screen.findByLabelText('责任 SQE', { selector: 'input' }));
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
  const editor = await screen.findByText(handler ? '维护解析进度' : '补充资料', { selector: 'button span' });
  const detailRegion = within(document.querySelector<HTMLElement>('.material-analysis-detail')!);
  expect(detailRegion.queryByLabelText('补充信息')).not.toBeInTheDocument();
  fireEvent.click(editor);
  fireEvent.change(detailRegion.getByLabelText('补充信息'), { target: { value: '振动中' } });
  if (handler) {
    fireEvent.mouseDown(detailRegion.getByLabelText('解析进度', { selector: 'input' }));
    fireEvent.click(await screen.findByText('解析中'));
  } else expect(detailRegion.queryByLabelText('解析进度', { selector: 'input' })).not.toBeInTheDocument();
  fireEvent.click(detailRegion.getByText(handler ? '保存解析进度' : '保存补充资料', { selector: 'button span' }));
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
  const headers = within(container.querySelector('thead')!);
  for (const name of ['类型', '物料编码', '物料名称']) expect(headers.getByText(name).closest('th')).toBeVisible();
  expect(headers.queryByLabelText('按供应商筛选', { selector: 'button' })).not.toBeInTheDocument();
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

it('displays supplier and manufacturer separately and shares their filters between the header and toolbar', { timeout: 30_000 }, async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path.startsWith(endpoint)
    ? { items: [{ id: previousId, number: 'MA-251', sourceDomain: 'CUSTOMER', status: 'PENDING', supplierName: '客户指定供货商', manufacturer: '原厂乙',
      updatedAt: '2026-12-23T21:40:00.000Z' }], total: 1 }
    : { organizationId, permissions: ['supplier-quality:profiles:read'] });
  const { container } = render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-251');
  const header = within(container.querySelector('thead')!);
  const rows = within(container.querySelector('tbody')!);
  expect(header.getByRole('columnheader', { name: '供应商' })).toBeVisible();
  expect(header.getByLabelText('按供应商筛选', { selector: 'button' })).toBeVisible();
  expect(header.getByRole('columnheader', { name: '原厂' })).toBeVisible();
  expect(rows.getByRole('cell', { name: '客户指定供货商' })).toBeVisible();
  expect(rows.getByRole('cell', { name: '原厂乙' })).toBeVisible();
  fireEvent.click(header.getByLabelText('按原厂筛选', { selector: 'button' }));
  const panel = await screen.findByLabelText('解析筛选', { selector: '[role="dialog"]' });
  fireEvent.change(within(panel).getByRole('textbox', { name: '原厂' }), { target: { value: '原厂乙' } });
  fireEvent.click(within(panel).getByText('应用筛选'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => new URL(path, 'https://qms.invalid').searchParams.get('manufacturer') === '原厂乙')).toBe(true));
  fireEvent.click(screen.getByLabelText('解析筛选', { selector: 'button' }));
  expect(within(await screen.findByLabelText('解析筛选', { selector: '[role="dialog"]' })).getByRole('textbox', { name: '原厂' })).toHaveValue('原厂乙');
});

it('confirms a mixed selection and reopens only eligible records, then offers deletion of the remaining selection', async () => {
  const completedId = '6f4c4ca7-1b15-4db0-81d1-e891a2ec5c77';
  const completed = { id: completedId, number: 'MA-COMPLETE', sourceDomain: 'CUSTOMER', status: 'COMPLETED', version: 2, updatedAt: '2026-12-24T00:00:00Z', allowedActions: ['DELETE'] };
  const terminated = { id: previousId, number: 'MA-TERMINATED', sourceDomain: 'PROCESS', status: 'TERMINATED', version: 4, updatedAt: '2026-12-23T21:40:00Z', allowedActions: ['REOPEN', 'DELETE'] };
  let rows = [completed, terminated];
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:create', 'material-analysis:requests:delete'] };
    if (path.startsWith(endpoint + '?')) return { items: rows, total: rows.length };
    if (options?.method === 'PATCH') {
      const body = JSON.parse(String(options.body));
      rows = body.action === 'DELETE' ? rows.filter(row => !path.endsWith(row.id)) : [completed, { ...terminated, status: 'IN_ANALYSIS', version: 5, allowedActions: ['DELETE'] }];
      return {};
    }
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider><MaterialAnalysisPage /></UnsavedChangesProvider></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-TERMINATED');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  const toolbar = screen.getByRole('toolbar', { name: '物料解析批量操作' });
  fireEvent.click(within(toolbar).getByRole('button', { name: '批量重新打开' }));
  const reopen = await screen.findByRole('dialog', { name: '批量重新打开物料解析' });
  expect(reopen).toHaveTextContent('已选 2 条，本次将重新打开 1 条');
  fireEvent.click(within(reopen).getByText(/^确\s*认$/, { selector: 'button span' }));
  await waitFor(() => expect(screen.getByRole('toolbar', { name: '物料解析批量操作' })).toHaveTextContent('已选 1 条'));
  expect(vi.mocked(apiRequest).mock.calls.filter(([, options]) => options?.method === 'PATCH').map(([path, options]) => [path, JSON.parse(String(options?.body))])).toEqual([
    [endpoint + '/' + previousId, { organizationId, action: 'REOPEN', expectedVersion: 4 }],
  ]);
  fireEvent.click(within(screen.getByRole('toolbar', { name: '物料解析批量操作' })).getByRole('button', { name: '删除所选' }));
  const deletion = await screen.findByRole('dialog', { name: '删除物料解析' });
  expect(deletion).toHaveTextContent('原台账');
  fireEvent.click(within(deletion).getByText(/^确\s*认$/, { selector: 'button span' }));
  await waitFor(() => expect(screen.queryByText('MA-COMPLETE')).not.toBeInTheDocument());
  expect(vi.mocked(apiRequest).mock.calls.filter(([, options]) => options?.method === 'PATCH').map(([path, options]) => [path, JSON.parse(String(options?.body))])).toContainEqual(
    [endpoint + '/' + completedId, { organizationId, action: 'DELETE', expectedVersion: 2 }],
  );
});

it('applies shared filter conditions with existing server parameters and restores defaults', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path.startsWith(endpoint)
    ? { items: [], total: 0 }
    : { organizationId, permissions: [] });
  render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><MaterialAnalysisPage /></ConfigProvider></LanguageProvider></MemoryRouter>);
  fireEvent.click(screen.getByLabelText('解析筛选', { selector: 'button' }));
  const getPanel = () => within(screen.getByLabelText('解析筛选', { selector: '[role="dialog"]' }));
  await screen.findByLabelText('解析筛选', { selector: '[role="dialog"]' });
  fireEvent.click(getPanel().getByRole('button', { name: '添加条件' }));
  fireEvent.change(await screen.findByLabelText('筛选字段 1'), { target: { value: 'sourceDomain' } });
  fireEvent.change(await screen.findByLabelText('类型', { selector: 'select' }), { target: { value: 'PROCESS' } });
  fireEvent.click(getPanel().getByRole('button', { name: '添加条件' }));
  fireEvent.change(await screen.findByLabelText('解析编号', { selector: 'input' }), { target: { value: '  ZX-MFA-20260001 ' } });
  fireEvent.click(getPanel().getByRole('button', { name: '应用筛选' }));
  const latestParameters = () => {
    const path = vi.mocked(apiRequest).mock.calls.filter(([url]) => url.startsWith(endpoint + '?')).at(-1)?.[0] ?? endpoint;
    return Object.fromEntries(new URL(path, 'http://localhost').searchParams);
  };
  await waitFor(() => expect(latestParameters()).toEqual({ sourceDomain: 'PROCESS', number: 'ZX-MFA-20260001', page: '1', pageSize: '20' }));
  fireEvent.click(screen.getByLabelText('解析筛选', { selector: 'button' }));
  const applied = within(await screen.findByLabelText('解析筛选', { selector: '[role="dialog"]' }));
  expect(applied.getByLabelText('类型')).toHaveValue('PROCESS');
  fireEvent.click(applied.getByText('恢复默认', { selector: 'button span' }));
  await waitFor(() => expect(latestParameters()).toEqual({ page: '1', pageSize: '20' }));
});

async function rejectSelection() {
  fireEvent.click(screen.getByText('批量拒绝', { selector: 'button span' }));
  fireEvent.change(await screen.findByLabelText('批量操作说明'), { target: { value: '样品未到' } });
  fireEvent.click(screen.getByText(/^确\s*认$/, { selector: 'button span' }));
}

it('rejects selected pending analysis requests in one batch with reasons', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false, allowedActions: ['REJECT'] }], total: 1 };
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
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false, allowedActions: ['REJECT'] }], total: 1 };
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider><MaterialAnalysisPage /></UnsavedChangesProvider></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-241');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  await rejectSelection();
  expect(await screen.findByText('批量操作未执行，安全令牌获取失败，请重试')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('已选 1 条');
  expect(vi.mocked(apiRequest).mock.calls.some(([path, options]) => path === endpoint + '/' + previousId && options?.method === 'PATCH')).toBe(false);
});

it('retains only failed rows after a partial batch failure', async () => {
  const failedId = previousId;
  const succeededId = '6f4c4ca7-1b15-4db0-81d1-e891a2ec5c77';
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [
      { id: failedId, number: 'MA-FAIL', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false, allowedActions: ['REJECT'] },
      { id: succeededId, number: 'MA-OK', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 4, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false, allowedActions: ['REJECT'] },
    ], total: 2 };
    if (path === endpoint + '/' + failedId && options?.method === 'PATCH') throw new Error('version conflict');
    return {};
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><UnsavedChangesProvider><MaterialAnalysisPage /></UnsavedChangesProvider></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-FAIL');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  await rejectSelection();
  expect(await screen.findByText('已完成 1 条，1 条失败')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('已选 1 条');
  expect(screen.getByText('MA-FAIL')).toBeVisible();
});

it('blocks unload while a material analysis batch is in flight', async () => {
  let resolvePatch!: (value: unknown) => void;
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: ['material-analysis:requests:read', 'material-analysis:requests:handle'] };
    if (path.startsWith(endpoint + '?') && !options?.method) return { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'PENDING', assigneeUserId: engineerId, version: 2, dueOn: '2026-12-26', updatedAt: '2026-12-23T21:40:00.000Z', overdue: false, allowedActions: ['REJECT'] }], total: 1 };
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

it.each([new ApiError({ code: 'UNAUTHORIZED', message: '登录状态失效' }, 401), new DOMException('Session changed', 'AbortError')])('stops later batch writes on %s and keeps the unattempted rows selected', async failure => {
  const nextId = '6f4c4ca7-1b15-4db0-81d1-e891a2ec5c77';
  const row = { number: 'MA-401', sourceDomain: 'PROCESS', status: 'PENDING', version: 2, updatedAt: '2026-12-24T00:00:00Z', allowedActions: ['REJECT'] };
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path.startsWith(endpoint + '?')) return { items: [{ ...row, id: previousId }, { ...row, id: nextId, number: 'MA-NEXT' }], total: 2 };
    if (options?.method === 'PATCH') throw failure;
    return { organizationId, permissions: [] };
  });
  render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><MaterialAnalysisPage /></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-NEXT');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  await rejectSelection();
  expect(await screen.findByText('批量操作已中断，剩余 1 条未执行')).toBeVisible();
  expect(vi.mocked(apiRequest).mock.calls.filter(([, options]) => options?.method === 'PATCH').map(([path]) => path)).toEqual([endpoint + '/' + previousId]);
  expect(await screen.findByLabelText('选择物料解析 MA-NEXT')).toBeChecked();
});

it('clamps an out-of-range page after reopening using the new result total', async () => {
  const row = { id: previousId, number: 'MA-PAGE-LAST', sourceDomain: 'PROCESS', status: 'TERMINATED', version: 2, updatedAt: '2026-12-24T00:00:00Z', allowedActions: ['REOPEN'] };
  let reopened = false;
  vi.mocked(apiRequest).mockImplementation(async (path, options) => {
    if (path.startsWith(endpoint + '?')) {
      const page = new URL(path, 'http://localhost').searchParams.get('page');
      if (page === '3') return { items: reopened ? [] : [row], total: reopened ? 40 : 41 };
      return { items: [{ ...row, id: sourceId, number: page === '2' ? 'MA-PAGE-SECOND' : 'MA-PAGE-FIRST' }], total: reopened ? 40 : 41 };
    }
    if (options?.method === 'PATCH') { reopened = true; return {}; }
    return { organizationId, permissions: [] };
  });
  const { container } = render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}><MaterialAnalysisPage /></ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-PAGE-FIRST');
  fireEvent.click(container.querySelector<HTMLElement>('li[title="3"]')!);
  await screen.findByText('MA-PAGE-LAST');
  fireEvent.click(screen.getAllByLabelText('选择当前页物料解析')[0]);
  fireEvent.click(screen.getByText('批量重新打开', { selector: 'button span' }));
  fireEvent.click(await screen.findByText(/^确.?认$/, { selector: 'button span' }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.startsWith(endpoint + '?')).at(-1)?.[0]).toContain('page=2'));
  expect(await screen.findByText('MA-PAGE-SECOND', undefined, { timeout: 5000 })).toBeVisible();
});

it('uses supplier profile read access for basic edits without incoming grants', async () => {
  const profiles = '/api/v1/supplier-quality/profiles';
  const detail = { id: previousId, organizationId, number: 'MA-PR', version: 3, sourceVersion: 5, sourceDomain: 'PROCESS', status: 'PENDING', materialCode: 'PART-1',
    canEditBasic: true, canEditSupplier: true, supplierId: sourceId, supplierName: '原供应商', allowedActions: [],
    updatedAt: '2026-12-23T21:40:00.000Z', photoFileIds: [], recordFileIds: [], reportFileIds: [], events: [] };
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.startsWith(endpoint + '/' + previousId)) return detail;
    if (path.startsWith(endpoint + '?')) return { items: [detail], total: 1 };
    if (path.startsWith(profiles + '/' + sourceId + '?')) return { id: sourceId, businessCode: 'S01', displayName: '原供应商' };
    if (path.startsWith(profiles + '/' + engineerId + '?')) return { id: engineerId, businessCode: 'S02', displayName: '新供应商' };
    if (path.startsWith(profiles + '?')) return { items: [{ id: engineerId, businessCode: 'S02', displayName: '新供应商' }], total: 1 };
    if (path.includes('supplier-incoming')) throw new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403);
    return { organizationId, permissions: ['material-analysis:requests:read', 'supplier-quality:profiles:read'] };
  });
  render(<MemoryRouter initialEntries={['/app/material-analysis?id=' + previousId + '&organizationId=' + organizationId]}><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  fireEvent.click(await screen.findByText('编辑基本信息'));
  const selected = await screen.findByText('S01 · 原供应商');
  fireEvent.mouseDown(selected);
  fireEvent.click(await screen.findByText('S02 · 新供应商', { selector: '.ant-select-item-option-content' }));
  const editor = within(screen.getByRole('dialog', { name: '编辑基本信息' }));
  fireEvent.click(editor.getByRole('button', { name: '保 存' }));
  await waitFor(() => expect(screen.getByText(/原供应商 → S02 · 新供应商/)).toBeVisible());
  const paths = vi.mocked(apiRequest).mock.calls.map(([path]) => path);
  expect(paths.some(path => path.includes('supplier-incoming/reference-options'))).toBe(false);
  expect(paths).toContain(profiles + '/' + sourceId + '?organizationId=' + organizationId);
  expect(paths.some(path => path.startsWith(profiles + '?organizationId=' + organizationId + '&page=1&pageSize=20'))).toBe(true);
});
