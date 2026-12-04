import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { MyNotificationsPage } from './MyNotificationsPage';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
beforeEach(() => useWorkTabsStore.getState().bindSession('INTERNAL:org:user'));
afterEach(() => { vi.unstubAllGlobals(); useWorkTabsStore.getState().reset(); });

it('keeps notifications on an independent permissioned page and preserves supported notice feeds', async () => {
  const fetchMock = vi.fn(async (path: string) => {
    if (path.includes('/notifications/closure')) return json({ items: [{ id: 'closure', reportNumber: 'C-1', problemId: 'p-1', kind: 'CLOSURE_PENDING', subject: '关闭提醒', body: '请审核', deliveredAt: '2026-10-01T00:00:00Z', duties: [] }], total: 1 });
    if (path.includes('/supplier-quality/eight-d/notifications')) return json({ items: [{ id: 'supplier', supplierProblemId: 'sp-1', problemId: 'p-3', kind: 'HANDLING_REMINDER', subject: '供应商提醒', body: '请处理', channel: 'IN_APP', status: 'DELIVERED', deliveredAt: '2026-10-03T00:00:00Z' }], examined: 1, nextCursor: null });
    if (path.includes('/eight-d/notifications')) return json({ items: [{ id: 'eight-d', problemId: 'p-2', kind: 'HANDLING_REMINDER', subject: '8D提醒', body: '请处理', deliveredAt: '2026-10-02T00:00:00Z' }], total: 1 });
    return json({ items: [{ id: 'notice', organizationId: 'org', problemId: 'p-4', version: 1, instanceId: 'i-1', nodeName: '节点', kind: 'TASK_REMINDER', subject: '通用提醒', body: '请查看', readAt: null, createdAt: '2026-10-04T00:00:00Z' }], total: 1 });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<LanguageProvider><MemoryRouter><MyNotificationsPage /></MemoryRouter></LanguageProvider>);
  expect(await screen.findByText('通用提醒')).toBeVisible();
  const source = screen.getByLabelText('通知来源');
  fireEvent.change(source, { target: { value: 'closure' } });
  expect(await screen.findByText('关闭提醒')).toBeVisible();
  for (const domain of ['process-quality', 'customer-quality', 'new-product-quality']) {
    fireEvent.change(source, { target: { value: domain } });
    expect(await screen.findByText('8D提醒')).toBeVisible();
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining(`/api/v1/${domain}/eight-d/notifications?`), expect.anything());
  }
  fireEvent.change(source, { target: { value: 'supplier-quality' } });
  expect(await screen.findByText('供应商提醒')).toBeVisible();
  expect(screen.queryByRole('button', { name: /领取|释放/ })).not.toBeInTheDocument();
  expect(screen.queryByText('暂无通知')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.every(([path]) => path.includes('/notifications'))).toBe(true);
});

it('clears notifications on a denied response instead of retaining stale cards', async () => {
  const fetchMock = vi.fn().mockResolvedValueOnce(json({ items: [{ id: 'notice', organizationId: 'org', problemId: 'p', version: 1, instanceId: 'i', nodeName: '节点', kind: 'TASK_REMINDER', subject: '旧通知', body: '旧内容', readAt: null, createdAt: '2026-10-04T00:00:00Z' }], total: 1 })).mockResolvedValueOnce(new Response(JSON.stringify({ code: 'FEATURE_PERMISSION_DENIED', traceId: 'notice-trace' }), { status: 403, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  render(<LanguageProvider><MemoryRouter><MyNotificationsPage /></MemoryRouter></LanguageProvider>);
  expect(await screen.findByText('旧通知')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /^刷\s*新$/ }));
  expect(await screen.findByText('notice-trace')).toBeVisible();
  expect(screen.queryByText('旧通知')).not.toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('marks only a workflow notification read with its returned version and CSRF token', async () => {
  const notice = { id: 'notice', organizationId: 'org', problemId: 'p', version: 5, instanceId: 'i', nodeName: '节点', kind: 'TASK_REMINDER', subject: '时限提醒', body: '待处理', readAt: null, createdAt: '2026-10-04T00:00:00Z' };
  let read = false;
  const fetchMock = vi.fn(async (path: string, _init?: RequestInit) => {
    if (path.endsWith('/csrf')) return json({ csrfToken: 'csrf-token' });
    if (path.endsWith('/read')) { read = true; return json({ ...notice, version: 6, readAt: notice.createdAt }); }
    return json({ items: [read ? { ...notice, version: 6, readAt: notice.createdAt } : notice], total: 1 });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(<LanguageProvider><MemoryRouter><MyNotificationsPage /></MemoryRouter></LanguageProvider>);
  expect(await screen.findByRole('link', { name: '查看关联实例' })).toHaveAttribute('href', '/app/problem-workspace/p?organizationId=org&instanceId=i');
  fireEvent.click(screen.getByRole('button', { name: '标为已读' }));
  expect(await screen.findByText('已读')).toBeVisible();
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/notifications/notice/read', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'x-csrf-token': 'csrf-token' }), body: JSON.stringify({ expectedVersion: 5 }) }));
});
