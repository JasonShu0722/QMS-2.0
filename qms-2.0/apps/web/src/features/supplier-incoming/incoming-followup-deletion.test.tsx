import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { Link, MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { IncomingProblemFollowupPage } from './IncomingProblemFollowupPage';

vi.mock('../../api/client', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/client')>(), apiRequest: vi.fn(), csrfToken: vi.fn(),
}));
vi.setConfig({ testTimeout: 60_000 });

const organizationId = '11111111-0000-4000-8000-111111111111';
const otherOrganization = '22222222-0000-4000-8000-222222222222';
const row = { id: 'supplier-report-id', problemIndexId: 'index-id', version: 7, reportNumber: 'IQ-008', title: '缺陷', stage: 'ANALYSIS' };
const deleted = { deletedIds: [row.problemIndexId] };
const selection = { organizationId, items: [{ id: row.problemIndexId, expectedVersion: row.version }] };
const capabilityPath = '/api/v1/problem-index/followup-deletion-capability';
const commitPath = '/api/v1/problem-index/followup-deletions';
const previewPath = `${commitPath}/preview`;
const listPath = '/api/v1/supplier-incoming/problems';
const preview = { allowed: true, items: [{ id: row.problemIndexId, reportNumber: row.reportNumber }] };

function response(path: string) {
  if (path.startsWith(capabilityPath)) return { organizationId, allowed: true };
  if (path === previewPath) return preview;
  if (path === commitPath) return deleted;
  return { items: [row], total: 1 };
}

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.resetAllMocks();
  vi.mocked(csrfToken).mockResolvedValue('test-csrf');
  vi.mocked(apiRequest).mockImplementation(async path => response(path));
  useWorkTabsStore.getState().bindSession(`INTERNAL:${organizationId}:user-a`);
});
afterEach(() => { vi.unstubAllEnvs(); useWorkTabsStore.getState().reset(); });

function renderPage() {
  render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <Link to={`?organizationId=${otherOrganization}`}>切换测试组织</Link>
    <IncomingProblemFollowupPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
}

it('opens the same incoming report from the number and the title in order', async () => {
  renderPage();
  const number = await screen.findByRole('link', { name: row.reportNumber });
  const title = within(number.closest('tr')!).getByRole('link', { name: row.title });
  expect(title).toHaveAttribute('href', number.getAttribute('href'));
  expect(number.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

async function selectRow() {
  const report = await screen.findByRole('link', { name: row.reportNumber });
  const checkbox = await within(report.closest('tr')!).findByRole('checkbox');
  await waitFor(() => expect(checkbox).toBeEnabled());
  fireEvent.click(checkbox);
  return checkbox;
}

async function openDeletion() {
  await selectRow();
  fireEvent.click(screen.getByRole('button', { name: '删除所选' }));
  return within(await screen.findByRole('dialog', { name: '删除所选 8D 问题' }));
}

it.each(['denied', 'unavailable', 'wrong organization'])('fails closed when scoped capability is %s', async state => {
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (!path.startsWith(capabilityPath)) return response(path);
    if (state === 'unavailable') throw new Error('offline');
    return state === 'denied' ? { organizationId, allowed: false } : { organizationId: otherOrganization, allowed: true };
  });
  renderPage();
  expect(await screen.findByRole('link', { name: row.reportNumber })).toBeVisible();
  expect(apiRequest).toHaveBeenCalledWith(`${capabilityPath}?organizationId=${organizationId}`, expect.anything(), expect.anything());
  expect(screen.queryByRole('checkbox', { name: '选择当前页' })).toBeNull();
  expect(screen.queryByRole('button', { name: '删除所选' })).toBeNull();
});

it('clears selection when navigating to another organization', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path.startsWith(capabilityPath) ?
    { organizationId: new URLSearchParams(path.split('?')[1]).get('organizationId'), allowed: true } : response(path));
  renderPage();
  expect(await selectRow()).toBeChecked();
  fireEvent.click(screen.getByRole('link', { name: '切换测试组织' }));
  const report = await screen.findByRole('link', { name: row.reportNumber });
  expect(await within(report.closest('tr')!).findByRole('checkbox')).not.toBeChecked();
  expect(screen.queryByRole('button', { name: '删除所选' })).toBeNull();
});

it('excludes archived, cancelled and unversioned rows from select-all', async () => {
  const archived = { ...row, id: 'archived-report', problemIndexId: 'archived-index', reportNumber: 'IQ-010', stage: 'ARCHIVED' };
  const unversioned = { ...row, id: 'unversioned-report', problemIndexId: 'unversioned-index', reportNumber: 'IQ-011', version: undefined };
  const cancelled = { ...row, id: 'cancelled-report', problemIndexId: 'cancelled-index', reportNumber: 'IQ-012', stage: 'CANCELLED' };
  vi.mocked(apiRequest).mockImplementation(async path => path.startsWith(listPath) ? { items: [row, archived, unversioned, cancelled], total: 4 } : response(path));
  renderPage();
  const all = await screen.findByRole('checkbox', { name: '选择当前页' });
  await waitFor(() => expect(all).toBeEnabled());
  expect(screen.getByRole('checkbox', { name: '选择 IQ-010' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: '选择 IQ-011' })).toBeDisabled();
  expect(screen.getByRole('checkbox', { name: '选择 IQ-012' })).toBeDisabled();
  fireEvent.click(all);
  fireEvent.click(screen.getByRole('button', { name: '删除所选' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(previewPath, expect.objectContaining({ body: JSON.stringify(selection) }), expect.anything()));
});

it('displays a blocked approval and prevents a mixed batch from being submitted', async () => {
  const second = { ...row, id: 'other-report-id', problemIndexId: 'other-index-id', reportNumber: 'IQ-009' };
  const third = { ...row, id: 'restricted-report-id', problemIndexId: 'restricted-index-id', reportNumber: 'IQ-010' };
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.startsWith(listPath)) return { items: [row, second, third], total: 3 };
    if (path === previewPath) return { allowed: false, items: [...preview.items,
      { id: second.problemIndexId, reportNumber: second.reportNumber, blocker: 'PENDING_APPROVAL' },
      { id: third.problemIndexId, blocker: 'NOT_AVAILABLE' },
    ] };
    return response(path);
  });
  renderPage();
  await screen.findByRole('link', { name: row.reportNumber });
  fireEvent.click(await screen.findByRole('checkbox', { name: '选择当前页' }));
  fireEvent.click(screen.getByRole('button', { name: '删除所选' }));
  const dialog = within(await screen.findByRole('dialog', { name: '删除所选 8D 问题' }));
  expect(await dialog.findByText(/IQ-009.*待处理审批/)).toBeInTheDocument();
  expect(dialog.getByText(/所选问题 3.*记录不可用/)).toBeInTheDocument();
  expect(dialog.queryByText(/IQ-010|restricted-index-id/)).toBeNull();
  fireEvent.change(dialog.getByRole('textbox', { name: '删除原因' }), { target: { value: '重复发单' } });
  expect(dialog.getByRole('button', { name: '确认删除' })).toBeDisabled();
  expect(vi.mocked(apiRequest).mock.calls.every(([path]) => path !== commitPath)).toBe(true);
});

it.each(['network error', 'incomplete result'])('requires a reason and retries the exact unknown command after a %s', async firstResult => {
  let commits = 0;
  const atLastPage = firstResult === 'incomplete result';
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === commitPath && ++commits === 1) {
      if (firstResult === 'network error') throw new Error('connection lost after submit');
      return { deletedIds: [] };
    }
    if (path.startsWith(listPath) && commits === 2) return { items: [], total: 0 };
    if (path.startsWith(listPath) && atLastPage) return { items: [row], total: 21 };
    return response(path);
  });
  renderPage();
  if (atLastPage) {
    fireEvent.click(await screen.findByTitle('2'));
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(expect.stringMatching(/\/problems\?page=2&/), expect.anything()));
  }
  const dialog = await openDeletion();
  await dialog.findByText(row.reportNumber);
  const action = dialog.getByRole('button', { name: '确认删除' });
  const reason = dialog.getByRole('textbox', { name: '删除原因' });
  fireEvent.change(reason, { target: { value: '   ' } });
  expect(action).toBeDisabled();
  fireEvent.change(reason, { target: { value: '  重复发单  ' } });
  fireEvent.click(action);
  const retry = await dialog.findByRole('button', { name: '重试原请求' });
  expect(reason).toBeDisabled();
  expect(screen.getByText('已选 1 条')).toBeVisible();
  fireEvent.click(retry);
  expect(await screen.findByText('已删除 1 条 8D 问题')).toBeVisible();
  await waitFor(() => expect(screen.queryByRole('link', { name: row.reportNumber })).toBeNull());
  const calls = vi.mocked(apiRequest).mock.calls;
  const previews = calls.filter(([path]) => path === previewPath);
  const writes = calls.filter(([path]) => path === commitPath).map(([, init]) => init);
  expect(previews).toHaveLength(1);
  expect(previews[0]?.[1]).toMatchObject({ headers: { 'x-csrf-token': 'test-csrf' }, body: JSON.stringify(selection) });
  expect(writes).toHaveLength(2);
  expect(writes[0]?.headers).toMatchObject({ 'x-csrf-token': 'test-csrf', 'Idempotency-Key': expect.any(String) });
  expect(writes[0]?.body).toBe(JSON.stringify({ ...selection, reason: '重复发单' }));
  expect(writes[1]?.headers).toEqual(writes[0]?.headers);
  expect(writes[1]?.body).toBe(writes[0]?.body);
  if (atLastPage) expect(calls.filter(([path]) => path.startsWith(listPath)).at(-1)?.[0]).toMatch(/\/problems\?page=1&/);
});

it.each([false, true])('treats a controlled commit conflict as a request to refresh and reselect (retry %s)', async retry => {
  let commits = 0;
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === commitPath) {
      if (++commits === 1 && retry) throw new Error('connection lost after submit');
      throw new ApiError({ code: 'FOLLOWUP_DELETION_BLOCKED', message: 'Blocked' }, 409);
    }
    return response(path);
  });
  renderPage();
  const dialog = await openDeletion();
  await dialog.findByText(row.reportNumber);
  fireEvent.change(dialog.getByRole('textbox', { name: '删除原因' }), { target: { value: '重复发单' } });
  fireEvent.click(dialog.getByRole('button', { name: '确认删除' }));
  if (retry) fireEvent.click(await dialog.findByRole('button', { name: '重试原请求' }));
  expect(await screen.findByText('所选问题已变化，请刷新列表后重新选择。')).toBeVisible();
  expect(screen.queryByRole('button', { name: '重试原请求' })).toBeNull();
});

async function submitUntilUnknown() {
  const dialog = await openDeletion();
  await dialog.findByText(row.reportNumber);
  fireEvent.change(dialog.getByRole('textbox', { name: '删除原因' }), { target: { value: '重复发单' } });
  fireEvent.click(dialog.getByRole('button', { name: '确认删除' }));
  return { dialog, retry: await dialog.findByRole('button', { name: '重试原请求' }) };
}

it.each([[401, 'AUTH_SESSION_REQUIRED'], [403, 'FEATURE_PERMISSION_DENIED']] as const)('clears an unknown attempt when replay loses access (%i)', async (status, code) => {
  let commits = 0;
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === commitPath) {
      if (++commits === 1) throw new Error('connection lost after submit');
      throw new ApiError({ code, message: 'Denied' }, status);
    }
    return response(path);
  });
  renderPage();
  const { retry } = await submitUntilUnknown();
  fireEvent.click(retry);
  expect(await screen.findByText('当前账号无权删除此组织的 8D 问题。')).toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: '删除所选 8D 问题' })).toBeNull();
  expect(screen.queryByRole('checkbox', { name: '选择当前页' })).toBeNull();
});

it('preserves the original unknown payload and key when replay requires reauthentication', async () => {
  let commits = 0;
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === commitPath) {
      if (++commits === 1) throw new Error('connection lost after submit');
      if (commits === 2) throw new ApiError({ code: 'AUTH_REAUTHENTICATION_REQUIRED', message: 'Reauthenticate' }, 403);
      if (commits === 3) throw new ApiError({ code: 'CLIENT_REAUTHENTICATION_COMPLETED', message: 'Reauthenticated' });
    }
    return response(path);
  });
  renderPage();
  const { dialog, retry } = await submitUntilUnknown();
  await waitFor(() => expect(retry).not.toHaveClass('ant-btn-loading'), { timeout: 10_000 });
  fireEvent.click(retry);
  await dialog.findByText('此操作需要重新验证身份', {}, { timeout: 10_000 });
  await waitFor(() => expect(dialog.getByRole('button', { name: '重试原请求' })).not.toHaveClass('ant-btn-loading'), { timeout: 10_000 });
  fireEvent.click(dialog.getByRole('button', { name: '重试原请求' }));
  await dialog.findByText('身份验证已完成，请重试原请求。', {}, { timeout: 10_000 });
  await waitFor(() => expect(dialog.getByRole('button', { name: '重试原请求' })).not.toHaveClass('ant-btn-loading'), { timeout: 10_000 });
  fireEvent.click(dialog.getByRole('button', { name: '重试原请求' }));
  expect(await screen.findByText('已删除 1 条 8D 问题', {}, { timeout: 10_000 })).toBeInTheDocument();
  const writes = vi.mocked(apiRequest).mock.calls.filter(([path]) => path === commitPath);
  expect(writes).toHaveLength(4);
  for (const [, init, options] of writes) {
    expect(init?.headers).toEqual(writes[0]?.[1]?.headers);
    expect(init?.body).toBe(writes[0]?.[1]?.body);
    expect(options).toMatchObject({ replayAfterReauthentication: false });
  }
});

it('lets the user explicitly abandon an unknown attempt and refresh the list', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === commitPath) throw new Error('connection lost after submit');
    return response(path);
  });
  renderPage();
  const { dialog } = await submitUntilUnknown();
  fireEvent.click(dialog.getByRole('button', { name: '放弃确认结果' }));
  expect(await screen.findByText('原请求结果尚未确认，放弃后无法继续重试原请求。')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '确认放弃' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '删除所选 8D 问题' })).toBeNull());
  expect(screen.queryByRole('button', { name: '删除所选' })).toBeNull();
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.startsWith(listPath))).toHaveLength(2);
});
