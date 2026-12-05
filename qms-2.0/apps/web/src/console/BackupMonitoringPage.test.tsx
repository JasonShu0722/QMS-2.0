import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { components } from '@qms/contracts';
import { ApiError, apiRequest } from '../api/client';
import { publishSessionSignal } from '../features/auth/session-invalidation';
import { LanguageProvider } from '../i18n/Language';
import { useWorkTabsStore } from '../work-tabs/workTabsStore';
import { BackupMonitoringPage } from './BackupMonitoringPage';
import type { ConsoleContext } from './console-navigation';

type Page = components['schemas']['BackupMonitoringPageDto'];
const mocks = vi.hoisted(() => ({ context: {} as ConsoleContext, refresh: vi.fn(), invalidate: vi.fn() }));
vi.mock('./ConsoleLayout', () => ({ useConsoleContext: () => mocks }));
vi.mock('../api/client', async original => ({ ...await original<typeof import('../api/client')>(), apiRequest: vi.fn() }));
const read = vi.mocked(apiRequest);
const home = { id: 'home', code: 'HOME', name: '会话组织', type: 'INTERNAL', status: 'ACTIVE', configurationRequired: false } as const;
const target = { ...home, id: 'target', code: 'TARGET', name: '目标组织' };
const session = 'INTERNAL:home:admin';
const time = '2026-12-04T21:30:00.000Z';
const command = 'backup-test --verify snapshot-current';

function context(): ConsoleContext {
  return { actor: { id: 'admin', accountType: 'INTERNAL', homeOrganization: home }, targetOrganization: target, organizations: [home, target], hasPlatformAdministrator: true,
    modules: [{ key: 'backup-monitoring', scope: 'SESSION_HOME', coverage: 'PLATFORM', organizationId: home.id, permissions: ['platform:admin'] }] };
}

function result(overrides: Partial<Page> = {}): Page {
  return { asOf: time, planDate: '2026-12-05', configured: true, deadlinePassed: true, complete: false, primaryStatus: 'FAILED', standbyStatus: 'BEHIND', primarySource: 'AVAILABLE', standbySource: 'AVAILABLE',
    primarySampledAt: time, standbySampledAt: time, primarySnapshot: 'snapshot-current', standbySnapshot: 'snapshot-previous', primaryPublishedAt: '2026-12-04T20:02:00.000Z', standbyCheckedAt: '2026-12-04T21:04:00.000Z',
    primaryVersionId: 'primary-version', standbyVersionId: 'standby-version',
    attemptState: 'FAILED', stage: 'verifier_fixed_get', actions: [{ host: 'PRIMARY', code: 'VERIFY_PENDING', command, expected: 'fixture-verification=PASS' }],
    retention: { status: 'VERIFIED', sampledAt: time, recoveryPoint: 'UNVERIFIED', versions: [{ snapshot: 'old-snapshot', versionId: 'old-version', status: 'OVERDUE', lastModified: '2026-11-29T00:00:00.000Z' }], versionsTruncated: true, days: [{ planDate: '2026-12-04', status: 'COVERED' }, { planDate: '2026-12-03', status: 'MISSING' }, { planDate: '2026-12-02', status: 'UNKNOWN' }], overdueVersions: 7, awaitingVersions: 2, clearedVersions: 0 }, ...overrides };
}

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(done => { resolve = done; });
  return { promise, resolve };
}

function view() {
  const tree = () => <LanguageProvider><BackupMonitoringPage /></LanguageProvider>;
  const page = render(tree());
  return { ...page, update: () => page.rerender(tree()) };
}

beforeEach(() => {
  vi.clearAllMocks(); read.mockReset(); localStorage.clear(); mocks.context = context();
  useWorkTabsStore.getState().bindSession(session);
  read.mockResolvedValue(result());
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); localStorage.clear(); });

it('reads the platform endpoint without a target and shows separate evidence, retention, and copy-only recovery', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  view();
  const primary = await screen.findByRole('region', { name: '主站' });
  expect(read).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/console/backup-monitoring', { signal: expect.any(AbortSignal) }, { handleForbiddenLocally: true });
  expect(screen.getByText('2026-12-05')).toBeVisible();
  expect(screen.getByText('已过截止时间')).toBeVisible();
  expect(primary).toHaveTextContent('失败');
  expect(primary).toHaveTextContent('verifier_fixed_get');
  expect(primary).toHaveTextContent('snapshot-current');
  expect(primary).toHaveTextContent('primary-version');
  expect(primary.querySelector(`time[datetime="${time}"]`)).toBeInTheDocument();
  expect(primary.querySelector('time[datetime="2026-12-04T20:02:00.000Z"]')).toBeInTheDocument();
  const standby = screen.getByRole('region', { name: '备站' });
  expect(standby).toHaveTextContent('版本落后');
  expect(standby).toHaveTextContent('snapshot-previous');
  expect(standby).toHaveTextContent('standby-version');
  expect(standby.querySelector('time[datetime="2026-12-04T21:04:00.000Z"]')).toBeInTheDocument();
  const retention = screen.getByRole('region', { name: 'COS 五天留存' });
  expect(within(retention).getByText('已覆盖')).toBeVisible();
  expect(within(retention).getByText('缺失')).toBeVisible();
  expect(within(retention).getByText('未知')).toBeVisible();
  expect(within(retention).getByText('7')).toBeVisible();
  expect(within(retention).getByText('0')).toBeVisible();
  expect(within(retention).getByText('尚未验证隔离恢复点')).toBeVisible();
  expect(within(retention).getByText('仅显示部分版本明细')).toBeVisible();
  fireEvent.click(within(retention).getByText('版本明细'));
  const versions = within(retention).getByRole('list', { name: '版本明细' });
  expect(versions).toHaveTextContent('old-version');
  expect(versions).toHaveTextContent('超期仍在');
  expect(versions.querySelector('time[datetime="2026-11-29T00:00:00.000Z"]')).toBeInTheDocument();
  const actions = screen.getByRole('region', { name: '人工接续' });
  expect(actions).toHaveTextContent('主站');
  expect(actions).toHaveTextContent(command);
  expect(actions).toHaveTextContent('fixture-verification=PASS');
  fireEvent.click(within(actions).getByRole('button', { name: '复制命令：补验原版本' }));
  expect(await within(actions).findByRole('status')).toHaveTextContent('已复制命令');
  expect(writeText).toHaveBeenCalledExactlyOnceWith(command);
  expect(read).toHaveBeenCalledTimes(1);
});

it('distinguishes an unconfigured monitor from healthy or overdue results', async () => {
  read.mockResolvedValue({ asOf: time, planDate: '2026-12-05', configured: false, deadlinePassed: true, complete: false, primaryStatus: 'UNKNOWN', standbyStatus: 'UNKNOWN', primarySource: 'DISABLED', standbySource: 'DISABLED', actions: [] } satisfies Page);
  view();
  expect(await screen.findByText('备份监控未接入')).toBeVisible();
  expect(screen.queryByText('已过截止时间')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /复制命令/ })).not.toBeInTheDocument();
});

it('distinguishes a missing receipt from an unavailable source', async () => {
  read.mockResolvedValue(result({ primaryStatus: 'UNKNOWN', standbyStatus: 'UNKNOWN', primarySource: 'MISSING', standbySource: 'UNAVAILABLE', actions: [], retention: undefined }));
  view();
  expect(await screen.findByRole('region', { name: '主站' })).toHaveTextContent('尚无回执');
  expect(screen.getByRole('region', { name: '备站' })).toHaveTextContent('来源不可用');
});

it.each([
  { locale: 'zh-CN', primary: '主站', standby: '备站', denied: '无权读取回执', stale: '回执已过期' },
  { locale: 'en-US', primary: 'Primary', standby: 'Standby', denied: 'Receipt access denied', stale: 'Receipt is stale' },
])('distinguishes denied and stale receipts in $locale', async ({ locale, primary, standby, denied, stale }) => {
  localStorage.setItem('qms:locale:v1', locale);
  read.mockResolvedValue({ ...result({ primaryStatus: 'UNKNOWN', standbyStatus: 'UNKNOWN', actions: [], retention: undefined }),
    primarySource: 'DENIED', standbySource: 'STALE' });
  view();
  expect(await screen.findByRole('region', { name: primary })).toHaveTextContent(denied);
  expect(screen.getByRole('region', { name: standby })).toHaveTextContent(stale);
});

it('shows an English completed round without presenting unverified retention counts as zero', async () => {
  localStorage.setItem('qms:locale:v1', 'en-US');
  read.mockResolvedValue(result({ complete: true, primaryStatus: 'PUBLISHED', standbyStatus: 'SYNCED', attemptState: undefined, stage: undefined, actions: [],
    retention: { status: 'UNKNOWN', unknownReason: 'RECOVERY_POINT_AT_RISK', recoveryPoint: 'POTENTIALLY_AFFECTED', versions: [], versionsTruncated: false, days: [{ planDate: '2026-12-04', status: 'UNKNOWN' }], overdueVersions: 0, awaitingVersions: 0, clearedVersions: 0 } }));
  view();
  expect(await screen.findByText('Round complete')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Standby' })).toHaveTextContent('In sync');
  const retention = screen.getByRole('region', { name: 'COS five-day retention' });
  expect(retention).toHaveTextContent('Unable to verify');
  expect(retention).toHaveTextContent('The isolated recovery point may be affected');
  expect(within(retention).getByText('2026-12-04')).toBeVisible();
  expect(within(retention).queryByText('0')).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Manual recovery' })).not.toBeInTheDocument();
});

it('expires green results at the oldest qualifying receipt boundary and can read fresh evidence manually', async () => {
  vi.useFakeTimers();
  read.mockResolvedValueOnce(result({ complete: true, primaryStatus: 'PUBLISHED', standbyStatus: 'SYNCED', standbyCheckedAt: '2026-12-04T20:55:01.000Z', actions: [] }));
  await act(async () => { view(); });
  expect(screen.getByText('本轮已完成')).toBeVisible();
  act(() => vi.advanceTimersByTime(999));
  expect(screen.getByText('本轮已完成')).toBeVisible();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByText('本轮已完成')).not.toBeInTheDocument();
  expect(screen.queryByText('已同步')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('备份监控结果已过期');
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新备份监控' })); });
  expect(screen.getByText('snapshot-current')).toBeVisible();
});

it.each(['2026-12-04T20:45:00.000Z', '2026-12-04T20:56:00.000Z'])('keeps a fresh standby pull failure visible independently of the historical check at %s', async standbyCheckedAt => {
  vi.useFakeTimers();
  read.mockResolvedValue(result({ primaryStatus: 'PUBLISHED', standbyStatus: 'FAILED', standbySampledAt: '2026-12-04T21:00:00.000Z', standbyCheckedAt,
    actions: [{ host: 'STANDBY', code: 'PULL', command }] }));
  await act(async () => { view(); });
  const standby = screen.getByRole('region', { name: '备站' });
  expect(within(standby).getByText('失败', { exact: true })).toBeVisible();
  expect(standby.querySelector(`time[datetime="${standbyCheckedAt}"]`)).toBeInTheDocument();
  act(() => vi.advanceTimersByTime(2 * 60_000));
  expect(within(standby).getByText('失败', { exact: true })).toBeVisible();
  expect(screen.getByRole('button', { name: '复制命令：拉取已发布版本' })).toBeEnabled();
  act(() => vi.advanceTimersByTime(3 * 60_000));
  expect(screen.queryByRole('region', { name: '备站' })).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('备份监控结果已过期');
});

it('retires recovery commands when the page resumes after its freshness deadline', async () => {
  vi.useFakeTimers();
  const writeText = vi.fn();
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await act(async () => { view(); });
  const copy = screen.getByRole('button', { name: '复制命令：补验原版本' });
  vi.setSystemTime(Date.now() + 15 * 60 * 1000);
  fireEvent.click(copy);
  expect(writeText).not.toHaveBeenCalled();
  act(() => window.dispatchEvent(new Event('focus')));
  expect(screen.getByRole('alert')).toHaveTextContent('备份监控结果已过期');
  expect(screen.queryByText(command)).not.toBeInTheDocument();
});

it('does not show a response that arrived after its remaining freshness budget', async () => {
  vi.useFakeTimers();
  const response = deferred<Page>();
  read.mockReturnValueOnce(response.promise);
  view();
  act(() => vi.advanceTimersByTime(1000));
  await act(async () => response.resolve(result({ complete: true, primaryStatus: 'PUBLISHED', standbyStatus: 'SYNCED', standbyCheckedAt: '2026-12-04T20:55:01.000Z', actions: [] })));
  expect(screen.queryByText('本轮已完成')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('备份监控结果已过期');
});

it.each(['administrator', 'permission', 'scope', 'coverage', 'module home', 'inactive home', 'unconfigured home', 'internal home', 'session'])('does not read without a valid %s', missing => {
  const current = mocks.context;
  const module = current.modules[0]!;
  if (missing === 'administrator') current.hasPlatformAdministrator = false;
  if (missing === 'permission') module.permissions = [];
  if (missing === 'scope') module.scope = 'TARGET';
  if (missing === 'coverage') module.coverage = 'ORGANIZATION';
  if (missing === 'module home') module.organizationId = target.id;
  if (missing === 'inactive home') current.actor.homeOrganization = { ...home, status: 'DISABLED' };
  if (missing === 'unconfigured home') current.actor.homeOrganization = { ...home, configurationRequired: true };
  if (missing === 'internal home') current.actor.homeOrganization = { ...home, type: 'SUPPLIER' };
  if (missing === 'session') useWorkTabsStore.getState().bindSession('INTERNAL:home:other');
  view();
  expect(screen.getByRole('alert')).toHaveTextContent('访问已失效或无权限');
  expect(read).not.toHaveBeenCalled();
});

it('reports a failed read without leaking its error and lets the administrator retry', async () => {
  read.mockRejectedValueOnce(new Error('PRIVATE_DETAILS'));
  view();
  expect(await screen.findByRole('alert')).toHaveTextContent('备份监控读取失败');
  expect(screen.queryByText('PRIVATE_DETAILS')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重试读取' }));
  expect(await screen.findByText('snapshot-current')).toBeVisible();
});

it.each([401, 403])('clears evidence on HTTP %s and invalidates without a retry loop', async status => {
  read.mockResolvedValueOnce(result()).mockRejectedValueOnce(new ApiError({ code: 'DENIED', message: 'PRIVATE' }, status));
  view();
  await screen.findByText(command);
  fireEvent.click(screen.getByRole('button', { name: '刷新备份监控' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('访问已失效或无权限');
  expect(screen.queryByText(command)).not.toBeInTheDocument();
  expect(mocks.invalidate).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(2);
});

it('aborts a pending result on revalidation and waits for fresh authorized context', async () => {
  const old = deferred<Page>();
  read.mockReturnValueOnce(old.promise);
  const page = view();
  expect(screen.getByRole('status', { name: '读取备份监控中' })).toBeInTheDocument();
  const signal = read.mock.calls[0]![1]!.signal!;
  act(() => publishSessionSignal('revalidate'));
  expect(signal.aborted).toBe(true);
  await act(async () => old.resolve(result({ primarySnapshot: 'stale-snapshot' })));
  expect(screen.queryByText('stale-snapshot')).not.toBeInTheDocument();
  expect(read).toHaveBeenCalledTimes(1);
  mocks.context = context();
  page.update();
  expect(await screen.findByText('snapshot-current')).toBeVisible();
});

it.each(['invalidate', 'session switch'] as const)('clears visible commands synchronously on %s and ignores late clipboard feedback', async event => {
  const clipboard = deferred<void>();
  const writeText = vi.fn().mockReturnValue(clipboard.promise);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  view();
  const copy = await screen.findByRole('button', { name: '复制命令：补验原版本' });
  fireEvent.click(copy);
  act(() => {
    if (event === 'invalidate') publishSessionSignal('invalidate');
    else {
      useWorkTabsStore.getState().bindSession('INTERNAL:home:other');
      useWorkTabsStore.getState().bindSession(session);
    }
  });
  expect(read.mock.calls[0]![1]!.signal!.aborted).toBe(true);
  expect(screen.queryByText(command)).not.toBeInTheDocument();
  fireEvent.click(copy);
  await act(async () => clipboard.resolve(undefined));
  expect(writeText).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('已复制命令')).not.toBeInTheDocument();
});
