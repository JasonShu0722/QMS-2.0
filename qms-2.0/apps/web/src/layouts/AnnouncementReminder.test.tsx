// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiRequest } from '../api/client';
import { AnnouncementReminder } from './AnnouncementReminder';
import { LanguageProvider } from '../i18n/Language';

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client');
  return { ...actual, apiRequest: vi.fn() };
});

beforeEach(() => vi.mocked(apiRequest).mockReset());

it('shows the global mandatory-read count and refreshes after a reading receipt', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce({ unreadMustReadCount: 2 })
    .mockResolvedValueOnce({ unreadMustReadCount: 0 });
  render(<MemoryRouter><AnnouncementReminder /></MemoryRouter>);
  expect(await screen.findByRole('link', { name: '2 条必读公告未读' })).toHaveAttribute('href', '/app/announcements');
  fireEvent(window, new Event('qms:announcement-read'));
  await waitFor(() => expect(screen.queryByRole('link', { name: '2 条必读公告未读' })).not.toBeInTheDocument());
  expect(vi.mocked(apiRequest)).toHaveBeenCalledTimes(2);
  expect(apiRequest).toHaveBeenCalledWith('/api/v1/announcements/mine/unread-count', { signal: expect.any(AbortSignal) }, { handleForbiddenLocally: true });
});

it('coalesces ambient refreshes but starts one fresh request after a receipt', async () => {
  let complete!: (value: { unreadMustReadCount: number }) => void;
  vi.mocked(apiRequest)
    .mockImplementationOnce(() => new Promise(resolve => { complete = resolve as typeof complete; }))
    .mockResolvedValue({ unreadMustReadCount: 1 });
  render(<MemoryRouter><AnnouncementReminder /></MemoryRouter>);
  fireEvent.focus(window);
  fireEvent(document, new Event('visibilitychange'));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledOnce());
  fireEvent(window, new Event('qms:announcement-read'));
  fireEvent(window, new Event('qms:announcement-read'));
  await act(async () => complete({ unreadMustReadCount: 3 }));
  expect(await screen.findByRole('link', { name: '1 条必读公告未读' })).toBeVisible();
  expect(apiRequest).toHaveBeenCalledTimes(2);
});

it('defers a hidden receipt refresh until visible and never publishes the superseded count', async () => {
  let completeOld!: (value: { unreadMustReadCount: number }) => void;
  vi.mocked(apiRequest)
    .mockImplementationOnce(() => new Promise(resolve => { completeOld = resolve; }))
    .mockResolvedValueOnce({ unreadMustReadCount: 1 });
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  try {
    render(<MemoryRouter><AnnouncementReminder /></MemoryRouter>);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledOnce());
    const oldSignal = vi.mocked(apiRequest).mock.calls[0]?.[1]?.signal;
    visibility.mockReturnValue('hidden');
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'));
      fireEvent(window, new Event('qms:announcement-read'));
      fireEvent(window, new Event('qms:announcement-read'));
    });
    expect(apiRequest).toHaveBeenCalledOnce();
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByRole('link', { name: '1 条必读公告未读' })).toBeVisible();
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => completeOld({ unreadMustReadCount: 3 }));
    expect(screen.getByRole('link', { name: '1 条必读公告未读' })).toBeVisible();
    expect(apiRequest).toHaveBeenCalledTimes(2);
  } finally { visibility.mockRestore(); }
});

it('uses the active language for the reminder name and visible label', async () => {
  localStorage.setItem('qms:locale:v1', 'en-US');
  vi.mocked(apiRequest).mockResolvedValue({ items: [], unreadMustReadCount: 2 } as never);
  try {
    render(<MemoryRouter><LanguageProvider><AnnouncementReminder /></LanguageProvider></MemoryRouter>);
    const reminder = await screen.findByRole('link', { name: '2 mandatory announcements unread' });
    expect(reminder).toHaveTextContent('Mandatory announcements');
    expect(reminder).toHaveAttribute('href', '/app/announcements');
  } finally { localStorage.clear(); }
});
