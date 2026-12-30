import { expect, test, type Locator } from '@playwright/test';

async function checkGaps(group: Locator) {
  await expect.poll(() => group.evaluate(parent => {
    const blocks = Array.from(parent.children).filter(child => child.getClientRects().length);
    return blocks.length >= 3 && blocks.slice(1).every((child, i) =>
      Math.abs(child.getBoundingClientRect().top - blocks[i].getBoundingClientRect().bottom - 6) < 1);
  })).toBe(true);
}

for (const width of [1440, 390]) {
  test('detail, D4 and history layout at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/playwright/form-spacing.html');
    const basic = page.getByRole('region', { name: '基本信息' });
    const d4 = page.locator('#eight-d-example-D4');
    await expect(d4.locator('.attachment-panel')).toBeVisible();
    await checkGaps(d4);
    await checkGaps(basic);
    await basic.getByRole('button', { name: '切换提示' }).click();
    await checkGaps(basic);
    await page.getByRole('textbox', { name: '分析过程描述' }).focus();
    await expect(page.getByRole('textbox', { name: '分析过程描述' })).toBeFocused();
    await d4.screenshot({ path: info.outputPath('d4-' + width + '.png') });
    const updates = page.getByRole('region', { name: '更新记录' });
    await updates.getByRole('button', { name: '更新记录' }).press('Enter');
    await updates.getByRole('button', { name: '更改物料', expanded: false }).press('Space');
    await expect(updates).toContainText('位号从 R1 改为 R2');
    const log = page.getByRole('region', { name: '流程日志' });
    await expect(log).toContainText('位号从 R1 改为 R2');
    await expect(log.getByRole('button')).toHaveCount(0);
    for (const area of [updates, log]) {
      expect(await area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      const cells = await area.locator('tbody td').evaluateAll(elements => elements.map(cell => cell.clientWidth));
      expect(cells[1]).toBeGreaterThan(Math.max(cells[0], cells[2]));
    }
    await updates.screenshot({ path: info.outputPath('updates-' + width + '.png') });
    const incoming = page.getByRole('form', { name: '来料检验' });
    await checkGaps(incoming);
    await checkGaps(incoming.locator('.supplier-incoming-detail-section'));
    await page.goto('/playwright/form-spacing.html?readonly');
    await expect(d4.locator('.attachment-panel')).toBeVisible();
    await checkGaps(d4);
  });
}

test('tree fills the remaining height and scrolls inside the navigation', async ({ page }) => {
  await page.route('**/api/v1/organizations/tree?*', route => route.fulfill({ json: [] }));
  await page.goto('/playwright/form-spacing.html?tree');
  const tree = page.getByRole('complementary', { name: '组织架构导航' });
  const nav = tree.getByRole('navigation');
  await expect(nav).toBeVisible();
  for (const [width, height] of [[1440, 1000], [1024, 720], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => tree.evaluate(el => Math.abs(innerHeight - el.getBoundingClientRect().bottom))).toBeLessThanOrEqual(12);
    expect(await nav.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
    await nav.getByRole('button').last().focus();
    await expect.poll(() => nav.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  }
});

test('thumb travel follows the visible width after resize and keeps the header synchronized', async ({ page }) => {
  await page.goto('/playwright/ledger-fixture.html?sticky&short&pinned');
  const slider = page.getByRole('slider');
  const body = page.locator('.ant-table-body');
  const header = page.locator('.ant-table-header');
  for (const width of [1440, 390, 1650]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(slider).toBeVisible();
    await slider.press('Home');
    await expect.poll(() => body.evaluate(el => el.scrollLeft)).toBe(0);
    const box = (await slider.boundingBox())!;
    const { visible, total } = await body.evaluate(el => ({ visible: el.clientWidth, total: el.scrollWidth }));
    const thumb = Math.max(44, box.width * visible / total);
    const point = (fraction: number) => box.x + thumb / 2 + (box.width - thumb) * fraction;
    const center = box.y + box.height / 2;
    await page.mouse.move(point(0), center);
    await page.mouse.down();
    for (const fraction of [0.5, 1, 0]) {
      await page.mouse.move(point(fraction), center, { steps: 6 });
      const expected = (total - visible) * fraction;
      for (const area of [body, header]) {
        await expect.poll(() => area.evaluate((el, target) => Math.abs(el.scrollLeft - target), expected)).toBeLessThanOrEqual(fraction === 0.5 ? 5 : 2);
      }
    }
    await page.mouse.up();
  }
  await page.setViewportSize({ width: 2200, height: 844 });
  await expect(slider).toBeHidden();
});
