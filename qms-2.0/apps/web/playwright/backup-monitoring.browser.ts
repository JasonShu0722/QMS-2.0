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

async function useAuthenticatedApiFixture(page: Page, admin: boolean, readMonitor = () => snapshot) {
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
    if (url.pathname === endpoint) return admin ? route.fulfill({ json: readMonitor() }) : route.fulfill({ status: 403, json: { code: 'FEATURE_PERMISSION_DENIED' } });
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
  await expect(retention.getByText('尚未验证隔离恢复点')).toBeVisible();
  await retention.getByText('版本明细', { exact: true }).click();
  const versions = retention.getByRole('list', { name: '版本明细' });
  await expect(versions.getByText('已确认清除')).toBeVisible();
  await expect(versions.getByText('fixture-version-removed')).toBeVisible();
  const recovery = page.getByRole('region', { name: '人工接续' });
  await expect(recovery.getByText(recoveryCommand, { exact: true })).toBeVisible();
  await expect(recovery.getByText('fixture_sync=PASS', { exact: true })).toBeVisible();
  await expect(recovery.getByRole('button')).toHaveCount(1);
  await expect(recovery.getByRole('button', { name: '复制命令：拉取已发布版本' })).toBeEnabled();
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(request => request.method === 'GET' && request.query === '')).toBe(true);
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

test('a mounted dashboard stops showing green when the exact standby check expires', async ({ page }) => {
  await page.clock.install({ time: new Date(asOf) });
  const requests = await useAuthenticatedApiFixture(page, true, () => ({ ...snapshot, complete: true, standbyStatus: 'SYNCED',
    standbySnapshot: snapshot.primarySnapshot, standbyVersionId: snapshot.primaryVersionId,
    standbyCheckedAt: '2026-12-04T20:56:00.000Z', primaryPublishedAt: '2026-12-04T20:53:00.000Z', actions: [] }));
  await page.goto(consolePath, { waitUntil: 'commit' });
  await expect(page.getByText('本轮已完成', { exact: true })).toBeVisible();
  await expect(page.getByText('已同步', { exact: true })).toBeVisible();
  const requestCount = requests.length;
  await page.clock.fastForward(60_000);
  await expect(page.getByRole('alert').getByText('备份监控结果已过期，请刷新。')).toBeVisible();
  await expect(page.getByText('本轮已完成', { exact: true })).toHaveCount(0);
  await expect(page.getByText('已同步', { exact: true })).toHaveCount(0);
  expect(requests).toHaveLength(requestCount);
});
