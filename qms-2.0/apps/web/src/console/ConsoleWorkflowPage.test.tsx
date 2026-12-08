import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken } from '../api/client';
import { LanguageProvider } from '../i18n/Language';
import { useWorkTabsStore } from '../work-tabs/workTabsStore';
import type { ConsoleContext } from './console-navigation';
import { ConsoleWorkflowPage } from './ConsoleWorkflowPage';

const verified = vi.hoisted(() => ({ context: {} as ConsoleContext, invalidate: vi.fn() }));
vi.mock('./ConsoleLayout', () => ({ useConsoleContext: () => verified }));
vi.mock('../api/client', async original => ({ ...await original<typeof import('../api/client')>(), apiRequest: vi.fn(), csrfToken: vi.fn() }));

const endpoint = '/api/v1/process-quality/ledger-workflow-configuration';
const eightDEndpoint = '/api/v1/process-quality/eight-d-workflow-configuration';
const home = { id: '11111111-1111-4111-8111-111111111111', code: 'A', name: '会话组织A', type: 'INTERNAL', status: 'ACTIVE', configurationRequired: false } as const;
const target = { ...home, id: '22222222-2222-4222-8222-222222222222', name: '管理目标B' };
const boards = ['REGISTRATION', 'ANALYSIS', 'RESPONSIBILITY', 'DISPOSITION', 'CLOSURE'] as const;
const configuration = {
  version: 4,
  boards: boards.map(board => ({ board, positionIds: board === 'ANALYSIS' ? ['analyst'] : [] })),
  positions: [{ id: 'analyst', name: '分析员' }, { id: 'reviewer', name: '复核员' }],
};

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  useWorkTabsStore.getState().reset();
  useWorkTabsStore.getState().bindSession(`INTERNAL:${home.id}:actor`);
  verified.context = {
    actor: { id: 'actor', accountType: 'INTERNAL', homeOrganization: home }, targetOrganization: target,
    organizations: [home, target], hasPlatformAdministrator: true,
    modules: [{ key: 'workflows', scope: 'SESSION_HOME', coverage: 'ORGANIZATION', organizationId: home.id, permissions: ['workflow:manage'] }],
  };
  vi.mocked(csrfToken).mockResolvedValue('csrf');
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path !== endpoint) throw new Error(`Unexpected endpoint ${path}`);
    return init?.method === 'PUT' ? { ...configuration, version: 5, boards: JSON.parse(String(init.body)).boards } : configuration;
  });
});

function view(path = `/console/workflows?organizationId=${target.id}`) {
  return render(<MemoryRouter initialEntries={[path]}><LanguageProvider><ConsoleWorkflowPage /></LanguageProvider></MemoryRouter>);
}

async function openConfiguration() {
  fireEvent.click(screen.getByRole('button', { name: '制程不合格台账' }));
  return screen.findByRole('combobox', { name: '分析进度维护' });
}

async function addReviewer() {
  const analysis = await openConfiguration();
  fireEvent.mouseDown(analysis);
  fireEvent.click(await screen.findByText('复核员'));
}

it.each([
  ['客诉台账', 'customer-ledger', ['登记', '失效分析', '责任判定', '处置', '关闭'], boards],
  ['客诉 8D', 'customer-eight-d', ['发单'], ['ISSUE']],
  ['来料不良台账', 'incoming-ledger', ['登记'], ['REGISTRATION']],
  ['来料问题跟进', 'incoming-eight-d', ['手动发单'], ['ISSUE']],
] as const)('reads and saves only the configured stages for %s', async (section, slug, labels, stages) => {
  const path = `/api/v1/problem-workflow-configurations/${slug}`;
  const response = { version: 4, positions: configuration.positions, stages: stages.map(stage => ({ stage, positionIds: [] })) };
  vi.mocked(apiRequest).mockResolvedValueOnce(response).mockResolvedValueOnce({ ...response, version: 5 });
  view();
  expect(apiRequest).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: section }));
  const field = await screen.findByRole('combobox', { name: labels[0] });
  const form = within(field.closest('form')!);
  expect(form.getAllByRole('combobox').map(control => control.getAttribute('aria-label'))).toEqual(labels);
  expect(form.getByText(`${labels.join('、')}缺少有效岗位`)).toBeVisible();
  expect(form.getByText(/普通账号无法操作，平台管理员除外/)).toBeVisible();
  fireEvent.mouseDown(field);
  fireEvent.click(await screen.findByText('分析员'));
  const save = form.getByRole('button', { name: '保存配置' });
  fireEvent.click(save);
  await waitFor(() => expect(save).toBeDisabled());
  expect(vi.mocked(apiRequest).mock.calls.map(([endpoint]) => endpoint)).toEqual([path, path]);
  expect(apiRequest).toHaveBeenLastCalledWith(path, expect.objectContaining({
    method: 'PUT', headers: { 'x-csrf-token': 'csrf', 'Idempotency-Key': expect.any(String) },
    body: JSON.stringify({ expectedVersion: 4, stages: stages.map((stage, index) => ({ stage, positionIds: index ? [] : ['analyst'] })) }),
  }), { replayAfterReauthentication: false });
});

it('shows the business permission fallback until the first customer workflow save', async () => {
  const response = { version: 0, positions: [], stages: [{ stage: 'ISSUE', positionIds: [] }] };
  vi.mocked(apiRequest).mockResolvedValueOnce(response).mockResolvedValueOnce({ ...response, version: 1 });
  view();
  fireEvent.click(screen.getByRole('button', { name: '客诉 8D' }));
  const field = await screen.findByRole('combobox', { name: '发单' });
  const form = within(field.closest('form')!);
  expect(form.getByText(/首次保存前沿用现有业务权限/)).toBeVisible();
  expect(form.queryByText('发单缺少有效岗位')).not.toBeInTheDocument();
  fireEvent.click(form.getByRole('button', { name: '保存配置' }));
  expect(await form.findByText('发单缺少有效岗位')).toBeVisible();
  expect(form.queryByText(/首次保存前沿用现有业务权限/)).not.toBeInTheDocument();
});

it('keeps the incoming automatic and reviewer settings scoped to the console target', async () => {
  const manualEndpoint = '/api/v1/problem-workflow-configurations/incoming-eight-d';
  const settingsEndpoint = `/api/v1/supplier-incoming/issue-configuration?organizationId=${target.id}`;
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === manualEndpoint) return { version: 0, positions: [], stages: [{ stage: 'ISSUE', positionIds: [] }] };
    if (path === settingsEndpoint) return { version: 1, enabled: true, professionalUserId: null };
    if (path.startsWith('/api/v1/supplier-incoming/issue-configuration/professionals?')) return { items: [] };
    throw new Error(`Unexpected endpoint ${path}`);
  });
  view();
  fireEvent.click(screen.getByRole('button', { name: '来料问题跟进' }));
  expect(await screen.findByRole('combobox', { name: '手动发单' })).toBeVisible();
  expect(screen.getByText('自动发单按下方配置独立运行。')).toBeVisible();
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith(manualEndpoint, expect.anything(), undefined);
  fireEvent.click(screen.getByRole('button', { name: '来料8D发单配置' }));
  expect(await screen.findByRole('checkbox', { name: '量产物料中、高严重度自动发单' })).toBeChecked();
  expect(screen.getByText(`管理目标组织 · ${target.name}`)).toBeVisible();
});

it('opens only the new-product binding editor without fetching the retired customer binding', async () => {
  const versions = '/api/v1/workflows?pageSize=100&offset=0';
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === '/api/v1/system/my-permissions') return { organizationId: home.id, permissions: ['workflow:manage', 'configuration:read'] };
    if (path === `/api/v1/new-product-quality/eight-d/binding?organizationId=${home.id}`) return null;
    if (path === versions) return { items: [], total: 0 };
    throw new Error(`Unexpected endpoint ${path}`);
  });
  view();
  expect(apiRequest).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '新品 8D 流程绑定' }));
  expect(await screen.findByRole('heading', { name: '新品8D流程绑定与启用' })).toBeVisible();
  expect(await screen.findByText('当前组织尚未绑定8D流程，请选择真实已发布版本后保存。')).toBeVisible();
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([
    '/api/v1/system/my-permissions', `/api/v1/new-product-quality/eight-d/binding?organizationId=${home.id}`, versions,
  ]);
});

it('loads the home organization configuration on demand and saves all five boards with multiple positions', async () => {
  view();
  expect(apiRequest).not.toHaveBeenCalled();
  expect(screen.queryByText(/8D流程绑定|受控流程列表/)).not.toBeInTheDocument();
  await addReviewer();
  expect(screen.getAllByRole('combobox').map(control => control.getAttribute('aria-label'))).toEqual([
    '表单登记', '分析进度维护', '责任判定', '处置维护', '台账关闭判定',
  ]);
  expect(screen.getByText('会话组织A')).toBeVisible();
  const save = screen.getByRole('button', { name: '保存配置' });
  fireEvent.click(save);
  await waitFor(() => expect(save).toBeDisabled());
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([endpoint, endpoint]);
  expect(vi.mocked(apiRequest).mock.calls[1][1]).toMatchObject({
    method: 'PUT', headers: { 'x-csrf-token': 'csrf', 'Idempotency-Key': expect.any(String) },
  });
  expect(JSON.parse(String(vi.mocked(apiRequest).mock.calls[1][1]?.body))).toEqual({
    expectedVersion: 4,
    boards: boards.map(board => ({ board, positionIds: board === 'ANALYSIS' ? ['analyst', 'reviewer'] : [] })),
  });
});

it('denies users without the workflow management capability before requesting configuration', () => {
  verified.context.hasPlatformAdministrator = false;
  verified.context.modules[0].permissions = ['configuration:read'];
  view();
  expect(screen.getByRole('alert')).toHaveTextContent('无权访问此管理模块');
  expect(apiRequest).not.toHaveBeenCalled();
});

it('only edits issue positions and ignores inactive positions from former stages', async () => {
  const stages = ['ISSUE', 'ANALYSIS', 'IMPLEMENTATION', 'CLOSURE'].map(stage => ({ stage, positionIds: stage === 'ANALYSIS' ? ['removed-position'] : [] }));
  const eightD = { version: 2, positions: configuration.positions, stages, missingStages: stages.map(({ stage }) => stage) };
  vi.mocked(apiRequest).mockResolvedValueOnce(eightD).mockImplementationOnce(async (_path, init) => ({ ...eightD,
    version: 3, stages: JSON.parse(String(init?.body)).stages, missingStages: ['ISSUE', 'IMPLEMENTATION', 'CLOSURE'],
  }));
  view();
  fireEvent.click(screen.getByRole('button', { name: '制程内部 8D' }));
  const issue = await screen.findByRole('combobox', { name: '发单' });
  const form = within(issue.closest('form')!);
  expect(form.getAllByRole('combobox')).toEqual([issue]);
  expect(form.getByText(/缺少有效岗位.*发单/)).toBeVisible();
  expect(form.queryByText(/已失效岗位.*removed-position/)).not.toBeInTheDocument();
  const save = form.getByRole('button', { name: '保存配置' });
  expect(save).toBeDisabled();
  fireEvent.mouseDown(issue);
  fireEvent.click(await screen.findByText('分析员'));
  fireEvent.click(save);
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([eightDEndpoint, eightDEndpoint]);
  expect(JSON.parse(String(vi.mocked(apiRequest).mock.calls[1][1]?.body))).toEqual({ expectedVersion: 2,
    stages: [{ stage: 'ISSUE', positionIds: ['analyst'] }],
  });
});

it('keeps edits on a version conflict and requires a reload before saving again', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce(configuration).mockRejectedValueOnce(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409));
  view();
  await addReviewer();
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('配置版本已变化');
  expect(screen.getByRole('button', { name: '保存配置' })).toBeDisabled();
  expect(screen.getByText('复核员', { selector: '.ant-select-selection-item-content' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '重新读取配置' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(3));
});

it('invalidates the verified console and clears position data after a denied write', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce(configuration).mockRejectedValueOnce(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403));
  view();
  await addReviewer();
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
  await waitFor(() => expect(verified.invalidate).toHaveBeenCalledOnce());
  expect(screen.queryByText('分析员')).not.toBeInTheDocument();
});

it('explains first-save behavior and allows explicitly saving empty boards', async () => {
  const empty = { ...configuration, version: 0, boards: boards.map(board => ({ board, positionIds: [] })) };
  vi.mocked(apiRequest).mockResolvedValueOnce(empty).mockResolvedValueOnce({ ...empty, version: 1 });
  view();
  await openConfiguration();
  expect(screen.getByText(/首次保存前，台账沿用现有业务权限/)).toHaveTextContent('保存后，未选择岗位的板块无法维护');
  fireEvent.click(screen.getByRole('button', { name: '保存配置' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(vi.mocked(apiRequest).mock.calls[1][1]?.body))).toEqual({ expectedVersion: 0, boards: empty.boards });
  await waitFor(() => expect(screen.queryByText(/首次保存前，台账沿用现有业务权限/)).not.toBeInTheDocument());
});
