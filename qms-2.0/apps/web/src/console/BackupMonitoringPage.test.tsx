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

it('distinguishes a retained historical version from unknown timing and a confirmed absence', async () => {
  const estimatedEligibleAt = '2026-12-13T16:00:00.000Z';
  read.mockResolvedValue(result({ retention: { ...result().retention!, status: 'UNKNOWN', unknownReason: 'NONCURRENT_AGE_UNVERIFIED',
    versions: [
      { snapshot: 'retained', versionId: 'older', isLatest: false, status: 'UNKNOWN', estimatedEligibleAt },
      { snapshot: 'unverified', versionId: 'current', isLatest: true, status: 'UNKNOWN' },
      { snapshot: 'gone', versionId: 'absent', status: 'CONFIRMED_ABSENT' },
    ] } }));
  view();
  fireEvent.click(await screen.findByText('版本明细'));
  const versions = screen.getByRole('list', { name: '版本明细' });
  const rows = within(versions).getAllByRole('listitem');
  expect(rows[0]).toHaveTextContent('历史版本仍在');
  expect(rows[0]).toHaveTextContent('预计符合清理条件的时间');
  expect(rows[0].querySelector(`time[datetime="${estimatedEligibleAt}"]`)).toBeInTheDocument();
  expect(rows[1]).toHaveTextContent('未知');
  expect(rows[2]).toHaveTextContent('已确认版本缺失');
  expect(within(versions).getAllByText('预计符合清理条件的时间')).toHaveLength(1);
});

it('reads the platform endpoint without a target and shows separate evidence, retention, and copy-only recovery', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  view();
  const primary = await screen.findByRole('region', { name: '主站' });
  expect(read).toHaveBeenCalledExactlyOnceWith('/api/v1/admin/console/backup-monitoring', { signal: expect.any(AbortSignal) }, { handleForbiddenLocally: true, handleUnauthorizedLocally: true });
  expect(screen.getByText('2026-12-05')).toBeVisible();
  expect(screen.getByText('已过截止时间')).toBeVisible();
  expect(primary).toHaveTextContent('失败');
  expect(primary).toHaveTextContent('自动备份记录');
  expect(primary).toHaveTextContent('异常阶段');
  expect(primary).toHaveTextContent('COS 指定版本读回校验');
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
  expect(within(retention).getByText('隔离恢复点待验收')).toBeVisible();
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
  expect(screen.getByText(locale === 'en-US' ? 'Deadline passed' : '已过截止时间')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it.each([
  { locale: 'zh-CN', round: '本轮暂无法判断', stale: '主站采集已过期', comparison: '比对备站版本', coverage: '五天留存覆盖',
    primary: '主站', standby: '备站', waiting: '等待中', retention: 'COS 五天留存', unknown: '未知' },
  { locale: 'en-US', round: 'Round status unknown', stale: 'Primary monitoring data is stale', comparison: 'compare the standby version', coverage: 'five-day retention coverage',
    primary: 'Primary', standby: 'Standby', waiting: 'Waiting', retention: 'COS five-day retention', unknown: 'Unknown' },
])('explains stale primary data after the deadline and preserves historical evidence in $locale', async labels => {
  localStorage.setItem('qms:locale:v1', labels.locale);
  read.mockResolvedValue(result({ primarySource: 'STALE', primaryStatus: 'UNKNOWN', primarySampledAt: '2026-12-04T20:40:00.000Z',
    standbyStatus: 'WAITING', standbySnapshot: 'snapshot-current', standbyVersionId: 'primary-version', attemptState: undefined, stage: undefined, actions: [],
    retention: { ...result().retention!, status: 'UNKNOWN', unknownReason: 'PUBLICATIONS_UNAVAILABLE',
      days: [5, 4, 3, 2, 1].map(day => ({ planDate: `2026-12-0${day}`, status: 'UNKNOWN' })) } }));
  view();
  const primary = await screen.findByRole('region', { name: labels.primary });
  expect(screen.queryByText(/^(已过截止时间|Deadline passed|本轮已完成|Round complete|已同步|In sync)$/)).not.toBeInTheDocument();
  expect(screen.getByText(labels.round)).toBeVisible();
  const warning = screen.getByRole('alert');
  expect(warning).toHaveTextContent(labels.stale);
  expect(warning).toHaveTextContent(labels.comparison);
  expect(warning).toHaveTextContent(labels.coverage);
  expect(primary).toHaveTextContent('snapshot-current');
  expect(primary.querySelector('time[datetime="2026-12-04T20:02:00.000Z"]')).toBeInTheDocument();
  const standby = screen.getByRole('region', { name: labels.standby });
  expect(standby).toHaveTextContent(labels.waiting);
  expect(standby).toHaveTextContent('primary-version');
  expect(standby.querySelector('time[datetime="2026-12-04T21:04:00.000Z"]')).toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: labels.retention })).getAllByText(labels.unknown)).toHaveLength(5);
});

it('keeps independent standby and inventory failures visible when primary data is stale', async () => {
  read.mockResolvedValue(result({ primarySource: 'STALE', primaryStatus: 'UNKNOWN', standbyStatus: 'FAILED', attemptState: undefined, stage: undefined, actions: [],
    retention: { ...result().retention!, status: 'UNKNOWN', unknownReason: 'INVENTORY_DENIED', days: [] } }));
  view();
  expect(await screen.findByRole('region', { name: '备站' })).toHaveTextContent('失败');
  expect(screen.getByRole('region', { name: 'COS 五天留存' })).toHaveTextContent('版本盘点权限不足');
  expect(screen.getByRole('alert')).toHaveTextContent('主站采集已过期');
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
  expect(retention).toHaveTextContent('Review the lifecycle rule scope before enabling cleanup.');
  expect(retention).toHaveTextContent('Daily backup expiry is unverified');
  expect(within(retention).getByText('2026-12-04')).toBeVisible();
  expect(within(retention).queryByText('0')).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Manual recovery' })).not.toBeInTheDocument();
});

it('separates confirmed daily coverage from unverified expiry and recovery on a completed round', async () => {
  const retention = result().retention!;
  read.mockResolvedValue(result({ complete: true, primaryStatus: 'PUBLISHED', standbyStatus: 'SYNCED', actions: [],
    retention: { ...retention, status: 'UNKNOWN', unknownReason: 'LIFECYCLE_UNVERIFIED', days: [
      { planDate: '2026-12-05', status: 'COVERED' }, { planDate: '2026-12-04', status: 'UNKNOWN' },
    ], versions: [], clearedVersions: 0 } }));
  view();
  const panel = await screen.findByRole('region', { name: 'COS 五天留存' });
  expect(within(panel).getByText('部分已核验')).toBeVisible();
  expect(within(panel).getByText('生命周期规则未核验')).toBeVisible();
  expect(panel).toHaveTextContent('暂不能判断到期版本是否按五天规则清理');
  expect(within(panel).getByText('隔离恢复点待验收')).toBeVisible();
  expect(panel).toHaveTextContent('验证固定版本可隔离恢复，并确认它不受日备清理规则影响');
  expect(within(panel).getByText('已覆盖')).toBeVisible();
  expect(within(panel).getByText('未知')).toBeVisible();
  expect(within(panel).queryByText('0', { exact: true })).not.toBeInTheDocument();
});

it('shows that inventory is not connected when the backup monitor is configured without retention evidence', async () => {
  read.mockResolvedValue(result({ retention: undefined }));
  view();
  const panel = await screen.findByRole('region', { name: 'COS 五天留存' });
  expect(within(panel).getByText('留存盘点未接入')).toBeVisible();
  expect(within(panel).queryByText('隔离恢复点待验收')).not.toBeInTheDocument();
});

it.each([
  { standbyStatus: 'SYNCED', complete: true },
  { standbyStatus: 'BEHIND', complete: false },
] as const)('treats a published backup error as resolved without overstating standby status: $standbyStatus', async ({ standbyStatus, complete }) => {
  read.mockResolvedValue(result({ primaryStatus: 'PUBLISHED', standbyStatus, complete, actions: [] }));
  view();
  const primary = await screen.findByRole('region', { name: '主站' });
  expect(within(primary).getByText('异常已处理')).toBeVisible();
  expect(within(primary).getByText('原异常阶段')).toBeVisible();
  expect(within(primary).getByText('COS 指定版本读回校验')).toBeVisible();
  expect(within(primary).queryByText('失败', { exact: true })).not.toBeInTheDocument();
  expect(screen.getByText(complete ? '本轮已完成' : '已过截止时间')).toBeVisible();
});

it('replaces expired green results with one automatic read while visible', async () => {
  vi.useFakeTimers();
  const refreshed = deferred<Page>();
  read.mockResolvedValueOnce(result({ complete: true, primaryStatus: 'PUBLISHED', standbyStatus: 'SYNCED', standbyCheckedAt: '2026-12-04T20:55:01.000Z', actions: [] }))
    .mockReturnValueOnce(refreshed.promise);
  await act(async () => { view(); });
  expect(screen.getByText('本轮已完成')).toBeVisible();
  act(() => vi.advanceTimersByTime(999));
  expect(screen.getByText('本轮已完成')).toBeVisible();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.queryByText('本轮已完成')).not.toBeInTheDocument();
  expect(screen.queryByText('已同步')).not.toBeInTheDocument();
  expect(screen.getByRole('status', { name: '读取备份监控中' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => refreshed.resolve(result()));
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
  expect(read).toHaveBeenCalledTimes(2);
});

it.each(['suspended clock', 'background timer', 'background clock rollback'])('refreshes once on return after expiry via %s and retires old commands', async mode => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const writeText = vi.fn();
  const refreshed = deferred<Page>();
  read.mockResolvedValueOnce(result()).mockReturnValueOnce(refreshed.promise);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  try {
    await act(async () => { view(); });
    const copy = screen.getByRole('button', { name: '复制命令：补验原版本' });
    act(() => window.dispatchEvent(new Event('focus')));
    expect(read).toHaveBeenCalledTimes(1);
    if (mode === 'background timer') {
      visibility.mockReturnValue('hidden');
      act(() => vi.advanceTimersByTime(9 * 60_000));
      expect(screen.queryByText(command)).not.toBeInTheDocument();
    } else if (mode === 'background clock rollback') {
      const before = Date.now();
      visibility.mockReturnValue('hidden');
      vi.setSystemTime(before + 9 * 60_000);
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(screen.queryByText(command)).not.toBeInTheDocument();
      vi.setSystemTime(before);
    } else vi.setSystemTime(Date.now() + 9 * 60_000);
    fireEvent.click(copy);
    expect(writeText).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(screen.getByRole('status', { name: '读取备份监控中' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(command)).not.toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => refreshed.resolve(result({ primarySource: 'STALE', primaryStatus: 'UNKNOWN', actions: [] })));
    expect(screen.getByText('回执已过期')).toBeVisible();
  } finally {
    visibility.mockRestore();
  }
});

it.each(['visible', 'hidden'] as const)('automatically rereads a response that crossed its freshness boundary while %s', async visibilityState => {
  vi.useFakeTimers();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(visibilityState);
  const response = deferred<Page>();
  try {
    read.mockReturnValueOnce(response.promise);
    view();
    act(() => vi.advanceTimersByTime(1000));
    await act(async () => response.resolve(result({ complete: true, primaryStatus: 'PUBLISHED', standbyStatus: 'SYNCED', standbyCheckedAt: '2026-12-04T20:55:01.000Z', actions: [] })));
    expect(screen.queryByText('本轮已完成')).not.toBeInTheDocument();
    if (visibilityState === 'hidden') {
      expect(read).toHaveBeenCalledTimes(1);
      visibility.mockReturnValue('visible');
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    }
    expect(screen.getByText('snapshot-current')).toBeVisible();
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    visibility.mockRestore();
  }
});

it('stops after one in-flight freshness retry and offers manual retry', async () => {
  vi.useFakeTimers();
  const first = deferred<Page>();
  const second = deferred<Page>();
  const nearExpiry = result({ standbyCheckedAt: '2026-12-04T20:55:01.000Z' });
  read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  view();
  act(() => vi.advanceTimersByTime(1000));
  await act(async () => first.resolve(nearExpiry));
  act(() => vi.advanceTimersByTime(1000));
  await act(async () => second.resolve(nearExpiry));
  expect(screen.getByRole('alert')).toHaveTextContent('备份监控读取失败');
  act(() => window.dispatchEvent(new Event('focus')));
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试读取' })); });
  expect(screen.getByText('snapshot-current')).toBeVisible();
});

it('refreshes on schedule despite a wall-clock rollback', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const refreshed = deferred<Page>();
  read.mockResolvedValueOnce(result()).mockReturnValueOnce(refreshed.promise);
  await act(async () => { view(); });
  vi.setSystemTime(Date.now() - 60 * 60_000);
  act(() => vi.advanceTimersByTime(9 * 60_000));
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(command)).not.toBeInTheDocument();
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
