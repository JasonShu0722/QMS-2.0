import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { components } from '@qms/contracts';
import { Link, MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, getSession } from '../api/client';
import { publishSessionSignal } from '../features/auth/session-invalidation';
import '../features/problem-center/ProblemCenterPage';
import { useWorkTabsStore } from '../work-tabs/workTabsStore';
import { InternalLayout } from './InternalLayout';

vi.mock('../api/client', async original => ({ ...await original<typeof import('../api/client')>(), apiRequest: vi.fn(), getSession: vi.fn() }));
vi.mock('./AnnouncementReminder', () => ({ AnnouncementReminder: () => null }));
vi.mock('../features/problem-workspace/ProblemWorkspacePage', () => ({ ProblemWorkspacePage: () => <div>Task-aware problem workspace</div> }));
vi.mock('../features/quality-data/QualityDataPage', () => ({ QualityDataPage: () => <h1>质量数据统计</h1> }));
vi.mock('../features/supplier-quality/SupplierQualityPage', async () => {
  const { useState } = await import('react');
  const { useUnsavedChanges } = await import('./UnsavedChanges');
  return { SupplierQualityPage: () => {
    const [title, setTitle] = useState('');
    useUnsavedChanges(Boolean(title));
    return <form><label>问题标题<input value={title} onChange={event => setTitle(event.target.value)} /></label><button type="submit">保存问题草稿</button></form>;
  } };
});

const home = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ownPermissions = (...permissions: string[]) => ({ organizationId: home, permissions });
const target = '22222222-2222-4222-8222-222222222222';
const otherTarget = '33333333-3333-4333-8333-333333333333';
const ledger = '/app/problem-center';
const followup = '/app/process-quality/problems';
const indexApi = '/api/v1/problem-index';
const followupApi = '/api/v1/problem-index/process-followup';
const permissionsPath = '/api/v1/system/my-permissions';
const problem: components['schemas']['ProcessFollowupItemDto'] = {
  id: '11111111-1111-4111-8111-111111111111', organizationId: target, reportNumber: 'QMS-TARGET-ONLY',
  domainCode: 'process-quality', problemType: 'PROCESS_DEFECT', sourceType: 'process-defect', sourceId: '44444444-4444-4444-8444-444444444444',
  status: 'OPEN', severity: 'HIGH', responsibleParty: null, ownerId: null, dueAt: null, stage: 'ANALYSIS', responsibleSectionDepartmentId: '55555555-5555-4555-8555-555555555555',
  createdAt: '2026-09-18T12:00:00.000Z', updatedAt: '2026-09-19T12:00:00.000Z', version: 1,
  summary: { title: 'Target problem', description: 'Target problem details', domainUiKey: 'process-defect' },
};
const result = (items = [problem]) => ({ items, total: items.length, page: 1, pageSize: 20, statusCounts: [] });
const refusal = () => new ApiError({ code: 'ORGANIZATION_SCOPE_DENIED', message: 'Forbidden' }, 403);
const menu = () => within(screen.getByRole('navigation', { name: '内部领域导航' }));
const sidebar = () => within(document.querySelector<HTMLElement>('.qms-primary-navigation')!);
const sidebarLink = { selector: '.qms-context-link' };
const content = () => within(document.getElementById('main-content')!);
const reportLink = { selector: 'a' };
function mount(path: string, nextPath?: string) {
  return render(<MemoryRouter initialEntries={[path]}>{nextPath && <Link to={nextPath}>Switch test scope</Link>}<InternalLayout /></MemoryRouter>);
}
async function resumeWindow() {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    await act(async () => {
      fireEvent.focus(window);
      fireEvent(document, new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(50);
    });
  } finally { visibility.mockRestore(); vi.useRealTimers(); }
}

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  useWorkTabsStore.getState().reset();
  useWorkTabsStore.getState().bindSession(`INTERNAL:${home}:actor`);
  vi.mocked(getSession).mockResolvedValue({ accountType: 'INTERNAL', landingPath: '/app/workbench', userId: 'actor', organizationId: home });
  vi.mocked(apiRequest).mockReset().mockResolvedValue(ownPermissions());
});

afterEach(() => vi.unstubAllGlobals());

it('uses only target authorization for the cross-organization defects deep link and hides its ledger on revocation', async () => {
  const scopedPermissions = `/api/v1/system/permissions?organizationId=${target}`;
  const scopedCapabilities = `/api/v1/process-quality/ledger-workflow-configuration/capabilities?organizationId=${target}`;
  let targetAllowed = true;
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === scopedPermissions) throw new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: 'Missing system permission' }, 403);
    if (path === scopedCapabilities) {
      if (!targetAllowed) throw refusal();
      return { boards: ['REGISTRATION'] };
    }
    if (path === permissionsPath) return ownPermissions();
    if (path.startsWith('/api/v1/process-quality/defects?') && new URLSearchParams(path.split('?')[1]).get('organizationId') === target) return result([]);
    return { boards: [] };
  });
  mount(`/app/process-quality?organizationId=${target}`);
  const draft = await content().findByLabelText('搜索制程不良', {}, { timeout: 5000 });
  expect(await content().findByRole('button', { name: /登\s*记\s*不\s*良/ })).toBeVisible();
  expect(apiRequest).toHaveBeenCalledWith(scopedPermissions, expect.anything(), expect.anything());
  expect(apiRequest).toHaveBeenCalledWith(scopedCapabilities, expect.anything(), { handleForbiddenLocally: true });
  fireEvent.change(draft, { target: { value: '保留的目标组织草稿' } });
  const gate = document.querySelector<HTMLDialogElement>('dialog.qms-session-verification')!;
  Object.assign(gate, { showModal: () => gate.setAttribute('open', ''), close: () => gate.removeAttribute('open') });
  await act(async () => publishSessionSignal('revalidate'));
  expect(content().getByLabelText('搜索制程不良')).toBe(draft);
  expect(draft).toHaveValue('保留的目标组织草稿');
  targetAllowed = false;
  await act(async () => publishSessionSignal('revalidate'));
  expect(await content().findByText('暂无制程不良访问权限')).toBeVisible();
  expect(content().queryByLabelText('台账工具栏')).not.toBeInTheDocument();
  expect(screen.queryByDisplayValue('保留的目标组织草稿')).not.toBeInTheDocument();
});

it('does not reopen a consumed home-organization defect link on same-grant revalidation', async () => {
  const listPath = '/api/v1/process-quality/defects';
  const detailPath = `${listPath}/${problem.sourceId}`;
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === permissionsPath) return ownPermissions('process-quality:defects:read');
    if (path === detailPath) return { id: problem.sourceId, organizationId: home, description: '已查看的制程详情', materials: [], history: [] };
    if (path === `${detailPath}/issues`) return [];
    if (path.startsWith(`${listPath}?`)) return result([]);
    return { boards: [] };
  });
  mount(`/app/process-quality?defectId=${problem.sourceId}`);
  const drawer = await screen.findByRole('dialog', { name: '不良品详情' });
  fireEvent.click(within(drawer).getByRole('button', { name: 'Close' }));
  await act(async () => publishSessionSignal('revalidate'));
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path === detailPath)).toHaveLength(1);
  expect(screen.queryByRole('dialog', { name: '不良品详情' })).not.toBeInTheDocument();
});

it('places default My Tasks after Workbench and shows the Quality Data Statistics shortcut for a restricted account', async () => {
  mount('/app/workbench');
  expect(menu().getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['/app/workbench', '/app/my-tasks']);
  fireEvent.click(menu().getByRole('button', { name: '质量数据' }));
  expect(menu().getByRole('link', { name: '质量数据统计' })).toHaveAttribute('href', '/app/quality-data');
  expect(menu().queryByRole('link', { name: '问题管理面板' })).not.toBeInTheDocument();
  expect(menu().queryByRole('button', { name: '制程质量' })).not.toBeInTheDocument();
  const cards = within(await screen.findByRole('region', { name: '工作入口' }));
  fireEvent.click(cards.getByRole('link', { name: '质量数据统计' }));
  expect(await screen.findByRole('heading', { name: '质量数据统计' })).toBeVisible();
  expect(useWorkTabsStore.getState().tabs).toContainEqual(expect.objectContaining({ title: '质量数据统计', path: '/app/quality-data' }));
});

it('loads a process follow-up through target authorization without a home grant', async () => {
  const [path, endpoint, title] = [followup, followupApi, '制程问题跟进'];
  const url = `${path}?organizationId=${target}`;
  useWorkTabsStore.getState().openTab({ id: path, path: url, title: 'Old target tab' });
  vi.mocked(apiRequest).mockImplementation(async request => {
    if (request.startsWith(`${endpoint}?`)) {
      const query = new URL(request, 'http://localhost').searchParams;
      expect(query.get('organizationId')).toBe(target);
      return result(query.get('pageSize') === '1' ? [] : [problem]);
    }
    if (request.startsWith('/api/v1/problem-views?')) return { items: [], total: 0 };
    return ownPermissions();
  });
  await act(async () => { mount(url); });
  expect(screen.queryByText('Old target tab')).not.toBeInTheDocument();
  expect(await content().findByText(problem.reportNumber, reportLink)).toHaveAttribute('href', `/app/problem-workspace/${problem.id}?organizationId=${target}`);
  expect(menu().queryByRole('link', { name: title })).not.toBeInTheDocument();
  expect(useWorkTabsStore.getState().tabs).toEqual([]);
});

it('does not use a home grant to authorize a process follow-up in another organization', async () => {
  const [path, endpoint, title] = [followup, followupApi, '制程问题跟进'];
  let deny!: (error: ApiError) => void;
  vi.mocked(apiRequest).mockImplementation(async request => {
    if (request.startsWith(`${endpoint}?`)) return new Promise((_, reject) => { deny = reject; });
    return ownPermissions('problem-index:read');
  });
  mount(`${path}?organizationId=${target}`);
  await waitFor(() => expect(deny).toBeDefined());
  expect(screen.queryByRole('heading', { name: title })).not.toBeInTheDocument();
  await act(async () => deny(refusal()));
  expect(await screen.findByText('无权访问此页面')).toBeVisible();
  expect(screen.queryByRole('link', { name: problem.reportNumber })).not.toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.some(([request]) => request.startsWith('/api/v1/problem-views?'))).toBe(false);
  expect(useWorkTabsStore.getState().tabs).toEqual([]);
});

it('settles a target denial from the real API client without probing it again', async () => {
  const { apiRequest: realRequest } = await vi.importActual<typeof import('../api/client')>('../api/client');
  const targetResponse = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ code: 'ORGANIZATION_SCOPE_DENIED' }), {
    status: 403, headers: { 'content-type': 'application/json' },
  })).mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal('fetch', (request: string) => request.startsWith(`${followupApi}?`) ? targetResponse() : Promise.resolve(new Response(null, { status: 204 })));
  vi.mocked(apiRequest).mockImplementation((request, init, options) => request.startsWith(`${followupApi}?`)
    ? realRequest(request, init, options) : Promise.resolve(ownPermissions('problem-index:read')));
  mount(`${followup}?organizationId=${target}`);
  expect(await screen.findByText('无权访问此页面')).toBeVisible();
  expect(targetResponse).toHaveBeenCalledTimes(1);
});

it('ignores a late authorization response after changing target on the same path', async () => {
  let resolveOld!: (value: ReturnType<typeof result>) => void;
  let oldSignal: AbortSignal | null | undefined;
  vi.mocked(apiRequest).mockImplementation(async (request, options) => {
    if (!request.startsWith(`${followupApi}?`)) return ownPermissions('problem-index:read');
    const query = new URL(request, 'http://localhost').searchParams;
    if (query.get('organizationId') !== target) throw refusal();
    oldSignal = options?.signal;
    return new Promise(done => { resolveOld = done; });
  });
  mount(`${followup}?organizationId=${target}`, `${followup}?organizationId=${otherTarget}`);
  await waitFor(() => expect(resolveOld).toBeDefined());
  fireEvent.click(screen.getByRole('link', { name: 'Switch test scope' }));
  expect(await screen.findByText('无权访问此页面')).toBeVisible();
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => resolveOld(result()));
  expect(screen.queryByRole('link', { name: problem.reportNumber })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: '制程问题跟进' })).not.toBeInTheDocument();
  expect(useWorkTabsStore.getState().tabs).toEqual([]);
});

it.each(['denied', 'allowed'] as const)('removes previously authorized target rows while revalidating (%s)', async outcome => {
  let rechecking = false;
  let deny!: (error: ApiError) => void;
  let finishRows!: (rows: ReturnType<typeof result>) => void;
  vi.mocked(apiRequest).mockImplementation(async request => {
    if (!request.startsWith(`${followupApi}?`)) return ownPermissions();
    const probe = new URL(request, 'http://localhost').searchParams.get('pageSize') === '1';
    if (probe) return rechecking && outcome === 'denied' ? new Promise((_, reject) => { deny = reject; }) : result([]);
    return rechecking ? new Promise(resolve => { finishRows = resolve; }) : result();
  });
  await act(async () => { mount(`${followup}?organizationId=${target}`); });
  expect(await content().findByText(problem.reportNumber, reportLink)).toBeVisible();
  rechecking = true;
  await act(async () => publishSessionSignal('revalidate'));
  expect(content().queryByText(problem.reportNumber, reportLink)).not.toBeInTheDocument();
  if (outcome === 'denied') {
    await act(async () => deny(refusal()));
    expect(await content().findByText('无权访问此页面')).toBeVisible();
    expect(finishRows).toBeUndefined();
  } else {
    expect(finishRows).toBeDefined();
    await act(async () => finishRows(result([])));
    expect(content().queryByText(problem.reportNumber, reportLink)).not.toBeInTheDocument();
  }
});

it('keeps the scoped problem table mounted without permission probes on window resume', async () => {
  vi.mocked(apiRequest).mockImplementation(async request => {
    if (request.startsWith(`${followupApi}?`)) return result();
    if (request.startsWith('/api/v1/problem-views?')) return { items: [], total: 0 };
    return ownPermissions();
  });
  await act(async () => { mount(`${followup}?organizationId=${target}`); });
  const link = await content().findByText(problem.reportNumber, reportLink, { timeout: 5000 });
  link.focus();
  const previousReads = vi.mocked(apiRequest).mock.calls.filter(([request]) => request === permissionsPath || request.startsWith(`${followupApi}?`)).length;
  await resumeWindow();
  expect(vi.mocked(apiRequest).mock.calls.filter(([request]) => request === permissionsPath || request.startsWith(`${followupApi}?`))).toHaveLength(previousReads);
  expect(content().getByText(problem.reportNumber, reportLink)).toBe(link);
  expect(link).toHaveFocus();
});

it('does not mount a home deep link or show it in either menu before or after denial', async () => {
  let resolve!: (result: ReturnType<typeof ownPermissions>) => void;
  vi.mocked(apiRequest).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  mount(ledger);
  expect(screen.queryByRole('heading', { name: '问题管理面板' })).not.toBeInTheDocument();
  await act(async () => resolve(ownPermissions()));
  expect(await screen.findByText('无权访问此页面')).toBeVisible();
  expect(menu().queryByRole('link', { name: '问题管理面板' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '打开导航' }));
  expect(within(screen.getByRole('dialog')).queryByRole('link', { name: '问题管理面板' })).not.toBeInTheDocument();
  expect(apiRequest).toHaveBeenCalledWith('/api/v1/system/my-permissions', expect.anything(), { handleForbiddenLocally: true });
});

it.each([`organizationId=${target}&tab=old`, `organizationId=${target}&organizationId=${otherTarget}`, 'organizationId=not-a-uuid'])('rejects malformed scope without falling back to home: %s', async search => {
  vi.mocked(apiRequest).mockResolvedValue(ownPermissions('problem-index:read'));
  mount(`${followup}?${search}`);
  expect(await screen.findByText('无权访问此页面')).toBeVisible();
  expect(screen.queryByRole('heading', { name: '制程问题跟进' })).not.toBeInTheDocument();
  expect(useWorkTabsStore.getState().tabs).toEqual([]);
});

it('uses only the current organization for a problem board URL containing a legacy organization', async () => {
  vi.mocked(apiRequest).mockImplementation(async request => {
    if (request.startsWith(`${indexApi}?`)) {
      const query = new URL(request, 'http://localhost').searchParams;
      expect(query.get('organizationId')).toBe(home);
      return result([]);
    }
    if (request.startsWith('/api/v1/problem-views?')) return { items: [], total: 0 };
    return ownPermissions('problem-index:read');
  });
  mount(`${ledger}?organizationId=${target}`);
  expect(await screen.findByRole('heading', { name: '问题管理面板' })).toBeVisible();
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(expect.stringContaining(`${indexApi}?organizationId=${home}`), expect.anything()));
  expect(vi.mocked(apiRequest).mock.calls.some(([request]) => request.includes(`organizationId=${target}`))).toBe(false);
});

it('opens a permitted route, then retires its access and navigation on revalidation', async () => {
  let permissions = ownPermissions('problem-index:read');
  vi.mocked(apiRequest).mockImplementation(async request => {
    if (request.startsWith(`${indexApi}?`)) return result([]);
    if (request.startsWith('/api/v1/problem-views?')) return { items: [], total: 0 };
    return permissions;
  });
  mount('/app/problem-center');
  expect(await screen.findByRole('heading', { name: '问题管理面板' })).toBeVisible();
  expect(menu().getByRole('link', { name: '问题管理面板' })).toHaveAttribute('aria-current', 'page');
  permissions = ownPermissions();
  await act(async () => publishSessionSignal('revalidate'));
  expect(await screen.findByText('无权访问此页面')).toBeVisible();
  expect(screen.queryByRole('heading', { name: '问题管理面板' })).not.toBeInTheDocument();
  expect(menu().queryByRole('link', { name: '问题管理面板' })).not.toBeInTheDocument();
});

it('refreshes the visible navigation on explicit authorization changes and clears it when verification fails', async () => {
  let finishRefresh!: (value: ReturnType<typeof ownPermissions>) => void;
  let failRefresh!: (reason: Error) => void;
  const readPermissions = vi.fn().mockResolvedValueOnce(ownPermissions('problem-index:read', 'material-defects:ledger:read'))
    .mockImplementation(() => new Promise((resolve, reject) => { finishRefresh = resolve; failRefresh = reject; }));
  vi.mocked(apiRequest).mockImplementation(async request => request === permissionsPath ? readPermissions() : ownPermissions());
  await act(async () => { mount('/app/quality-data'); });
  const navigation = sidebar();
  const supplier = () => navigation.queryByText('供应商质量')?.closest('button');
  expect(navigation.getByText('问题管理面板', sidebarLink)).toHaveAttribute('href', ledger);
  expect(supplier()).toBeEnabled();

  await act(async () => publishSessionSignal('revalidate'));
  expect(navigation.queryByText('问题管理面板', sidebarLink)).not.toBeInTheDocument();
  expect(supplier()).toBeUndefined();
  expect(navigation.queryByText('任务统计', sidebarLink)).not.toBeInTheDocument();
  await act(async () => finishRefresh(ownPermissions('problem-index:read', 'material-defects:ledger:read')));
  expect(navigation.getByText('问题管理面板', sidebarLink)).toHaveAttribute('href', ledger);
  expect(supplier()).toBeEnabled();

  await act(async () => publishSessionSignal('revalidate'));
  expect(readPermissions).toHaveBeenCalledTimes(3);
  await act(async () => finishRefresh(ownPermissions('task:read')));
  expect(navigation.queryByText('问题管理面板', sidebarLink)).not.toBeInTheDocument();
  expect(navigation.queryByText('供应商质量')).not.toBeInTheDocument();
  expect(navigation.getByText('任务统计', sidebarLink)).toHaveAttribute('href', '/app/task-statistics');

  await act(async () => publishSessionSignal('revalidate'));
  expect(navigation.queryByText('任务统计', sidebarLink)).not.toBeInTheDocument();
  expect(navigation.queryByText('问题管理面板', sidebarLink)).not.toBeInTheDocument();
  await act(async () => failRefresh(new Error('Offline')));
  expect(navigation.queryByText('任务统计', sidebarLink)).not.toBeInTheDocument();
  expect(navigation.getByText('质量数据统计', sidebarLink)).toHaveAttribute('href', '/app/quality-data');
});

it.each(['revalidate', 'invalidate', 'identity'] as const)('ignores a superseded authorization response on %s', async (change) => {
  let finishRefresh!: (value: ReturnType<typeof ownPermissions>) => void;
  const readPermissions = vi.fn().mockResolvedValueOnce(ownPermissions('problem-index:read'))
    .mockImplementationOnce(() => new Promise(resolve => { finishRefresh = resolve; }))
    .mockImplementation(() => new Promise(() => {}));
  vi.mocked(apiRequest).mockImplementation(async request => request === permissionsPath ? readPermissions() : ownPermissions());
  await act(async () => { mount('/app/quality-data'); });
  expect(sidebar().getByText('问题管理面板', sidebarLink)).toHaveAttribute('href', ledger);

  await act(async () => publishSessionSignal('revalidate'));
  expect(sidebar().queryByText('问题管理面板', sidebarLink)).not.toBeInTheDocument();
  await act(async () => {
    if (change === 'identity') useWorkTabsStore.getState().bindSession(`INTERNAL:${target}:other`);
    else publishSessionSignal(change);
  });
  expect(sidebar().queryByText('问题管理面板', sidebarLink)).not.toBeInTheDocument();
  await act(async () => finishRefresh(ownPermissions('problem-index:read')));
  expect(sidebar().queryByText('问题管理面板', sidebarLink)).not.toBeInTheDocument();
});

it('does not give an unmapped lookalike path the protected page mount', async () => {
  vi.mocked(apiRequest).mockResolvedValue(ownPermissions('problem-index:read'));
  mount(`/app/problem-center-typo?organizationId=${target}`);
  expect(await screen.findByText('页面不存在')).toBeVisible();
  expect(screen.queryByRole('heading', { name: '问题管理面板' })).not.toBeInTheDocument();
});

it.each(['allowed', 'denied', 'unavailable'] as const)('retains an active draft on window resume and gates it on an explicit authorization event (%s)', async outcome => {
  const grant = ownPermissions('supplier-quality:problems:write', 'supplier-quality:problems:read');
  let finishRefresh!: (value: ReturnType<typeof ownPermissions>) => void;
  let failRefresh!: (error: Error) => void;
  const readPermissions = vi.fn().mockResolvedValueOnce(grant)
    .mockImplementationOnce(() => new Promise((resolve, reject) => { finishRefresh = resolve; failRefresh = reject; }))
    .mockResolvedValue(grant);
  vi.mocked(apiRequest).mockImplementation(async request => request === permissionsPath ? readPermissions() : result([]));
  mount('/app/supplier-quality/problems/11111111-1111-4111-8111-111111111111');
  const title = await screen.findByRole('textbox', { name: '问题标题' }, { timeout: 5000 });
  fireEvent.change(title, { target: { value: 'Unsaved draft' } });
  title.focus();
  const navigation = document.querySelector<HTMLElement>('.qms-primary-navigation')!;
  navigation.scrollTop = 123;
  fireEvent.scroll(navigation);

  await resumeWindow();
  expect(readPermissions).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('textbox', { name: '问题标题' })).toBe(title);
  expect(title).toHaveValue('Unsaved draft');
  expect(title).toHaveFocus();
  expect(navigation.scrollTop).toBe(123);
  expect(menu().queryByRole('link', { name: '供应商问题台账' })).not.toBeInTheDocument();

  await act(async () => publishSessionSignal('revalidate'));
  expect(readPermissions).toHaveBeenCalledTimes(2);
  expect(title).not.toBeVisible();
  expect(screen.queryByRole('button', { name: '保存问题草稿' })).not.toBeInTheDocument();
  expect(menu().queryByRole('button', { name: '供应商质量' })).not.toBeInTheDocument();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);

  if (outcome === 'unavailable') await act(async () => failRefresh(new Error('Network unavailable')));
  else await act(async () => finishRefresh(outcome === 'allowed' ? grant : ownPermissions()));
  if (outcome === 'allowed') {
    expect(await screen.findByRole('textbox', { name: '问题标题' })).toHaveValue('Unsaved draft');
  } else {
    expect(await screen.findByText(outcome === 'denied' ? '无权访问此页面' : '无法核验页面权限')).toBeVisible();
    expect(title).not.toBeInTheDocument();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
    await act(async () => publishSessionSignal('revalidate'));
    expect(await screen.findByRole('textbox', { name: '问题标题' })).toHaveValue('');
  }
});

it('leaves supported task workspace entry to its resource-level checks', async () => {
  mount('/app/problem-workspace/11111111-1111-4111-8111-111111111111');
  expect(await screen.findByText('Task-aware problem workspace')).toBeVisible();
});
