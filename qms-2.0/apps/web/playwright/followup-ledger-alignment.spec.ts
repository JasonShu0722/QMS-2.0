import { expect, test, type Locator } from '@playwright/test';

const organizationId = '11111111-1111-4111-8111-111111111111';
const problemId = '22222222-2222-4222-8222-222222222222';
const permissions = ['problem-index:read', 'process-quality:issues:read', 'process-quality:defects:read', 'customer-quality:complaints:read', 'customer-quality:issues:read', 'new-product-quality:projects:read', 'new-product-quality:issues:read', 'supplier-incoming:defects:read', 'supplier-quality:issues:read'];
const routes = [
  ['/app/process-quality/problems', '/api/v1/problem-index/process-followup', 'process-quality'],
  ['/app/customer-quality/problems', '/api/v1/problem-index/customer-followup', 'customer-quality'],
  ['/app/new-product-quality/problems', '/api/v1/problem-index', 'new-product-quality'],
  ['/app/supplier-incoming/problems', '/api/v1/supplier-incoming/problems', 'supplier-quality'],
] as const;

async function measure(table: Locator) {
  return table.evaluate(root => {
    const headers = Array.from(root.querySelectorAll('thead th:not(.ant-table-cell-scrollbar)'));
    const rows = Array.from(root.querySelectorAll<HTMLTableRowElement>('tbody tr[data-row-key]'));
    const centerError = (cell: Element) => {
      const bounds = cell.getBoundingClientRect();
      const control = cell.querySelector('input[type=checkbox]')!.getBoundingClientRect();
      return { x: bounds.left + bounds.width / 2 - control.left - control.width / 2, y: bounds.top + bounds.height / 2 - control.top - control.height / 2 };
    };
    const rects = headers.map(cell => cell.getBoundingClientRect());
    const edgeErrors = rows.flatMap(row => Array.from(row.cells, (cell, index) => {
      const bounds = cell.getBoundingClientRect();
      return Math.max(Math.abs(bounds.left - rects[index].left), Math.abs(bounds.right - rects[index].right));
    }));
    const selectionCells = [headers[0], ...rows.map(row => row.firstElementChild!)];
    const centers = selectionCells.map(centerError);
    return { edgeError: Math.max(...edgeErrors), centerError: Math.max(...centers.flatMap(({ x, y }) => [Math.abs(x), Math.abs(y)])), centers, width: rects[0].width, headerHeight: rects[0].height, pageOverflow: document.documentElement.scrollWidth - innerWidth, left: rects[0].left };
  });
}

for (const [path, list, domainCode] of routes) {
  test(`follow-up table aligns with visible selection at ${path}`, async ({ page }) => {
    let allowed = true;
    let empty = false;
    let multi = false;
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      const endpoint = url.pathname;
      const report = { id: problemId, problemIndexId: problemId, reportNumber: 'ZX8D-TEST-001', organizationId, domainCode, title: '测试问题', status: 'IN_PROGRESS', stage: 'ANALYSIS', severity: 'MEDIUM', version: 2, createdAt: '2026-12-08T00:00:00Z', updatedAt: '2026-12-08T00:00:00Z', summary: { title: '测试问题', description: '测试说明' } };
      const paged = { items: [], total: 0, page: 1, pageSize: 20, statusCounts: [] };
      let json: unknown = paged;
      if (endpoint.endsWith('/auth/session')) json = { user: { id: 'actor', organizationId, accountType: 'INTERNAL' }, landingPath: '/app/workbench', securityState: 'AUTHENTICATED' };
      else if (endpoint.endsWith('/system/my-permissions') || endpoint.endsWith('/system/permissions')) json = { organizationId, permissions };
      else if (endpoint.endsWith('/followup-deletion-capability')) json = { organizationId, allowed };
      else if (endpoint === list && !empty) {
        const current = Number(url.searchParams.get('page') ?? 1);
        const second = { ...report, id: organizationId, problemIndexId: organizationId, reportNumber: 'ZX8D-TEST-002' };
        json = { ...paged, page: current, items: multi ? current > 1 ? [second] : [report, second] : [report], total: multi ? 21 : 1 };
      }
      await route.fulfill({ json });
    });
    await page.goto(path);
    const table = page.locator('.qms-ledger');
    const selectAll = table.getByRole('checkbox', { name: '选择当前页', exact: true });
    await expect(selectAll).toBeEnabled();
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: 850 });
      await expect(async () => {
        const geometry = await measure(table);
        expect(geometry.width, `selection width at ${width}`).toBeCloseTo(40, 0);
        expect(geometry.headerHeight, `header height at ${width}`).toBeLessThanOrEqual(49);
        expect(geometry.edgeError, `column boundaries at ${width}`).toBeLessThanOrEqual(1);
        expect(geometry.centerError, `checkbox alignment at ${width}, ${JSON.stringify(geometry.centers)}`).toBeLessThanOrEqual(1);
        expect(geometry.pageOverflow, `page overflow at ${width}`).toBeLessThanOrEqual(1);
      }).toPass({ timeout: 2000 });
      if (width <= 390) {
        const before = await measure(table);
        const scroller = table.getByRole('slider', { name: '横向滚动台账' });
        await scroller.press('End');
        await expect.poll(async () => (await measure(table)).edgeError).toBeLessThanOrEqual(1);
        expect(Math.abs((await measure(table)).left - before.left)).toBeLessThanOrEqual(1);
        await scroller.press('Home');
      }
    }
    await selectAll.check();
    await expect(table.getByRole('checkbox', { name: '选择 ZX8D-TEST-001' })).toBeChecked();
    await selectAll.uncheck();
    await expect(table.getByRole('checkbox', { name: '选择 ZX8D-TEST-001' })).not.toBeChecked();
    await page.setViewportSize({ width: 1440, height: 900 });
    multi = true;
    await page.reload();
    await expect(table.locator('tbody tr[data-row-key]')).toHaveCount(2);
    await table.getByRole('checkbox', { name: '选择 ZX8D-TEST-001' }).check();
    await expect(selectAll).toHaveAttribute('aria-checked', 'mixed');
    const resize = table.getByRole('separator', { name: '调整列宽 报告编号', exact: true });
    const initialWidth = Number(await resize.getAttribute('aria-valuenow'));
    await resize.press('ArrowRight');
    await expect(resize).toHaveAttribute('aria-valuenow', String(initialWidth + 10));
    await expect.poll(async () => (await measure(table)).edgeError).toBeLessThanOrEqual(1);
    await table.locator('.ant-pagination-next').click();
    await expect(table.locator('tbody tr[data-row-key]')).toHaveCount(1);
    await expect(table.getByRole('link', { name: 'ZX8D-TEST-002' })).toBeVisible();
    await expect(selectAll).not.toBeChecked();
    empty = true;
    await page.reload();
    await expect(selectAll).toBeDisabled();
    await expect(table.locator('tbody tr[data-row-key]')).toHaveCount(0);
    empty = false;
    allowed = false;
    await page.reload();
    await expect(table.getByRole('link', { name: 'ZX8D-TEST-001' })).toBeVisible();
    await expect(selectAll).toHaveCount(0);
  });
}
