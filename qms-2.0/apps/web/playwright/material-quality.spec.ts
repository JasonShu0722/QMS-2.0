import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { completeMfa } from './mfa-login';
import { fillSecret } from './secret-input';

const baseUrl = process.env.QMS_ACCEPTANCE_BASE_URL ?? process.env.PLAYWRIGHT_BASE_URL;
const password = process.env.QMS_SEED_INTERNAL_PASSWORD;
if (!baseUrl || !password) throw new Error('Material quality acceptance requires the disposable live gateway and internal seed account.');

test('an authorized internal user opens the unified ledger and independent analysis', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByLabel('账号', { exact: true }).fill('local.internal');
  await fillSecret(page.getByLabel('密码', { exact: true }), password);
  const login = page.waitForResponse(response => response.url().endsWith('/api/v1/auth/login') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await completeMfa(context.request, await login, 'local.internal', page);
  await expect(page).toHaveURL(new URL('/app/workbench', baseUrl).href);

  const response = await context.request.get('/api/v1/auth/csrf');
  expect(response.ok()).toBe(true);
  const token = (await response.json()).csrfToken as string;
  const number = 'MAT-' + randomUUID().slice(0, 8);
  const description = '来料不良一元表浏览器验收 ' + randomUUID().slice(0, 8);
  const draft = await context.request.post('/api/v1/supplier-incoming/defects', {
    headers: { 'x-csrf-token': token, 'idempotency-key': randomUUID() },
    data: { oaNumber: number, defectDescription: description },
  });
  expect(draft.status()).toBe(201);
  await page.goto('/app/material-defects');
  const search = page.getByRole('searchbox', { name: '搜索物料不良台账' });
  await search.fill(description.slice(-8));
  await search.press('Enter');
  await expect(page.getByText('共 1 条', { exact: true })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: description });
  await expect(row).toContainText('草稿');
  await expect(row.getByText('来料不良', { exact: true })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /类型/ })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: /物料编码/ })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: '物料名称' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: '明细' })).toHaveCount(0);
  await row.getByRole('button', { name: description, exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(description);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('tab', { name: '问题清单（8D）' }).click();
  const reportSearch = page.getByRole('searchbox', { name: '搜索物料不良问题清单' });
  await reportSearch.fill(number);
  await reportSearch.press('Enter');
  const empty = page.getByText('未找到符合筛选条件的记录');
  const total = page.getByText('共 0 条', { exact: true });
  const columns = page.getByRole('button', { name: '列设置' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(empty).toBeInViewport();
    await expect(total).toBeVisible();
    await expect(columns).toBeVisible();
    const visibleEmpty = await empty.evaluate(element => {
      const placeholder = element.closest('td')!.getBoundingClientRect();
      const text = element.getBoundingClientRect();
      return text.top >= placeholder.top && text.bottom <= placeholder.bottom;
    });
    expect(visibleEmpty).toBe(true);
    if (width === 1280) {
      const countBox = (await total.boundingBox())!;
      const columnsBox = (await columns.boundingBox())!;
      expect(Math.abs(countBox.y + countBox.height / 2 - columnsBox.y - columnsBox.height / 2)).toBeLessThan(5);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto('/app/material-analysis');
  await expect(page.getByRole('combobox', { name: '解析视图' })).toBeVisible();
  await expect(page.getByText('暂无解析单')).toBeVisible();
});

test('process failure material actions follow the selected material and submit the saved context', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByLabel('账号', { exact: true }).fill('local.internal');
  await fillSecret(page.getByLabel('密码', { exact: true }), password);
  const login = page.waitForResponse(response => response.url().endsWith('/api/v1/auth/login') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await completeMfa(context.request, await login, 'local.internal', page);
  await expect(page).toHaveURL(new URL('/app/workbench', baseUrl).href);

  const csrf = await context.request.get('/api/v1/auth/csrf');
  expect(csrf.ok()).toBe(true);
  const token = (await csrf.json()).csrfToken as string;
  const post = (path: string, data: object) => context.request.post(path, { headers: { 'x-csrf-token': token, 'idempotency-key': randomUUID() }, data });
  const suffix = randomUUID().slice(0, 8);
  const supplierName = '解析供应商 ' + suffix;
  const supplier = await post('/api/v1/supplier-quality/profiles', { businessCode: suffix, displayName: supplierName });
  expect(supplier.status()).toBe(201);
  const { id: supplierProfileId } = await supplier.json();
  const traceCode = 'TRACE-' + suffix;
  const materialCodes = ['CAP-A-' + suffix, 'CAP-B-' + suffix];
  const source = await post('/api/v1/process-quality/defects', {
    occurredAt: '2026-12-19T08:00:00.000Z', factoryCode: 'FACTORY_1', productCode: 'AP-' + suffix,
    traceCode, description: '电容复测异常 ' + suffix, analysisProgress: '失效已确认', responsibilityCategory: 'MATERIAL',
    materials: materialCodes.map(materialCode => ({ materialCode, supplierProfileId, materialBatch: 'LOT-' + suffix })),
  });
  expect(source.status()).toBe(201);
  const { id: sourceId, materials } = await source.json();
  await page.goto('/app/process-quality?defectId=' + sourceId);
  const drawer = page.getByRole('dialog', { name: '不良品详情' });
  await expect(drawer.getByRole('button', { name: '失效物料维护' })).toBeVisible();
  await drawer.getByRole('button', { name: '责任判定' }).click();
  const responsibility = page.getByRole('dialog', { name: '责任判定' });
  await expect(responsibility.getByText('新增物料明细')).toHaveCount(0);
  await responsibility.getByRole('button', { name: '关闭' }).click();
  await drawer.getByRole('button', { name: '确认分析完成' }).click();
  const confirmation = page.getByRole('dialog', { name: '确认分析完成' });
  await confirmation.getByRole('button', { name: /^确\s*认$/ }).click();
  await expect(confirmation).toBeHidden();

  const button = drawer.getByRole('row').filter({ hasText: materialCodes[1] }).getByRole('button', { name: '发起物料解析 ' + materialCodes[1] });
  await button.click();
  const basic = page.getByRole('dialog', { name: '基础信息补充' });
  await expect(basic.getByText(materialCodes[1], { exact: true })).toBeVisible();
  await expect(basic.getByText(supplierName, { exact: true })).toBeVisible();
  await expect(basic.getByText(traceCode, { exact: true })).toBeVisible();
  await expect(basic.getByText(materialCodes[0], { exact: true })).toHaveCount(0);
  await basic.getByRole('button', { name: /^取\s*消$/ }).click();
  await expect(button).toBeFocused();
  await button.click();
  await basic.getByRole('combobox', { name: '责任 SQE' }).click();
  await page.locator('.ant-select-item-option-content').getByText('local.internal', { exact: true }).click({ timeout: 10000 });
  await basic.getByLabel('计划完成日期').fill(new Date(Date.now() + 86400000 * 7).toISOString().slice(0, 10));
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/material-analysis' && response.request().method() === 'POST');
  await basic.getByRole('button', { name: '提交申请' }).click();
  const result = await created;
  expect(result.status()).toBe(201);
  expect(await result.json()).toMatchObject({ sourceId, materialId: materials[1].id, materialCode: materialCodes[1] });
  await expect(page).toHaveURL(url => url.pathname === '/app/material-analysis' && url.searchParams.has('id'));
});
