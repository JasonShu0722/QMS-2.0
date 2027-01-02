import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { components } from '@qms/contracts';
import { completeMfa } from './mfa-login';
import { fillSecret } from './secret-input';
import { createPositionGrant, createPositionUser, positionRead, positionWrite, replacePositionAppointments, type PositionGrant } from './position-fixture';

type Schema = components['schemas'];
const baseURL = process.env.QMS_ACCEPTANCE_BASE_URL ?? process.env.PLAYWRIGHT_BASE_URL;
const internalPassword = process.env.QMS_SEED_INTERNAL_PASSWORD;
const databaseURL = process.env.DATABASE_URL;
if (!baseURL || !databaseURL || !internalPassword || !process.env.QMS_ACCEPTANCE_MFA_CACHE_FILE || !process.env.QMS_BACKUP_KEY
  || process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || process.env.QMS_ACCEPTANCE_DISPOSABLE_DATABASE !== 'true') {
  throw new Error('N4 regression requires an explicitly disposable gateway/PostgreSQL, seed credentials and external encrypted MFA cache; no skips.');
}
const gateway = new URL(baseURL);
const database = new URL(databaseURL);
if (!['localhost', '127.0.0.1', '[::1]'].includes(gateway.hostname) || !['http:', 'https:'].includes(gateway.protocol)
  || gateway.pathname !== '/' || gateway.username || gateway.password || gateway.search || gateway.hash
  || !['localhost', '127.0.0.1', '[::1]'].includes(database.hostname) || !['postgres:', 'postgresql:'].includes(database.protocol)
  || database.port === '55440' || database.search || database.hash) {
  throw new Error('N4 regression requires a loopback gateway without URL overrides and disposable loopback PostgreSQL outside preserved preview port 55440.');
}

const ledger = '/api/v1/customer-quality/ledger';
const analysis = '/api/v1/customer-quality/analysis';
const configuration = '/api/v1/admin/configuration';
const unique = (prefix: string) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`;

test.setTimeout(120_000);
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

const governanceTest = test.extend<{ platformAdmin: true }>({
  platformAdmin: async ({}, use) => {
    const requireApi = createRequire(new URL('../../api/package.json', import.meta.url));
    const { PrismaPg } = requireApi('@prisma/adapter-pg');
    const { PrismaClient } = await import('../../api/dist/generated/prisma/client.js');
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseURL }) });
    try {
      const assignment = await prisma.userRole.findFirstOrThrow({ where: { user: { username: 'local.internal', organization: { code: 'LOCAL-INTERNAL' } }, role: { code: 'LOCAL_MEMBER' } } });
      const marker = await prisma.permission.findUniqueOrThrow({ where: { code: 'platform:admin' } });
      const grant = { roleId: assignment.roleId, permissionId: marker.id };
      const added = await prisma.rolePermission.createMany({ data: [grant], skipDuplicates: true });
      try { await use(true); }
      finally { if (added.count) await prisma.rolePermission.deleteMany({ where: grant }); }
    } finally { await prisma.$disconnect(); }
  },
});

async function uiLogin(page: Page, identifier: string, password: string) {
  const bodyEvidence = test.info().outputPath('n4-business-body-bytes.ndjson');
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (['POST', 'PUT'].includes(request.method()) && (path === ledger || path.startsWith(`${ledger}/`) || path.startsWith(`${analysis}/`)
      || path === '/api/v1/files/uploads' || /^\/api\/v1\/files\/[^/]+\/complete$/.test(path))) {
      appendFileSync(bodyEvidence, `${JSON.stringify({ path, bytes: request.postDataBuffer()?.byteLength ?? 0 })}\n`);
    }
  });
  await page.goto('/login');
  await page.getByLabel('账号', { exact: true }).fill(identifier);
  await fillSecret(page.getByLabel('密码', { exact: true }), password);
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/auth/login' && response.request().method() === 'POST');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await completeMfa(page.request, await pending, identifier, page);
  await expect(page).toHaveURL(/\/app\/workbench$/);
  const session = await positionRead<Schema['SessionResponseDto']>(page.request, '/api/v1/auth/session');
  expect(session.user.accountType).toBe('INTERNAL');
  return session.user;
}

async function uiWrite<T>(page: Page, path: string, method: 'POST' | 'PUT', status: number, submit: () => Promise<void>) {
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === method);
  await submit();
  const response = await pending;
  expect(response.status(), `${method} ${path}`).toBe(status);
  return await response.json() as T;
}

async function attachJson(testInfo: TestInfo, name: string, value: unknown) {
  const path = testInfo.outputPath(name);
  writeFileSync(path, JSON.stringify(value, null, 2));
  await testInfo.attach(name, { path, contentType: 'application/json' });
}

governanceTest('registers the formal ledger and follows real CQE, FAE and SQE appointments through the gateway', async ({ page, browser, platformAdmin }, testInfo) => {
  expect(platformAdmin).toBe(true);
  const admin = await uiLogin(page, 'local.internal', internalPassword!);
  const organizationId = admin.organizationId;
  const grants: PositionGrant[] = [];
  const users: Schema['AdminUserDto'][] = [];
  const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  let project: Schema['ComponentProjectRecordDto'] | undefined;
  let mapping: Schema['ComponentProjectMappingDto'] | undefined;
  let primaryFailed = false;
  let stage = 'arrange real duties and mapping';

  async function duty(permissionCodes: string[]) {
    // Qualification comes from effective permissions and appointments, never CQE/FAE/SQE names.
    const grant = await createPositionGrant(page.request, organizationId, { name: unique('N4_duty'), permissionCodes });
    grants.push(grant);
    const password = `${randomUUID()}Aa9!`;
    const user = await createPositionUser(page.request, organizationId, [grant.position.id], { username: unique('n4_actor'), initialPassword: password });
    users.push(user);
    const context = await browser.newContext({ baseURL });
    contexts.push(context);
    return { user, password, page: await context.newPage() };
  }

  try {
    const common = ['workbench:read', 'customer-quality:complaints:read', 'customer-quality:complaints:write'];
    const qe = await duty([...common, 'customer-quality:complaints:close']);
    const fae = await duty([...common, 'task:read', 'customer-quality:analyses:fae']);
    const sqe = await duty([...common, 'customer-quality:analyses:supplier']);
    const candidates = await positionRead<Schema['CustomerLedgerCandidatesDto']>(page.request, `${ledger}/candidates`);
    const qeAssignment = candidates.items.find(candidate => candidate.userId === qe.user.id);
    expect(qeAssignment, 'Actual CQE appointment must be eligible').toBeDefined();
    const componentCode = unique('N4_component');
    project = await positionWrite<Schema['ComponentProjectRecordDto']>(page.request, `${configuration}/component-project-records`, 'POST', {
      code: unique('N4_project'), name: 'N4 一次性客户项目', stage: 'MASS_PRODUCTION', customerEngineerAssignmentId: qeAssignment!.assignmentId,
    } satisfies Schema['CreateComponentProjectRecordDto'], 201);
    mapping = await positionWrite<Schema['ComponentProjectMappingDto']>(page.request, `${configuration}/component-project-mappings`, 'POST', {
      componentCode, projectRecordId: project.id, productCategory: 'N4 回归大类', productSubcategory: 'N4 回归细分',
    } satisfies Schema['CreateComponentProjectMappingDto'], 201);
    const customerName = unique('N4客户');
    const customer = await positionWrite<Schema['CustomerMasterDto']>(page.request, '/api/v1/customer-quality/customers', 'POST', {
      code: unique('N4_customer'), name: customerName,
    } satisfies Schema['CreateCustomerDto'], 201);

    stage = 'manual UI registration and unique dialog ID';
    await page.goto('/app/customer-quality');
    await expect(page.getByRole('group', { name: '台账视图' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Excel 批量导入', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '人工登记客诉', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    const dialogIds = await page.getByRole('dialog').evaluate(element => {
      const labelledby = element.getAttribute('aria-labelledby');
      const targets = Array.from(document.querySelectorAll('[id]')).filter(target => target.id === labelledby);
      return { labelledby, targetCount: targets.length, title: targets[0]?.textContent ?? null };
    });
    await attachJson(testInfo, 'n4-dialog-id-probe.json', dialogIds);
    expect(dialogIds.labelledby).toBeTruthy();
    expect(dialogIds.labelledby).not.toBe('test-id');
    expect(dialogIds).toMatchObject({ targetCount: 1, title: '人工登记客诉' });
    const editor = page.getByRole('dialog', { name: '人工登记客诉', exact: true });
    const startAnalysis = editor.getByRole('switch', { name: '是否启动客诉解析', exact: true });
    const registrationViewport = page.viewportSize() ?? { width: 1280, height: 720 };
    const toggleGeometry = [];
    for (const [width, height] of [[1440, 1000], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await expect(startAnalysis).toBeEnabled();
      const geometry = await startAnalysis.evaluate(element => {
        const field = element.closest('.customer-ledger-editor-field')!;
        const label = field.firstElementChild!.getBoundingClientRect();
        const track = element.getBoundingClientRect();
        return { trackWidth: track.width, fieldWidth: field.clientWidth, leftDifference: Math.abs(track.left - label.left), labelOverlap: label.bottom - track.top };
      });
      expect(geometry.trackWidth).toBeLessThan(70);
      expect(geometry.trackWidth).toBeLessThan(geometry.fieldWidth);
      expect(geometry.leftDifference).toBeLessThan(2);
      expect(geometry.labelOverlap).toBeLessThanOrEqual(0);
      toggleGeometry.push({ width, height, ...geometry });
    }
    await page.setViewportSize(registrationViewport);
    const returns = editor.getByRole('switch', { name: '是否涉及退件' });
    await expect(returns).toBeChecked();
    await expect(editor.getByLabel('快递单号')).toBeVisible();
    await returns.press('Space');
    await expect(editor.getByLabel('快递单号')).toHaveCount(0);
    await returns.press('Space');
    await startAnalysis.press('Space');
    await expect(startAnalysis).toBeChecked();
    await expect(editor.getByLabel('要求完成日期')).toBeVisible();
    await expect(editor.getByRole('combobox', { name: 'FAE 解析人员' })).toBeVisible();
    await startAnalysis.press('Space');
    await expect(startAnalysis).not.toBeChecked();
    await attachJson(testInfo, 'n4-registration-switch-geometry.json', toggleGeometry);
    const description = unique('N4单件真实客诉');
    await editor.getByLabel('客诉类型', { exact: true }).selectOption('AFTER_SALES');
    await editor.getByRole('combobox', { name: '客户', exact: true }).fill(customerName);
    await page.getByRole('option', { name: customerName, exact: true }).click();
    const componentPicker = editor.getByRole('combobox', { name: '组件号', exact: true });
    await componentPicker.fill(componentCode);
    await page.getByRole('option', { name: componentCode, exact: true }).click();
    await expect(editor.getByLabel('项目号', { exact: true })).toHaveValue(project.code);
    await editor.getByLabel('件数', { exact: true }).fill('1');
    await editor.getByLabel('详细故障描述', { exact: true }).fill(description);
    for (const [label, date] of [['生产日期', '2026-01-31'], ['发生日期', '2026-04-30']]) {
      const field = editor.getByLabel(label, { exact: true });
      await field.fill(date);
      await field.press('Enter');
    }
    await editor.getByLabel('故障里程', { exact: true }).fill('5000');
    await expect(editor.getByLabel('服务方式', { exact: true })).toHaveValue('');
    await expect(editor.getByLabel('拦截状态', { exact: true })).toHaveValue('');
    const created = await uiWrite<Schema['CustomerLedgerItemDto']>(page, ledger, 'POST', 201,
      () => editor.getByRole('button', { name: '登记', exact: true }).click());
    expect(created).toMatchObject({ organizationId, customerId: customer.id, status: 'FOLLOWING', progress: 'RETURNING', returnRequired: true, faOpen: false, registeredByUserId: admin.id,
      qualityEngineerId: qe.user.id, qualityEngineerAssignmentId: qeAssignment!.assignmentId, qualityEngineerSource: 'MAPPING', stage: 'MASS_PRODUCTION',
      normalized: { customerName, complaintType: 'AFTER_SALES', quantity: 1, serviceMode: null, interceptionStatus: null },
      serviceMonths: 3, misTag: '3MIS', mileageBand: '≤5000', mapping: { project: { id: project.id }, mapping: { id: mapping.id } } });
    await expect(editor).toBeHidden();
    const href = `/app/customer-quality?${new URLSearchParams({ complaintId: created.id, organizationId })}`;
    const qeSession = await uiLogin(qe.page, qe.user.username, qe.password);
    expect(qeSession).toMatchObject({ id: qe.user.id, organizationId });
    await qe.page.goto(href);
    const detail = qe.page.getByRole('region', { name: '客诉详情', exact: true });
    await expect(detail.getByRole('heading', { name: '基本信息', exact: true })).toBeVisible();
    await expect(detail.getByText('3MIS', { exact: true })).toBeVisible();

    await expect(detail.getByRole('button', { name: '关闭台账' })).toBeDisabled();
    await expect(detail.getByText('退件中', { exact: true })).toBeVisible();
    stage = 'CQE uploads original customer list and awaits real storage/scan persistence';
    const sourcePanel = detail.getByRole('region', { name: '客诉来源附件', exact: true });
    await expect(sourcePanel.getByLabel('选择附件', { exact: true })).toBeEnabled();
    const sourceName = `${unique('n4-original-customer-list')}.txt`;
    const sourceBytes = Buffer.from('客户原始清单，仅作为来源附件，不自动拆行或计算件数。\n行号\t描述\n1\t合成条目甲\n2\t合成条目乙\n', 'utf8');
    const sourceHash = createHash('sha256').update(sourceBytes).digest('hex');
    const initialization = qe.page.waitForResponse(response => new URL(response.url()).pathname === '/api/v1/files/uploads' && response.request().method() === 'POST', { timeout: 15_000 });
    const completion = qe.page.waitForResponse(response => /^\/api\/v1\/files\/[^/]+\/complete$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST', { timeout: 15_000 });
    await sourcePanel.getByLabel('选择附件', { exact: true }).setInputFiles({ name: sourceName, mimeType: 'text/plain', buffer: sourceBytes });
    const initialized = await initialization;
    expect(initialized.status()).toBe(201);
    const reservation = await initialized.json() as Schema['FileUploadDto'];
    expect(reservation.file).toMatchObject({ resourceType: 'CustomerComplaint', resourceId: created.id, originalName: sourceName, sizeBytes: sourceBytes.byteLength, sha256: sourceHash });
    const completed = await completion;
    expect(completed.status()).toBe(202);
    const pendingFile = await completed.json() as Schema['FileDto'];
    expect(pendingFile).toMatchObject({ id: reservation.file.id, resourceType: 'CustomerComplaint', resourceId: created.id });
    await expect(sourcePanel.getByRole('img', { name: '扫描通过，可作为证据', exact: true })).toBeVisible({ timeout: 20_000 });
    const cleanFile = await positionRead<Schema['FileDto']>(qe.page.request, `/api/v1/files/${pendingFile.id}`);
    expect(cleanFile).toMatchObject({ status: 'AVAILABLE', scanStatus: 'CLEAN', resourceType: 'CustomerComplaint', resourceId: created.id,
      originalName: sourceName, sizeBytes: sourceBytes.byteLength, sha256: sourceHash });
    expect(cleanFile.scannedAt).not.toBeNull();
    const reloadingFiles = qe.page.waitForResponse(response => new URL(response.url()).pathname === `${ledger}/${created.id}/attachments` && response.request().method() === 'GET', { timeout: 15_000 });
    await qe.page.reload();
    const reloaded = await reloadingFiles;
    expect(reloaded.status()).toBe(200);
    const persistedFiles = await reloaded.json() as Schema['FileDto'][];
    expect(persistedFiles).toHaveLength(1);
    expect(persistedFiles[0]).toMatchObject({ id: cleanFile.id, status: 'AVAILABLE', scanStatus: 'CLEAN', resourceType: 'CustomerComplaint', resourceId: created.id });
    await expect(sourcePanel.getByText(sourceName, { exact: true })).toBeVisible();
    await expect(sourcePanel.getByRole('img', { name: '扫描通过，可作为证据', exact: true })).toBeVisible();
    stage = 'CQE downloads persisted original customer list and verifies exact bytes';
    const downloading = qe.page.waitForEvent('download', { timeout: 15_000 });
    await sourcePanel.getByRole('button', { name: '下载附件', exact: true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe(sourceName);
    const stream = await download.createReadStream();
    expect(stream).not.toBeNull();
    const chunks: Buffer[] = [];
    for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
    const downloadedBytes = Buffer.concat(chunks);
    expect(downloadedBytes).toEqual(sourceBytes);
    const downloadedHash = createHash('sha256').update(downloadedBytes).digest('hex');
    expect(downloadedHash).toBe(sourceHash);
    const afterSourceUpload = await positionRead<Schema['CustomerLedgerDetailDto']>(qe.page.request, `${ledger}/${created.id}`);
    expect(afterSourceUpload).toMatchObject({ id: created.id, raw: { quantity: '1' }, normalized: { quantity: 1 }, misTag: '3MIS' });
    await attachJson(testInfo, 'n4-source-attachment.json', { file: cleanFile, persistedFiles, downloadedBytes: downloadedBytes.byteLength, downloadedSha256: downloadedHash,
      quantityBefore: created.normalized.quantity, quantityAfter: afterSourceUpload.normalized.quantity });

    stage = 'CQE receiving, close and reopen';
    await detail.getByRole('button', { name: '维护收件', exact: true }).click();
    const receiving = qe.page.getByRole('dialog', { name: '维护收件', exact: true });
    const courierNumber = unique('N4_courier');
    await receiving.getByLabel('快递单号', { exact: true }).fill(courierNumber);
    await receiving.getByLabel('收件日期', { exact: true }).fill('2026-10-27');
    const received = await uiWrite<Schema['CustomerLedgerItemDto']>(qe.page, `${ledger}/${created.id}/receiving`, 'PUT', 200,
      () => receiving.getByRole('button', { name: '保存台账动作', exact: true }).click());
    expect(received).toMatchObject({ progress: 'FOLLOW_UP', courierNumber, receivedOn: '2026-10-27', normalized: { quantity: 1 } });
    await expect(receiving).toBeHidden();
    await expect(detail.getByText(courierNumber, { exact: true })).toBeVisible();

    stage = 'CQE responsibility section';
    const responsibility = detail.getByRole('region', { name: '责任判断', exact: true });
    await responsibility.getByRole('button', { name: '编辑责任判断', exact: true }).click();
    const responsibilityEditor = qe.page.getByRole('dialog', { name: '编辑责任判断', exact: true });
    await responsibilityEditor.getByLabel('责任类型', { exact: true }).selectOption('MATERIAL');
    const classified = await uiWrite<Schema['CustomerLedgerItemDto']>(qe.page, `${ledger}/${created.id}/maintenance`, 'PUT', 200,
      () => responsibilityEditor.getByRole('button', { name: '保存', exact: true }).click());
    expect(classified).toMatchObject({ responsibilityCategory: 'MATERIAL', version: received.version + 1 });
    await expect(responsibility.getByText('物料', { exact: true })).toBeVisible();

    stage = 'CQE close and reopen';
    const closeLedger = detail.getByRole('button', { name: '关闭台账', exact: true });
    await expect(closeLedger).toBeEnabled();
    await closeLedger.click();
    const closing = qe.page.getByRole('dialog', { name: '关闭台账', exact: true });
    await closing.getByLabel('调查结论 / 关闭结果', { exact: true }).fill('已收件，本次未启动客诉解析，确认关闭。');
    const closed = await uiWrite<Schema['CustomerLedgerItemDto']>(qe.page, `${ledger}/${created.id}/close`, 'POST', 201,
      () => closing.getByRole('button', { name: '保存台账动作', exact: true }).click());
    expect(closed).toMatchObject({ status: 'CLOSED', closedByUserId: qe.user.id });
    expect(closed.closedAt).not.toBeNull();
    await expect(closing).toBeHidden();
    await detail.getByRole('button', { name: '恢复跟进', exact: true }).click();
    const reopening = qe.page.getByRole('dialog', { name: '恢复跟进', exact: true });
    await reopening.getByLabel('恢复原因', { exact: true }).fill('追加解析跟进，保留既有关闭事实。');
    const reopened = await uiWrite<Schema['CustomerLedgerItemDto']>(qe.page, `${ledger}/${created.id}/reopen`, 'POST', 201,
      () => reopening.getByRole('button', { name: '保存台账动作', exact: true }).click());
    expect(reopened).toMatchObject({ status: 'FOLLOWING', closedByUserId: qe.user.id, closedAt: closed.closedAt });
    await expect(reopening).toBeHidden();

    async function assign(section: 'FAE' | 'SUPPLIER', user: Schema['AdminUserDto']) {
      const eligible = await positionRead<Schema['CustomerAnalysisCandidateDto'][]>(qe.page.request, `${analysis}/complaints/${created.id}/candidates/${section}`);
      const target = eligible.find(candidate => candidate.userId === user.id);
      expect(target, 'Assignee must have a real eligible appointment').toBeDefined();
      const assigned = await positionWrite<Schema['CustomerAnalysisDto']>(qe.page.request, `${analysis}/complaints/${created.id}/assign/${section}`, 'POST',
        { expectedVersion: 0, assigneeUserId: user.id, assigneeAssignmentId: target!.assignmentId }, 201);
      expect(assigned).toMatchObject({ complaintId: created.id, organizationId, section, assigneeUserId: user.id,
        assigneeAssignmentId: target!.assignmentId, departmentId: target!.departmentId, version: 1, fileIds: [] });
      return assigned;
    }
    stage = 'CQE assigns actual FAE and SQE';
    const assignedFae = await assign('FAE', fae.user);
    expect(assignedFae.faeStatus).toBe('NOT_ANALYSED');
    const assignedSqe = await assign('SUPPLIER', sqe.user);
    expect(assignedSqe.faeStatus).toBeNull();

    stage = 'FAE My Tasks deep link and text save';
    const faeSession = await uiLogin(fae.page, fae.user.username, fae.password);
    expect(faeSession).toMatchObject({ id: fae.user.id, organizationId });
    await fae.page.goto('/app/my-tasks');
    const inbox = fae.page.getByRole('region', { name: '我的待办', exact: true });
    await inbox.getByRole('combobox', { name: '任务类型', exact: true }).selectOption('CUSTOMER_FAE');
    const taskLink = inbox.getByRole('link', { name: created.complaintNumber, exact: true });
    const taskHref = `/app/my-tasks?fae=${assignedFae.id}`;
    await expect(taskLink).toHaveCount(1);
    await expect(taskLink).toHaveAttribute('href', taskHref);
    await taskLink.click();
    await expect(fae.page).toHaveURL(new URL(taskHref, baseURL).href);
    const faeSection = fae.page.getByRole('region', { name: '客诉FAE解析', exact: true });
    await expect(faeSection.getByText(description, { exact: true })).toBeVisible();
    const text = '真实 FAE 复核：接插件松脱，仅保存文字，不伪造附件或完成日期。';
    await faeSection.getByLabel('失效分析', { exact: true }).fill(text);
    const savedFae = await uiWrite<Schema['CustomerAnalysisDto']>(fae.page, `${analysis}/${assignedFae.id}/fae`, 'PUT', 200,
      () => faeSection.getByRole('button', { name: '保存解析', exact: true }).click());
    expect(savedFae).toMatchObject({ assigneeUserId: fae.user.id, assigneeAssignmentId: assignedFae.assigneeAssignmentId,
      text, faeStatus: 'ANALYSED', completedOn: null, failedPart: null, failedMaterialCode: null, fileIds: [] });
    await expect(fae.page.getByText('解析已保存，待办已完成。', { exact: true })).toBeVisible();

    stage = 'SQE independent content save';
    const sqeSession = await uiLogin(sqe.page, sqe.user.username, sqe.password);
    expect(sqeSession).toMatchObject({ id: sqe.user.id, organizationId });
    const savedSqe = await positionWrite<Schema['CustomerAnalysisDto']>(sqe.page.request, `${analysis}/${assignedSqe.id}/supplier`, 'PUT', {
      expectedVersion: assignedSqe.version, progress: '已联系供应商，独立记录进度。', result: '待进一步复核，不自动发供应商问题单。',
    });
    expect(savedSqe).toMatchObject({ assigneeUserId: sqe.user.id, section: 'SUPPLIER', faeStatus: null, text: null, fileIds: [],
      progress: '已联系供应商，独立记录进度。', result: '待进一步复核，不自动发供应商问题单。' });

    stage = 'persisted business facts and history';
    const persisted = await positionRead<Schema['CustomerLedgerDetailDto']>(qe.page.request, `${ledger}/${created.id}`);
    expect(persisted).toMatchObject({ customerId: customer.id, courierNumber, receivedOn: '2026-10-27', status: 'FOLLOWING', serviceMonths: 3, misTag: '3MIS' });
    expect(persisted.history.map(event => event.eventType)).toEqual(['PROGRESS_RECORDED', 'PROGRESS_RECORDED', 'PROGRESS_RECORDED', 'PROGRESS_RECORDED', 'CLOSED', 'REOPENED']);
    expect(persisted.history[0]!.actorUserId).toBe(admin.id);
    expect(JSON.parse(persisted.history[0]!.note)).toMatchObject({ operation: 'REGISTRATION', progress: 'RETURNING' });
    expect(JSON.parse(persisted.history[1]!.note)).toMatchObject({ operation: 'FILE_ADDED', fileName: sourceName });
    expect(JSON.parse(persisted.history[2]!.note)).toMatchObject({ operation: 'RECEIVING', courierNumber, receivedOn: '2026-10-27', progress: 'FOLLOW_UP' });
    expect(JSON.parse(persisted.history[3]!.note)).toMatchObject({ operation: 'RESPONSIBILITY', responsibilityCategory: 'MATERIAL' });
    expect(persisted.history.slice(1).every(event => event.actorUserId === qe.user.id)).toBe(true);
    const summary = await positionRead<Schema['CustomerAnalysisSummaryDto']>(qe.page.request, `${analysis}/complaints/${created.id}`);
    expect(summary.fae).toMatchObject({ id: savedFae.id, text, faeStatus: 'ANALYSED', fileIds: [] });
    expect(summary.supplier).toMatchObject({ id: savedSqe.id, progress: savedSqe.progress, result: savedSqe.result, fileIds: [] });
    await attachJson(testInfo, 'n4-ledger-cooperation.json', { ledger: persisted, analyses: summary });
    const drawer = qe.page.getByRole('dialog', { name: '客诉详情', exact: true });
    await drawer.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(drawer).toBeHidden();
    const originalViewport = qe.page.viewportSize();
    try {
      for (const width of [1440, 375]) {
        stage = `geometry ${width}: resize`;
        appendFileSync(testInfo.outputPath('n4-geometry-progress.ndjson'), `${JSON.stringify({ width, step: 'resize' })}\n`);
        await qe.page.setViewportSize({ width, height: 900 });
        const ledgerPage = qe.page.locator('.customer-quality-page');
        const table = ledgerPage.locator('.customer-ledger-table .ant-table-container > :is(.ant-table-content, .ant-table-body)');
        await expect(table).toBeVisible();
        for (const name of ['人工登记客诉', /^刷\s*新$/]) {
          stage = `geometry ${width}: ${String(name)}`;
          appendFileSync(testInfo.outputPath('n4-geometry-progress.ndjson'), `${JSON.stringify({ width, step: String(name) })}\n`);
          const button = ledgerPage.getByRole('button', { name, exact: true });
          await expect(button).toBeVisible();
          await button.scrollIntoViewIfNeeded();
          await expect(button).toBeEnabled();
          await expect(button).toBeInViewport({ ratio: 1 });
        }
        const heading = ledgerPage.getByRole('heading', { name: '客诉台账', exact: true });
        await expect(heading).toBeVisible();
        await heading.scrollIntoViewIfNeeded();
        const geometry = await table.evaluate(element => ({
          viewport: window.innerWidth, body: document.body.scrollWidth, document: document.documentElement.scrollWidth,
          tableLeft: element.getBoundingClientRect().left, tableRight: element.getBoundingClientRect().right,
          tableClient: element.clientWidth, tableScroll: element.scrollWidth, overflowX: getComputedStyle(element).overflowX,
        }));
        const screenshot = testInfo.outputPath(`n4-ledger-default-${width}.jpg`);
        stage = `geometry ${width}: screenshot and assertions`;
        appendFileSync(testInfo.outputPath('n4-geometry-progress.ndjson'), `${JSON.stringify({ width, step: 'screenshot', geometry })}\n`);
        await qe.page.screenshot({ path: screenshot, type: 'jpeg', quality: 90, fullPage: false });
        await testInfo.attach(`n4-ledger-default-${width}`, { path: screenshot, contentType: 'image/jpeg' });
        await attachJson(testInfo, `n4-geometry-${width}.json`, geometry);
        if (width === 1440) {
          stage = 'geometry 1440: quantity header width';
          const header = ledgerPage.getByRole('columnheader').filter({ has: qe.page.getByRole('separator', { name: '调整列宽 不良数量', exact: true }) });
          await expect(header).toBeVisible();
          await expect(header).toHaveText('不良数量');
          const bounds = await header.boundingBox();
          await attachJson(testInfo, 'n4-desktop-quantity-header.json', { minimumWidth: 76, bounds });
          expect(bounds).not.toBeNull();
          expect(bounds!.width).toBeGreaterThanOrEqual(76);
        }
        expect(geometry.viewport).toBe(width);
        expect(Math.max(geometry.body, geometry.document)).toBeLessThanOrEqual(width + 1);
        expect(geometry.tableLeft).toBeGreaterThanOrEqual(-1);
        expect(geometry.tableRight).toBeLessThanOrEqual(width + 1);
        expect(['auto', 'scroll']).toContain(geometry.overflowX);
        if (width === 375) expect(geometry.tableScroll).toBeGreaterThan(geometry.tableClient);
      }
    } finally { if (originalViewport) await qe.page.setViewportSize(originalViewport); }
  } catch (cause) {
    primaryFailed = true;
    await attachJson(testInfo, 'n4-primary-failure.json', { stage, businessPaths: contexts.flatMap(context => context.pages().map(entry => new URL(entry.url()).pathname)),
      name: cause instanceof Error ? cause.name : 'UnknownError', message: cause instanceof Error ? cause.message : String(cause) });
    throw cause;
  } finally {
    try {
      try {
        if (mapping) await positionWrite(page.request, `${configuration}/component-project-mappings/${mapping.id}`, 'PATCH', { expectedVersion: mapping.version, status: 'DISABLED' } satisfies Schema['UpdateComponentProjectMappingDto']);
        if (project) await positionWrite(page.request, `${configuration}/component-project-records/${project.id}`, 'PATCH', { expectedVersion: project.version, status: 'DISABLED' } satisfies Schema['UpdateComponentProjectRecordDto']);
        for (const user of users) {
          await replacePositionAppointments(page.request, organizationId, user.id, []);
          await positionWrite(page.request, `/api/v1/admin/users/${user.id}?organizationId=${organizationId}`, 'PATCH', { status: 'DISABLED' });
        }
        // Analysis history retains departments; only the parent may dispose of their dedicated database.
        for (const grant of grants) await positionWrite(page.request, `/api/v1/organizations/${organizationId}/positions/${grant.position.id}`, 'PATCH', { status: 'DISABLED', expectedVersion: grant.position.version } satisfies Schema['UpdatePositionDto']);
      } finally { await Promise.all(contexts.map(context => context.close())); }
    } catch (cause) {
      await attachJson(testInfo, 'n4-cleanup-failure.json', { message: cause instanceof Error ? cause.message : String(cause), primaryFailed });
      if (!primaryFailed) throw cause;
    }
  }
});

test('previews Chinese TSV and CONTINUE persists a bad quantity as warned raw text, not a fabricated number', async ({ page }, testInfo) => {
  await uiLogin(page, 'local.internal', internalPassword!);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message.replaceAll(internalPassword!, '[REDACTED]')));
  await page.goto('/app/customer-quality');
  await expect(page.getByRole('heading', { name: '客诉台账', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '粘贴 / Excel 导入', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '粘贴 / Excel 导入', exact: true });
  try { await expect(dialog).toBeVisible(); }
  catch (cause) {
    const dom = await page.evaluate(() => ({ path: location.pathname,
      dialogs: Array.from(document.querySelectorAll('[role="dialog"]'), element => ({ label: element.getAttribute('aria-label'), labelledby: element.getAttribute('aria-labelledby'), text: element.querySelector('.ant-modal-title')?.textContent })),
      textareas: Array.from(document.querySelectorAll('textarea'), element => ({ label: element.getAttribute('aria-label'), disabled: element.disabled })),
    }));
    await attachJson(testInfo, 'n4-import-open-diagnostic.json', { dom, pageErrors });
    throw cause;
  }
  const customerName = unique('N4导入待匹配客户');
  const description = unique('N4保留异常件数');
  const quantity = '两件待核';
  await dialog.getByLabel('中文 TSV 粘贴', { exact: true }).fill(`客户\t客诉类型\t件数\t详细故障描述\n${customerName}\t售后\t${quantity}\t${description}`);
  const preview = await uiWrite<Schema['CustomerLedgerImportResultDto']>(page, `${ledger}/import/preview`, 'POST', 201,
    () => dialog.getByRole('button', { name: '预览', exact: true }).click());
  expect(preview.created).toBe(0);
  expect(preview.items).toHaveLength(1);
  expect(preview.items[0]).toMatchObject({ rowNumber: 2, outcome: 'PREVIEW', complaintId: null, errorCode: null, record: null });
  expect(preview.items[0]!.warnings).toContainEqual({ field: 'quantity', code: 'INVALID_VALUE' });
  const beforeCommit = await positionRead<Schema['CustomerLedgerPageDto']>(page.request, `${ledger}?search=${encodeURIComponent(description)}`);
  expect(beforeCommit.total, 'Preview must not persist a complaint').toBe(0);
  await dialog.getByRole('button', { name: '第 2 行 待补正说明', exact: true }).focus();
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toContainText('件数：格式无效，规范值为空（不参与计算）');
  await expect(tooltip).toContainText(`原填写：${quantity}`);
  await expect(dialog.getByLabel('第 2 行操作', { exact: true })).toHaveValue('ADD');
  const committed = await uiWrite<Schema['CustomerLedgerImportResultDto']>(page, `${ledger}/import/commit`, 'POST', 201,
    () => dialog.getByRole('button', { name: '继续，保留原文', exact: true }).click());
  expect(committed).toMatchObject({ created: 1, supplemented: 0, skipped: 0, failed: 0, pendingCorrection: 1 });
  expect(committed.items).toHaveLength(1);
  expect(committed.items[0]).toMatchObject({ rowNumber: 2, outcome: 'CREATED', errorCode: null,
    record: { customerId: null, raw: { quantity, customerName, defectDescription: description }, normalized: { quantity: null, customerName, complaintType: 'AFTER_SALES' }, misTag: null, serviceMonths: null } });
  expect(committed.items[0]!.warnings).toContainEqual({ field: 'quantity', code: 'INVALID_VALUE' });
  await expect(dialog.getByText('实际新增 1 条；补充 0 条；待补正 1 条；跳过 0 条；失败 0 条。', { exact: true })).toBeVisible();
  const complaintId = committed.items[0]!.complaintId!;
  const persisted = await positionRead<Schema['CustomerLedgerDetailDto']>(page.request, `${ledger}/${complaintId}`);
  expect(persisted).toMatchObject({ raw: { quantity, customerName, defectDescription: description }, normalized: { quantity: null }, customerId: null });
  expect(persisted.warnings).toContainEqual({ field: 'quantity', code: 'INVALID_VALUE' });
  await dialog.getByRole('button', { name: '关闭导入窗口', exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByLabel('搜索客诉', { exact: true }).fill(description);
  await page.getByLabel('搜索客诉', { exact: true }).press('Enter');
  const row = page.getByRole('row').filter({ hasText: description });
  await expect(row).toContainText(description);
  await row.getByRole('button', { name: description, exact: true }).click();
  const detail = page.getByRole('region', { name: '客诉详情', exact: true });
  await expect(detail.getByRole('heading', { name: '基本信息', exact: true })).toBeVisible();
  await expect(detail.locator('summary').filter({ hasText: '登记事实与原填写' })).toHaveCount(0);
  await attachJson(testInfo, 'n4-tsv-continue.json', { preview, committed, persisted });
});

governanceTest.describe('V0.0.122 complaint analysis', () => {
  governanceTest.use({ hasTouch: true });
  governanceTest('keeps responsibility when changing the contact and lays out linked and unlinked materials', async ({ page, platformAdmin }, testInfo) => {
    expect(platformAdmin).toBe(true);
    const admin = await uiLogin(page, 'local.internal', internalPassword!);
    const org = admin.organizationId;
    const grant = await createPositionGrant(page.request, org, { name: unique('FA'), permissionCodes: [
      'workbench:read', 'customer-quality:complaints:read', 'customer-quality:complaints:write',
    ] });
    const fullName = '客诉工程师' + randomUUID().slice(0, 8);
    const engineer = await createPositionUser(page.request, org, [grant.position.id], {
      username: unique('fa_engineer'), fullName, initialPassword: randomUUID() + 'Aa3!',
    });
    try {
      const customer = await positionWrite<Schema['CustomerMasterDto']>(page.request, '/api/v1/customer-quality/customers', 'POST', {
        code: unique('FA'), name: unique('客户'),
      }, 201);
      const record = await positionWrite<Schema['CustomerLedgerItemDto']>(page.request, ledger, 'POST', {
        customerId: customer.id, registerPendingComponent: true, qualityEngineerId: engineer.id, faOpen: true,
        analysisUserId: engineer.id, analysisDueOn: '2027-02-08', returnRequired: false,
        fields: { componentCode: unique('COMP'), complaintType: 'ZERO_KM', quantity: 2, occurredOn: '2026-12-28', defectDescription: unique('物料复测') },
      } satisfies Schema['CustomerLedgerCreateDto'], 201);
      expect(record.qualityEngineerId).toBe(engineer.id);
      const code = unique('CAP') + '1234567890'.repeat(7);
      const materialName = '车用控制器低温高耐压陶瓷电容器'.repeat(6);
      const supplier = await positionWrite<Schema['SupplierProfileDto']>(page.request, '/api/v1/supplier-quality/profiles', 'POST', {
        businessCode: unique('SUP'), displayName: '精密电子元器件制造与检测技术服务'.repeat(6),
      }, 201);
      await positionWrite(page.request, '/api/v1/material-masters', 'POST', { materialCode: code, materialName }, 201);
      const short = unique('LED');
      await positionWrite(page.request, '/api/v1/material-masters', 'POST', { materialCode: short, materialName: '指示灯' }, 201);
      const path = ledger + '/' + record.id;
      const material = { materialCode: code, manufacturer: '原厂甲', failurePosition: 'C1', failureQuantity: 2,
        supplierProfileId: supplier.id, materialBatch: 'LOT1234567890'.repeat(5), notes: '要求复测低温性能' };
      const initial = await positionWrite<Schema['CustomerLedgerItemDto']>(page.request, path + '/maintenance', 'PUT', {
        expectedVersion: record.version, stage: 'ANALYSIS', materials: [material],
      });
      const snapshot = await positionRead<Schema['CustomerLedgerDetailDto']>(page.request, path);
      const materialId = snapshot.maintenance!.materials![0]!.id;
      const saved = await positionWrite<Schema['CustomerLedgerItemDto']>(page.request, path + '/maintenance', 'PUT', {
        expectedVersion: initial.version, stage: 'ANALYSIS', pcbaNumbers: ['BOARD-A'],
        materials: [{ ...material, id: materialId }, { materialCode: short, pcbaNumber: 'BOARD-A' }],
      });
      const linked = await positionWrite<Schema['MaterialAnalysisDetailDto']>(page.request, '/api/v1/material-analysis', 'POST', {
        sourceDomain: 'CUSTOMER', sourceId: record.id, sourceVersion: saved.version, materialId,
      } satisfies Schema['CreateMaterialAnalysisDto'], 201);
      await page.goto('/app/customer-quality?complaintId=' + record.id);
      const basics = page.getByRole('region', { name: '基本信息', exact: true });
      await expect(basics.getByText('客诉责任工程师', { exact: true })).toBeVisible();
      await expect(basics).toContainText(fullName);
      await basics.getByRole('button', { name: '调整当前跟进人' }).click();
      const editor = page.getByRole('dialog', { name: '调整当前跟进人' });
      await editor.getByRole('combobox', { name: '当前跟进人' }).fill(fullName);
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({ hasText: fullName }).click();
      const updated = await uiWrite<Schema['CustomerLedgerItemDto']>(page, path + '/maintenance', 'PUT', 200,
        () => editor.getByRole('button', { name: /^保 *存$/ }).click());
      expect(updated).toMatchObject({ qualityEngineerId: engineer.id, followerUserId: engineer.id });
      await expect(editor).toBeHidden();
      await page.goto('/app/customer-quality/analyses?complaintId=' + record.id);
      const drawer = page.getByRole('region', { name: '客诉解析详情', exact: true });
      await expect(drawer.getByRole('region', { name: '原单信息' }).locator('dl > div').filter({ hasText: '当前跟进人' })).toContainText(fullName);
      const cards = drawer.locator('.customer-material');
      await expect(cards).toHaveCount(2);
      const card = cards.filter({ hasText: code });
      const trigger = card.getByRole('button', { name: code + ' · 原厂甲 · C1', exact: true });
      const warning = card.getByRole('button', { name: '尚未关联 PCBA 编号' });
      const second = cards.filter({ hasText: short });
      await expect(second.getByRole('button', { name: '尚未关联 PCBA 编号' })).toHaveCount(0);
      const observations = [];
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        if (width === 390) await warning.tap();
        else await warning.hover();
        const hint = page.getByRole('tooltip').filter({ hasText: '尚未关联 PCBA 编号' });
        await expect(hint).toBeVisible();
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await warning.focus();
        await expect(hint).toBeVisible();
        const before = await warning.boundingBox();
        await trigger.press('Enter');
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        await expect(card.getByText(materialName, { exact: true })).toBeVisible();
        await expect(card.getByText(supplier.displayName, { exact: true })).toBeVisible();
        await expect(card.getByRole('link', { name: '查看解析 ' + linked.number })).toHaveAttribute('href', new RegExp(linked.id));
        await expect(card.getByText('待解析', { exact: true })).toBeVisible();
        await expect(card.getByRole('button', { name: '发起物料解析 ' + code })).toBeDisabled();
        await expect(card.getByRole('button', { name: '编辑物料 ' + code })).toBeEnabled();
        const geometry = await card.evaluate(element => {
          const rect = (selector: string) => element.querySelector(selector)!.getBoundingClientRect();
          const outer = element.getBoundingClientRect();
          const arrow = rect('.customer-material__toggle svg');
          const title = element.querySelector('.customer-material__toggle span')!;
          const warning = rect('.customer-ledger-warning');
          const history = element.closest('.customer-ledger-detail')!.querySelector('.qms-detail-history__toggle svg')!.getBoundingClientRect();
          const grid = element.querySelector('dl')!;
          const fields = Array.from(grid.children, field => {
            const box = field.getBoundingClientRect();
            const divider = getComputedStyle(field, '::before');
            return { name: field.querySelector('dt')!.textContent, left: box.left, width: box.width, top: box.top, height: box.height,
              horizontal: divider.borderTopWidth, vertical: divider.borderLeftWidth };
          });
          return { left: arrow.left - outer.left, gap: title.getBoundingClientRect().left - arrow.right, right: outer.right - warning.right,
            warningX: warning.left, arrowOffset: arrow.left - history.left, truncated: title.scrollWidth > title.clientWidth,
            overflow: element.scrollWidth - element.clientWidth, width: grid.clientWidth, border: getComputedStyle(grid).borderLeftWidth,
            footer: getComputedStyle(element.querySelector('.customer-material__footer')!).borderTopWidth, fields };
        });
        observations.push({ width, geometry });
        expect(geometry).toMatchObject({ left: 13, gap: 8, right: 13, truncated: true, border: '0px', footer: '1px' });
        expect(Math.abs(geometry.arrowOffset)).toBeLessThan(1);
        expect(Math.abs(geometry.warningX - before!.x)).toBeLessThan(1);
        expect(geometry.overflow).toBeLessThanOrEqual(1);
        for (const field of geometry.fields) {
          const full = width === 390 || ['物料编码', '物料名称', '供应商', '备注'].includes(field.name!);
          expect(Math.abs(field.width - geometry.width / (full ? 1 : 2))).toBeLessThan(1);
          expect(field.height).toBeGreaterThanOrEqual(32);
          expect(field.horizontal).toBe('1px');
          if (!full) expect(field.vertical).toBe('1px');
        }
        if (width === 1440) {
          for (const [left, right] of [['原厂', '失效位号'], ['PCBA 编号', '失效数量'], ['物料批次', '责任 SQE']]) {
            const a = geometry.fields.find(field => field.name === left)!;
            const b = geometry.fields.find(field => field.name === right)!;
            expect(a.top).toBe(b.top);
            expect(a.height).toBe(b.height);
            expect(Math.abs(a.left + a.width - b.left)).toBeLessThan(1);
          }
        }
        await warning.tap();
        await expect(hint).toBeVisible();
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        await trigger.press('Space');
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        const other = second.locator('.customer-material__toggle');
        await other.click();
        await expect(second.getByRole('button', { name: '发起物料解析 ' + short })).toBeEnabled();
        await expect(second.getByRole('link')).toHaveCount(0);
        await other.click();
      }
      await attachJson(testInfo, 'complaint-material-geometry.json', observations);
    } finally {
      await replacePositionAppointments(page.request, org, engineer.id, []);
      await positionWrite(page.request, '/api/v1/admin/users/' + engineer.id + '?organizationId=' + org, 'PATCH', { status: 'DISABLED' });
    }
  });
});
