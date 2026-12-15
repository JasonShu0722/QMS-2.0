import { expect, test, type Page } from '@playwright/test';
import type { components } from '@qms/contracts';

type Schema = components['schemas'];
type Monitor = Schema['BackupMonitoringPageDto'];
const consolePath = '/console/backup-monitoring';
const endpoint = '/api/v1/admin/console/backup-monitoring';
const asOf = '2026-12-04T21:30:00.000Z';
const home: Schema['ConsoleOrganizationDto'] = { id: '10000000-0000-4000-8000-000000000001', code: 'HOME', name: 'Fixture home', type: 'INTERNAL', status: 'ACTIVE', configurationRequired: false };
const target: Schema['ConsoleOrganizationDto'] = { ...home, id: '10000000-0000-4000-8000-000000000002', code: 'TARGET', name: 'Fixture target' };
const recoveryCommand = 'backup-fixture --snapshot fixture-backup-20261205 --action pull-verified-fixture-snapshot-only';
const snapshot: Monitor = {
  asOf, planDate: '2026-12-05', configured: true, deadlinePassed: true, complete: false,
  primaryStatus: 'PUBLISHED', standbyStatus: 'BEHIND', primarySource: 'AVAILABLE', standbySource: 'AVAILABLE',
  primarySampledAt: asOf, standbySampledAt: asOf, primaryPublishedAt: '2026-12-04T21:15:00.000Z', standbyCheckedAt: '2026-12-04T21:25:00.000Z',
  primarySnapshot: 'fixture-backup-20261205', standbySnapshot: 'fixture-backup-20261204',
  primaryVersionId: 'fixture-primary-version', standbyVersionId: 'fixture-standby-version',
  actions: [{ host: 'STANDBY', code: 'PULL', command: recoveryCommand, expected: 'fixture_sync=PASS' }],
  retention: { status: 'VERIFIED', sampledAt: asOf, recoveryPoint: 'UNVERIFIED', versionsTruncated: false,
    versions: [{ snapshot: 'fixture-backup-older', versionId: 'fixture-version-removed', status: 'CONFIRMED_ABSENT' }],
    days: [{ planDate: '2026-12-04', status: 'COVERED' }, { planDate: '2026-12-03', status: 'MISSING' }], overdueVersions: 2, awaitingVersions: 1, clearedVersions: 1 },
};

async function useAuthenticatedApiFixture(page: Page, admin: boolean, readMonitor = () => snapshot, monitorStatus = () => 200) {
  const actor = { id: admin ? '20000000-0000-4000-8000-000000000001' : '20000000-0000-4000-8000-000000000002', accountType: 'INTERNAL', homeOrganization: home } as const;
  const session: Schema['SessionResponseDto'] = { user: { id: actor.id, organizationId: home.id, accountType: actor.accountType },
    landingPath: '/app/workbench', securityState: 'AUTHENTICATED', lifetimeType: 'STANDARD', expiresAt: '2099-01-01T00:00:00.000Z' };
  const monitorRequests: { method: string; query: string }[] = [];
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    if (url.pathname === endpoint) monitorRequests.push({ method, query: url.search });
    if (method !== 'GET') return route.fulfill({ status: 405, json: { code: 'FIXTURE_READ_ONLY' } });
    if (url.pathname === '/api/v1/auth/session') return route.fulfill({ json: session });
    if (url.pathname === endpoint) {
      const status = admin ? monitorStatus() : 403;
      return status === 200 ? route.fulfill({ json: readMonitor() }) : route.fulfill({ status, json: { code: 'FEATURE_PERMISSION_DENIED' } });
    }
    const selected = url.searchParams.get('organizationId') === target.id ? target : home;
    const context: Schema['ConsoleContextDto'] = { actor, targetOrganization: selected, organizations: [home, target], hasPlatformAdministrator: admin,
      modules: [{ key: 'audit', scope: 'TARGET', coverage: 'ORGANIZATION', organizationId: selected.id, permissions: ['audit:read'] }] };
    if (admin) context.modules.push({ key: 'backup-monitoring', scope: 'SESSION_HOME', coverage: 'PLATFORM', organizationId: home.id, permissions: ['platform:admin'] });
    if (url.pathname === '/api/v1/admin/console/context') return route.fulfill({ json: context });
    if (url.pathname === '/api/v1/admin/console/home') return route.fulfill({ json: { context, sources: [], asOf } satisfies Schema['ConsoleHomeDto'] });
    return route.fulfill({ status: 404, json: { code: 'FIXTURE_UNUSED_ENDPOINT' } });
  });
  return monitorRequests;
}

test('authenticated admin fixture opens platform backup monitoring from the actual App navigation', async ({ page }) => {
  const requests = await useAuthenticatedApiFixture(page, true);
  await page.goto(`/console?organizationId=${target.id}`, { waitUntil: 'commit' });
  const nav = page.getByRole('navigation', { name: '管理导航' });
  await nav.getByRole('button', { name: '安全与运行' }).click();
  const entry = nav.getByRole('link', { name: '备份监控' });
  await expect(entry).toHaveAttribute('href', `${consolePath}?organizationId=${target.id}`);
  await entry.click();
  await expect(page).toHaveURL(url => url.pathname === consolePath && url.searchParams.get('organizationId') === target.id);
  await expect(entry).toHaveAttribute('aria-current', 'page');
  const primary = page.getByRole('region', { name: '主站' });
  const standby = page.getByRole('region', { name: '备站' });
  await expect(primary.getByText('已发布', { exact: true })).toBeVisible();
  await expect(primary.getByText('fixture-backup-20261205', { exact: true })).toBeVisible();
  await expect(primary.getByText('fixture-primary-version', { exact: true })).toBeVisible();
  await expect(primary.locator(`time[datetime="${snapshot.primaryPublishedAt}"]`)).toBeVisible();
  await expect(standby.getByText('版本落后', { exact: true })).toBeVisible();
  await expect(standby.getByText('fixture-backup-20261204', { exact: true })).toBeVisible();
  await expect(standby.getByText('fixture-standby-version', { exact: true })).toBeVisible();
  await expect(page.getByText('已过截止时间', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '管理目标组织' })).toHaveCount(0);
  const retention = page.getByRole('region', { name: 'COS 五天留存' });
  await expect(retention.getByText('已覆盖', { exact: true })).toBeVisible();
  await expect(retention.getByText('缺失', { exact: true })).toBeVisible();
  await expect(retention.getByText('隔离恢复点待验收')).toBeVisible();
  await retention.getByText('版本明细', { exact: true }).click();
  const versions = retention.getByRole('list', { name: '版本明细' });
  await expect(versions.getByText('已确认版本缺失')).toBeVisible();
  await expect(versions.getByText('fixture-version-removed')).toBeVisible();
  const recovery = page.getByRole('region', { name: '人工接续' });
  await expect(recovery.getByText(recoveryCommand, { exact: true })).toBeVisible();
  await expect(recovery.getByText('fixture_sync=PASS', { exact: true })).toBeVisible();
  await expect(recovery.getByRole('button')).toHaveCount(1);
  await expect(recovery.getByRole('button', { name: '复制命令：拉取已发布版本' })).toBeEnabled();
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(request => request.method === 'GET' && request.query === '')).toBe(true);
});

test('a stale primary receipt explains missing coverage until fresh evidence arrives', async ({ page }) => {
  let monitor: Monitor = { ...snapshot, primarySource: 'STALE', primaryStatus: 'UNKNOWN',
    primarySampledAt: '2026-12-04T20:45:00.000Z', primaryPublishedAt: '2026-12-04T20:30:00.000Z',
    standbyStatus: 'WAITING', standbySnapshot: snapshot.primarySnapshot, standbyVersionId: snapshot.primaryVersionId,
    actions: [], retention: { ...snapshot.retention!, status: 'UNKNOWN', unknownReason: 'NONCURRENT_AGE_UNVERIFIED',
      days: [5, 4, 3, 2, 1].map(day => ({ planDate: `2026-12-0${day}`, status: 'UNKNOWN' })) } };
  await useAuthenticatedApiFixture(page, true, () => monitor);
  await page.goto(consolePath, { waitUntil: 'commit' });
  await expect(page.getByText('本轮暂无法判断')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: '主站采集已过期' })).toBeVisible();
  await expect(page.getByText('已过截止时间')).toHaveCount(0);
  await expect(page.getByText('部分历史版本的到期时间待核实')).toBeVisible();
  await expect(page.getByRole('region', { name: '备站' }).getByText('fixture-primary-version')).toBeVisible();
  monitor = { ...snapshot, standbySnapshot: snapshot.primarySnapshot, standbyVersionId: snapshot.primaryVersionId,
    complete: true, standbyStatus: 'SYNCED', actions: [] };
  await page.getByRole('button', { name: '刷新备份监控' }).click();
  await expect(page.getByText('本轮已完成')).toBeVisible();
  await expect(page.getByText('主站采集已过期')).toHaveCount(0);
});

test('ordinary authenticated console fixture sees no backup entry and cannot open the direct URL', async ({ page }) => {
  const requests = await useAuthenticatedApiFixture(page, false);
  await page.goto('/console', { waitUntil: 'commit' });
  const nav = page.getByRole('navigation', { name: '管理导航' });
  await nav.getByRole('button', { name: '安全与运行' }).click();
  await expect(nav.getByRole('link', { name: '管理审计' })).toBeVisible();
  await expect(nav.getByRole('link', { name: '备份监控' })).toHaveCount(0);
  await page.goto(consolePath, { waitUntil: 'commit' });
  await expect(page.getByRole('main').getByText('无权访问此管理模块', { exact: true })).toBeVisible();
  await expect(page.getByText(recoveryCommand, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '主站' })).toHaveCount(0);
  expect(requests).toEqual([]);
});

test('a monitoring 401 is terminal for the current read even while the session probe succeeds', async ({ page }) => {
  await page.clock.install({ time: new Date(asOf) });
  let status = 200;
  const requests = await useAuthenticatedApiFixture(page, true, () => snapshot, () => status);
  await page.goto(consolePath, { waitUntil: 'commit' });
  await expect(page.getByText('已发布', { exact: true })).toBeVisible();
  const requestCount = requests.length;
  status = 401;
  await page.clock.fastForward(15 * 60_000);
  await expect(page.getByText('管理访问已失效或无权限', { exact: true })).toBeVisible();
  expect(requests).toHaveLength(requestCount + 1);
  await expect(page.getByText(recoveryCommand, { exact: true })).toHaveCount(0);
});

test('direct admin entry renders unknown retention honestly on a narrow dark console', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem('qms:locale:v1', 'en-US'));
  let monitor: Monitor = { ...snapshot, primarySource: 'MISSING', primaryStatus: 'UNKNOWN', standbySource: 'UNAVAILABLE', standbyStatus: 'UNKNOWN',
    primarySampledAt: undefined, standbySampledAt: undefined, primaryPublishedAt: undefined, standbyCheckedAt: undefined, primarySnapshot: undefined, standbySnapshot: undefined,
    primaryVersionId: undefined, standbyVersionId: undefined, actions: [],
    retention: { status: 'UNKNOWN', unknownReason: 'INVENTORY_DENIED', recoveryPoint: 'UNVERIFIED', versions: [], versionsTruncated: false,
      days: [{ planDate: '2026-12-04', status: 'UNKNOWN' }], overdueVersions: 0, awaitingVersions: 0, clearedVersions: 0 } };
  await useAuthenticatedApiFixture(page, true, () => monitor);
  await page.goto(consolePath, { waitUntil: 'commit' });
  const primary = page.getByRole('region', { name: 'Primary' });
  const standby = page.getByRole('region', { name: 'Standby' });
  await expect(primary.getByText('No receipt', { exact: true })).toBeVisible();
  await expect(standby.getByText('Source unavailable', { exact: true })).toBeVisible();
  const retention = page.getByRole('region', { name: 'COS five-day retention' });
  await expect(retention.getByText('Unable to verify', { exact: true })).toBeVisible();
  await expect(retention.getByText('Inventory access denied', { exact: true })).toBeVisible();
  await expect(retention.getByText('0', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open management navigation' })).toBeVisible();
  await page.getByRole('button', { name: 'Console appearance' }).click();
  await page.getByRole('menu').getByText('Dark', { exact: true }).click();
  await expect(page.locator('.qms-console-theme')).toHaveAttribute('data-console-theme', 'dark');
  await expect(primary).toHaveCSS('background-color', 'rgb(25, 28, 35)');
  const primaryBox = await primary.boundingBox();
  const standbyBox = await standby.boundingBox();
  expect(standbyBox!.y).toBeGreaterThanOrEqual(primaryBox!.y + primaryBox!.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  monitor = { ...monitor, configured: false, primarySource: 'DISABLED', standbySource: 'DISABLED', actions: [], retention: undefined };
  await page.getByRole('button', { name: 'Refresh backup monitoring' }).click();
  await expect(page.getByText('Backup monitoring is not configured', { exact: true })).toBeVisible();
  await expect(page.getByText('Deadline passed', { exact: true })).toHaveCount(0);
});

test('a mounted dashboard automatically refreshes overdue evidence on return', async ({ page }) => {
  await page.clock.install({ time: new Date(asOf) });
  let monitor: Monitor = { ...snapshot, complete: true, standbyStatus: 'SYNCED',
    standbySnapshot: snapshot.primarySnapshot, standbyVersionId: snapshot.primaryVersionId,
    standbyCheckedAt: '2026-12-04T20:56:00.000Z', primaryPublishedAt: '2026-12-04T20:53:00.000Z', actions: [] };
  const requests = await useAuthenticatedApiFixture(page, true, () => monitor);
  await page.goto(consolePath, { waitUntil: 'commit' });
  await expect(page.getByText('本轮已完成', { exact: true })).toBeVisible();
  await expect(page.getByText('已同步', { exact: true })).toBeVisible();
  const requestCount = requests.length;
  const resumedAt = new Date(await page.evaluate(() => Date.now()) + 60_000);
  monitor = { ...monitor, asOf: resumedAt.toISOString(), complete: false, standbyStatus: 'UNKNOWN', standbySource: 'STALE' };
  await page.clock.setSystemTime(new Date(monitor.asOf));
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.getByText('回执已过期', { exact: true })).toBeVisible();
  await expect(page.getByText('备份监控结果已过期，请刷新。')).toHaveCount(0);
  await expect(page.getByText('本轮已完成', { exact: true })).toHaveCount(0);
  await expect(page.getByText('已同步', { exact: true })).toHaveCount(0);
  expect(requests).toHaveLength(requestCount + 1);
  await page.getByRole('link', { name: '管理控制台', exact: true }).click();
  await expect(page).toHaveURL(url => url.pathname === '/console');
  monitor = { ...monitor, primarySnapshot: 'fixture-backup-after-navigation' };
  await page.getByRole('navigation', { name: '管理导航' }).getByRole('link', { name: '备份监控' }).click();
  await expect(page.getByText('fixture-backup-after-navigation', { exact: true })).toBeVisible();
});

for (const mode of ['light', 'dark'] as const) {
  test(`completed backup badges use readable semantic green in ${mode} mode`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('qms:console:appearance:v1', value), mode);
    let recoveryAtRisk = false;
    await useAuthenticatedApiFixture(page, true, () => ({ ...snapshot, complete: true, standbyStatus: 'SYNCED',
      standbySnapshot: snapshot.primarySnapshot, standbyVersionId: snapshot.primaryVersionId,
      retention: recoveryAtRisk ? { ...snapshot.retention!, status: 'UNKNOWN', unknownReason: 'RECOVERY_POINT_AT_RISK',
        recoveryPoint: 'POTENTIALLY_AFFECTED' } : snapshot.retention,
      attemptState: 'FAILED', stage: 'verifier_fixed_get', actions: [] }));
    await page.goto(consolePath, { waitUntil: 'commit' });
    await expect(page.getByText('异常已处理', { exact: true })).toBeVisible();
    await expect(page.getByText('COS 指定版本读回校验', { exact: true })).toBeVisible();
    const contrastOf = (label: string) => page.getByText(label, { exact: true }).evaluate(element => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const context = canvas.getContext('2d')!;
        const style = getComputedStyle(element);
        function luminance(color: string) {
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [red, green, blue] = Array.from(context.getImageData(0, 0, 1, 1).data).map(channel => {
            const srgb = channel / 255;
            return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * red! + 0.7152 * green! + 0.0722 * blue!;
        }
        const foreground = luminance(style.color);
        const background = luminance(style.backgroundColor === 'rgba(0, 0, 0, 0)'
          ? getComputedStyle(element.closest('.qms-backup-panel')!).backgroundColor : style.backgroundColor);
        return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    });
    for (const label of ['本轮已完成', '已发布', '已同步', '已核验', '已覆盖']) {
      const badge = page.getByText(label, { exact: true });
      await expect(badge).toBeVisible();
      await expect(badge).toHaveCSS('background-color', mode === 'light' ? 'rgb(229, 244, 237)' : 'rgb(28, 64, 56)');
      expect(await contrastOf(label)).toBeGreaterThanOrEqual(4.5);
    }
    recoveryAtRisk = true;
    await page.getByRole('button', { name: '刷新备份监控' }).click();
    await expect(page.getByText('日备到期处置未核验')).toBeVisible();
    expect(await contrastOf('隔离恢复点可能受影响')).toBeGreaterThanOrEqual(4.5);
  });
}

test('shows a retained historical version and its estimated eligibility separately from confirmed removal', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const estimatedEligibleAt = '2026-12-13T16:00:00.000Z';
  await useAuthenticatedApiFixture(page, true, () => ({ ...snapshot,
    retention: { ...snapshot.retention!, status: 'UNKNOWN', unknownReason: 'NONCURRENT_AGE_UNVERIFIED', versions: [
      { snapshot: 'fixture-historical', versionId: 'history', status: 'UNKNOWN', isLatest: false, estimatedEligibleAt },
      ...snapshot.retention!.versions,
    ] } }));
  await page.goto(consolePath, { waitUntil: 'commit' });
  const retention = page.getByRole('region', { name: 'COS 五天留存' });
  await retention.getByText('版本明细', { exact: true }).click();
  const row = retention.getByRole('listitem').filter({ hasText: 'fixture-historical' });
  await expect(row.getByText('历史版本仍在')).toBeVisible();
  await expect(row.getByText('预计符合清理条件的时间')).toBeVisible();
  await expect(row.locator('time')).toHaveAttribute('datetime', estimatedEligibleAt);
  await expect(row.locator('time')).toContainText('2026年12月14日 00:00:00');
  await expect(retention.getByText('已确认版本缺失')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('shows partial COS retention evidence without suggesting backup failure on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await useAuthenticatedApiFixture(page, true, () => ({ ...snapshot, complete: true, standbyStatus: 'SYNCED',
    standbySnapshot: snapshot.primarySnapshot, standbyVersionId: snapshot.primaryVersionId, actions: [],
    retention: { ...snapshot.retention!, status: 'UNKNOWN', unknownReason: 'LIFECYCLE_UNVERIFIED', versions: [], days: [
      { planDate: '2026-12-05', status: 'COVERED' }, { planDate: '2026-12-04', status: 'UNKNOWN' },
    ] } }));
  await page.goto(consolePath, { waitUntil: 'commit' });
  await expect(page.getByText('本轮已完成', { exact: true })).toBeVisible();
  const retention = page.getByRole('region', { name: 'COS 五天留存' });
  await expect(retention.getByText('部分已核验', { exact: true })).toBeVisible();
  await expect(retention.getByText('生命周期规则未核验', { exact: true })).toBeVisible();
  await expect(retention.getByText('隔离恢复点待验收', { exact: true })).toBeVisible();
  await expect(retention.getByText('已覆盖', { exact: true })).toBeVisible();
  await expect(retention.getByText('未知', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
