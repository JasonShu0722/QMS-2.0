import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const container = `qms-web-performance-${randomUUID()}`;
const graphPath = '/api/v1/workbench/graph';
const graphChunk = /\/assets\/WorkbenchGraph(?:Scene)?-[^/]+\.(?:js|css)$/;
const sceneChunk = /\/assets\/WorkbenchGraphScene-[^/]+\.(?:js|css)$/;
const panelChunk = /\/assets\/WorkbenchGraph-[^/]+\.js$/;
const asset = /\/assets\/[^/]+\.(?:js|css)$/;
const publicBudget = 540_000;
const firstLoadLimitMs = 15_000;
const allowedMedianRegressionMs = 2_500;
const user = { id: 'performance-user', organizationId: 'performance-org', accountType: 'INTERNAL' };
let baseURL: string;

function docker(...args: string[]) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
}

test.beforeAll(async () => {
  const dist = process.env.QMS_PERFORMANCE_DIST ?? fileURLToPath(new URL('../dist', import.meta.url));
  const nginx = fileURLToPath(new URL('../../../deployment/nginx.conf', import.meta.url));
  const precompress = fileURLToPath(new URL('../../../scripts/precompress-web.mjs', import.meta.url));
  execFileSync(process.execPath, [precompress, dist]);
  docker('run', '--detach', '--pull=never', '--name', container, '--add-host', 'api:127.0.0.1',
    '--publish', '127.0.0.1::80', '--mount', `type=bind,src=${dist},dst=/usr/share/nginx/html,readonly`,
    '--mount', `type=bind,src=${nginx},dst=/etc/nginx/conf.d/default.conf,readonly`, 'nginx:1.29-alpine');
  baseURL = `http://127.0.0.1:${docker('port', container, '80/tcp').split(':').at(-1)}`;
  await expect.poll(async () => fetch(baseURL).then(response => response.status).catch(() => 0)).toBe(200);
});

test.afterAll(() => {
  if (docker('ps', '-aq', '--filter', `name=^/${container}$`)) docker('rm', '--force', container);
});

async function fixture(page: Page) {
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === graphPath) {
      return route.fulfill({ json: { version: 'isolated', canEditStatus: false, relations: [], nodes: [{
        id: 'test-graph', name: '工作台测试节点', domain: '工作台', entry: '/app/workbench', aliases: [],
        status: 'live', summary: '弱网搜索验收', plan: '', statusVersion: 0, statusUpdatedOn: '2026-01-01',
        guide: { title: '使用指南', version: 'test', role: '内部用户', prerequisites: '', steps: [], result: '', exceptions: '' },
      }] } });
    }
    const payload: Record<string, unknown> = {
      '/api/v1/auth/session': { user, landingPath: '/app/workbench', securityState: 'AUTHENTICATED' },
      '/api/v1/me': { ...user, username: 'performance', fullName: '性能测试账号', organization: { name: '测试组织' }, status: 'ACTIVE' },
      '/api/v1/me/overview': { assignments: [], effectiveRoles: [], permissions: [] },
      '/api/v1/me/sessions/history': { items: [], pageSize: 20, total: 0 },
      '/api/v1/system/my-permissions': { organizationId: user.organizationId, permissions: [] },
      '/api/v1/announcements/mine/unread-count': { unreadMustReadCount: 0 },
    };
    return path in payload ? route.fulfill({ json: payload[path] }) : route.fulfill({ status: 404, json: { code: 'FIXTURE_UNUSED' } });
  });
}

for (const { path, action, routeBudget, referenceMedianMs } of [
  { path: '/app/workbench', action: '我的待办', routeBudget: 550_000, referenceMedianMs: 8_666 },
  { path: '/app/account', action: '个人信息设置', routeBudget: 545_000, referenceMedianMs: 8_735 },
]) {
  test(`${path} cold-start budget with 180 ms latency and 64 KiB/s throughput`, async ({ browser }) => {
    test.setTimeout(105_000);
    const samples: Array<{ usableMs: number; ttfbMs: number; firstPaintMs: number | null; documentDownloadMs: number; slowestAssetDownloadMs: number; gzipBytes: number; publicBytes: number }> = [];
    for (let run = 0; run < 3; run += 1) {
      const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' });
      try {
        const page = await context.newPage();
        await fixture(page);
        const cdp = await context.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
        await cdp.send('Network.emulateNetworkConditions', {
          offline: false, latency: 180, downloadThroughput: 64 * 1024, uploadThroughput: 64 * 1024,
        });
        const assets = new Map<string, Promise<number>>();
        const requests: string[] = [];
        page.on('request', request => {
          const url = new URL(request.url());
          if (url.origin === baseURL) requests.push(url.pathname);
        });
        page.on('response', response => {
          const url = new URL(response.url());
          if (url.origin !== baseURL || !asset.test(url.pathname) || assets.has(url.pathname)) return;
          assets.set(url.pathname, Promise.all([response.headerValue('content-length'), response.headerValue('content-encoding')]).then(([length, encoding]) =>
            response.status() === 200 && encoding === 'gzip' ? Number(length) : 0));
        });
        const start = performance.now();
        const document = await page.goto(baseURL + path, { waitUntil: 'commit' });
        await page.getByRole(path.endsWith('account') ? 'button' : 'link', { name: action, exact: true }).click({ trial: true, timeout: 25_000 });
        const usableMs = Math.round(performance.now() - start);
        const startedAssets = [...new Set(requests.filter(request => asset.test(request)))];
        expect(document?.ok()).toBe(true);
        const html = await document!.text();
        const publicAssets = [...new Set([...html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)="(\/assets\/[^"<>]+\.(?:js|css))"/g)].map(match => match[1]))];
        const timing = await page.evaluate(() => {
          const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
          const assets = (performance.getEntriesByType('resource') as PerformanceResourceTiming[])
            .filter(entry => /\/assets\/[^/]+\.(?:js|css)$/.test(entry.name));
          const firstPaint = performance.getEntriesByName('first-contentful-paint')[0];
          return {
            ttfbMs: Math.round(nav.responseStart - nav.requestStart),
            documentDownloadMs: Math.round(nav.responseEnd - nav.responseStart),
            firstPaintMs: firstPaint ? Math.round(firstPaint.startTime) : null,
            slowestAssetDownloadMs: Math.round(Math.max(0, ...assets.map(entry => entry.responseEnd - entry.responseStart))),
          };
        });
        expect(publicAssets.length).toBeGreaterThan(0);
        expect(requests.filter(request => request === graphPath || graphChunk.test(request))).toEqual([]);
        const sizes = await Promise.all(startedAssets.map(async request => {
          const observed = assets.get(request);
          if (observed) return observed;
          const response = await fetch(baseURL + request, { method: 'HEAD', headers: { 'Accept-Encoding': 'gzip' } });
          return response.ok && response.headers.get('content-encoding') === 'gzip' ? Number(response.headers.get('content-length')) : 0;
        }));
        expect(startedAssets.filter((_, index) => !Number.isSafeInteger(sizes[index]) || sizes[index] <= 0)).toEqual([]);
        const publicSizes = await Promise.all(publicAssets.map(request => assets.get(request) ?? 0));
        expect(publicSizes.every(size => size > 0)).toBe(true);
        samples.push({ usableMs, ...timing, gzipBytes: sizes.reduce((sum, bytes) => sum + bytes, 0), publicBytes: publicSizes.reduce((sum, bytes) => sum + bytes, 0) });
      } finally { await context.close(); }
    }
    const times = samples.map(sample => sample.usableMs).sort((left, right) => left - right);
    console.log(`${path} ${JSON.stringify({ medianMs: times[1], maxMs: times[2], samples })}`);
    expect(times[1], `${path} median vs V0.0.102 reference (${referenceMedianMs} ms)`).toBeLessThanOrEqual(referenceMedianMs + allowedMedianRegressionMs);
    for (const sample of samples) {
      expect(sample.publicBytes).toBeLessThanOrEqual(publicBudget);
      expect(sample.gzipBytes).toBeLessThanOrEqual(routeBudget);
      expect(sample.usableMs).toBeLessThanOrEqual(firstLoadLimitMs);
    }
  });
}

test('expanding requests graph while the panel is pending and search does not wait for 3D', async ({ page }) => {
  let releasePanel!: () => void;
  let releaseScene!: () => void;
  const panel = new Promise<void>(resolve => { releasePanel = resolve; });
  const scene = new Promise<void>(resolve => { releaseScene = resolve; });
  await fixture(page);
  await page.route(panelChunk, async route => { await panel; await route.continue(); });
  await page.route(sceneChunk, async route => { await scene; await route.continue(); });
  try {
    await page.goto(`${baseURL}/app/workbench`);
    const graph = page.waitForRequest(request => new URL(request.url()).pathname === graphPath, { timeout: 3000 });
    const start = performance.now();
    await page.getByRole('button', { name: '功能图谱' }).click();
    await graph;
    releasePanel();
    const search = page.getByRole('searchbox', { name: '搜索功能与联动' });
    await search.fill('工作台测试节点');
    await expect(page.getByRole('button', { name: '工作台测试节点' })).toBeVisible();
    const searchMs = Math.round(performance.now() - start);
    releaseScene();
    const canvas = page.locator('.qms-graph-scene canvas').first();
    await canvas.click({ trial: true });
    console.log(`graph ${JSON.stringify({ searchMs, canvasMs: Math.round(performance.now() - start) })}`);
  } finally { releasePanel(); releaseScene(); }
});

async function listen(server: Server) {
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected localhost HTTP port');
  return `http://127.0.0.1:${address.port}`;
}

test('server-selected CDN serves dynamic JavaScript and CSS, and origin rollback keeps the page usable', async ({ page }) => {
  const dist = process.env.QMS_PERFORMANCE_DIST ?? fileURLToPath(new URL('../dist', import.meta.url));
  const original = await readFile(join(dist, 'index.html'), 'utf8');
  const { renderCdnHtml, cdnOrigin } = await import('../../../deployment/cdn-web.mjs');
  const { serveAsset } = await import('../../../deployment/cdn-worker.mjs');
  const entryAssets = [...original.matchAll(/"(\/assets\/[^"<>]+\.(?:js|css))"/g)].map(match => match[1]);
  const server = createServer(async (request, response) => {
    try {
      const result = await serveAsset(new Request(`http://localhost${request.url}`, { method: request.method }), {
        get: (path: string) => readFile(join(dist, path.slice(1))).catch(() => null),
      });
      response.writeHead(result.status, Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
    } catch { response.writeHead(500).end(); }
  });
  const staticBase = await listen(server);
  const candidate = renderCdnHtml(original, entryAssets).replaceAll(cdnOrigin, staticBase);
  let cdnEnabled = true;
  const site = createServer(async (request, response) => {
    if (request.url === '/app/workbench') return response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end(cdnEnabled ? candidate : original);
    try {
      const upstream = await fetch(`${baseURL}${request.url}`);
      response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream' })
        .end(Buffer.from(await upstream.arrayBuffer()));
    } catch { response.writeHead(500).end(); }
  });
  try {
    const siteBase = await listen(site);
    await fixture(page);
    const observed: string[] = [];
    page.on('request', request => observed.push(request.url()));
    const response = await page.goto(`${siteBase}/app/workbench`);
    expect(await response?.headerValue('cache-control')).toBe('no-store');
    const workbench = page.getByRole('region', { name: '工作入口' });
    const tasks = workbench.getByRole('link', { name: '我的待办', exact: true });
    await tasks.click({ trial: true });
    expect(observed.filter(url => graphChunk.test(new URL(url).pathname))).toEqual([]);
    const scene = page.waitForResponse(result => result.url().startsWith(staticBase) && sceneChunk.test(new URL(result.url()).pathname) && result.ok());
    await page.getByRole('button', { name: '功能图谱' }).click();
    await expect(page.getByRole('searchbox', { name: '搜索功能与联动' })).toBeVisible();
    await scene;
    expect(observed.filter(url => asset.test(new URL(url).pathname)).every(url => url.startsWith(`${staticBase}/assets/`))).toBe(true);
    expect(observed.some(url => url.startsWith(staticBase) && new URL(url).pathname.includes('WorkbenchGraph') && url.endsWith('.css'))).toBe(true);
    expect(observed.some(url => url === `${siteBase}${graphPath}`)).toBe(true);
    expect(observed.some(url => url.startsWith(`${staticBase}/api/`))).toBe(false);

    cdnEnabled = false;
    await page.route(`${staticBase}/**`, route => route.abort());
    observed.length = 0;
    await page.reload();
    await tasks.click({ trial: true });
    expect(observed.some(url => url.startsWith(`${siteBase}/assets/`))).toBe(true);
    expect(observed.some(url => url.startsWith(staticBase))).toBe(false);
  } finally {
    await Promise.all([site, server].map(instance => new Promise<void>(resolve => instance.close(() => resolve()))));
  }
});
