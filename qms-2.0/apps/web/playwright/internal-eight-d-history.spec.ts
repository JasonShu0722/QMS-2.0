import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { completeMfa } from './mfa-login';
import { fillSecret } from './secret-input';

type Fixture = {
  domain: 'customer-quality' | 'new-product-quality';
  organizationId: string;
  problemId: string;
  sectionName: string;
  password: string;
  people: Record<'owner' | 'professional', { id: string; username: string; name: string }>;
};

for (const domain of ['customer-quality', 'new-product-quality'] as const) {
  test(domain + ' shows readable responsibility and workflow history', async ({ page }) => {
    test.setTimeout(120_000);
    const fixturePath = process.env.QMS_EIGHT_D_HISTORY_FIXTURE;
    const baseUrl = process.env.QMS_ACCEPTANCE_BASE_URL;
    if (!fixturePath || !baseUrl || new URL(baseUrl).hostname !== '127.0.0.1' || process.env.QMS_DISPOSABLE_TEST_DB !== 'true') {
      throw new Error('8D history acceptance requires an isolated local fixture and gateway.');
    }
    const fixture = (JSON.parse(readFileSync(fixturePath, 'utf8')) as Fixture[]).find(item => item.domain === domain);
    if (!fixture) throw new Error('No disposable fixture for ' + domain);
    const { owner, professional } = fixture.people;
    await page.goto('/login');
    await page.getByLabel('账号', { exact: true }).fill(owner.username);
    await fillSecret(page.getByLabel('密码', { exact: true }), fixture.password);
    const login = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/login' && response.request().method() === 'POST');
    await page.getByRole('button', { name: '登录', exact: true }).click();
    await completeMfa(page.request, await login, owner.username, page);
    await expect(page).toHaveURL(/\/app\/workbench$/);
    await page.goto('/app/problem-workspace/' + fixture.problemId);

    await page.getByRole('button', { name: '责任与计划', exact: true }).click();
    const plans = page.getByRole('dialog', { name: '责任与计划' });
    await expect(plans).toContainText(owner.name);
    await expect(plans).toContainText(professional.name);
    await expect(plans).toContainText(fixture.sectionName);
    await expect(plans).not.toContainText(owner.id);
    await expect(plans).not.toContainText(professional.id);
    await expect(plans.getByRole('table', { name: '计划与实际' })).toBeVisible();
    await plans.getByRole('button', { name: '关闭', exact: true }).click();

    const pathname = '/api/v1/' + domain + '/eight-d/' + fixture.problemId + '/flow-records';
    const response = page.waitForResponse(result => new URL(result.url()).pathname === pathname);
    await page.getByRole('button', { name: '流程日志', exact: true }).click();
    expect((await response).status()).toBe(200);
    const log = page.getByRole('dialog', { name: '流程日志' });
    const table = log.getByRole('table', { name: '流程记录' });
    await expect(table.getByRole('columnheader')).toHaveText(['时间', '更新内容', '更新人']);
    await expect(table).toContainText(domain === 'customer-quality' ? '发起客诉 8D' : '发起新品 8D');
    await expect(table).toContainText(professional.name);
    await expect(log).not.toContainText(/WORKFLOW_STARTED|PROBLEM_INDEX_CREATED|审计轨迹|轮次历史|刷新轨迹|关闭职责待办/);
    const date = table.locator('time').first();
    await expect(date).toHaveText(/^\d{4}-\d{2}-\d{2}$/);
    await date.hover();
    await expect(page.getByRole('tooltip').filter({ hasText: /^\d{2}:\d{2}:\d{2}$/ })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 860 });
    await expect(table).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  });
}
