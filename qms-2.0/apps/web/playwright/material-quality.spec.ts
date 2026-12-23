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
  const draft = await context.request.post('/api/v1/supplier-incoming/defects', {
    headers: { 'x-csrf-token': token, 'idempotency-key': randomUUID() },
    data: { oaNumber: number, defectDescription: '来料不良一元表浏览器验收' },
  });
  expect(draft.status()).toBe(201);
  await page.goto('/app/material-defects');
  const row = page.getByRole('row').filter({ hasText: number });
  await expect(row).toContainText('草稿');
  await expect(row).toContainText('来料');
  await row.getByRole('button', { name: number, exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('来料不良一元表浏览器验收');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('tab', { name: '问题清单（8D）' }).click();
  await expect(page.getByText('暂无关联 8D')).toBeVisible();

  await page.goto('/app/material-analysis');
  await expect(page.getByRole('combobox', { name: '解析视图' })).toBeVisible();
  await expect(page.getByText('暂无解析单')).toBeVisible();
});
