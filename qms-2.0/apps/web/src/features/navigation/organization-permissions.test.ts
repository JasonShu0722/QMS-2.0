import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiRequest } from '../../api/client';
import { publishSessionSignal } from '../auth/session-invalidation';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { readOrganizationPermissions } from './organization-permissions';

vi.mock('../../api/client', async original => ({ ...await original<typeof import('../../api/client')>(), apiRequest: vi.fn() }));

const response = { organizationId: 'org-1', permissions: ['process-quality:defects:read'] };

beforeEach(() => {
  vi.mocked(apiRequest).mockReset().mockResolvedValue(response);
  useWorkTabsStore.getState().reset();
});

afterEach(() => {
  useWorkTabsStore.getState().reset();
});

it('merges concurrent reads for the same bound session and organization', async () => {
  useWorkTabsStore.getState().bindSession('INTERNAL:org-1:user-1');
  const [first, second] = await Promise.all([readOrganizationPermissions(), readOrganizationPermissions('org-1')]);

  expect(first).toEqual(response);
  expect(second).toEqual(response);
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('/api/v1/system/my-permissions', { cache: 'no-store' }, { handleForbiddenLocally: true });
});

it('does not cancel a surviving reader when the first caller leaves', async () => {
  useWorkTabsStore.getState().bindSession('INTERNAL:org-1:user-1');
  let finish!: (value: typeof response) => void;
  vi.mocked(apiRequest).mockImplementationOnce((_path, init) => new Promise((resolve, reject) => {
    finish = resolve;
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  }));
  const controller = new AbortController();
  const first = expect(readOrganizationPermissions(undefined, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  const second = readOrganizationPermissions();
  controller.abort();
  finish(response);
  await first;
  await expect(second).resolves.toEqual(response);
  expect(apiRequest).toHaveBeenCalledTimes(1);
});

it('keeps organization scopes separate and clears the snapshot after revalidation', async () => {
  useWorkTabsStore.getState().bindSession('INTERNAL:org-1:user-1');
  await readOrganizationPermissions('org-1');
  const target = { organizationId: 'org-2', permissions: [] };
  vi.mocked(apiRequest).mockResolvedValueOnce(target);
  await expect(readOrganizationPermissions('org-2')).resolves.toEqual(target);
  expect(apiRequest).toHaveBeenCalledTimes(2);
  expect(apiRequest).toHaveBeenLastCalledWith('/api/v1/system/permissions?organizationId=org-2', expect.anything(), expect.anything());
  await expect(readOrganizationPermissions('org-2')).rejects.toMatchObject({ code: 'CLIENT_INVALID_RESPONSE' });

  publishSessionSignal('revalidate');
  await readOrganizationPermissions('org-1');
  expect(apiRequest).toHaveBeenCalledTimes(4);
});

it.each(['revalidate', 'invalidate', 'identity round trip'] as const)('drops an outstanding response on %s', async change => {
  useWorkTabsStore.getState().bindSession('INTERNAL:org-1:user-1');
  let finish!: (value: typeof response) => void;
  vi.mocked(apiRequest).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const oldRead = expect(readOrganizationPermissions()).rejects.toMatchObject({ name: 'AbortError' });
  if (change === 'identity round trip') {
    useWorkTabsStore.getState().bindSession('INTERNAL:org-1:user-2');
    useWorkTabsStore.getState().bindSession('INTERNAL:org-1:user-1');
  } else publishSessionSignal(change);
  await expect(readOrganizationPermissions()).resolves.toEqual(response);
  finish({ ...response, permissions: ['obsolete'] });
  await oldRead;
  await expect(readOrganizationPermissions()).resolves.toEqual(response);
  expect(apiRequest).toHaveBeenCalledTimes(2);
});

it('does not reuse a response for the wrong home organization', async () => {
  useWorkTabsStore.getState().bindSession('INTERNAL:org-1:user-1');
  vi.mocked(apiRequest).mockResolvedValueOnce({ ...response, organizationId: 'other' });
  await expect(readOrganizationPermissions()).rejects.toMatchObject({ code: 'CLIENT_INVALID_RESPONSE' });
  await expect(readOrganizationPermissions()).resolves.toEqual(response);
});

it('rejects a target organization response that arrives after revalidation', async () => {
  useWorkTabsStore.getState().bindSession('INTERNAL:org-1:user-1');
  let finish!: (value: typeof response) => void;
  vi.mocked(apiRequest).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const oldRead = expect(readOrganizationPermissions('org-2')).rejects.toMatchObject({ name: 'AbortError' });
  publishSessionSignal('revalidate');
  finish({ ...response, organizationId: 'org-2' });
  await oldRead;
});
