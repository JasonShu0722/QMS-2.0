import { expect, test, type Locator } from '@playwright/test';

function measureFields(details: Locator) {
  return details.evaluate(grid => {
    const bounds = grid.getBoundingClientRect();
    const center = (element: Element) => {
      const { top, height } = element.getBoundingClientRect();
      return top + height / 2;
    };
    return {
      overflow: grid.scrollWidth - grid.clientWidth,
      fields: Array.from(grid.children, field => {
        const { left, right, top, height } = field.getBoundingClientRect();
        const label = field.querySelector('dt')!;
        const value = field.querySelector('dd')!;
        const separator = getComputedStyle(field, '::before');
        return {
          label: label.textContent,
          left: left - bounds.left,
          right: bounds.right - right,
          top,
          height,
          centerOffset: Math.abs(center(label) - center(value)),
          controlOffset: Math.max(0, ...Array.from(value.querySelectorAll('.ant-switch, .ant-btn, .ant-tag'), control => Math.abs(center(label) - center(control)))),
          starts: separator.borderInlineStartWidth,
          tops: separator.borderBlockStartWidth,
        };
      }),
    };
  });
}

test('detail rows stay centered and span the available width across switches, text and optional fields', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 820 });
  await page.goto('/playwright/ledger-fixture.html?detail');
  const details = page.getByRole('region', { name: '复合详情' }).locator('dl');
  await expect(details.getByRole('switch')).toBeVisible();
  const wide = await measureFields(details);
  const [, switchField, tagField, longField, wideField, finalField] = wide.fields;
  expect(switchField.top).toBe(tagField.top);
  expect(switchField.right).toBeGreaterThan(100);
  for (const field of [longField, wideField, finalField]) {
    expect(field.left).toBe(1);
    expect(field.right).toBe(1);
  }
  expect(longField.height).toBeGreaterThan(32);

  await page.getByRole('button', { name: '切换可选字段' }).click();
  const withoutOptional = await measureFields(details);
  expect(withoutOptional.fields.find(field => field.label === '是否启动客诉解析')?.right).toBe(1);

  for (const width of [960, 610, 390, 320]) {
    await page.setViewportSize({ width, height: 820 });
    const result = await measureFields(details);
    expect(result.overflow).toBeLessThanOrEqual(1);
    for (const field of result.fields) {
      expect(field.height, String(width) + 'px ' + field.label + ' uses the detail row minimum').toBeGreaterThanOrEqual(32);
      expect(field.centerOffset, String(width) + 'px ' + field.label + ' centers label and value').toBeLessThanOrEqual(1);
      if (field.height <= 34) expect(field.controlOffset).toBeLessThanOrEqual(3);
      expect(field.starts).toBe('1px');
      expect(field.tops).toBe('1px');
      if (width < 640) {
        expect(field.left).toBe(1);
        expect(field.right).toBe(1);
      }
    }
  }
});

test('bordered descriptions keep native column spans and the shared detail row minimum', async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 820 });
  await page.goto('/playwright/ledger-fixture.html?detail');
  const detail = page.getByRole('region', { name: '边框描述' });
  await expect(detail.getByText('解析中')).toBeVisible();
  const cells = await detail.locator('tr').last().locator('th, td').evaluateAll(elements => elements.map(item => ({
    height: item.getBoundingClientRect().height,
    align: getComputedStyle(item).verticalAlign,
    span: (item as HTMLTableCellElement).colSpan,
  })));
  expect(cells.map(({ align, span }) => ({ align, span }))).toEqual([{ align: 'middle', span: 1 }, { align: 'middle', span: 3 }]);
  expect(cells.every(({ height }) => height >= 32)).toBe(true);
});

test('detail history uses borders on real cells and keeps the empty row full width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 820 });
  await page.goto('/playwright/ledger-fixture.html?detail');
  const table = page.getByRole('region', { name: '更新记录' }).getByRole('table');
  const cells = table.locator('tbody td');
  await expect(cells).toHaveCount(3);
  expect(await cells.evaluateAll(elements => elements.map(cell => {
    const style = getComputedStyle(cell);
    return [style.borderLeftWidth, style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.verticalAlign];
  }))).toEqual(Array.from({ length: 3 }, () => ['1px', '1px', '1px', '1px', 'middle']));
  await page.getByRole('button', { name: '切换可选字段' }).click();
  await expect(cells).toHaveCount(1);
  await expect(cells.getByText('暂无更新', { exact: true })).toBeVisible();
  await expect(cells).toHaveAttribute('colspan', '3');
  expect((await cells.boundingBox())!.width).toBeCloseTo((await table.boundingBox())!.width, -0.5);
  expect((await cells.boundingBox())!.height).toBeGreaterThanOrEqual(32);
});
