import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiRequest, csrfToken, ApiError } from '../../api/client';
import { AnnouncementsPage } from './AnnouncementsPage';

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, apiRequest: vi.fn(), csrfToken: vi.fn() };
});

beforeEach(() => {
  vi.mocked(apiRequest).mockReset();
  vi.mocked(csrfToken).mockReset();
  vi.mocked(csrfToken).mockResolvedValue('csrf-test');
});

it('retries a failed recipient lookup from the draft and clears the loading state', async () => {
  let attempts = 0;
  const draft = { id: 'draft-1', title: '定向公告', content: '正文', audience: 'SELECTED', status: 'DRAFT', recipientUserIds: ['user-1'], version: 1 };
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.endsWith('/mine')) return { items: [], unreadMustReadCount: 0 };
    if (path.includes('/manage?')) return { items: [draft], total: 1, page: 1, pageSize: 20 };
    if (path.endsWith('/audience-users')) {
      attempts += 1;
      if (attempts === 1) throw new Error('recipient lookup failed');
      return { items: [], total: 0 };
    }
    throw new Error(path);
  });
  render(<AnnouncementsPage />);
  fireEvent.click(await screen.findByText('公告管理'));
  fireEvent.click(await screen.findByRole('button', { name: /^编\s*辑$/ }));
  const dialog = within(await screen.findByRole('dialog', { name: '编辑公告草稿' }));
  const failure = await dialog.findByText('接收人名单加载失败');
  await waitFor(() => expect(failure).toBeVisible());
  expect(dialog.queryByRole('status', { name: '正在加载接收人名单' })).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: /^重\s*试$/ }));
  const empty = await dialog.findByText(/可选 0 位内部用户/);
  await waitFor(() => expect(empty).toBeVisible());
  expect(dialog.queryByText('接收人名单加载失败')).toBeNull();
});

it('searches for a named recipient even when employee numbers are masked', async () => {
  const draft = { id: 'draft-1', title: '定向公告', content: '正文', audience: 'SELECTED', status: 'DRAFT', recipientUserIds: [], version: 1 };
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.endsWith('/mine')) return { items: [], unreadMustReadCount: 0 };
    if (path.includes('/manage?')) return { items: [draft], total: 1, page: 1, pageSize: 20 };
    if (path.endsWith('/audience-users')) return { items: [
      { id: 'reader-a', username: '******', fullName: '接收人甲' },
      { id: 'reader-b', username: '******', fullName: '接收人乙' },
    ], total: 2 };
    throw new Error(path);
  });
  render(<ConfigProvider theme={{ token: { motion: false } }}><AnnouncementsPage /></ConfigProvider>);
  fireEvent.click(await screen.findByText('公告管理'));
  fireEvent.click(await screen.findByRole('button', { name: /^编\s*辑$/ }));
  const input = await screen.findByRole('combobox', { name: '指定接收人' });
  fireEvent.mouseDown(input);
  fireEvent.change(input, { target: { value: '人乙' } });
  await waitFor(() => expect(screen.getByText('接收人乙', { selector: '.ant-select-item-option-content' })).toBeVisible());
  expect(screen.queryByText('接收人甲', { selector: '.ant-select-item-option-content' })).not.toBeInTheDocument();
}, 30_000);

it('reminds the recipient of an unread mandatory announcement and records explicit reading', async () => {
  let read = false;
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === '/api/v1/announcements/mine') return { items: [{ id: 'announcement-1', title: '工艺变更', content: '请阅读本月工艺变更', importance: 'IMPORTANT', mustRead: true, status: 'PUBLISHED', readAt: read ? '2026-09-24T01:00:00Z' : null, publishedAt: '2026-09-24T00:00:00Z' }], unreadMustReadCount: read ? 0 : 1 } as never;
    if (String(path).startsWith('/api/v1/announcements/manage?')) throw new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '无权执行此操作' }, 403);
    if (path === '/api/v1/announcements/announcement-1/read') { read = true; return { readAt: '2026-09-24T01:00:00Z' } as never; }
    throw new Error(String(path));
  });
  render(<AnnouncementsPage />);
  expect(await screen.findByText('1 条重要公告待阅读')).toBeVisible();
  expect(screen.getByText('请阅读本月工艺变更')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '我已阅读' }));
  await waitFor(() => expect(vi.mocked(apiRequest)).toHaveBeenCalledWith('/api/v1/announcements/announcement-1/read', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'x-csrf-token': 'csrf-test' }) })));
  await waitFor(() => expect(screen.queryByText('1 条重要公告待阅读')).not.toBeInTheDocument());
  expect(screen.queryByRole('button', { name: '新建公告' })).not.toBeInTheDocument();
});

it('requests the next management page instead of silently stopping at the first page', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === '/api/v1/announcements/mine') return { items: [], unreadMustReadCount: 0 } as never;
    if (String(path).startsWith('/api/v1/announcements/manage?')) {
      const page = new URL(String(path), 'http://localhost').searchParams.get('page');
      return { items: [{ id: 'announcement-' + page, title: '第' + page + '页公告', content: '正文', status: 'DRAFT', recipientCount: 0, readCount: 0, version: 1, mustRead: false, recipientUserIds: [] }], total: 25, page: Number(page), pageSize: 20 } as never;
    }
    if (path === '/api/v1/announcements/audience-users') return { items: [], total: 0 } as never;
    throw new Error(String(path));
  });
  render(<AnnouncementsPage />);
  fireEvent.click(await screen.findByText('公告管理'));
  expect(await screen.findByText('第1页公告')).toBeVisible();
  fireEvent.click(screen.getByTitle('2'));
  expect(await screen.findByText('第2页公告')).toBeVisible();
  expect(vi.mocked(apiRequest)).toHaveBeenCalledWith('/api/v1/announcements/manage?page=2&pageSize=20', expect.any(Object));
});

it('confirms removal of a published announcement from recipient lists and retains reading history', async () => {
  const announcement = { id: 'published-1', title: '工艺变更公告', content: '正文', status: 'PUBLISHED', version: 3, recipientCount: 3, readCount: 2, mustRead: true };
  vi.mocked(apiRequest).mockImplementation(async path => path.startsWith('/api/v1/announcements/manage?')
    ? { items: [announcement], total: 1, page: 1, pageSize: 20 }
    : { items: [], unreadMustReadCount: 0 });
  render(<AnnouncementsPage />);
  fireEvent.click(await screen.findByText('公告管理'));
  const archive = await screen.findByRole('button', { name: /^归\s*档$/ });
  archive.focus();
  await userEvent.keyboard('{Enter}');
  const dialog = await screen.findByRole('dialog', { name: '归档公告 · 工艺变更公告' });
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement), { container: dialog });
  expect(within(dialog).getByText('接收人将不再看到此公告，阅读记录保留。')).toBeVisible();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(archive).toHaveFocus());
  expect(apiRequest).not.toHaveBeenCalledWith(expect.stringMatching(/\/archive$/), expect.anything());
  await userEvent.keyboard('{Enter}');
  fireEvent.click(within(await screen.findByRole('dialog', { name: '归档公告 · 工艺变更公告' })).getByRole('button', { name: '确认归档' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/announcements/published-1/archive', expect.objectContaining({ method: 'POST', body: JSON.stringify({ expectedVersion: 3 }) })));
});
