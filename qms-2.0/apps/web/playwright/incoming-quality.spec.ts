import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { components } from '@qms/contracts';
import { completeMfa } from './mfa-login';
import { fillSecret } from './secret-input';
import { positionRead, positionWrite } from './position-fixture';

const base = new URL(process.env.QMS_ACCEPTANCE_BASE_URL ?? 'http://invalid.invalid');
const databaseUrl = process.env.DATABASE_URL!;
const password = process.env.QMS_SEED_INTERNAL_PASSWORD;
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || !password
  || process.env.QMS_ACCEPTANCE_DISPOSABLE_DATABASE !== 'true' || process.env.QMS_DISPOSABLE_TEST_DB !== 'true') {
  throw new Error('Incoming quality acceptance requires an isolated gateway and fresh seed account.');
}

const requireApi = createRequire(new URL('../../api/package.json', import.meta.url));
const { PrismaPg } = requireApi('@prisma/adapter-pg');
const { PrismaClient } = await import('../../api/dist/generated/prisma/client.js');
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
let fixtureGrant: { roleId: string; permissionId: string } | undefined;
test.afterAll(async () => {
  try { if (fixtureGrant) await prisma.rolePermission.deleteMany({ where: fixtureGrant }); }
  finally { await prisma.$disconnect(); }
});

test('opens customer and incoming quality ledgers under a real internal session at desktop and mobile widths', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByLabel('账号', { exact: true }).fill('local.internal');
  await fillSecret(page.getByLabel('密码', { exact: true }), password);
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/login' && response.request().method() === 'POST');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await completeMfa(page.request, await pending, 'local.internal', page);
  await expect(page).toHaveURL(/\/app\/workbench$/);

  await page.goto('/app/supplier-incoming/key-materials');
  await expect(page.locator('#main-content').getByText('无权访问此页面', { exact: true })).toBeVisible();
  expect((await page.request.get('/api/v1/supplier-incoming/key-material-requirements')).status()).toBe(403);
  const { user } = await positionRead<components['schemas']['SessionResponseDto']>(page.request, '/api/v1/auth/session');
  const { roleId } = await prisma.userRole.findFirstOrThrow({ where: { userId: user.id, organizationId: user.organizationId, role: { code: 'LOCAL_MEMBER' } } });
  const { id: permissionId } = await prisma.permission.findUniqueOrThrow({ where: { code: 'platform:admin' } });
  await prisma.rolePermission.create({ data: { roleId, permissionId } });
  fixtureGrant = { roleId, permissionId };

  for (const width of [1440, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: 760 });
    for (const [path, title] of [
      ['/app/customer-quality', '客诉台账'],
      ['/app/customer-quality/problems', '客诉问题跟进'],
      ['/app/supplier-quality', '供应商问题台账'],
      ['/app/supplier-incoming', '来料检验台账'],
      ['/app/supplier-incoming/key-materials', '重点物料检查'],
      ['/app/supplier-incoming/defects', '来料不良台账'],
      ['/app/supplier-incoming/problems', '来料问题跟进'],
    ]) {
      await page.goto(path);
      const main = page.locator('#main-content');
      await expect(main.getByRole('heading', { name: title, exact: true })).toBeAttached();
      await expect(main.getByText('无权访问此页面', { exact: true })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
      if (!path.endsWith('/problems')) {
        const headings = main.locator('thead th > .qms-ledger__heading');
        await expect(headings.first()).toBeAttached();
        await expect.poll(() => headings.evaluateAll(elements => elements.flatMap(heading => {
          const cell = heading.parentElement!.getBoundingClientRect();
          const group = heading.querySelector('.process-quality-filter-title');
          const title = group?.querySelector('span') ?? heading.querySelector('.qms-ledger__title')!;
          const text = document.createRange();
          text.selectNodeContents(title);
          const bounds = text.getBoundingClientRect();
          const button = group?.querySelector('button')?.getBoundingClientRect();
          const centerOffset = (bounds.left + bounds.right - cell.left - cell.right) / 2;
          const overlaps = !!button && button.left < bounds.right && button.right > bounds.left
            && button.top < bounds.bottom && button.bottom > bounds.top;
          return Math.abs(centerOffset) > 1.5 || overlaps ? [{ title: title.textContent, centerOffset, overlaps }] : [];
        })), `${title} at ${width}px`).toEqual([]);
      }
    }
  }

  await page.setViewportSize({ width: 1440, height: 760 });
  await page.goto('/app/customer-quality');
  const main = page.locator('#main-content');
  await expect(main.getByRole('button', { name: '人工登记客诉' })).toBeVisible();
  await expect(main.getByText('客户主数据', { exact: true })).toHaveCount(0);
  await expect(main.getByRole('button', { name: '复制为供应商草稿' })).toHaveCount(0);

  const materialCode = `BROWSER-IQ-${randomUUID().slice(0, 8)}`;
  const materialName = `来料验收物料 ${materialCode}`;
  const businessCode = `BROWSER-SUP-${randomUUID().slice(0, 8)}`;
  const displayName = `来料验收供应商 ${businessCode}`;
  await positionWrite(page.request, '/api/v1/material-masters', 'POST', { materialCode, materialName }, 201);
  const supplier = await positionWrite<components['schemas']['SupplierProfileDto']>(page.request, '/api/v1/supplier-quality/profiles', 'POST', { businessCode, displayName }, 201);
  await page.goto('/app/supplier-incoming/defects');
  await main.getByRole('button', { name: '登记来料不良', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '登记来料不良' });
  const supplierPicker = editor.getByRole('combobox', { name: '供应商', exact: true });
  await supplierPicker.fill(businessCode);
  await expect(page.getByRole('option', { name: `${businessCode} · ${displayName}` })).toBeAttached();
  await supplierPicker.press('Enter');
  const materialPicker = editor.getByRole('combobox', { name: '物料编码' });
  await materialPicker.fill(materialCode);
  await expect(page.getByRole('option', { name: `${materialCode} · ${materialName}` })).toBeAttached();
  await materialPicker.press('Enter');
  await expect(editor.getByLabel('物料名称', { exact: true })).toHaveValue(materialName);
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/supplier-incoming/defects' && response.request().method() === 'POST');
  await editor.getByRole('button', { name: '保存草稿', exact: true }).click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect(await response.json()).toMatchObject({ materialCode, materialName, profileId: supplier.id, supplierName: displayName, supplierBusinessCode: businessCode });
});
