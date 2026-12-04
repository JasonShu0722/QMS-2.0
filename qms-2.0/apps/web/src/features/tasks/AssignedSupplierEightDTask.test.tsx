import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { publishSessionSignal } from '../auth/session-invalidation';
import { AssignedSupplierEightDTask } from './AssignedSupplierEightDTask';

vi.mock('../supplier-eight-d/SupplierEightDWorkspace', () => ({
  SupplierEightDWorkspace: ({ supplierProblemId, portal, assignedTask }: { supplierProblemId: string; portal: boolean; assignedTask: { requestId: string | null; revalidate: () => void } }) =>
    <div>workspace:{supplierProblemId}:{String(portal)}:{assignedTask.requestId ?? 'handling'}<input aria-label="Supplier draft" defaultValue="" /><button onClick={assignedTask.revalidate}>Refresh assignment</button></div>,
}));

const supplierProblemId = '84c449e4-5a89-4eeb-9679-f520028f04b1';
const requestId = 'aebc0c3f-e26d-4605-961b-1353c4fb8a45';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const handling = { kind: 'HANDLING', supplierProblemId, requestId: null };
const handlingKey = `SUPPLIER_EIGHT_D:handling:${supplierProblemId}`;
const mount = (taskKey = handlingKey) => <MemoryRouter><LanguageProvider><AssignedSupplierEightDTask taskKey={taskKey} supplierProblemId={supplierProblemId} /></LanguageProvider></MemoryRouter>;

beforeEach(() => useWorkTabsStore.getState().bindSession('INTERNAL:org:user'));
afterEach(() => { vi.unstubAllGlobals(); useWorkTabsStore.getState().reset(); });

it.each([['handling', handlingKey, handling], ['extension', `SUPPLIER_EIGHT_D:extension:${requestId}`, { ...handling, kind: 'EXTENSION', requestId }]])(
  'mounts the internal %s workspace only after a no-store task read', async (kind, key, task) => {
    let resolve!: (value: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>(continuation => { resolve = continuation; }));
    vi.stubGlobal('fetch', fetchMock);
    render(mount(key));
    expect(screen.queryByText(/workspace:/)).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(`/api/v1/supplier-quality/eight-d/tasks/assigned/${encodeURIComponent(key)}?supplierProblemId=${supplierProblemId}`, expect.objectContaining({ cache: 'no-store' }));
    resolve(json(task));
    expect(await screen.findByText(`workspace:${supplierProblemId}:false:${kind === 'handling' ? kind : requestId}`)).toBeVisible();
  },
);

it.each([json({ code: 'TASK_NOT_FOUND' }, 404), json({ ...handling, supplierProblemId: requestId }), json({ ...handling, kind: 'CLOSURE' })])(
  'refuses to mount on a failure or a mismatched task response', async response => {
    vi.stubGlobal('fetch', vi.fn(async () => response));
    render(mount());
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.queryByText(/workspace:/)).not.toBeInTheDocument();
  },
);

it.each(['session signal', 'workspace refresh'])('hides while revalidating after %s and clears a revoked assignment', async trigger => {
  let resolve!: (value: Response) => void;
  const fetchMock = vi.fn().mockResolvedValueOnce(json(handling)).mockImplementationOnce(() => new Promise<Response>(continuation => { resolve = continuation; }));
  vi.stubGlobal('fetch', fetchMock);
  render(mount());
  expect(await screen.findByText(/workspace:/)).toBeVisible();
  if (trigger === 'session signal') act(() => publishSessionSignal('revalidate'));
  else fireEvent.click(screen.getByRole('button', { name: 'Refresh assignment' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(/workspace:/)?.isConnected ?? false).toBe(trigger === 'session signal');
  if (trigger === 'session signal') expect(screen.getByText(/workspace:/)).not.toBeVisible();
  resolve(json({ code: 'TASK_NOT_FOUND' }, 404));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByText(/workspace:/)).not.toBeInTheDocument();
});

it.each([['handling', handlingKey, handling], ['extension', `SUPPLIER_EIGHT_D:extension:${requestId}`, { ...handling, kind: 'EXTENSION', requestId }]])(
  'preserves the supplier %s draft during passive revalidation', async (_kind, key, assigned) => {
    let resolve!: (value: Response) => void;
    const fetchMock = vi.fn().mockResolvedValueOnce(json(assigned)).mockImplementationOnce(() => new Promise<Response>(continuation => { resolve = continuation; }));
    vi.stubGlobal('fetch', fetchMock);
    render(mount(key));
    const draft = await screen.findByRole('textbox', { name: 'Supplier draft' });
    fireEvent.change(draft, { target: { value: 'Unsaved supplier report' } });
    act(() => publishSessionSignal('revalidate'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(draft).toBeInTheDocument();
    expect(draft).not.toBeVisible();
    expect(draft.closest('[inert]')).not.toBeNull();
    resolve(json(assigned));
    await waitFor(() => expect(draft).toBeVisible());
    expect(draft).toHaveValue('Unsaved supplier report');
  },
);

it('clears a mounted workspace on an internal principal change until the new principal is checked', async () => {
  let resolve!: (value: Response) => void;
  const fetchMock = vi.fn().mockResolvedValueOnce(json(handling)).mockImplementationOnce(() => new Promise<Response>(continuation => { resolve = continuation; }));
  vi.stubGlobal('fetch', fetchMock);
  render(mount());
  expect(await screen.findByText(/workspace:/)).toBeVisible();
  act(() => useWorkTabsStore.getState().bindSession('INTERNAL:org:other'));
  expect(screen.queryByText(/workspace:/)).not.toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  resolve(json({ code: 'TASK_NOT_FOUND' }, 404));
  expect(await screen.findByRole('alert')).toBeVisible();
});

it('aborts the pending gate on session replacement and drops a late success', async () => {
  let resolve!: (value: Response) => void;
  const fetchMock = vi.fn((_path: string, _init: RequestInit) => new Promise<Response>(continuation => { resolve = continuation; }));
  vi.stubGlobal('fetch', fetchMock);
  render(mount());
  act(() => useWorkTabsStore.getState().bindSession('SUPPLIER:org:other'));
  expect(fetchMock.mock.calls[0][1].signal?.aborted).toBe(true);
  await act(async () => resolve(json(handling)));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/workspace:/)).not.toBeInTheDocument();
});
