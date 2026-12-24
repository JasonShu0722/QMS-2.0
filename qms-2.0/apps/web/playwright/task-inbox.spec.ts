import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import type { components } from '@qms/contracts';
import { completeMfa } from './mfa-login';
import { fillSecret } from './secret-input';
import { positionWrite } from './position-fixture';

type Schema = components['schemas'];
type User = { id: string; username: string };
type Fixture = { organizationId: string; outsideOrganizationId: string; users: [User, User]; outsider: User; administrator: User; taskId: string; taskVersion: number; problemId: string; reportNumber: string };

function localGateway() {
  const gateway = new URL(process.env.QMS_ACCEPTANCE_BASE_URL ?? '');
  if (!['http:', 'https:'].includes(gateway.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(gateway.hostname)
    || gateway.username || gateway.password || gateway.port === '55440' || gateway.pathname !== '/' || gateway.search || gateway.hash
    || process.env.NODE_ENV !== 'development' || process.env.QMS_ACCEPTANCE_DISPOSABLE_DATABASE !== 'true'
    || !isAbsolute(process.env.QMS_ACCEPTANCE_MFA_CACHE_FILE ?? '') || Buffer.from(process.env.QMS_BACKUP_KEY ?? '', 'base64').length !== 32) {
    throw new Error('Inbox acceptance requires disposable development services, a loopback gateway and an external encrypted MFA cache.');
  }
  return gateway.origin;
}

const baseURL = localGateway();
const password = `${randomUUID()}Aa8!`;
const inboxPath = '/app/my-tasks';
const inboxApi = '/api/v1/my-inbox/tasks';
const graphPath = '/app/workbench?graphNode=process-defect-ledger';
const publicClaim = /^(可领取任务|领取|重新领取|释放)$/;
let data: Fixture | undefined;

function fixture(action: 'setup' | 'cleanup', ...identifiers: string[]) {
  const result = spawnSync(process.execPath, ['test/fixtures/task-inbox-browser.mjs', action, ...identifiers], {
    cwd: resolve(process.cwd(), '../api'), env: { ...process.env, QMS_INBOX_FIXTURE_PASSWORD: password },
    encoding: 'utf8', timeout: 60_000, windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`Inbox fixture ${action} failed: ${result.stderr || result.error?.message || result.status}`);
  return result.stdout;
}

test.setTimeout(120_000);
test.beforeAll(() => { data = JSON.parse(fixture('setup')) as Fixture; });
test.afterAll(() => { if (data) fixture('cleanup', data.organizationId, data.outsideOrganizationId); });

async function login(page: Page, user: User) {
  await page.goto('/login');
  await page.getByLabel('账号', { exact: true }).fill(user.username);
  await fillSecret(page.getByLabel('密码', { exact: true }), password);
  const response = page.waitForResponse(entry => new URL(entry.url()).pathname === '/api/v1/auth/login' && entry.request().method() === 'POST');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await completeMfa(page.request, await response, user.username, page);
  await expect(page).toHaveURL(`${baseURL}/app/workbench`);
}

async function assertInbox(page: Page, visible: boolean) {
  const { reportNumber, taskId } = data!;
  const response = page.waitForResponse(entry => new URL(entry.url()).pathname === inboxApi && entry.request().method() === 'GET');
  await page.goto(inboxPath);
  const loaded = await response;
  expect(loaded.status()).toBe(200);
  const list: Schema['MyAssignedTaskPageDto'] = await loaded.json();
  if (visible) {
    expect(list.total).toBe(1);
    expect(list.items).toEqual([expect.objectContaining({ id: `WORKFLOW:${taskId}`, kind: 'WORKFLOW', title: reportNumber })]);
    await expect(page.getByRole('link', { name: reportNumber, exact: true })).toHaveAttribute('href', `${inboxPath}?workflow=${taskId}`);
  } else {
    expect(list).toEqual({ total: 0, items: [] });
    await expect(page.getByText('暂无待办', { exact: true })).toBeVisible();
    await expect(page.getByText(reportNumber, { exact: true })).toHaveCount(0);
  }
  const inbox = page.getByRole('region', { name: '我的待办', exact: true });
  for (const role of ['button', 'link', 'tab'] as const) await expect(inbox.getByRole(role, { name: publicClaim })).toHaveCount(0);
}

async function transfer(page: Page, taskId: string, assigneeUserId: string, expectedVersion: number) {
  const body: Schema['TaskTransferDto'] = { assigneeUserId, items: [{ id: taskId, expectedVersion }] };
  const saved = await positionWrite<Schema['TaskTransferResultDto'][]>(page.request, '/api/v1/tasks/transfer', 'POST', body, 201);
  expect(saved).toMatchObject([{ id: taskId, assigneeUserId, version: expectedVersion + 1 }]);
}

async function graphDetail(page: Page) {
  await page.goto(graphPath);
  const detail = page.getByRole('complementary', { name: '不良品台账', exact: true });
  await expect(detail.getByRole('heading', { name: '不良品台账', exact: true })).toBeVisible();
  return detail;
}

test('process brief requires explicit dispatch and withdraws list, detail and action access on reassignment', async ({ page, browser }) => {
  const { users: [first, peer], outsider, taskId, taskVersion, problemId, reportNumber } = data!;
  const peerContext = await browser.newContext({ baseURL });
  const peerPage = await peerContext.newPage();
  const detailApi = `${inboxApi}/workflow/${taskId}`;
  const actionApi = `${detailApi}/action`;
  try {
    await login(page, first);
    await login(peerPage, peer);
    await assertInbox(page, false);
    await assertInbox(peerPage, false);
    for (const handler of [page, peerPage]) {
      expect((await handler.request.get(detailApi)).status()).toBe(404);
      expect((await handler.request.get(`/api/v1/problem-index/${problemId}/workspace`)).status()).toBe(403);
    }
    expect((await peerPage.request.get('/api/v1/tasks')).status()).toBe(403);

    await transfer(page, taskId, first.id, taskVersion);
    await assertInbox(page, true);
    await assertInbox(peerPage, false);
    expect((await peerPage.request.get(detailApi)).status()).toBe(404);
    const outsideContext = await browser.newContext({ baseURL });
    try {
      const outsidePage = await outsideContext.newPage();
      await login(outsidePage, outsider);
      await assertInbox(outsidePage, false);
      expect((await outsidePage.request.get(detailApi)).status()).toBe(404);
    } finally {
      await outsideContext.close();
    }
    const detailResponse = page.waitForResponse(entry => new URL(entry.url()).pathname === detailApi && entry.request().method() === 'GET');
    await page.getByRole('link', { name: reportNumber, exact: true }).click();
    const opened = await detailResponse;
    expect(opened.status()).toBe(200);
    expect(await opened.headerValue('cache-control')).toBe('no-store');
    const original: Schema['AssignedWorkflowTaskDto'] = await opened.json();
    expect(original).toEqual({ id: taskId, reportNumber, nodeName: '浏览器简报办理', dueAt: null,
      expectedTaskVersion: expect.any(Number), expectedProblemVersion: expect.any(Number), actions: ['SUBMIT'] });
    await expect(page.getByRole('button', { name: /^提\s*交$/ })).toBeVisible();

    await transfer(page, taskId, peer.id, original.expectedTaskVersion);
    const staleAction: Schema['AssignedWorkflowActionDto'] = { action: 'SUBMIT', expectedTaskVersion: original.expectedTaskVersion,
      expectedProblemVersion: original.expectedProblemVersion };
    await positionWrite(page.request, actionApi, 'POST', staleAction, 404);
    await assertInbox(page, false);
    const deniedDetail = page.waitForResponse(entry => new URL(entry.url()).pathname === detailApi && entry.request().method() === 'GET');
    await page.goto(`${inboxPath}?workflow=${taskId}`);
    expect((await deniedDetail).status()).toBe(404);
    await expect(page.getByRole('region', { name: '我的待办', exact: true }).getByRole('alert')).toBeVisible();
    await expect(page.getByRole('heading', { name: reportNumber, exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^提\s*交$/ })).toHaveCount(0);

    await assertInbox(peerPage, true);
    expect((await peerPage.request.get(`/api/v1/problem-index/${problemId}/workspace`)).status()).toBe(403);
    await peerPage.getByRole('link', { name: reportNumber, exact: true }).click();
    await expect(peerPage.getByRole('heading', { name: reportNumber, exact: true })).toBeVisible();
    const submitted = peerPage.waitForResponse(entry => new URL(entry.url()).pathname === actionApi && entry.request().method() === 'POST');
    await peerPage.getByRole('button', { name: /^提\s*交$/ }).click();
    expect((await submitted).status()).toBe(200);
    await expect(peerPage.getByText('办理操作已确认', { exact: true })).toBeVisible();
    await assertInbox(peerPage, false);
    const detail = await graphDetail(peerPage);
    await expect(detail.getByRole('link', { name: '打开入口', exact: true })).toHaveAttribute('href', '/app/process-quality');
  } finally {
    await peerContext.close();
  }
});

async function assertDefaultMenu(navigation: Locator) {
  await expect(navigation.locator(':scope > a, :scope > div > button')).toHaveText(['综合工作台', '我的待办', '质量数据', '系统服务']);
  await expect(navigation.getByRole('link', { name: '我的待办', exact: true })).toHaveAttribute('href', inboxPath);
  for (const [group, label, href] of [['质量数据', '质量数据统计', '/app/quality-data'], ['系统服务', '个人账号', '/app/account']]) {
    const toggle = navigation.getByRole('button', { name: group, exact: true });
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    const submenu = navigation.getByRole('navigation', { name: `${group} 上下文菜单`, exact: true });
    await expect(submenu.getByRole('link')).toHaveText([label]);
    await expect(submenu.getByRole('link', { name: label, exact: true })).toHaveAttribute('href', href);
  }
}

test('no-grant internal user has only default desktop and mobile entries and a guide without a graph link', async ({ page }) => {
  const { outsider, outsideOrganizationId } = data!;
  await login(page, outsider);
  const permissions = await page.request.get('/api/v1/system/my-permissions');
  expect(permissions.status()).toBe(200);
  expect(await permissions.json()).toMatchObject({ organizationId: outsideOrganizationId, permissions: [] });
  await assertDefaultMenu(page.getByRole('navigation', { name: '内部领域导航', exact: true }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '打开导航', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: '业务导航', exact: true });
  await assertDefaultMenu(drawer.getByRole('navigation', { name: '内部领域导航', exact: true }));
  await drawer.getByRole('link', { name: '质量数据统计', exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}/app/quality-data`);
  await expect(page.getByText('暂无质量指标访问权限', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  const detail = await graphDetail(page);
  await expect(detail.getByText('当前账号无此入口权限', { exact: true })).toBeVisible();
  await detail.getByText('使用指南', { exact: true }).click();
  await expect(detail.getByText('适用岗位', { exact: true })).toBeVisible();
  await expect(detail.getByRole('link', { name: '打开入口', exact: true })).toHaveCount(0);
});

test('platform administrator can open protected entries and keeps a draft during a successful permission refresh', async ({ page }) => {
  await login(page, data!.administrator);
  const permissions = await page.request.get('/api/v1/system/my-permissions');
  expect(permissions.status()).toBe(200);
  expect(await permissions.json()).toMatchObject({ permissions: expect.arrayContaining(['problem-index:read', 'process-quality:defects:write']) });
  const navigation = page.getByRole('navigation', { name: '内部领域导航', exact: true });
  const quality = navigation.getByRole('button', { name: '质量数据', exact: true });
  if (await quality.getAttribute('aria-expanded') === 'false') await quality.click();
  await expect(navigation.getByRole('link', { name: '问题管理面板', exact: true })).toBeVisible();
  const detail = await graphDetail(page);
  await expect(detail.getByRole('link', { name: '打开入口', exact: true })).toHaveAttribute('href', '/app/process-quality');

  await page.goto('/app/process-quality');
  await page.getByRole('button', { name: '登记不良', exact: true }).click();
  const description = page.getByRole('dialog', { name: '登记不良', exact: true }).getByLabel('不良描述', { exact: true });
  await description.fill('Unsaved browser draft');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/system/my-permissions', async request => { await pending; await request.continue(); });
  try {
    await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', {
      key: 'qms:session-signal:v1', newValue: JSON.stringify({ signal: 'revalidate', nonce: 'inbox-e2e' }),
    })));
    await expect(page.getByText('正在核验页面权限', { exact: true })).toBeVisible();
    await expect(description).toBeHidden();
    await navigation.getByRole('link', { name: '综合工作台', exact: true }).click();
    const discard = page.getByRole('dialog', { name: '当前草稿尚未保存，继续将放弃修改。' });
    await expect(discard).toBeVisible();
    await discard.getByRole('button', { name: '继续编辑', exact: true }).click();
  } finally {
    release();
  }
  await expect(description).toHaveValue('Unsaved browser draft');
});
