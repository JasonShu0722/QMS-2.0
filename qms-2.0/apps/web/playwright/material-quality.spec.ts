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
  const dateHeader = page.getByRole('columnheader', { name: /问题日期/ });
  const typeHeader = page.getByRole('columnheader', { name: /类型/ });
  const headerBg = await typeHeader.evaluate(element => getComputedStyle(element).backgroundColor);
  for (const [direction, ariaSort] of [['asc', 'ascending'], ['desc', 'descending'], [null, null]] as const) {
    const request = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/v1/material-defects/ledger' && url.searchParams.get('sortDirection') === direction;
    });
    await dateHeader.click({ position: { x: 6, y: 10 } });
    expect((await request).ok()).toBe(true);
    await expect.poll(() => dateHeader.getAttribute('aria-sort')).toBe(ariaSort);
    await expect.poll(() => dateHeader.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(headerBg);
  }
  const dateFilter = dateHeader.getByRole('button', { name: '按问题日期筛选' });
  await dateFilter.press('Enter');
  const datePanel = page.getByRole('dialog', { name: '台账筛选' });
  await expect(datePanel).toBeVisible();
  expect(await dateHeader.getAttribute('aria-sort')).toBeNull();
  await page.keyboard.press('Escape');
  await expect(datePanel).toBeHidden();
  await expect(dateFilter).toBeFocused();
  const assertFilterSpacing = async () => {
    const anchor = page.getByRole('button', { name: '筛选', exact: true });
    await anchor.click();
    const panel = page.getByRole('dialog', { name: '台账筛选' });
    const mode = panel.getByRole('combobox', { name: '匹配方式' });
    await expect(mode).toBeFocused();
    const labelBox = (await panel.getByText('匹配方式', { exact: true }).boundingBox())!;
    const controlBox = (await mode.boundingBox())!;
    expect(controlBox.x - labelBox.x - labelBox.width).toBeGreaterThanOrEqual(6);
    await expect(panel.getByRole('button', { name: '应用筛选' })).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(anchor).toBeFocused();
  };
  await assertFilterSpacing();
  await row.getByRole('button', { name: description, exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText(description);
  await expect(page.getByRole('dialog').getByRole('button', { name: /发起物料解析|确认分析完成/ })).toHaveCount(0);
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
    await assertFilterSpacing();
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
  const traceCode = 'TRACE-' + suffix;
  const materialCodes = ['CAP-A-' + suffix, 'CAP-B-' + suffix];
  const source = await post('/api/v1/process-quality/defects', {
    occurredAt: '2026-12-19T08:00:00.000Z', factoryCode: 'FACTORY_1', productCode: 'AP-' + suffix,
    traceCode, description: '电容复测异常 ' + suffix,
    materials: materialCodes.map(materialCode => ({ materialCode })),
  });
  expect(source.status(), await source.text()).toBe(201);
  const { id: sourceId, materials } = await source.json();
  await page.goto('/app/process-quality?defectId=' + sourceId);
  const drawer = page.getByRole('dialog', { name: '不良品详情' });
  await expect(drawer.getByRole('button', { name: '失效物料维护' })).toBeVisible();
  await drawer.getByRole('button', { name: '责任判定' }).click();
  const responsibility = page.getByRole('dialog', { name: '责任判定' });
  await expect(responsibility.getByText('新增物料明细')).toHaveCount(0);
  await responsibility.getByRole('button', { name: '关闭' }).click();
  const button = drawer.locator('.process-material-card').filter({ hasText: materialCodes[1] }).getByRole('button', { name: '发起物料解析 ' + materialCodes[1] });
  const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/material-analysis' && response.request().method() === 'POST');
  await button.click();
  await page.getByRole('button', {name: '确认发起'}).click();
  const result = await created;
  expect(result.status()).toBe(201);
  const analysis = await result.json();
  expect(analysis).toMatchObject({ sourceId, materialId: materials[1].id, materialCode: materialCodes[1], status: 'PENDING',
    assigneeUserId: null, dueOn: null, number: expect.stringMatching(/^ZX-MFA-\d{8}$/) });
  await expect(page).toHaveURL(url => url.pathname === '/app/material-analysis' && url.searchParams.get('id') === analysis.id);
  const analysisDetail = page.getByRole('dialog', { name: analysis.number });
  await expect(analysisDetail.getByText('责任 SQE', { exact: true })).toBeVisible();
  await expect(analysisDetail.getByText('待解析', { exact: true })).toBeVisible();
  await expect(analysisDetail.getByRole('button', { name: '配置责任 SQE' })).toBeVisible();
  await expect(analysisDetail.getByRole('button', { name: /^(认领|受理)$/ })).toHaveCount(0);
  await expect(analysisDetail).not.toContainText(sourceId);
});

test('the complaint switch controls visibility while preserving the original FA record', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByLabel('账号', { exact: true }).fill('local.internal');
  await fillSecret(page.getByLabel('密码', { exact: true }), password);
  const login = page.waitForResponse(response => response.url().endsWith('/api/v1/auth/login') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await completeMfa(context.request, await login, 'local.internal', page);
  const csrf = await context.request.get('/api/v1/auth/csrf');
  const response = await context.request.post('/api/v1/customer-quality/ledger/import/commit', {
    headers: { 'x-csrf-token': (await csrf.json()).csrfToken, 'idempotency-key': randomUUID() },
    data: { mode: 'CONTINUE', rows: [{ rowNumber: 1, action: 'ADD', fields: { complaintType: 'AFTER_SALES', defectDescription: 'FA 浏览器验收 ' + randomUUID(), quantity: 2, mileage: 60000 } }] },
  });
  expect(response.status()).toBe(201);
  const { id, complaintNumber } = (await response.json()).items[0].record;
  const faNumber = complaintNumber.replace('ZX-RMA-', 'ZX-FA-');
  expect(complaintNumber).toMatch(/^ZX-RMA-\d{8}$/);
  await page.goto('/app/customer-quality');
  await page.getByRole('button', { name: '人工登记客诉' }).click();
  const registration = page.getByRole('dialog', { name: '人工登记客诉' });
  const registrationSwitch = registration.getByRole('switch', { name: '是否启动客诉解析' });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(registrationSwitch).toHaveAttribute('aria-checked', 'false');
    const geometry = await registrationSwitch.evaluate(element => {
      const track = element.getBoundingClientRect();
      const field = element.parentElement!.getBoundingClientRect();
      return { width: track.width, startGap: Math.abs(track.left - field.left), fieldWidth: field.width };
    });
    expect(geometry.width).toBeLessThan(72);
    expect(geometry.width).toBeLessThan(geometry.fieldWidth);
    expect(geometry.startGap).toBeLessThanOrEqual(4);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await registration.getByRole('button', { name: /取\s*消/ }).click();
  await page.goto('/app/customer-quality?complaintId=' + id);
  const rma = page.getByRole('dialog', { name: '客诉详情' });
  const fa = page.getByRole('dialog', { name: '客诉解析详情' });
  let started = false;
  const saveSwitch = async (enabled: boolean) => {
    const control = rma.getByRole('region', { name: '基本信息' }).getByRole('switch', { name: '是否启动客诉解析' });
    await expect(control).toHaveAttribute('aria-checked', String(!enabled));
    const saved = page.waitForResponse(result => new URL(result.url()).pathname === '/api/v1/customer-quality/ledger/' + id && result.request().method() === 'PUT');
    await control.click();
    const dialog = page.getByRole('dialog', { name: '启动客诉解析', exact: true });
    if (enabled && !started) {
      await expect(dialog).toBeVisible();
      const start = dialog.getByRole('button', { name: /^启\s*动$/ });
      await expect(start).toBeDisabled();
      await dialog.getByRole('combobox', { name: 'FAE 解析人员' }).click();
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').first().click();
      await dialog.getByLabel('要求完成日期', { exact: true }).fill('2026-12-31');
      await start.click();
      started = true;
    } else await expect(dialog).toHaveCount(0);
    expect((await saved).ok()).toBe(true);
    await expect(control).toHaveAttribute('aria-checked', String(enabled));
  };
  await expect(rma.getByRole('region', { name: '基本信息' })).toContainText('是否启动客诉解析');
  await expect(rma.getByRole('region', { name: '旧件物流跟进' })).toContainText('收件日期');
  await saveSwitch(true);
  const historyToggle = rma.getByRole('button', { name: '更新记录', exact: true });
  await expect(historyToggle).toHaveAttribute('aria-expanded', 'false');
  await historyToggle.click();
  const history = rma.getByRole('table', { name: '更新记录' });
  const recordToggle = history.getByRole('button').first();
  await expect(recordToggle).toHaveAttribute('aria-expanded', 'false');
  await recordToggle.press('Enter');
  await expect(history).toContainText('要求完成日期');
  const updateDate = history.locator('time').first();
  await expect(updateDate).toHaveText(/^\d{4}-\d{2}-\d{2}$/);
  await updateDate.hover();
  await expect(page.getByRole('tooltip').filter({ hasText: /^\d{2}:\d{2}:\d{2}$/ })).toBeVisible();
  await historyToggle.click();
  await expect(history).toBeHidden();
  const headers = page.locator('thead tr').first().getByRole('columnheader');
  await expect(headers.nth(1)).toHaveText('客诉单号');
  await expect(page.getByRole('columnheader', { name: 'FA 单号' })).toHaveCount(0);
  await rma.getByRole('link', { name: '查看客诉解析' }).click();
  await expect(fa.getByText(faNumber, { exact: true })).toBeVisible();
  await expect(fa.getByText('待解析', { exact: true })).toBeVisible();
  await expect(fa.getByText('2026-12-31')).toBeVisible();
  await expect(fa.getByText('解析优先级')).toHaveCount(0);
  await expect(fa.getByRole('button', { name: '更新记录' })).toHaveAttribute('aria-expanded', 'false');
  await expect(fa.getByRole('button', { name: '关闭客诉解析' })).toHaveCount(0);
  await expect(headers.nth(1)).toHaveText('FA 单号');
  await expect(page.getByRole('columnheader', { name: '客诉单号' })).toHaveCount(0);
  await page.goto('/app/customer-quality?complaintId=' + id);
  await saveSwitch(false);
  await page.goto('/app/customer-quality/analyses');
  const search = page.getByRole('searchbox', { name: '搜索客诉' });
  await search.fill(faNumber);
  await search.press('Enter');
  await expect(page.getByText('暂无符合条件的客诉解析')).toBeVisible();
  await page.goto('/app/customer-quality?complaintId=' + id);
  await saveSwitch(true);
  await rma.getByRole('link', { name: '查看客诉解析' }).click();
  await expect(fa.getByText(faNumber, { exact: true })).toBeVisible();
});

test('the problem board uses the ledger filter and toolbar within the active organization', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.goto('/login');
  await page.getByLabel('账号', { exact: true }).fill('local.internal');
  await fillSecret(page.getByLabel('密码', { exact: true }), password);
  const login = page.waitForResponse(response => response.url().endsWith('/api/v1/auth/login') && response.request().method() === 'POST');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await completeMfa(context.request, await login, 'local.internal', page);
  await page.goto('/app/problem-center');
  const toolbar = page.getByRole('group', { name: '台账工具栏' });
  await expect(toolbar.getByRole('searchbox', { name: '搜索报告编号或问题标题' })).toBeVisible();
  await expect(page.getByRole('button', { name: '切换组织' })).toHaveCount(0);
  const filter = toolbar.getByRole('button', { name: '筛选条件', exact: true });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 840 });
    await expect(filter).toBeEnabled();
    await filter.click();
    const panel = page.getByRole('dialog', { name: '筛选面板' });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('button', { name: '应用筛选' })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await panel.getByRole('button', { name: '关闭筛选' }).click();
    await expect(panel).toBeHidden();
  }
  await toolbar.getByRole('button', { name: '保存视图' }).click();
  await expect(page.getByRole('dialog', { name: '保存视图' }).getByLabel('视图名称')).toBeVisible();
});
