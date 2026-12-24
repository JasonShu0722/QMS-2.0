import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { UserAdministration } from './UserAdministration';
import type { AdminOrganization } from './admin';

const organization: AdminOrganization = { id: '10000000-0000-4000-8000-000000000001', code: 'A', name: '组织 A', type: 'INTERNAL', permissions: ['account:users:read', 'account:users:update'] };
const targetUserId = '20000000-0000-4000-8000-000000000001';
const user = { fullName: null, phone: null, profileVersion: 1, emailVerifiedAt: null, id: targetUserId, username: 'target-alice', email: 'private@example.test', accountType: 'INTERNAL', status: 'DISABLED', organizationId: organization.id, organization: { id: organization.id, code: 'A', name: organization.name }, mfaEnabled: false, createdAt: '2026-10-18', updatedAt: '2026-10-18' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
afterEach(() => vi.unstubAllGlobals());

function submitSearch(value: string) {
  const search = screen.getByLabelText('搜索用户');
  fireEvent.change(search, { target: { value } });
  fireEvent.keyDown(search, { key: 'Enter', code: 'Enter', keyCode: 13 });
  fireEvent.keyUp(search, { key: 'Enter', code: 'Enter', keyCode: 13 });
}

it('refreshes the filtered directory in place, retaining the last successful page on network failure and retrying', async () => {
  const rows = Array.from({ length: 21 }, (_, i) => ({ ...user, id: 'id-' + i, username: 'account-' + i, fullName: '李明' + i }));
  const fetch = vi.fn(async (_path: string) => json(rows));
  vi.stubGlobal('fetch', fetch);
  render(<UserAdministration organization={organization} organizations={[organization]} />);
  await screen.findByText('account-0');
  expect(screen.getByLabelText('搜索用户')).toHaveAttribute('placeholder', expect.stringContaining('姓名'));
  submitSearch('李明');
  fireEvent.mouseDown(screen.getByLabelText('用户状态'));
  fireEvent.click(await screen.findByText('停用', { selector: '.ant-select-item-option-content' }));
  await screen.findByText('account-0');
  fireEvent.click(screen.getByTitle('2'));
  await screen.findByText('account-20');
  const refresh = screen.getByLabelText('刷新', { selector: 'button' });
  fetch.mockRejectedValueOnce(new TypeError('offline'));
  fireEvent.click(refresh);
  expect(await screen.findByText('请求失败，请重试')).toBeVisible();
  expect(screen.getByText('account-20')).toBeVisible();
  expect(screen.getByLabelText('搜索用户')).toHaveValue('李明');
  fetch.mockResolvedValueOnce(json([...rows.slice(0, 20), { ...rows[20], username: 'updated' }]));
  fireEvent.click(refresh);
  await screen.findByText('updated');
  expect(screen.queryByText('请求失败，请重试')).not.toBeInTheDocument();
  for (const [path] of fetch.mock.calls.slice(-3)) {
    expect(Object.fromEntries(new URL(path, 'https://example.test').searchParams)).toEqual({ organizationId: organization.id, search: '李明', status: 'DISABLED' });
  }
});

it('does not overwrite a new name search when a stale refresh finishes late', async () => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>(resolve => { finish = resolve; });
  const fetch = vi.fn(async (_path: string) => json([user]));
  vi.stubGlobal('fetch', fetch);
  render(<UserAdministration organization={organization} organizations={[organization]} />);
  await screen.findByText(user.username);
  fetch.mockReturnValueOnce(pending).mockResolvedValueOnce(json([{ ...user, fullName: '新姓名', username: 'new-match' }]));
  fireEvent.click(screen.getByLabelText('刷新', { selector: 'button' }));
  submitSearch('新姓名');
  await screen.findByText('new-match');
  await act(async () => { finish(json([user])); });
  expect(screen.getByText('new-match')).toBeVisible();
  expect(screen.queryByText(user.username)).not.toBeInTheDocument();
  fetch.mockRejectedValueOnce(new TypeError('offline'));
  submitSearch('另一个人');
  await screen.findByText('请求失败，请重试');
  expect(screen.queryByText('new-match')).not.toBeInTheDocument();
});

it.each([401, 403])('discards the directory on a rejected refresh (%i)', async status => {
  const denied = vi.fn();
  const fetch = vi.fn(async () => json([user]));
  vi.stubGlobal('fetch', fetch);
  render(<UserAdministration organization={organization} organizations={[organization]} onDenied={denied} />);
  await screen.findByText(user.username);
  fetch.mockResolvedValueOnce(json({ code: 'FEATURE_PERMISSION_DENIED' }, status));
  fireEvent.click(screen.getByLabelText('刷新', { selector: 'button' }));
  await waitFor(() => expect(denied).toHaveBeenCalledWith(expect.objectContaining({ status })));
  expect(screen.queryByText(user.username)).not.toBeInTheDocument();
  expect(screen.queryByLabelText('搜索用户')).not.toBeInTheDocument();
});

it('paginates the complete user array locally with the standard default and configurable columns', async () => {
  const users = Array.from({ length: 21 }, (_, index) => ({ ...user, id: `user-${index}`, username: `directory-${index}` }));
  const fetch = vi.fn(async (_path: string) => json(users));
  vi.stubGlobal('fetch', fetch);
  render(<UserAdministration organization={organization} organizations={[organization]} />);
  await screen.findByText('directory-0');
  expect(screen.getByText('directory-19')).toBeVisible();
  expect(screen.queryByText('directory-20')).not.toBeInTheDocument();
  await userEvent.click(screen.getByTitle('2'));
  expect(await screen.findByText('directory-20')).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: '列设置' })).toBeVisible();
});

it('loads the exact UUID detail even if the current directory page is empty', async () => {
  const fetch = vi.fn(async (path: string) => json(path.includes(`/users/${targetUserId}?`) ? user : []));
  vi.stubGlobal('fetch', fetch);
  render(<UserAdministration organization={organization} organizations={[organization]} targetUserId={targetUserId} />);
  const details = await screen.findByRole('region', { name: '目标账号' });
  expect(within(details).getByText('target-alice')).toBeVisible();
  expect(within(details).getByText('停用')).toBeVisible();
  expect(fetch.mock.calls.some(([path]) => path === `/api/v1/admin/users/${targetUserId}?organizationId=${organization.id}`)).toBe(true);
});

it.each([403, 404])('shows explicit target rejection for %s without selecting another account', async (status) => {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => path.includes(`/users/${targetUserId}?`) ? json({ code: status === 403 ? 'FEATURE_PERMISSION_DENIED' : 'ADMIN_USER_NOT_FOUND', message: 'private raw error' }, status) : json([{ ...user, username: 'other-directory-user' }])));
  render(<UserAdministration organization={organization} organizations={[organization]} targetUserId={targetUserId} />);
  expect(await screen.findByText(status === 403 ? '无权查看目标账号' : '目标账号不存在或不在当前组织')).toBeVisible();
  expect(screen.queryByRole('region', { name: '目标账号' })).not.toBeInTheDocument();
  expect(screen.queryByText('private raw error')).not.toBeInTheDocument();
});

it.each(['not-a-uuid', '../users', ''])('rejects malformed target %j without issuing a detail request', async (invalid) => {
  const fetch = vi.fn(async (_path: string) => json([]));
  vi.stubGlobal('fetch', fetch);
  render(<UserAdministration organization={organization} organizations={[organization]} targetUserId={invalid} />);
  expect(await screen.findByText('目标账号标识无效')).toBeVisible();
  expect(screen.queryByRole('region', { name: '目标账号' })).not.toBeInTheDocument();
  expect(fetch.mock.calls.some(([path]) => String(path).includes('/users/'))).toBe(false);
});

it('rejects a mismatched detail response without displaying another account', async () => {
  vi.stubGlobal('fetch', vi.fn(async (path: string) => json(path.includes(`/users/${targetUserId}?`) ? { ...user, id: '20000000-0000-4000-8000-000000000002', username: 'wrong-user' } : [])));
  render(<UserAdministration organization={organization} organizations={[organization]} targetUserId={targetUserId} />);
  expect(await screen.findByText('目标账号不存在或不在当前组织')).toBeVisible();
  expect(screen.queryByText('wrong-user')).not.toBeInTheDocument();
});

it('clears details on permission loss and ignores a late detail response from the previous organization', async () => {
  let finish: (value: Response) => void = () => {};
  const fetch = vi.fn(async (path: string) => path.includes(`/users/${targetUserId}?`) ? new Promise<Response>((resolve) => { finish = resolve; }) : json([]));
  vi.stubGlobal('fetch', fetch);
  const view = render(<UserAdministration organization={organization} organizations={[organization]} targetUserId={targetUserId} />);
  expect(await screen.findByText('正在加载目标账号')).toBeVisible();
  view.rerender(<UserAdministration organization={{ ...organization, id: 'foreign', permissions: [] }} organizations={[]} targetUserId={targetUserId} />);
  await act(async () => finish(json(user)));
  expect(await screen.findByText('无权查看目标账号')).toBeVisible();
  expect(screen.queryByText('private@example.test')).not.toBeInTheDocument();
  expect(screen.queryByText('target-alice')).not.toBeInTheDocument();
  await waitFor(() => expect(fetch.mock.calls.filter(([path]) => path.includes('/users/'))).toHaveLength(1));
});
