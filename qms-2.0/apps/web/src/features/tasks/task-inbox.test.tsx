import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Link, MemoryRouter } from 'react-router-dom';
import { MyTasksPage } from './MyTasksPage';
import { LanguageProvider, LanguageSwitcher } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { publishSessionSignal } from '../auth/session-invalidation';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';

vi.mock('../process-eight-d/ProcessEightDWorkspace', () => ({ ProcessEightDWorkspace: ({ problemId }: { problemId: string }) => <p>8D workspace: {problemId}</p> }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const task = { id: 'task-one', kind: 'WORKFLOW', title: '验证问题 ZXPR-QA-2609-001', stage: '节点名称', dueAt: null, status: 'PENDING', href: '/app/problem-workspace/problem-one?instanceId=instance-one' };
const fae = { ...task, id: 'fae-one', kind: 'CUSTOMER_FAE', title: 'FAE-123', status: 'OVERDUE', dueAt: '2026-09-19T12:00:00Z', href: '/app/customer-quality?complaintId=complaint-one&organizationId=organization-one' };
const endpoint = '/api/v1/my-inbox/tasks';

function mount(path = '/app/my-tasks?organizationId=url-only') {
  return render(<ConfigProvider theme={{ token: { motion: false } }}><LanguageProvider><MemoryRouter initialEntries={[path]}><UnsavedChangesProvider><LanguageSwitcher /><Link to="/app/my-tasks?organizationId=other">切换范围</Link><MyTasksPage /></UnsavedChangesProvider></MemoryRouter></LanguageProvider></ConfigProvider>);
}

beforeEach(() => { useWorkTabsStore.getState().bindSession('INTERNAL:org:user'); });
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); useWorkTabsStore.getState().reset(); });

it('shows mixed assigned tasks in one accessible ledger in API order, without tabs or old calls', async () => {
  const fetchMock = vi.fn(async () => json({ items: [fae, task], total: 2 }));
  vi.stubGlobal('fetch', fetchMock);
  const view = mount();
  const table = screen.getByRole('table');
  await within(table).findByRole('link', { name: task.title });
  expect(screen.getAllByRole('table')).toHaveLength(1);
  const rows = within(table).getAllByRole('row');
  expect(within(rows[1]).getByRole('link', { name: fae.title })).toHaveAttribute('href', fae.href);
  expect(within(rows[1]).getByText('已逾期')).toBeVisible();
  expect(rows[1].querySelector('time')).toHaveAttribute('datetime', fae.dueAt);
  expect(within(rows[2]).getByRole('link', { name: task.title })).toHaveAttribute('href', task.href);
  expect(screen.getByRole('button', { name: '列设置' })).toBeVisible();
  expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /领取|释放|失败重试/ })).not.toBeInTheDocument();
  expect(view.container.querySelector('.ant-pagination')).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(`${endpoint}?pageSize=20&offset=0`, expect.anything());
});

it('opens an assigned 8D directly and drops its workspace when revalidation rejects the assignment', async () => {
  const problemId = '633f8cf7-10fc-4fe6-8f86-f44cfa14438c';
  const key = `PROCESS_EIGHT_D:handling:${problemId}`;
  const direct = `${endpoint}/eight-d/${encodeURIComponent(key)}?problemId=${problemId}`;
  const fetchMock = vi.fn().mockResolvedValueOnce(json({ id: `handling:${problemId}`, problemId, kind: 'HANDLING', reportNumber: '8D-1' }))
    .mockResolvedValueOnce(json({ code: 'TASK_NOT_FOUND', traceId: 'assignment-changed' }, 404));
  vi.stubGlobal('fetch', fetchMock);
  mount(`/app/my-tasks?eightD=${encodeURIComponent(key)}&problemId=${problemId}`);
  expect(await screen.findByText(`8D workspace: ${problemId}`)).toBeVisible();
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(direct, expect.anything());
  act(() => publishSessionSignal('revalidate'));
  expect(await screen.findByText('assignment-changed')).toBeVisible();
  expect(screen.queryByText(`8D workspace: ${problemId}`)).not.toBeInTheDocument();
});

it('opens a workflow task in place and only shows the task-specific authorized actions', async () => {
  const taskId = '633f8cf7-10fc-4fe6-8f86-f44cfa14438c';
  const fetchMock = vi.fn(async () => json({ id: taskId, reportNumber: 'BRIEF-1', nodeName: '核对数据', expectedTaskVersion: 2,
    expectedProblemVersion: 4, dueAt: null, actions: ['SUBMIT'] }));
  vi.stubGlobal('fetch', fetchMock);
  mount(`/app/my-tasks?workflow=${taskId}`);
  expect(await screen.findByRole('heading', { name: 'BRIEF-1' })).toBeVisible();
  expect(screen.getByRole('button', { name: /^提\s*交$/ })).toBeVisible();
  expect(screen.queryByRole('button', { name: /通\s*过|领\s*取|失败重试/ })).not.toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(`${endpoint}/workflow/${taskId}`, expect.anything());
});

it('shows failed workflow tasks as failed and supports the failed filter', async () => {
  const failed = { ...task, status: 'FAILED', dueAt: '2026-09-19T12:00:00Z' };
  const fetchMock = vi.fn(async () => json({ items: [failed], total: 1 }));
  vi.stubGlobal('fetch', fetchMock);
  mount();
  const table = screen.getByRole('table');
  expect(await within(table).findByText('失败')).toBeVisible();
  expect(within(table).queryByText('已逾期')).not.toBeInTheDocument();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: '任务状态' }), 'FAILED');
  await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(`${endpoint}?pageSize=20&offset=0&status=FAILED`, expect.anything()));
});

it('preserves the old retry action on an authorized failed row and refreshes the ledger', async () => {
  const id = '633f8cf7-10fc-4fe6-8f86-f44cfa14438c';
  const row = { ...task, id: `WORKFLOW:${id}`, status: 'FAILED', href: null, retryVersion: 2 };
  const fetchMock = vi.fn<(path: string, init: RequestInit) => Promise<Response>>()
    .mockResolvedValueOnce(json({ items: [row], total: 1 }))
    .mockResolvedValueOnce(json({ csrfToken: 'csrf-test' }))
    .mockResolvedValueOnce(json({}, 201))
    .mockResolvedValueOnce(json({ items: [], total: 0 }));
  vi.stubGlobal('fetch', fetchMock);
  mount();
  await userEvent.click(await screen.findByRole('button', { name: /失\s*败\s*重\s*试/ }));
  expect(await screen.findByText('暂无待办')).toBeVisible();
  expect(fetchMock).toHaveBeenNthCalledWith(3, `/api/v1/tasks/${id}/retry`, expect.objectContaining({ method: 'POST', body: JSON.stringify({ expectedVersion: 2 }) }));
});

it('pages through server totals above the ledger and resets offset for filters and size', async () => {
  const fetchMock = vi.fn(async (path: string) => json({ items: [task], total: path.includes('status=') ? 1 : 120 }));
  vi.stubGlobal('fetch', fetchMock);
  const { container } = mount();
  await screen.findByRole('link', { name: task.title });
  const pager = container.querySelector('.ant-pagination') as HTMLElement;
  expect(pager.compareDocumentPosition(screen.getByRole('table')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await userEvent.click(within(pager).getByTitle('2'));
  await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(`${endpoint}?pageSize=20&offset=20`, expect.anything()));
  const sizeInput = within(container.querySelector('.ant-pagination') as HTMLElement).getByRole('combobox');
  await userEvent.click(sizeInput);
  await userEvent.click(await screen.findByText('50 条/页', { selector: '.ant-select-item-option-content' }));
  await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(`${endpoint}?pageSize=50&offset=0`, expect.anything()));
  await userEvent.click(await screen.findByTitle('2'));
  await userEvent.selectOptions(screen.getByRole('combobox', { name: '任务类型' }), 'WORKFLOW');
  await userEvent.selectOptions(screen.getByRole('combobox', { name: '任务状态' }), 'PENDING');
  await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(`${endpoint}?pageSize=50&offset=0&kind=WORKFLOW&status=PENDING`, expect.anything()));
  await waitFor(() => expect(container.querySelector('.ant-pagination')).toBeNull());
});

it('translates controls and leaves authoritative task content unchanged', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ items: [task], total: 1 })));
  mount();
  await screen.findByRole('link', { name: task.title });
  await userEvent.click(screen.getByRole('button', { name: 'Language / 语言' }));
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'English' }));
  expect(screen.getByRole('combobox', { name: 'Task type' })).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Task status' })).toBeVisible();
  expect(screen.getByRole('link', { name: task.title })).toBeVisible();
});

it('renders the title but not a navigable link for a non-internal destination', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ items: [{ ...task, href: '//other.invalid/destination' }], total: 1 })));
  mount();
  expect(await screen.findByText(task.title)).toBeVisible();
  expect(screen.queryByRole('link', { name: task.title })).not.toBeInTheDocument();
});

it('clears previous rows on refresh and shows a safe, traceable error rather than an empty result', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(json({ items: [task], total: 1 })).mockResolvedValueOnce(json({ code: 'FEATURE_PERMISSION_DENIED', message: 'private details', traceId: 'scope-trace' }, 403));
  vi.stubGlobal('fetch', fetchMock);
  mount();
  await screen.findByRole('link', { name: task.title });
  await userEvent.click(screen.getByRole('button', { name: /^刷\s*新$/ }));
  expect(await screen.findByText('scope-trace')).toBeVisible();
  expect(screen.queryByText(/private details|暂无待办/)).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: task.title })).not.toBeInTheDocument();
});

it.each(['filter', 'route', 'identity', 'revalidation'] as const)('ignores a late response from a previous %s', async scope => {
  let complete!: (response: Response) => void;
  const fetchMock = vi.fn<(path: string, init: RequestInit) => Promise<Response>>()
    .mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }))
    .mockImplementation(async () => json({ items: [fae], total: 1 }));
  vi.stubGlobal('fetch', fetchMock);
  mount();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  if (scope === 'filter') await userEvent.selectOptions(screen.getByRole('combobox', { name: '任务类型' }), 'CUSTOMER_FAE');
  if (scope === 'route') await userEvent.click(screen.getByRole('link', { name: '切换范围' }));
  if (scope === 'identity') act(() => useWorkTabsStore.getState().bindSession('INTERNAL:other:new'));
  if (scope === 'revalidation') act(() => publishSessionSignal('revalidate'));
  await waitFor(() => expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true));
  await screen.findByRole('link', { name: fae.title });
  await act(async () => complete(json({ items: [task], total: 1 })));
  expect(screen.queryByRole('link', { name: task.title })).not.toBeInTheDocument();
});
