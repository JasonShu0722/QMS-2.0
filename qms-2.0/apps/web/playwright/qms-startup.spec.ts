import { expect, test, type Page } from '@playwright/test';

async function mockInternalSession(page: Page) {
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/v1/auth/session') {
      await route.fulfill({ json: { landingPath: '/app/workbench', securityState: 'AUTHENTICATED', user: { id: 'isolated-user', organizationId: 'isolated-org', accountType: 'INTERNAL' } } });
    } else await route.fulfill({ status: 404, json: { code: 'TEST_UNUSED_ENDPOINT' } });
  });
}

test('shows the static QMS dot matrix while the entry script is pending and recovers after a failed download', async ({ page }) => {
  const entry = /\/assets\/index-[^/]+\.js$|\/src\/main\.tsx$/;
  let releaseEntry!: () => void;
  const gate = new Promise<void>(resolve => { releaseEntry = resolve; });
  await page.route(entry, async route => {
    await gate;
    await route.abort();
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  try {
    await page.goto('/login', { waitUntil: 'commit' });
    const startup = page.getByRole('status', { name: '正在加载 QMS' });
    await expect(startup.locator('[data-qms-loading-mark]')).toBeVisible();
    const dot = startup.locator('.qms-loading-lit').first();
    await expect(dot).toHaveCSS('animation-name', 'none');
    await expect(page.getByRole('button', { name: '刷新页面' })).toBeHidden();
    releaseEntry();
    await expect(page.getByRole('alert')).toHaveText('系统资源加载失败，请检查网络后刷新页面。');
    await page.unroute(entry);
    await page.getByRole('button', { name: '刷新页面' }).click();
    await expect(page.locator('#root input').first()).toBeVisible();
    await expect(startup).toHaveCount(0);
  } finally {
    releaseEntry();
  }
});

test('paints the static mark before the application stylesheet finishes', async ({ page }) => {
  let releaseCss!: () => void;
  const gate = new Promise<void>(resolve => { releaseCss = resolve; });
  await page.route(/\/assets\/index-[^/]+\.css$/, async route => {
    await gate;
    await route.continue();
  });
  try {
    await page.goto('/login', { waitUntil: 'commit' });
    const startup = page.getByRole('status', { name: '正在加载 QMS' });
    const dot = startup.locator('.qms-loading-lit').first();
    await expect(dot).toHaveCSS('animation-name', 'qms-loading-sweep');
    await expect.poll(() => page.evaluate(() => performance.getEntriesByName('first-contentful-paint').length)).toBe(1);
    await expect(page.locator('#root input').first()).toHaveCount(0);
    releaseCss();
    await expect(page.locator('#root input').first()).toBeVisible();
  } finally {
    releaseCss();
  }
});

test('recovers when a downloaded entry script throws before React mounts', async ({ page }) => {
  await page.route(/\/assets\/index-[^/]+\.js$/, route => route.fulfill({
    contentType: 'text/javascript', body: 'throw new Error("isolated entry execution error");',
  }));
  await page.goto('/login');
  await expect(page.getByRole('alert')).toHaveText('系统资源加载失败，请检查网络后刷新页面。');
  await expect(page.getByRole('button', { name: '刷新页面' })).toBeVisible();
});

test('offers reload if the application stylesheet cannot be downloaded', async ({ page }) => {
  await page.route(/\/assets\/index-[^/]+\.css$/, route => route.abort());
  await page.goto('/login');
  await expect(page.getByRole('alert')).toHaveText('系统资源加载失败，请检查网络后刷新页面。');
  await expect(page.getByRole('button', { name: '刷新页面' })).toBeVisible();
});

test('keeps the authorized shell usable when the first route chunk fails', async ({ page }) => {
  await mockInternalSession(page);
  await page.route(/\/assets\/Workbench-[^/]+\.js$|\/src\/workbench\/Workbench\.tsx$/, route => route.abort());
  await page.goto('/app/workbench');
  await expect(page.getByRole('alert').filter({ hasText: '页面资源加载失败' })).toBeVisible();
  await expect(page.getByRole('button', { name: '刷新页面' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '内部领域导航' })).toBeVisible();
  await page.getByRole('button', { name: '个人菜单' }).click();
  await page.getByRole('menuitem', { name: '个人设置', exact: true }).click();
  await expect(page.getByRole('heading', { name: '个人账号' })).toBeAttached();
  await expect(page.getByText('页面资源加载失败', { exact: false })).toHaveCount(0);
});

test('loads shared route CSS again after an earlier route download failed', async ({ page }) => {
  await mockInternalSession(page);
  let stylesheetRequests = 0;
  await page.route(/\/assets\/process-quality-[^/]+\.css$/, async route => {
    stylesheetRequests += 1;
    if (stylesheetRequests === 1) await route.abort();
    else await route.continue();
  });
  let documentRequests = 0;
  page.on('request', request => { if (request.resourceType() === 'document') documentRequests += 1; });

  await page.goto('/app/process-quality');
  const failure = page.getByRole('alert').filter({ hasText: '页面资源加载失败' });
  await expect(failure).toBeVisible();
  const navigation = page.getByRole('navigation', { name: '内部领域导航' });
  await navigation.getByRole('link', { name: '出货报告', exact: true }).click();
  await expect(page.getByRole('heading', { name: '出货报告', exact: true })).toBeAttached();
  await expect(page.locator('.process-quality-page')).toHaveCSS('display', 'grid');
  await expect(failure).toHaveCount(0);
  expect(stylesheetRequests).toBe(2);
  expect(documentRequests).toBe(1);
});
