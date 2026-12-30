import type { components } from '@qms/contracts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { publishSessionSignal } from '../auth/session-invalidation';
import { CustomerQualityPage } from './CustomerQualityPage';
import { CustomerLedgerDetail } from './customer-ledger-detail';
import { CustomerFailureMaterials } from './CustomerFailureMaterials';
import { CustomerLedgerEditor } from './customer-ledger-editor';
import { CustomerLedgerImportPanel } from './customer-ledger-import-panel';
import { CustomerLedgerMaintenance } from './customer-ledger-maintenance';

vi.mock('../../api/client', async () => ({ ...(await vi.importActual<typeof import('../../api/client')>('../../api/client')), apiRequest: vi.fn(), csrfToken: vi.fn(), getSession: vi.fn() }));
vi.mock('./CustomerMasterSection', () => ({ CustomerMasterSection: () => <div>客户主数据保留入口</div> }));
vi.setConfig({ testTimeout: 30_000 });
const base = '/api/v1/customer-quality/ledger';
const id = '11111111-1111-4111-8111-111111111111';
const org = '22222222-2222-4222-8222-222222222222';
const item: components['schemas']['CustomerLedgerDetailDto'] = {
  id, organizationId: org, complaintNumber: 'CQ-N4-1', version: 1, status: 'FOLLOWING', legacyStatus: 'OPEN', customerId: null,
  raw: { complaintType: 'AFTER_SALES', customerName: '待匹配客户', quantity: '2', mileage: '2000异常' },
  normalized: { complaintType: 'AFTER_SALES', customerName: '待匹配客户', terminalCustomerName: null, componentCode: 'C001', productModel: null, defectDescription: '真实故障', quantity: 2, vin: null, barcode: null, batch: null, mileage: null, occurredOn: null, productionOn: null, purchaseOn: null, vehicleDeliveryOn: null, vehicleOfflineOn: null, onlineOn: null, occurredAtLocation: null, occurredAtRegion: null, serviceMode: null, interceptionStatus: null, investigation: null },
  warnings: [{ field: 'mileage', code: 'INVALID_VALUE' }], registeredByUserId: 'user', qualityEngineerId: 'user', qualityEngineerAssignmentId: 'assignment', qualityEngineerSource: 'MANUAL', stage: 'NEW_PRODUCT', mapping: null,
  mileageBand: null, serviceMonths: null, misTag: null, courierNumber: null, receivedOn: null, closedAt: null, closedByUserId: null, closureNote: null, createdAt: '2026-10-26T01:00:00Z', history: [],
};
const permissions = ['customer-quality:complaints:read', 'customer-quality:complaints:write', 'customer-quality:complaints:close', 'customer-quality:complaints:closed-edit'];
const preview = { items: [{ rowNumber: 2, outcome: 'PREVIEW', complaintId: null, errorCode: null, warnings: item.warnings, record: item, similarities: [item] }], created: 0, supplemented: 0, skipped: 0, failed: 0, pendingCorrection: 1 };

beforeEach(() => {
  localStorage.clear();
  vi.stubEnv('NODE_ENV', 'development');
  useWorkTabsStore.getState().reset();
  useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:user`);
  vi.mocked(getSession).mockReset().mockResolvedValue({ userId: 'user', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  vi.mocked(csrfToken).mockReset().mockResolvedValue('csrf');
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions };
    if (path.includes('/capabilities')) return { stages: ['REGISTRATION', 'ANALYSIS', 'RESPONSIBILITY', 'DISPOSITION', 'CLOSURE'], canIssue: false };
    if (path.includes('/business-people/candidates')) return { items: [{ userId: 'user', name: '解析工程师', departments: ['质量'] }], total: 1 };
    if (path.includes('/candidates')) return { items: [{ assignmentId: 'assignment', userId: 'user', fullName: '实际工程师', username: 'qe', positionName: '项目质量', departmentName: '质量' }] };
    if (path.includes('/customers')) return [];
    if (path.startsWith(base + '/product-categories')) return { items: ['BMS'] };
    if (path.includes('/import/preview')) return preview;
    if (path.includes('/import/commit')) return { ...preview, created: 1 };
    if (path.split('?')[0] === `${base}/component-options`) return { exactMatch: true, items: [{ code: 'C001', name: '测试组件', projectCode: 'P001', stage: 'NEW_PRODUCT' }] };
    if (path.split('?')[0] === `${base}/${id}/attachments` && (!init?.method || init.method === 'GET')) return [];
    if (path.split('?')[0] === `${base}/${id}/analysis-attachments`) return [];
    if (init?.method) return { ...item, version: 2 };
    if (path.includes(`/${id}`)) return item;
    if (path.startsWith(base)) return { items: [item], total: 21, page: 1, pageSize: 20 };
    throw new Error(`Unexpected API: ${path}`);
  });
});
afterEach(() => vi.unstubAllEnvs());
const testContent = (content: ReactNode, route = '/app/customer-quality') => <LanguageProvider><MemoryRouter initialEntries={[route]}><UnsavedChangesProvider>{content}</UnsavedChangesProvider></MemoryRouter></LanguageProvider>;
function showContent(content: ReactNode, route = '/app/customer-quality') { return render(testContent(content, route)); }
function show(route = '/app/customer-quality') { return showContent(<CustomerQualityPage />, route); }
function DetailWithHeader(props: ComponentProps<typeof CustomerLedgerDetail>) {
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  return <><div ref={setHeader} /><CustomerLedgerDetail {...props} headerActions={header} /></>;
}
const writes = () => vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method);
const findDescription = () => screen.findByText('真实故障', { selector: 'button' }, { timeout: 5000 });

it('loads the first ledger page without eagerly loading customer or engineer picks', async () => {
  show();
  expect(await findDescription()).toBeVisible();
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('/candidates') || path.includes('/customers'))).toBe(false);
  expect(screen.queryByText('重试候选人员与客户')).not.toBeInTheDocument();
});

it('shares complaint type between column filters and shortcut views and queries the displayed fields', async () => {
  const view = show();
  await findDescription();
  const currentQuery = () => new URL(vi.mocked(apiRequest).mock.calls.filter(([path, init]) => path.startsWith(base + '?') && !init?.method).at(-1)![0], 'http://localhost').searchParams;
  fireEvent.click(within(view.container).getByRole('button', { name: '零公里' }));
  await waitFor(() => expect(currentQuery().get('complaintType')).toBe('ZERO_KM'));
  fireEvent.click(await screen.findByRole('button', { name: '按客诉类型筛选' }));
  const type = await screen.findByLabelText('筛选客诉类型');
  expect(type).toHaveValue('ZERO_KM');
  fireEvent.change(type, { target: { value: 'AFTER_SALES' } });
  fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(currentQuery().get('complaintType')).toBe('AFTER_SALES'));
  expect(screen.getByRole('button', { name: '售后' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(await screen.findByRole('button', { name: '按客诉类型筛选' }));
  fireEvent.click(await screen.findByRole('button', { name: '清空筛选' }));
  fireEvent.click(await screen.findByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(currentQuery().has('complaintType')).toBe(false));
  expect(screen.getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
}, 60_000);

it('submits displayed product-category and description filters through the same filter panel', async () => {
  show();
  await findDescription();
  const currentQuery = () => new URL(vi.mocked(apiRequest).mock.calls.filter(([path, init]) => path.startsWith(base + '?') && !init?.method).at(-1)![0], 'http://localhost').searchParams;
  fireEvent.click(await screen.findByRole('button', { name: '按问题描述筛选' }));
  fireEvent.change(await screen.findByLabelText('筛选问题描述'), { target: { value: '故障' } });
  fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(currentQuery().get('defectDescription')).toBe('故障'));
  fireEvent.click(await screen.findByRole('button', { name: '按产品类型筛选' }));
  const category = await screen.findByLabelText('筛选产品类型');
  await waitFor(() => { expect(category).toBeVisible(); expect(category).toBeEnabled(); });
  fireEvent.change(category, { target: { value: 'BMS' } });
  fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(currentQuery().get('productCategory')).toBe('BMS'));
  expect(currentQuery().get('defectDescription')).toBe('故障');
}, 60_000);

it('places only the RMA number immediately after selection in the complaint ledger', async () => {
  const view = show();
  await findDescription();
  await screen.findAllByLabelText('选择当前页客诉');
  const headers = [...view.container.querySelectorAll<HTMLElement>('thead th')];
  expect(within(headers[0]!).getByLabelText('选择当前页客诉')).toBeInTheDocument();
  expect(headers[1]).toHaveTextContent('客诉单号');
  expect(headers[2]).toHaveTextContent('发生日期');
  expect(headers.some(header => header.textContent?.includes('FA 单号'))).toBe(false);
});

it('renders only the grade letters in separate semantic colors', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const levels = ['S', 'A', 'B', 'C'] as const;
  vi.mocked(apiRequest).mockImplementation((path, init) => path.startsWith(base + '?') ? Promise.resolve({
    items: levels.map((severity, index) => ({ ...item, id: item.id.slice(0, -1) + index, severity })), total: 4,
  }) : read(path, init));
  show();
  for (const [index, color] of ['error', 'warning', 'processing', 'default'].entries()) {
    expect(await screen.findByText(levels[index]!, { exact: true })).toHaveClass(color === 'default' ? 'ant-tag-default' : 'ant-tag-' + color);
  }
});

it('clears the stored complaint grade with an explicit null', async () => {
  const record = { ...item, severity: 'B' as const };
  showContent(<CustomerLedgerEditor record={record} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => record} />);
  const select = await screen.findByLabelText('严重度');
  fireEvent.mouseDown(select);
  await selectDropdownOption('B类 · 一般功能/外观问题');
  const clear = select.closest('.ant-select')?.querySelector<HTMLElement>('.ant-select-clear');
  expect(clear).toBeInTheDocument();
  fireEvent.mouseDown(clear!);
  fireEvent.click(clear!);
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ severity: null, fields: {} });
});

it('saves the FA switch inline and restores the same FA number when re-enabled', async () => {
  let current = { ...item, complaintNumber: 'ZX-RMA-20260001', analysisUserId: 'analyst', analysisDueOn: '2026-12-31', faNumber: null as string | null, faOpen: false };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    const resource = path.split('?')[0];
    if (resource === base + '/' + id && init?.method === 'PUT') {
      const faOpen = JSON.parse(String(init.body)).faOpen;
      current = { ...current, version: current.version + 1, faNumber: 'ZX-FA-20260001', faOpen };
      return Promise.resolve(current);
    }
    if (resource === base + '/' + id) return Promise.resolve(current);
    if (resource === base || resource === base + '/failure-analyses') {
      const items = resource === base || current.faOpen ? [current] : [];
      return Promise.resolve({ items, total: items.length });
    }
    return read(path, init);
  });
  const candidates = [{ assignmentId: 'assignment', userId: 'user', fullName: '实际工程师', username: 'qe', positionName: '项目质量', departmentName: '质量' }];
  function Detail() {
    const [record, setRecord] = useState<typeof item>(current);
    return <DetailWithHeader record={record} candidates={candidates} permissions={permissions} stages={['REGISTRATION', 'ANALYSIS', 'DISPOSITION']} userId="user"
      onDenied={vi.fn()} onSaved={value => setRecord({ ...record, ...value, faNumber: value.faNumber ?? null, faOpen: value.faOpen === true })} refreshDetail={async () => current} />;
  }
  showContent(<Detail />);
  const basics = await screen.findByRole('region', { name: '基本信息' });
  expect(within(basics).getByText('是否启动客诉解析')).toBeVisible();
  const oldParts = screen.getByRole('region', { name: '旧件物流跟进' });
  expect(within(oldParts).getByRole('button', { name: '维护收件' })).toBeVisible();
  expect(within(oldParts).getByText('快递单号')).toBeVisible();
  const faSwitch = within(basics).getByRole('switch', { name: '是否启动客诉解析' });
  fireEvent.click(faSwitch);
  await waitFor(() => expect(writes().map(([, options]) => JSON.parse(String(options?.body)).faOpen)).toEqual([true]));
  const analysisLink = await screen.findByRole('link', { name: '查看客诉解析' });
  expect(analysisLink).toHaveAttribute('href', '/app/customer-quality/analyses?complaintId=' + id);
  fireEvent.click(faSwitch);
  await waitFor(() => expect(writes().map(([, options]) => JSON.parse(String(options?.body)).faOpen)).toEqual([true, false]));
  await waitFor(() => expect(faSwitch).not.toBeChecked());
  expect(screen.getByRole('link', { name: '查看客诉解析' })).toHaveAttribute('href', '/app/customer-quality/analyses?complaintId=' + id);
  fireEvent.click(faSwitch);
  await waitFor(() => expect(faSwitch).toBeChecked());
  expect(await screen.findByText('ZX-FA-20260001')).toBeVisible();
  expect(writes().map(([, options]) => JSON.parse(String(options?.body)))).toEqual([
    { fields: {}, expectedVersion: item.version, faOpen: true },
    { fields: {}, expectedVersion: item.version + 1, faOpen: false },
    { fields: {}, expectedVersion: item.version + 2, faOpen: true },
  ]);
});

it('shows only the FA number on the analysis list and opens the original complaint from the details', async () => {
  const registered = { ...item, complaintNumber: 'ZX-RMA-20260001', faNumber: 'ZX-FA-20260001', faOpen: true };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    const resource = path.split('?')[0];
    if (resource === base + '/' + id) return Promise.resolve(registered);
    if (resource === base + '/failure-analyses') return Promise.resolve({ items: [registered], total: 1, page: 1, pageSize: 20 });
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  const number = await screen.findByRole('button', { name: 'ZX-FA-20260001' }, { timeout: 8000 });
  expect((await screen.findAllByRole('columnheader'))[1]).toHaveTextContent('FA 单号');
  expect(screen.queryByRole('columnheader', { name: '客诉单号' })).not.toBeInTheDocument();
  fireEvent.click(number);
  const detail = await screen.findByRole('region', { name: '客诉解析详情' });
  expect(within(detail).getByText('ZX-FA-20260001')).toBeVisible();
  expect(within(detail).queryByRole('region', { name: '责任判断' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '关闭客诉解析' })).not.toBeInTheDocument();
  const original = within(detail).getByRole('link', { name: 'ZX-RMA-20260001' });
  expect(original).toHaveAttribute('href', '/app/customer-quality?complaintId=' + id);
});

it('stops selected analyses using their versions and leaves a failed item selected for retry', async () => {
  const first = { ...item, faNumber: 'ZX-FA-20260001', faOpen: true };
  const second = { ...item, id: '33333333-3333-4333-8333-333333333333', faNumber: 'ZX-FA-20260002', faOpen: true, version: 3 };
  let active = [first, second];
  let rejectSecond = true;
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    const resource = path.split('?')[0];
    if (resource === base + '/failure-analyses') return { items: active, total: active.length, page: 1, pageSize: 20 };
    if (resource.endsWith('/failure-analysis') && init?.method === 'POST') {
      if (resource.includes(second.id) && rejectSecond) {
        rejectSecond = false;
        throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '版本已更新' }, 409);
      }
      const matched = active.find(row => resource.includes(row.id))!;
      active = active.filter(row => row.id !== matched.id);
      return { ...matched, faOpen: false, version: matched.version + 1 };
    }
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  await screen.findByText(first.faNumber, { selector: 'button', exact: true }, { timeout: 8000 });
  fireEvent.click((await screen.findAllByLabelText('选择当前页客诉解析', { exact: true }, { timeout: 8000 }))[0]!);
  const stopButton = () => screen.getByText('批量停用客诉解析', { selector: 'button span', exact: true });
  fireEvent.click(stopButton());
  const confirm = async () => {
    const dialog = await screen.findByRole('dialog', { name: '批量停用客诉解析' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认停用' }));
  };
  await confirm();
  expect(await screen.findByText(/已停用 1 条客诉解析，1 条未停用/)).toBeVisible();
  await waitFor(() => expect(screen.queryByText(first.faNumber, { selector: 'button', exact: true })).not.toBeInTheDocument());
  expect(screen.getByLabelText('选择客诉解析 ' + second.faNumber)).toBeChecked();
  expect(writes().map(([path, init]) => [path, JSON.parse(String(init?.body))])).toEqual([
    [base + '/' + id + '/failure-analysis', { action: 'CLOSE', expectedVersion: 1 }],
    [base + '/' + second.id + '/failure-analysis', { action: 'CLOSE', expectedVersion: 3 }],
  ]);
  fireEvent.click(stopButton());
  await confirm();
  expect(await screen.findByText('已停用 1 条客诉解析')).toBeVisible();
  await waitFor(() => expect(screen.queryByText(second.faNumber, { selector: 'button', exact: true })).not.toBeInTheDocument());
});

it('omits analysis selection when the user cannot stop any visible analysis', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.startsWith(base + '/failure-analyses')) return { items: [{ ...item, faNumber: 'ZX-FA-20260001', faOpen: true }], total: 1, page: 1, pageSize: 20 };
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: ['customer-quality:complaints:read'] };
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  expect(await screen.findByText('ZX-FA-20260001', { selector: 'button', exact: true }, { timeout: 8000 })).toBeVisible();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '批量停用客诉解析' })).not.toBeInTheDocument();
});

it('clears a selected analysis that is still visible but cannot be stopped after refresh', async () => {
  const first = { ...item, faNumber: 'ZX-FA-20260001', faOpen: true };
  const second = { ...first, id: '33333333-3333-4333-8333-333333333333', faNumber: 'ZX-FA-20260002' };
  let active: (typeof first)[] = [first, second];
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.startsWith(base + '/failure-analyses')) return { items: active, total: active.length, page: 1, pageSize: 20 };
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: permissions.filter(permission => !permission.endsWith(':closed-edit')) };
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  const selected = await screen.findByLabelText('选择客诉解析 ' + first.faNumber, {}, { timeout: 8000 });
  await waitFor(() => expect(selected).toBeEnabled());
  fireEvent.click(selected);
  expect(selected).toBeChecked();
  active = [{ ...first, version: first.version + 1, status: 'CLOSED' }, second];
  fireEvent.click(screen.getByLabelText('刷新', { exact: true }));
  await waitFor(() => {
    expect(screen.getByLabelText('选择客诉解析 ' + second.faNumber)).toBeEnabled();
    expect(screen.getByLabelText('选择客诉解析 ' + first.faNumber)).toBeDisabled();
  }, { timeout: 8000 });
  expect(screen.getByLabelText('选择客诉解析 ' + first.faNumber)).not.toBeChecked();
  expect(screen.queryByLabelText('台账批量操作')).not.toBeInTheDocument();
  expect(screen.queryByText('所选来源版本已更新。')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('confirms shared material differences, retains edits on cancellation and submits one change', async () => {
  const material = { id: '33333333-3333-4333-8333-333333333333', materialCode: 'M-OLD', materialName: '已有物料', supplierName: null, failureQuantity: 1, pcbaNumber: 'A' };
  const record = { ...item, analysisReferences: [{ id: 'mfa', number: 'ZX-MFA-20260001', materialId: material.id }], maintenance: {
    analysisUserId: null, analysisUserName: null, analysisNotes: null, analysisCompletedOn: null, materialCode: null, materialName: null,
    supplierProfileId: null, supplierName: null, dispositionNote: null, pcbaNumbers: ['A', 'B'], materials: [material],
  } };
  showContent(<CustomerFailureMaterials record={record} canEdit canLaunch={false} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => record} />);
  const summary = screen.getByText(/M-OLD/, { selector: 'summary' });
  expect(summary.parentElement).not.toHaveAttribute('open');
  fireEvent.click(summary);
  fireEvent.click(screen.getByRole('button', { name: '编辑物料 M-OLD' }));
  const dialog = within(await screen.findByRole('dialog', { name: '编辑失效物料' }));
  fireEvent.change(dialog.getByLabelText('PCBA 编号'), { target: { value: 'B' } });
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  const review = await screen.findByRole('dialog', { name: '确认同步失效物料' });
  expect(review).toHaveTextContent('ZX-MFA-20260001');
  expect(review).toHaveTextContent('PCBA 编号：A → B');
  fireEvent.click(within(review).getByRole('button', { name: '返回修改' }));
  expect(writes()).toHaveLength(0);
  expect(dialog.getByLabelText('PCBA 编号')).toHaveValue('B');
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  fireEvent.click(await screen.findByRole('button', { name: '确认同步' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]![1]?.body))).toMatchObject({ confirmMaterialSync: true, expectedVersion: 1, materials: [{ id: material.id, pcbaNumber: 'B' }] });
});

it('adds a searched failure material without requiring a supplier and keeps the saved row', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => path.includes('/maintenance-options')
    ? Promise.resolve({ items: path.includes('kind=materials') && path.includes('search=M-NEW') ? [{ id: 'M-NEW', label: 'M-NEW 新物料' }] : [], total: 1 })
    : read(path, init));
  const savedMaterial = { id: '33333333-3333-4333-8333-333333333333', materialCode: 'M-OLD', materialName: '已有物料', supplierName: null };
  const record = { ...item, maintenance: {
    analysisUserId: null, analysisUserName: null, analysisNotes: null, analysisCompletedOn: null, materialCode: null, materialName: null,
    supplierProfileId: null, supplierName: null, dispositionNote: null, materials: [savedMaterial],
  } };
  showContent(<CustomerFailureMaterials record={record} canEdit canLaunch onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => record} />);
  fireEvent.click(screen.getByRole('button', { name: '新增失效物料' }));
  const material = await screen.findByLabelText('失效物料', { selector: 'input' });
  fireEvent.mouseDown(material);
  fireEvent.change(material, { target: { value: 'M-NEW' } });
  fireEvent.click(await screen.findByText('M-NEW 新物料'));
  expect(screen.queryByLabelText('PCBA 编号')).not.toBeInTheDocument();
  fireEvent.click(within(screen.getByRole('dialog', { name: '新增失效物料' })).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0][1]?.body))).toMatchObject({ expectedVersion: 1, stage: 'ANALYSIS', materials: [
    { id: savedMaterial.id, materialCode: 'M-OLD', supplierProfileId: null }, { materialCode: 'M-NEW' },
  ] });
});

it('rechecks cross-organization deletion and read grants despite stale capabilities', async () => {
  const home = '33333333-3333-4333-8333-333333333333';
  useWorkTabsStore.getState().bindSession(`INTERNAL:${home}:user`);
  vi.mocked(getSession).mockResolvedValue({ userId: 'user', organizationId: home, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  const targetPath = `/api/v1/system/permissions?organizationId=${org}`;
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  let targetPermissions = [...permissions, 'customer-quality:complaints:delete'];
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path === targetPath) return { organizationId: org, permissions: targetPermissions };
    if (path.includes('/capabilities')) return { stages: [], canIssue: false, canDelete: true };
    return read(path, init);
  });
  show(`/app/customer-quality?organizationId=${org}`);
  fireEvent.click(await findDescription());
  expect(await screen.findByRole('button', { name: /删除台账/ })).toBeVisible();
  const gate = document.querySelector<HTMLDialogElement>('dialog.qms-session-verification')!;
  Object.assign(gate, { showModal: () => gate.setAttribute('open', ''), close: () => gate.removeAttribute('open') });
  targetPermissions = permissions;
  await act(async () => publishSessionSignal('revalidate'));
  expect(await findDescription()).toBeVisible();
  expect(screen.queryByRole('button', { name: /删除台账/ })).not.toBeInTheDocument();
  targetPermissions = [];
  await act(async () => publishSessionSignal('revalidate'));
  expect(await screen.findByText(/访问已失效/)).toBeVisible();
  expect(screen.queryByText('真实故障', { selector: 'button' })).not.toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path === targetPath)).toHaveLength(3);
});

it('does not fall back to legacy reports when the formal detail is missing', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const legacyPath = `/api/v1/customer-quality/complaints/${id}`;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    const unscoped = path.split('?')[0];
    if (unscoped === `${base}/${id}`) throw new ApiError({ code: 'CUSTOMER_COMPLAINT_NOT_FOUND', message: '' }, 404);
    return read(path, init);
  });
  show(`/app/customer-quality?complaintId=${id}&organizationId=${org}`);
  const drawer = await screen.findByRole('dialog', { name: '客诉详情' });
  expect(await within(drawer).findByRole('button', { name: '重试详情读取' })).toBeVisible();
  expect(within(drawer).queryByRole('region', { name: '客诉详情' })).not.toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.startsWith(legacyPath))).toBe(false);
});

it('shows the compact registration columns and the separate old-part section in the complaint details', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: [...permissions, 'customer-quality:issues:issue'] };
    if (path.includes('/capabilities')) return { stages: [], canIssue: true };
    if (path.startsWith(`${base}?`)) return { items: [{ ...item, stage: 'DISCONTINUED' }], total: 1 };
    return read(path, init);
  });
  show();
  const description = await findDescription();
  expect(screen.getAllByRole('columnheader').map(header => header.getAttribute('aria-label') ?? header.textContent)).toEqual([
    '选择', '客诉单号', '发生日期', '客户名称', '产品类型', '项目号', '问题描述', '严重度', '客诉类型', '项目状态', '追溯信息', '不良数量', '责任类型', '跟进人', '台账状态',
  ]);
  expect(screen.getByText('停产')).toBeVisible();
  expect(screen.getByRole('button', { name: item.complaintNumber })).toBeVisible();
  expect(screen.queryByRole('button', { name: '历史台账' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '按项目状态筛选' }));
  fireEvent.change(screen.getByLabelText('筛选项目状态'), { target: { value: 'DISCONTINUED' } });
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('stage=DISCONTINUED'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('stage=DISCONTINUED'))).toBe(true));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '筛选面板' })).not.toBeInTheDocument());
  fireEvent.click(description.isConnected ? description : await findDescription());
  const drawer = await screen.findByRole('dialog', { name: '客诉详情' });
  await within(drawer).findByRole('heading', { name: '基本信息' }, { timeout: 10_000 });
  expect(within(drawer).getAllByRole('heading').map(heading => heading.textContent)).toEqual(['基本信息', '旧件物流跟进', '失效分析', '责任判断', '处置跟进', '关闭跟进', '更新记录']);
  expect(within(drawer).getByText(item.complaintNumber)).toBeVisible();
});

it.each([false, true])('uses canIssue=%s to authorize ledger selection and issuing', async canIssue => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: canIssue ? permissions : [...permissions, 'customer-quality:issues:issue'] };
    if (path.includes('/capabilities')) return { stages: [], canIssue };
    return read(path, init);
  });
  show();
  await findDescription();
  if (canIssue) {
    const toolbar = within(screen.getByRole('group', { name: '台账工具栏' }));
    expect(toolbar.getByRole('button', { name: '发起客户8D' })).toBeDisabled();
    fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
    expect(toolbar.getByRole('button', { name: '发起客户8D' })).toBeEnabled();
  } else {
    expect(screen.queryByLabelText('选择客诉 真实故障')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '发起客户8D' })).not.toBeInTheDocument();
  }
});

it('shows the assigned maintenance stage and saves only that section at the displayed version', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const responsibility = { ...item, responsibilityCategory: 'MATERIAL' };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/capabilities')) return { stages: ['RESPONSIBILITY'] };
    if (path.endsWith('/maintenance')) return responsibility;
    if (path.endsWith('/analysis-attachments')) return [];
    return read(path, init);
  });
  show();
  fireEvent.click(await findDescription());
  fireEvent.click(await screen.findByRole('button', { name: '编辑责任判断' }, { timeout: 10_000 }));
  expect(screen.queryByRole('button', { name: '编辑失效分析' })).not.toBeInTheDocument();
  const editor = within(screen.getByRole('dialog', { name: '编辑责任判断' }));
  fireEvent.change(editor.getByLabelText('责任类型'), { target: { value: 'MATERIAL' } });
  fireEvent.click(editor.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(writes().some(([path, init]) => path.endsWith('/maintenance') && init?.method === 'PUT' && init.body === JSON.stringify({ expectedVersion: 1, stage: 'RESPONSIBILITY', responsibilityCategory: 'MATERIAL' }))).toBe(true));
});

it.each([false, true])('confirms deletion using the selected source version, bulk=%s', async bulk => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const second = { ...item, id: '33333333-3333-4333-8333-333333333333', version: 4, normalized: { ...item.normalized, defectDescription: '第二条故障' } };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.endsWith('/capabilities')) return { stages: [], canIssue: false, canDelete: true };
    if (init?.method === 'DELETE' || path.endsWith('/bulk-delete')) return { deletedIds: bulk ? [id, second.id] : [id] };
    if (path.startsWith(`${base}?`)) return { items: [item, second], total: 2 };
    return read(path, init);
  });
  show();
  await findDescription();
  if (bulk) {
    fireEvent.click(screen.getByRole('checkbox', { name: '选择当前页客诉' }));
    fireEvent.click(screen.getByRole('button', { name: '删除所选' }));
  } else {
    fireEvent.click(await findDescription());
    const drawer = within(await screen.findByRole('dialog', { name: '客诉详情' }));
    fireEvent.click(await drawer.findByRole('button', { name: '删除台账' }));
  }
  expect(writes()).toHaveLength(0);
  const confirmation = within(await screen.findByRole('dialog', { name: '删除客诉台账' }));
  fireEvent.click(confirmation.getByRole('button', { name: '确认删除' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0][0]).toBe(bulk ? `${base}/bulk-delete` : `${base}/${id}`);
  expect(writes()[0][1]?.method).toBe(bulk ? 'POST' : 'DELETE');
  expect(JSON.parse(String(writes()[0][1]?.body))).toEqual(bulk ? { items: [{ id, expectedVersion: 1 }, { id: second.id, expectedVersion: 4 }] } : { expectedVersion: 1 });
  expect(await screen.findByText(bulk ? '已删除 2 条客诉' : '已删除 1 条客诉')).toBeVisible();
});

it('shows the pending return and analysis reasons when batch closure is blocked', async () => {
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => path.startsWith(base + '?')
    ? { items: [{ ...item, returnRequired: true, faOpen: true, analysisStatus: 'PENDING' }], total: 1 } : fallback(path, init));
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  const close = screen.getByRole('button', { name: '批量关闭跟进' });
  expect(close).toBeDisabled();
  fireEvent.focus(close.parentElement!);
  const reason = await screen.findByRole('tooltip', {}, { timeout: 5000 });
  expect(reason).toHaveTextContent(/涉及退件.*客诉解析尚未完成/);
});

it.each([
  ['RESPONSIBILITY', '责任判断', '责任类型', 'NTF', { responsibilityCategory: 'NTF' }],
  ['DISPOSITION', '处置跟进', '旧件处置方案', '共用处置', { dispositionPlan: '共用处置' }],
  ['CLOSURE', '关闭跟进', '调查结论 / 关闭结果', '共用结论', { note: '共用结论' }],
] as const)('applies only changed fields for the %s batch', async (stage, label, field, value, changes) => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.endsWith('/my-permissions')) return { organizationId: org, permissions: [...permissions, 'customer-quality:complaints:close'] };
    if (path.endsWith('/capabilities')) return { stages: [stage], canIssue: false, canDelete: false };
    if (path.endsWith('/bulk-maintenance')) return { updatedIds: [id] };
    if (path.startsWith(`${base}?`)) return { items: [{ ...item, qualityEngineerId: 'user' }], total: 1 };
    return read(path, init);
  });
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  fireEvent.click(screen.getByRole('button', { name: `批量${label}` }));
  const dialog = within(await screen.findByRole('dialog', { name: `批量${label}` }));
  fireEvent.change(dialog.getByLabelText(field), { target: { value } });
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0][0]).toBe(`${base}/bulk-maintenance`);
  expect(writes()[0][1]?.method).toBe('PATCH');
  expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({ stage, items: [{ id, expectedVersion: 1 }], ...changes });
  expect(await screen.findByText('已更新 1 条客诉')).toBeVisible();
});

it('confirms recurrence and the target version before associating a complaint with a formal 8D', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const problemId = '33333333-3333-4333-8333-333333333333';
  const relatedId = '44444444-4444-4444-8444-444444444444';
  const eightD = '/api/v1/customer-quality/eight-d';
  const report = { organizationId: org, problemId, reportNumber: 'ZX8D-CQ0-2612-001', version: 7, status: 'IN_REVIEW', allowedActions: ['sources'], sources: [] };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.endsWith('/my-permissions')) return { organizationId: org, permissions: ['customer-quality:complaints:read', 'problem-index:read', 'customer-quality:issues:read', 'customer-quality:issues:sources'] };
    if (path.startsWith('/api/v1/problem-index?')) return { items: [{ ...report, id: problemId, summary: { title: '目标问题' } }] };
    if (path.startsWith(`${eightD}/${problemId}?`)) return report;
    if (path === `${eightD}/sources/preview`) return [{ sourceId: id, relatedSetToken: 'related-token', hasHiddenRelations: false,
      relatedProblems: [{ problemId: relatedId, reportNumber: 'ZX8D-CQ0-2611-001', title: '已有问题' }] }];
    if (path === `${eightD}/${problemId}/sources`) return report;
    return read(path, init);
  });
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  fireEvent.click(screen.getByRole('button', { name: '关联已有问题' }));
  const dialog = within(await screen.findByRole('dialog', { name: '关联已有问题' }));
  fireEvent.change(dialog.getByLabelText('搜索已有 8D'), { target: { value: report.reportNumber } });
  fireEvent.click(dialog.getByRole('button', { name: '搜索' }));
  fireEvent.click(await dialog.findByRole('radio', { name: /目标问题/ }));
  const recurrence = await dialog.findByLabelText(`复发关联结论 ${id}`);
  const confirm = dialog.getByRole('button', { name: '确认关联' });
  expect(confirm).toBeDisabled();
  fireEvent.change(recurrence, { target: { value: 'NOT_RECURRENCE' } });
  fireEvent.click(dialog.getByRole('checkbox', { name: '确认取消当前审批' }));
  expect(confirm).toBeDisabled();
  fireEvent.change(dialog.getByLabelText(`关联说明 ${id}`), { target: { value: '已核实为不同故障' } });
  fireEvent.click(confirm);
  expect(await screen.findByText(`已关联到 8D ${report.reportNumber}`)).toBeVisible();
  expect(writes().map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body))])).toEqual([
    [`${eightD}/sources/preview`, 'POST', { organizationId: org, problemId, sources: [{ sourceId: id, expectedVersion: 1 }] }],
    [`${eightD}/${problemId}/sources`, 'PUT', { organizationId: org, expectedVersion: 7, add: [{ sourceId: id, expectedVersion: 1 }], removeSourceIds: [],
      sourceConfirmations: [{ sourceId: id, relatedProblemIds: [relatedId], relatedSetToken: 'related-token', recurrence: 'NOT_RECURRENCE', reason: '已核实为不同故障' }], confirmCancelApproval: true }],
  ]);
});

it('changes the real ledger page size and retains the selected source version', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: [...permissions, 'customer-quality:issues:issue'] };
    if (path.includes('/capabilities')) return { stages: [], canIssue: true };
    return read(path, init);
  });
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  const columnSettings = screen.getByText('列设置', { selector: 'button span' }).closest('button')!;
  fireEvent.click(columnSettings);
  fireEvent.click(screen.getByLabelText('上移 责任类型', { selector: 'button' }));
  expect(screen.getByLabelText('选择客诉 真实故障')).toBeChecked();
  fireEvent.click(columnSettings);
  fireEvent.click(screen.getByTitle('2'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('page=2&pageSize=20'))).toBe(true));
  await screen.findByLabelText('选择客诉 真实故障');
  fireEvent.mouseDown(document.querySelector('.ant-pagination-options-size-changer [role="combobox"]')!);
  fireEvent.click(await screen.findByText('50 条/页', { selector: '.ant-select-item-option-content' }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('page=1&pageSize=50'))).toBe(true));
  expect(await screen.findByLabelText('选择客诉 真实故障')).toBeChecked();
  expect(screen.getByText('已选择 1/100 条（跨页保留）')).toBeVisible();
});

it('does not expose supplier draft copy or selection with copy-only access', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: ['customer-quality:complaints:read', 'supplier-quality:issues:copy'] };
    if (path.includes('/reference-options')) return { items: [{ id: org, label: '复制目标档案' }], total: 1 };
    if (path.endsWith('/source-copies/preview')) return { token: id, expiresAt: '2099-01-01T00:00:00Z', facts: [] };
    return read(path, init);
  });
  show();
  await findDescription();
  expect(screen.queryByRole('button', { name: '复制为供应商草稿' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('选择客诉 真实故障')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '发起客户8D' })).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('allows section maintenance without exposing supplier copy or 8D issuance', async () => {
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  expect(screen.getByRole('button', { name: '批量责任判断' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: '批量失效分析' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '复制为供应商草稿' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '发起客户8D' })).not.toBeInTheDocument();
});

it('selects across pages, customers and complaint types for the actual issuer instead of limiting to the source QE', async () => {
  const second = { ...item, id: '33333333-3333-4333-8333-333333333333', complaintNumber: 'CQ-N4-2', qualityEngineerId: 'another-qe', normalized: { ...item.normalized, customerName: '其他客户', complaintType: 'ZERO_KM', defectDescription: '第二条故障' } };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: [...permissions, 'customer-quality:issues:issue'] };
    if (path.includes('/capabilities')) return { stages: [], canIssue: true };
    if (path.includes('/eight-d/sources/preview')) return [item, second].map(row => ({ sourceId: row.id, relatedProblems: [], hasHiddenRelations: false, relatedSetToken: `token-${row.id}` }));
    if (path.includes('/assignment-options')) return { departments: [], users: [], departmentTotal: 0, userTotal: 0 };
    if (path.startsWith(`${base}?`)) return { items: [path.includes('page=2') ? second : item], total: 21, pageSize: 20 };
    return read(path, init);
  });
  show(); fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  fireEvent.click(screen.getByTitle('2'));
  fireEvent.click(await screen.findByLabelText('选择客诉 第二条故障'));
  fireEvent.click(screen.getByText('发起客户8D', { selector: 'button span' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/customer-quality/eight-d/sources/preview', expect.objectContaining({ body: JSON.stringify({ sources: [{ sourceId: id, expectedVersion: 1 }, { sourceId: second.id, expectedVersion: 1 }] }) })));
  const preview = await screen.findByRole('region', { name: '发单来源预览' });
  expect(preview).toHaveTextContent(item.normalized.defectDescription!);
  expect(preview).toHaveTextContent(second.normalized.defectDescription);
});

it('mounts the authorized stale-engineer handoff in the formal ledger detail', async () => {
  const stale = { ...item, warnings: [{ field: 'qualityEngineerId', code: 'ENGINEER_NO_LONGER_ELIGIBLE' }] };
  showContent(<CustomerLedgerDetail record={stale} candidates={[]} permissions={[...permissions, 'customer-quality:complaints:reassign']} organizationId={org}
    onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={vi.fn().mockResolvedValue(stale)} />);
  const handoff = within(screen.getByRole('region', { name: '基本信息' })).getByRole('button', { name: '配置质量工程师' });
  await act(async () => { fireEvent.click(handoff); });
  await waitFor(() => expect(screen.getByRole('combobox', { name: '接任质量工程师' })).toBeVisible(), { timeout: 5000 });
  expect(screen.getByLabelText('交接原因')).toBeVisible();
  expect(writes()).toHaveLength(0);
});

it('loads three formal views and paginates at the server without the legacy strict importer', async () => {
  show();
  expect(await findDescription()).toBeVisible();
  fireEvent.click(screen.getByLabelText('零公里'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('complaintType=ZERO_KM'))).toBe(true));
  fireEvent.click(screen.getByLabelText('售后'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('complaintType=AFTER_SALES'))).toBe(true));
  fireEvent.click(screen.getByTitle('2'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('page=2'))).toBe(true));
  expect(screen.queryByText(/severityPolicyVersion/)).not.toBeInTheDocument();
  expect(screen.queryByText('客户主数据保留入口')).not.toBeInTheDocument();
});
it('preserves declared ledger column widths for long descriptions', async () => {
  show();
  const description = await findDescription();
  expect(description.closest('table')).toHaveStyle({ tableLayout: 'fixed' });
  expect(description).toHaveClass('process-quality-detail-link');
});
it('opens the same ledger filter from the column header and toolbar', async () => {
  show();
  await findDescription();
  const header = screen.getByRole('button', { name: '按客户筛选' });
  await act(async () => { fireEvent.click(header); });
  const panel = await screen.findByLabelText('筛选面板', { selector: '[role="dialog"]' });
  await waitFor(() => expect(panel).toBeVisible());
  expect(within(panel).getByLabelText('筛选客户')).toBeInTheDocument();
  await act(async () => { fireEvent.keyDown(panel, { key: 'Escape' }); });
  expect(header).toHaveFocus();
  await waitFor(() => expect(panel).not.toBeInTheDocument());
  const toolbar = screen.getByLabelText('筛选条件', { selector: 'button' });
  await act(async () => { toolbar.focus(); fireEvent.click(toolbar); });
  const reopenedPanel = await screen.findByRole('dialog', { name: '筛选面板' }, { timeout: 5000 });
  await waitFor(() => expect(reopenedPanel).toBeVisible());
  fireEvent.click(within(reopenedPanel).getByRole('button', { name: '添加筛选条件' }));
  expect(within(reopenedPanel).getByLabelText('筛选客户')).toBeInTheDocument();
});
it('loads controlled deep-link detail and attachment resources in the target organization', async () => {
  show(`/app/customer-quality?complaintId=${id}&organizationId=${org}`);
  const detail = await screen.findByRole('region', { name: '客诉详情' });
  expect(await within(detail).findByText('实际工程师', { exact: true })).toBeVisible();
  await waitFor(() => {
    const paths = vi.mocked(apiRequest).mock.calls.map(([path]) => path);
    for (const resource of ['', '/attachments']) expect(paths).toContain(`${base}/${id}${resource}?organizationId=${org}`);
    expect(paths).not.toContain(`${base}/${id}/analysis-attachments?organizationId=${org}`);
  });
  expect(screen.getAllByText('未计算').length).toBeGreaterThan(0);
});
it('clears the ledger when the on-demand analysis attachment read is denied', async () => {
  let reject!: (cause: unknown) => void;
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const registered = { ...item, faNumber: 'ZX-FA-20260001', faOpen: true };
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (path === `${base}/${id}/analysis-attachments`) return new Promise((_resolve, fail) => { reject = fail; });
    if (path.split('?')[0] === `${base}/${id}`) return Promise.resolve(registered);
    if (path.startsWith(`${base}/failure-analyses?`)) return Promise.resolve({ items: [registered], total: 1 });
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  fireEvent.click(await findDescription());
  const detail = await screen.findByRole('region', { name: '客诉解析详情' });
  expect(within(detail).getByRole('region', { name: '失效分析附件' })).toBeVisible();
  await waitFor(() => expect(reject).toBeDefined());
  await act(async () => reject(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403)));
  expect(await screen.findByText(/访问已失效/)).toBeVisible();
  expect(screen.queryByRole('region', { name: '客诉解析详情' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '真实故障' })).not.toBeInTheDocument();
});
it('rejects invalid query identifiers rather than issuing arbitrary detail requests', async () => {
  show('/app/customer-quality?complaintId=../private&organizationId=invalid');
  expect(await screen.findByText('客诉链接参数无效')).toBeVisible();
  expect(apiRequest).not.toHaveBeenCalled();
});
it('requires a selected customer and preserves long descriptions and multi-quantity input', async () => {
  const customer = { id, organization_id: org, code: 'C-1', name: '客户主数据名称', active: true, version: 1 };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => path.endsWith('/customers') ? Promise.resolve([customer]) : read(path, init));
  show();
  fireEvent.click(await screen.findByLabelText('人工登记客诉'));
  const dialog = screen.getByRole('dialog', { name: '人工登记客诉' });
  const editor = within(dialog);
  await waitFor(() => expect(dialog).toBeVisible());
  const select = editor.getByRole('combobox', { name: '客户' });
  fireEvent.mouseDown(select);
  fireEvent.change(select, { target: { value: '未建档客户' } });
  fireEvent.mouseDown(editor.getByLabelText('件数'));
  const description = `  ${'异'.repeat(2000)}  `;
  await fillRegistrationFacts(editor, description, '20');
  const register = editor.getByRole('button', { name: '登记' });
  fireEvent.click(register);
  expect(await editor.findByText('请选择有效客户')).toBeVisible();
  expect(writes()).toHaveLength(0);
  fireEvent.mouseDown(select);
  fireEvent.change(select, { target: { value: customer.code } });
  await selectDropdownOption(customer.name);
  fireEvent.click(register);
  await waitFor(() => expect(writes()).toHaveLength(1));
  const body = JSON.parse(String(writes()[0]?.[1]?.body));
  expect(body).toMatchObject({ customerId: id, fields: { complaintType: 'ZERO_KM', quantity: '20', defectDescription: description } });
  expect(body).not.toHaveProperty('severity');
});

async function fillRegistrationFacts(editor: ReturnType<typeof within>, description: string, quantity: string) {
  const component = editor.getByRole('combobox', { name: '组件号' });
  fireEvent.mouseDown(component);
  fireEvent.change(component, { target: { value: 'C001' } });
  await selectDropdownOption('C001 · 测试组件');
  fireEvent.change(editor.getByLabelText('件数'), { target: { value: quantity } });
  fireEvent.change(editor.getByLabelText('详细故障描述'), { target: { value: description } });
  const date = editor.getByLabelText('发生日期');
  fireEvent.mouseDown(date);
  fireEvent.focus(date);
  fireEvent.change(date, { target: { value: '2026-12-01' } });
  fireEvent.keyDown(date, { key: 'Enter' });
}

async function selectDropdownOption(label: string) {
  fireEvent.click(await screen.findByText(label, { selector: '.ant-select-item-option-content' }, { timeout: 5000 }));
}
it('previews Chinese paste, explicitly selects a versioned supplement and reports actual results', async () => {
  show();
  fireEvent.click(await screen.findByLabelText('粘贴 / Excel 导入'));
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\t故障里程\n未知客户\t2\t异常2000' } });
  fireEvent.click(screen.getByLabelText('预览'));
  await screen.findByLabelText('第 2 行操作');
  fireEvent.change(screen.getByLabelText('第 2 行操作'), { target: { value: 'SUPPLEMENT' } });
  expect(screen.getByLabelText('继续，保留原文')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('第 2 行补充目标'), { target: { value: id } });
  fireEvent.click(screen.getByLabelText('第 2 行确认补充变更'));
  fireEvent.click(screen.getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes().some(([path]) => path.endsWith('/import/commit'))).toBe(true));
  const call = writes().find(([path]) => path.endsWith('/import/commit'))!;
  expect(JSON.parse(String(call[1]?.body))).toMatchObject({ mode: 'CONTINUE', rows: [{ action: 'SUPPLEMENT', targetId: id, expectedVersion: 1, fields: { mileage: '异常2000' } }] });
  expect(await screen.findByText(/实际新增 1/)).toBeVisible();
});
it('exposes detailed warning raw values on keyboard focus', async () => {
  show();
  const hint = await screen.findByLabelText('真实故障 待补正说明');
  fireEvent.focus(hint);
  expect(await screen.findByRole('tooltip')).toHaveTextContent('2000异常');
  expect(screen.getByRole('tooltip')).toHaveTextContent('故障里程');
});
it('keeps the edited draft and refreshes the expectedVersion after a conflict', async () => {
  let version = 1;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path === `${base}/${id}` && init?.method === 'PUT') { if (version === 1) { version = 2; throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409); } return { ...item, version: 3 }; }
    if (path === `${base}/${id}`) return { ...item, version };
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  fireEvent.click(await screen.findByLabelText('编辑登记'));
  fireEvent.change(screen.getByLabelText('详细故障描述', { selector: 'textarea' }), { target: { value: '保留草稿' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(screen.getByText(/已刷新服务器版本，草稿保留/)).toBeVisible(), { timeout: 5000 });
  expect(screen.getByLabelText('详细故障描述', { selector: 'textarea' })).toHaveValue('保留草稿');
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toMatchObject({ expectedVersion: 2, fields: { defectDescription: '保留草稿' } });
});
it.each([401, 403])('clears sensitive list/detail/draft on %s rather than leaving stale evidence', async status => {
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (init?.method === 'PUT') throw new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, status);
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  fireEvent.click(await screen.findByLabelText('编辑登记'));
  fireEvent.change(screen.getByLabelText('详细故障描述', { selector: 'textarea' }), { target: { value: '敏感草稿' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  expect(await screen.findByText(/访问已失效/)).toBeVisible();
  expect(screen.queryByDisplayValue('敏感草稿')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '真实故障' })).not.toBeInTheDocument();
});
it('does not allow a non-responsible feature holder to edit or close another engineer record', async () => {
  vi.mocked(getSession).mockResolvedValue({ userId: 'other', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:other`);
  show();
  fireEvent.click(await findDescription());
  const detail = await screen.findByRole('region', { name: '客诉详情' });
  expect(await within(detail).findByText('实际工程师', { exact: true })).toBeVisible();
  expect(screen.queryByRole('button', { name: '编辑登记' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '关闭台账' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '维护收件' })).not.toBeInTheDocument();
});
it('ignores an old scope detail that resolves after session change', async () => {
  let resolve!: (value: typeof item) => void;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => path === `${base}/${id}` ? new Promise(done => { resolve = done; }) : previous(path, init, options));
  show();
  fireEvent.click(await findDescription());
  await waitFor(() => expect(resolve).toBeDefined());
  vi.mocked(getSession).mockResolvedValue({ userId: 'other', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  act(() => useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:other`));
  await act(async () => { resolve(item); });
  expect(await findDescription()).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '客诉详情' })).not.toBeInTheDocument();
});

const assignedCandidates = [{ assignmentId: 'assignment', userId: 'user', fullName: '实际工程师', username: 'qe', positionName: '项目质量', departmentName: '质量' }];
it('keeps accepted CQE editing with responsibility assigned separately', async () => {
  const candidates = [{ ...assignedCandidates[0], projectQualified: false }, { ...assignedCandidates[0], assignmentId: 'project-assignment', userId: 'project-user', fullName: '项目工程师', projectQualified: true }];
  showContent(<DetailWithHeader record={item} candidates={candidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => item} />);
  await act(async () => { fireEvent.click(screen.getByLabelText('编辑登记')); });
  expect(screen.queryByLabelText('实际跟进质量工程师')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('调查情况'), { target: { value: '保留已接受责任的更新' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  const body = JSON.parse(String(writes()[0][1]?.body));
  expect(body.fields.investigation).toBe('保留已接受责任的更新');
  expect(body).not.toHaveProperty('qualityEngineerAssignmentId');
});

it.each(['FOLLOWING', 'CLOSED'] as const)('retains the owner while editing %s facts', async status => {
  const record = { ...item, status };
  showContent(<CustomerLedgerEditor record={record} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => record} />);
  expect(screen.queryByLabelText('实际跟进质量工程师')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('详细故障描述'), { target: { value: '允许正常补充事实' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ fields: { defectDescription: '允许正常补充事实' }, expectedVersion: 1 });
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).not.toHaveProperty('qualityEngineerAssignmentId');
});

function detailContent(record = item) {
  return <DetailWithHeader record={record} candidates={assignedCandidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => record} />;
}
it.each(['close', 'receiving'] as const)('discards only the confirmed local unknown %s attempt before starting the other action', async first => {
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => init?.method && writes().length === 1 ? Promise.reject(new TypeError('lost response')) : fallback(path, init, options));
  showContent(detailContent());
  fireEvent.click(screen.getByLabelText(first === 'close' ? '关闭台账' : '维护收件'));
  const label = first === 'close' ? '调查结论 / 关闭结果' : '快递单号';
  fireEvent.change(screen.getByLabelText(label), { target: { value: '原动作原文' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await screen.findByText(/保存结果未知/);
  await waitFor(() => expect(screen.getByText(/不会撤销服务端/)).toBeVisible(), { timeout: 5000 });
  const original = writes()[0]!;
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('继续编辑', { selector: 'button span' }));
  expect(screen.getByLabelText(label)).toHaveValue('原动作原文');
  expect(screen.getByLabelText(label)).toBeDisabled();
  expect(writes()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('放弃修改并关闭', { selector: 'button span' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes()).toHaveLength(1);
  fireEvent.click(screen.getByLabelText(first === 'close' ? '维护收件' : '关闭台账'));
  const nextLabel = first === 'close' ? '快递单号' : '调查结论 / 关闭结果';
  expect(screen.getByLabelText(nextLabel)).toBeEnabled();
  fireEvent.change(screen.getByLabelText(nextLabel), { target: { value: '新动作原文' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  const next = writes()[1]!;
  expect(next[0]).toBe(`${base}/${id}/${first === 'close' ? 'receiving' : 'close'}`);
  expect(JSON.parse(String(next[1]?.body))).toEqual({ expectedVersion: 1, ...(first === 'close' ? { courierNumber: '新动作原文' } : { note: '新动作原文' }) });
  expect(next[1]?.headers).not.toEqual(original[1]?.headers);
}, 30000);

it.each(['close', 'receiving'] as const)('keeps the exact unknown %s attempt when retrying without confirmed discard', async action => {
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => init?.method && writes().length === 1 ? Promise.reject(new TypeError('lost response')) : fallback(path, init, options));
  showContent(detailContent());
  fireEvent.click(screen.getByLabelText(action === 'close' ? '关闭台账' : '维护收件'));
  fireEvent.change(screen.getByLabelText(action === 'close' ? '调查结论 / 关闭结果' : '快递单号'), { target: { value: '同一原文' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await screen.findByText(/保存结果未知/);
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1]).toEqual(writes()[0]);
});

it.each(['archived', 'legacy'] as const)('retains archived %s read/history but excludes edit, receiving, reopening and source upload', async mode => {
  const record = Object.assign({ ...item, status: 'CLOSED' as const }, mode === 'archived' ? { archived: true } : { legacyStatus: 'ARCHIVED' });
  showContent(detailContent(record));
  await waitFor(() => expect(screen.queryByLabelText('正在读取来源附件')).not.toBeInTheDocument());
  expect(screen.getByRole('region', { name: '客诉详情' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '更新记录' }));
  expect(screen.getByText('暂无更新记录')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: '基本信息' })).toBeVisible();
  for (const name of ['编辑登记', '维护收件', '恢复跟进', '关闭台账']) expect(screen.queryByLabelText(name)).not.toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: '客诉来源附件' })).queryByLabelText('选择附件')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it.each(['edit', 'close', 'receiving'] as const)('blocks an open %s dispatch if the source becomes archived while CSRF is pending', async action => {
  let resolve!: (token: string) => void;
  const view = showContent(detailContent());
  fireEvent.click(screen.getByLabelText(action === 'edit' ? '编辑登记' : action === 'close' ? '关闭台账' : '维护收件'));
  fireEvent.change(screen.getByLabelText(action === 'edit' ? '详细故障描述' : action === 'close' ? '调查结论 / 关闭结果' : '快递单号'), { target: { value: '归档前的本地输入' } });
  vi.mocked(csrfToken).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  fireEvent.click(screen.getByLabelText(action === 'edit' ? '保存台账' : '保存台账动作'));
  await waitFor(() => expect(csrfToken).toHaveBeenCalledTimes(1));
  view.rerender(testContent(detailContent(Object.assign({ ...item, version: 2 }, { archived: true }))));
  await act(async () => { resolve('late'); });
  expect(writes()).toHaveLength(0);
});

it('blocks an already open editor as soon as its source becomes archived', async () => {
  const view = showContent(detailContent());
  fireEvent.click(screen.getByLabelText('编辑登记'));
  fireEvent.change(screen.getByLabelText('详细故障描述'), { target: { value: '本地草稿' } });
  view.rerender(testContent(detailContent(Object.assign({ ...item, version: 2 }, { archived: true }))));
  expect(screen.queryByRole('dialog', { name: '编辑台账' })).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('keeps the closed receipt exception limited to courier and receipt without closed edit permission', async () => {
  showContent(<CustomerLedgerDetail record={{ ...item, status: 'CLOSED', returnRequired: true }} candidates={assignedCandidates} userId="user"
    permissions={permissions.filter(permission => !permission.endsWith(':closed-edit'))} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => undefined} />);
  fireEvent.click(screen.getByLabelText('维护收件'));
  const dialog = within(await screen.findByRole('dialog', { name: '维护收件' }));
  expect(dialog.getByRole('switch', { name: '是否涉及退件' })).toBeDisabled();
  expect(dialog.getByLabelText('故障件退库日期')).toBeDisabled();
  expect(dialog.getByLabelText('收件日期')).toBeEnabled();
  fireEvent.change(dialog.getByLabelText('快递单号'), { target: { value: 'YTO-1' } });
  fireEvent.click(dialog.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, courierNumber: 'YTO-1' });
});

it('keeps ordinary CLOSED records editable with closed-edit and leaves reopening available', async () => {
  showContent(detailContent(Object.assign({ ...item, status: 'CLOSED' as const }, { archived: false })));
  expect(screen.getByLabelText('恢复跟进')).toBeEnabled();
  expect(screen.getByLabelText('维护收件')).toBeEnabled();
  fireEvent.click(screen.getByLabelText('编辑登记'));
  fireEvent.change(screen.getByLabelText('详细故障描述'), { target: { value: '关闭后补充的事实' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, fields: { defectDescription: '关闭后补充的事实' } });
});

it('uses CAS after a local unknown discard instead of undoing or replaying the original server action', async () => {
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => {
    if (init?.method && writes().length === 1) throw new TypeError('lost close response');
    if (init?.method && writes().length === 2) throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409);
    return fallback(path, init, options);
  });
  const latest = { ...item, status: 'CLOSED' as const, version: 2 };
  const refresh = vi.fn().mockResolvedValue(latest);
  showContent(<CustomerLedgerDetail record={item} candidates={assignedCandidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={refresh} />);
  fireEvent.click(screen.getByLabelText('关闭台账'));
  fireEvent.change(screen.getByLabelText('调查结论 / 关闭结果'), { target: { value: '服务端可能已经关闭' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await screen.findByText(/保存结果未知/);
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('放弃修改并关闭', { selector: 'button span' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getByLabelText('维护收件'));
  fireEvent.change(screen.getByLabelText('快递单号'), { target: { value: '新收件原文' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await screen.findByText(/已刷新服务器版本，草稿保留/);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('快递单号')).toHaveValue('新收件原文');
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(3));
  expect(writes().map(([path]) => path)).toEqual([`${base}/${id}/close`, `${base}/${id}/receiving`, `${base}/${id}/receiving`]);
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 1, courierNumber: '新收件原文' });
  expect(JSON.parse(String(writes()[2]?.[1]?.body))).toEqual({ expectedVersion: 2, courierNumber: '新收件原文' });
});

it('maintains only courier and received date, with no fabricated received quantity or date', async () => {
  showContent(detailContent());
  fireEvent.click(screen.getByLabelText('维护收件'));
  expect(screen.getByLabelText('收件日期')).toHaveValue('');
  expect(screen.queryByLabelText('实收数量')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('快递单号'), { target: { value: 'SF123' } });
  fireEvent.change(screen.getByLabelText('收件日期'), { target: { value: '2026-10-27' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]?.[0]).toBe(`${base}/${id}/receiving`);
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, courierNumber: 'SF123', receivedOn: '2026-10-27' });
});
it.each([['FOLLOWING', '关闭台账', '调查结论 / 关闭结果', 'close'], ['CLOSED', '恢复跟进', '恢复原因', 'reopen']] as const)('keeps %s ledger action separate from 8D', async (status, button, label, endpoint) => {
  showContent(detailContent({ ...item, status }));
  fireEvent.click(screen.getByLabelText(button));
  expect(screen.getByLabelText('保存台账动作')).toBeDisabled();
  fireEvent.change(screen.getByLabelText(label), { target: { value: '  实际结论或原因  ' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]?.[0]).toBe(`${base}/${id}/${endpoint}`);
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, note: '  实际结论或原因  ' });
});
it('does not grant close or edit from a stale engineer assignment flagged by the server', () => {
  showContent(detailContent({ ...item, warnings: [{ field: 'qualityEngineerId', code: 'ENGINEER_NO_LONGER_ELIGIBLE' }] }));
  expect(screen.queryByLabelText('编辑登记')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('关闭台账')).not.toBeInTheDocument();
});
it('protects manual raw input on cancel and only discards after explicit confirmation', async () => {
  const close = vi.fn();
  showContent(<CustomerLedgerEditor onDenied={vi.fn()} onSaved={vi.fn()} onClose={close} refreshDetail={async () => undefined} />);
  fireEvent.change(screen.getByLabelText('详细故障描述'), { target: { value: '  未保存原文  ' } });
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('继续编辑', { selector: 'button span' }));
  expect(screen.getByLabelText('详细故障描述')).toHaveValue('  未保存原文  ');
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('放弃修改并关闭', { selector: 'button span' }));
  expect(close).toHaveBeenCalledTimes(1);
});
it('searches existing customers and saves the selected identity with the FA switch', async () => {
  const customer = { id, organization_id: org, code: 'C-1', name: '客户主数据名称', active: true, version: 1 };
  showContent(<CustomerLedgerEditor canToggleAnalysis customers={[customer]} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => undefined} />);
  await waitFor(() => expect(screen.getByRole('dialog', { name: '人工登记客诉' })).toBeVisible());
  const select = screen.getByLabelText('客户');
  fireEvent.mouseDown(select);
  fireEvent.change(select, { target: { value: 'C-1' } });
  await selectDropdownOption(customer.name);
  expect(screen.queryByLabelText('关联客户主数据')).not.toBeInTheDocument();
  await fillRegistrationFacts(within(screen.getByRole('dialog', { name: '人工登记客诉' })), '匹配客户的故障', '1');
  const control = screen.getByRole('switch', { name: '是否启动客诉解析' });
  expect(control).not.toBeChecked();
  fireEvent.click(control);
  expect(control).toBeChecked();
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'FAE 解析人员' }));
  await selectDropdownOption('解析工程师 / 质量');
  const due = screen.getByLabelText('要求完成日期');
  fireEvent.mouseDown(due); fireEvent.focus(due);
  fireEvent.change(due, { target: { value: '2026-12-30' } });
  fireEvent.keyDown(due, { key: 'Enter' });
  fireEvent.click(screen.getByLabelText('登记'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ customerId: id, returnRequired: true, faOpen: true, analysisUserId: 'user', analysisDueOn: '2026-12-30', fields: { customerName: customer.name } });
});
it('edits the customer association without overwriting an imported customer cell', async () => {
  const customer = { id, organization_id: org, code: 'C-1', name: '客户主数据名称', active: true, version: 1 };
  const record = { ...item, customerId: null, raw: { ...item.raw, customerName: '  客户原文  ' } };
  showContent(<CustomerLedgerEditor record={record} customers={[customer]} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => record} />);
  await waitFor(() => expect(screen.getByRole('dialog', { name: '编辑台账' })).toBeVisible());
  const select = screen.getByLabelText('客户');
  fireEvent.mouseDown(select);
  fireEvent.change(select, { target: { value: customer.code } });
  await selectDropdownOption(customer.name);
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ customerId: id, fields: {} });
  expect(JSON.parse(String(writes()[0]?.[1]?.body)).fields).toEqual({});
});

it('shows the matched customer from import preview and preserves the raw name when opting out', async () => {
  const customer = { id, organization_id: org, code: 'C-1', name: '客户主数据名称', active: true, version: 1 };
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => path.endsWith('/import/preview')
    ? Promise.resolve({ ...preview, items: [{ ...preview.items[0], customerId: id }] }) : previous(path, init, options));
  showContent(<CustomerLedgerImportPanel existing={[]} customers={[customer]} onDenied={vi.fn()} onClose={vi.fn()} onCommitted={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n  C-1  \t2' } });
  fireEvent.click(screen.getByLabelText('预览'));
  const selection = await screen.findByLabelText('第 2 行关联客户');
  expect(selection).toHaveDisplayValue('自动匹配：C-1 · 客户主数据名称');
  fireEvent.change(selection, { target: { value: '' } });
  fireEvent.click(screen.getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body)).rows[0]).toMatchObject({ customerId: null, fields: { customerName: '  C-1  ' } });
});
it.each(['CANCEL', 'SKIP_ERRORS'] as const)('sends explicit %s choice without turning warnings into fake success', async mode => {
  showContent(<CustomerLedgerImportPanel existing={[]} onDenied={vi.fn()} onClose={vi.fn()} onCommitted={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n未知客户\t错误原文' } });
  fireEvent.click(screen.getByLabelText('预览'));
  await screen.findByLabelText('第 2 行操作');
  fireEvent.click(screen.getByLabelText(mode === 'CANCEL' ? '取消本次导入' : '跳过错误行'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toMatchObject({ mode });
  expect(writes()[1]?.[0]).toBe(`${base}/import/commit`);
});
it('retains a failed supplement raw row and refreshes its target version instead of retrying successful rows', async () => {
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.endsWith('/import/commit')) return { ...preview, items: [{ ...preview.items[0], outcome: 'FAILED', errorCode: 'CONCURRENCY_CONFLICT' }], created: 0, failed: 1 };
    if (path === `${base}/${id}`) return { ...item, version: 8 };
    return previous(path, init, options);
  });
  showContent(<CustomerLedgerImportPanel existing={[item]} onDenied={vi.fn()} onClose={vi.fn()} onCommitted={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n  原客户  \t异常件数' } });
  fireEvent.click(screen.getByLabelText('预览'));
  await screen.findByLabelText('第 2 行操作');
  fireEvent.change(screen.getByLabelText('第 2 行操作'), { target: { value: 'SUPPLEMENT' } });
  fireEvent.change(screen.getByLabelText('第 2 行补充目标'), { target: { value: id } });
  fireEvent.click(screen.getByLabelText('第 2 行确认补充变更'));
  fireEvent.click(screen.getByLabelText('继续，保留原文'));
  fireEvent.click(await screen.findByText('保留失败行并刷新版本，重新预览', { selector: 'button span' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(`${base}/${id}`, expect.anything()));
  await waitFor(() => expect(screen.getByLabelText('预览')).toBeEnabled());
  fireEvent.click(screen.getByLabelText('预览'));
  await screen.findByLabelText('第 2 行操作');
  const lastPreview = writes().filter(([path]) => path.endsWith('/import/preview')).at(-1)!;
  expect(JSON.parse(String(lastPreview[1]?.body))).toMatchObject({ rows: [{ fields: { customerName: '  原客户  ', quantity: '异常件数' }, targetId: id, expectedVersion: 8 }] });
  expect(screen.getByLabelText('第 2 行确认补充变更')).not.toBeChecked();
});

it('rebases an edit onto fresh concurrent facts and sends only the local diff, not old quantity or protected investigation', async () => {
  const original = { ...item, raw: { ...item.raw, defectDescription: '原故障', investigation: '已有调查' } };
  const latest = { ...original, version: 2, raw: { ...original.raw, quantity: '3', productModel: '服务器新增型号' }, normalized: { ...original.normalized, quantity: 3 } };
  vi.mocked(apiRequest).mockRejectedValueOnce(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409)).mockResolvedValueOnce({ ...latest, version: 3 });
  showContent(<CustomerLedgerEditor record={original} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = screen.getByRole('dialog', { name: '编辑台账' });
  fireEvent.change(within(dialog).getByLabelText('详细故障描述'), { target: { value: '  本地故障  ' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  await waitFor(() => expect(within(dialog).getByLabelText('件数')).toHaveValue('3'));
  expect(within(dialog).queryByLabelText('产品型号')).not.toBeInTheDocument();
  expect(within(dialog).getByLabelText('详细故障描述')).toHaveValue('  本地故障  ');
  expect(JSON.parse(String(writes()[0]?.[1]?.body)).fields).toEqual({ defectDescription: '  本地故障  ' });
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, fields: { defectDescription: '  本地故障  ' } });
});

it('keeps an edited VIN recoverable when the server switches the complaint type', async () => {
  const original = { ...item, raw: { complaintType: 'AFTER_SALES', vin: '原VIN' } };
  const latest = { ...original, version: 2, raw: { ...original.raw, complaintType: 'ZERO_KM' } };
  vi.mocked(apiRequest).mockRejectedValueOnce(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409)).mockResolvedValueOnce({ ...latest, version: 3 });
  showContent(<CustomerLedgerEditor record={original} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = within(screen.getByRole('dialog', { name: '编辑台账' }));
  fireEvent.change(dialog.getByLabelText('VIN'), { target: { value: '本地VIN' } });
  fireEvent.click(dialog.getByLabelText('保存台账'));
  const confirmation = await dialog.findByLabelText('确认保留本地冲突值');
  expect(dialog.getByLabelText('保存台账')).toBeDisabled();
  expect(dialog.getByLabelText('VIN')).toHaveValue('本地VIN');
  fireEvent.click(confirmation);
  fireEvent.click(dialog.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body)).fields).toEqual({ complaintType: 'AFTER_SALES', vin: '本地VIN' });
});

it.each([
  ['CONCURRENCY_CONFLICT', false],
  ['CUSTOMER_LEDGER_PROJECT_MISMATCH', false],
  ['CUSTOMER_LEDGER_PROJECT_MISMATCH', true],
] as const)('recovers a newly mapped project after %s (local component change: %s)', async (errorCode, localComponentChange) => {
  const original = { ...item, raw: { complaintType: 'AFTER_SALES', componentCode: 'PENDING' } };
  const version = errorCode === 'CONCURRENCY_CONFLICT' ? 2 : 1;
  const latest = { ...original, version, raw: { ...original.raw, componentCode: version === 2 ? 'MAPPED' : 'PENDING' }, mapping: localComponentChange ? null : {
    outcome: 'matched', project: { status: 'ACTIVE', code: 'PROJECT-B', stage: 'MASS_PRODUCTION' },
  } as NonNullable<typeof item.mapping> };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  let updateCount = 0;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.includes('/project-options?')) return { exactMatch: true, items: path.includes('search=PROJECT-A') ? [{ code: 'PROJECT-A', name: '项目 A', projectCode: 'PROJECT-A', stage: 'MASS_PRODUCTION' }] : [] };
    if (path.includes('/component-options?')) return { exactMatch: true, items: path.includes('search=LOCAL') ? [{ code: 'LOCAL', name: '本地组件', projectCode: updateCount ? 'PROJECT-B' : null, stage: null }] : [] };
    if (init?.method === 'PUT' && ++updateCount === 1) throw new ApiError({ code: errorCode, message: '' }, 409);
    return read(path, init, options);
  });
  showContent(<CustomerLedgerEditor record={original} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = within(screen.getByRole('dialog', { name: '编辑台账' }));
  async function chooseMasterOption(label: string, search: string, option: string) {
    const field = dialog.getByRole('combobox', { name: label });
    act(() => field.focus());
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveAttribute('aria-expanded', 'true');
    fireEvent.change(field, { target: { value: search } });
    const choice = await waitFor(() => {
      const list = document.getElementById(field.getAttribute('aria-controls') ?? '');
      if (!list) throw new Error(`未找到${label}下拉选项`);
      const match = within(list).getByRole('option', { name: option });
      expect(match).toBeVisible();
      return match;
    }, { timeout: 5000 });
    fireEvent.click(choice);
  }
  if (localComponentChange) await chooseMasterOption('组件号', 'LOCAL', 'LOCAL · 本地组件');
  await chooseMasterOption('项目号', 'PROJECT-A', 'PROJECT-A · 项目 A');
  fireEvent.change(dialog.getByLabelText('详细故障描述'), { target: { value: '保留其他修改' } });
  fireEvent.click(dialog.getByLabelText('保存台账'));
  const adopt = await dialog.findByRole('button', { name: '采用组件映射项目' });
  expect(dialog.getByLabelText('项目号')).toHaveValue('PROJECT-B');
  expect(dialog.getByLabelText('保存台账')).toBeDisabled();
  fireEvent.click(adopt);
  fireEvent.click(dialog.getByLabelText('保存台账'));
  await waitFor(() => expect(updateCount).toBe(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: version, fields: { defectDescription: '保留其他修改', ...(localComponentChange ? { componentCode: 'LOCAL' } : {}) } });
}, 60000);

it('shows original, server and local values for an actual edit conflict and requires explicit confirmation', async () => {
  const original = { ...item, raw: { ...item.raw, defectDescription: '原故障' } };
  const latest = { ...original, version: 2, raw: { ...original.raw, defectDescription: '服务器故障' } };
  vi.mocked(apiRequest).mockRejectedValueOnce(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409)).mockResolvedValueOnce({ ...latest, version: 3 });
  showContent(<CustomerLedgerEditor record={original} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = screen.getByRole('dialog', { name: '编辑台账' });
  fireEvent.change(within(dialog).getByLabelText('详细故障描述'), { target: { value: '本地故障' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  const conflict = await within(dialog).findByRole('region', { name: '字段冲突核对' });
  expect(conflict).toHaveTextContent('原：原故障');
  expect(conflict).toHaveTextContent('服务器：服务器故障');
  expect(conflict).toHaveTextContent('本地：本地故障');
  expect(within(dialog).getByLabelText('保存台账')).toBeDisabled();
  expect(writes()).toHaveLength(1);
  fireEvent.click(within(conflict).getByLabelText('确认保留本地冲突值'));
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toMatchObject({ expectedVersion: 2, fields: { defectDescription: '本地故障' } });
});

it('shows known customer names and an explicit fallback for an unresolved server choice during a conflict', async () => {
  const originalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const serverId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const localId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const original = { ...item, customerId: originalId };
  const latest = { ...original, customerId: serverId, version: 2, normalized: { ...item.normalized, customerName: null } };
  const customers = [{ id: originalId, code: 'C-A', name: '原合作客户' }, { id: localId, code: 'C-C', name: '拟关联客户' }]
    .map(customer => ({ ...customer, organization_id: org, active: true, version: 1 }));
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  let attempts = 0;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => {
    if (init?.method !== 'PUT') return fallback(path, init, options);
    if (++attempts === 1) return Promise.reject(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409));
    return Promise.resolve({ ...latest, version: 3, customerId: localId });
  });
  showContent(<CustomerLedgerEditor record={original} customers={customers} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = within(await screen.findByRole('dialog', { name: '编辑台账' }));
  fireEvent.mouseDown(dialog.getByLabelText('客户'));
  fireEvent.change(dialog.getByLabelText('客户'), { target: { value: 'C-C' } });
  await selectDropdownOption('拟关联客户');
  fireEvent.click(dialog.getByLabelText('保存台账'));
  const conflict = await dialog.findByRole('region', { name: '字段冲突核对' });
  expect(conflict).toHaveTextContent('原：原合作客户');
  expect(conflict).toHaveTextContent('服务器：服务器选项名称不可用');
  expect(conflict).toHaveTextContent('本地：拟关联客户');
  for (const value of [originalId, serverId, localId]) expect(conflict).not.toHaveTextContent(value);
  expect(dialog.getByLabelText('保存台账')).toBeDisabled();
  fireEvent.click(within(conflict).getByLabelText('确认保留本地冲突值'));
  fireEvent.click(dialog.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, fields: {}, customerId: localId });
});

it.each([
  ['analysisUserId', '人员', 'ANALYSIS', 'personnel', 'FAE 解析人员', 'analysisUserName'],
  ['supplierProfileId', '供应商', 'ANALYSIS', 'suppliers', '供应商', 'supplierName'],
  ['responsibleDepartmentId', '部门', 'RESPONSIBILITY', 'departments', '责任部门', 'responsibleDepartmentName'],
] as const)('shows the selected %s name during maintenance conflict review', async (field, type, stage, kind, inputLabel, nameField) => {
  const beforeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const serverId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const localId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const maintenance = { analysisUserId: null, analysisUserName: null, analysisNotes: null, analysisCompletedOn: null, materialCode: null,
    materialName: null, supplierProfileId: null, supplierName: null, dispositionNote: null };
  const original = { ...item, maintenance: { ...maintenance, [field]: beforeId, [nameField]: '原' + type } };
  const latest = { ...original, version: 2, maintenance: { ...maintenance, [field]: serverId, [nameField]: '服务器' + type } };
  const options = [{ id: beforeId, label: '原' + type }, { id: localId, label: '新选' + type }];
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  let attempts = 0;
  vi.mocked(apiRequest).mockImplementation((path, init, config) => {
    if (path.includes('/business-people/candidates')) return Promise.resolve({ items: options.map(option => ({ userId: option.id, name: option.label, departments: [] })), total: 2 });
    if (path.includes('/maintenance-options?kind=' + kind)) return Promise.resolve({ items: path.includes('selectedId=') ? options.filter(option => path.includes(option.id)) : options, total: options.length });
    if (init?.method !== 'PUT') return fallback(path, init, config);
    if (++attempts === 1) return Promise.reject(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409));
    return Promise.resolve({ ...latest, version: 3 });
  });
  showContent(<CustomerLedgerMaintenance record={original} stage={stage} allowed pending={false} canDispatch={() => true}
    onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.mouseDown(dialog.getByLabelText(inputLabel, { selector: 'input' }));
  await selectDropdownOption('新选' + type);
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  const conflict = await dialog.findByRole('region', { name: '字段冲突核对' });
  expect(conflict).toHaveTextContent('原：原' + type);
  expect(conflict).toHaveTextContent('服务器：服务器' + type);
  expect(conflict).toHaveTextContent('本地：新选' + type);
  for (const value of [beforeId, serverId, localId]) expect(conflict).not.toHaveTextContent(value);
  fireEvent.click(within(conflict).getByLabelText('确认保留本地冲突值'));
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, stage, [field]: localId });
});

it('rebases receiving onto the latest untouched date and sends only the changed courier', async () => {
  const original = { ...item, courierNumber: '原单号', receivedOn: '2026-10-25' };
  const latest = { ...original, version: 2, receivedOn: '2026-10-27' };
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  let receivingWrites = 0;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path === `${base}/${id}/receiving` && init?.method === 'PUT') {
      if (++receivingWrites === 1) throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409);
      return { ...latest, version: 3 };
    }
    return fallback(path, init, options);
  });
  showContent(<CustomerLedgerDetail record={original} candidates={assignedCandidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => latest} />);
  fireEvent.click(screen.getByLabelText('维护收件'));
  const dialog = screen.getByRole('dialog', { name: '维护收件' });
  fireEvent.change(within(dialog).getByLabelText('快递单号'), { target: { value: '本地单号' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账动作'));
  await waitFor(() => expect(within(dialog).getByLabelText('收件日期')).toHaveValue('2026-10-27'));
  expect(within(dialog).getByLabelText('快递单号')).toHaveValue('本地单号');
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, courierNumber: '本地单号' });
  fireEvent.click(within(dialog).getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, courierNumber: '本地单号' });
});

it('requires confirmation of a same-field receiving conflict instead of blindly advancing the version', async () => {
  const original = { ...item, courierNumber: '原单号' };
  const latest = { ...original, version: 2, courierNumber: '服务器单号' };
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  let receivingWrites = 0;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path === `${base}/${id}/receiving` && init?.method === 'PUT') {
      if (++receivingWrites === 1) throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409);
      return { ...latest, version: 3 };
    }
    return fallback(path, init, options);
  });
  showContent(<CustomerLedgerDetail record={original} candidates={assignedCandidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => latest} />);
  fireEvent.click(screen.getByLabelText('维护收件'));
  const dialog = screen.getByRole('dialog', { name: '维护收件' });
  fireEvent.change(within(dialog).getByLabelText('快递单号'), { target: { value: '本地单号' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账动作'));
  const conflict = await within(dialog).findByRole('region', { name: '字段冲突核对' });
  expect(conflict).toHaveTextContent('原：原单号');
  expect(conflict).toHaveTextContent('服务器：服务器单号');
  expect(conflict).toHaveTextContent('本地：本地单号');
  expect(within(dialog).getByLabelText('保存台账动作')).toBeDisabled();
  fireEvent.click(within(conflict).getByLabelText('确认保留本地冲突值'));
  fireEvent.click(within(dialog).getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, courierNumber: '本地单号' });
});

it('sends imported additions without an engineer choice', async () => {
  show();
  fireEvent.click(await screen.findByLabelText('粘贴 / Excel 导入'));
  const dialog = screen.getByRole('dialog', { name: '粘贴 / Excel 导入' });
  fireEvent.change(within(dialog).getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n  人工行  \t2\n  待分配行  \t\n  映射行  \t' } });
  fireEvent.click(within(dialog).getByLabelText('预览'));
  await within(dialog).findByLabelText('第 2 行操作');
  expect(within(dialog).queryByLabelText(/实际跟进质量工程师/)).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  const rows = JSON.parse(String(writes()[1]?.[1]?.body)).rows;
  expect(rows).toEqual([
    { rowNumber: 2, action: 'ADD', fields: { customerName: '  人工行  ', quantity: '2' } },
    { rowNumber: 3, action: 'ADD', fields: { customerName: '  待分配行  ', quantity: '' } },
    { rowNumber: 4, action: 'ADD', fields: { customerName: '  映射行  ', quantity: '' } },
  ]);
});

it('keeps engineer responsibility outside SUPPLEMENT preview and commit', async () => {
  show();
  fireEvent.click(await screen.findByLabelText('粘贴 / Excel 导入'));
  const dialog = screen.getByRole('dialog', { name: '粘贴 / Excel 导入' });
  fireEvent.change(within(dialog).getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n  原文  \t2' } });
  fireEvent.click(within(dialog).getByLabelText('预览'));
  fireEvent.change(await within(dialog).findByLabelText('第 2 行操作'), { target: { value: 'SUPPLEMENT' } });
  expect(within(dialog).queryByLabelText('第 2 行实际跟进质量工程师')).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByLabelText('预览'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body)).rows[0]).not.toHaveProperty('qualityEngineerAssignmentId');
  fireEvent.change(await within(dialog).findByLabelText('第 2 行补充目标'), { target: { value: id } });
  fireEvent.click(within(dialog).getByLabelText('第 2 行确认补充变更'));
  fireEvent.click(within(dialog).getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes()).toHaveLength(3));
  const row = JSON.parse(String(writes()[2]?.[1]?.body)).rows[0];
  expect(row).toMatchObject({ action: 'SUPPLEMENT', targetId: id, expectedVersion: 1, fields: { customerName: '  原文  ', quantity: '2' } });
  expect(row).not.toHaveProperty('qualityEngineerAssignmentId');
  expect(row.fields).not.toHaveProperty('investigation');
});

it.each(['changed', 'unresolved', 'unchanged', 'empty'] as const)('F1QUALITY2P2 confirms only an effective %s customer association when ADD becomes SUPPLEMENT', async mode => {
  const customerA = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', organization_id: org, code: 'C-A', name: '原关联客户', active: true, version: 1 };
  const customerB = { ...customerA, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', code: 'C-B', name: '新关联客户' };
  const oldId = mode === 'unresolved' ? 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' : customerA.id;
  const target = { ...item, customerId: oldId };
  showContent(<CustomerLedgerImportPanel existing={[target]} customers={[customerA, customerB]} onDenied={vi.fn()} onClose={vi.fn()} onCommitted={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n来源原文\t2' } });
  fireEvent.click(screen.getByLabelText('预览'));
  const selected = mode === 'empty' ? '' : mode === 'unchanged' ? customerA.id : customerB.id;
  fireEvent.change(await screen.findByLabelText('第 2 行关联客户'), { target: { value: selected } });
  fireEvent.change(screen.getByLabelText('第 2 行操作'), { target: { value: 'SUPPLEMENT' } });
  fireEvent.change(screen.getByLabelText('第 2 行补充目标'), { target: { value: id } });
  const changes = screen.getByText(/核对具体变更/).closest('details')!;
  if (mode === 'changed' || mode === 'unresolved') {
    expect(changes).toHaveTextContent(`客户主数据关联原：${mode === 'unresolved' ? '已关联，客户名称不可用' : 'C-A · 原关联客户'} → 补充：C-B · 新关联客户`);
  } else expect(within(changes).queryByText('客户主数据关联')).not.toBeInTheDocument();
  expect(screen.getByLabelText('继续，保留原文')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('第 2 行确认补充变更'));
  fireEvent.change(screen.getByLabelText('第 2 行关联客户'), { target: { value: customerA.id } });
  expect(screen.getByLabelText('第 2 行确认补充变更')).not.toBeChecked();
  expect(screen.getByLabelText('继续，保留原文')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('第 2 行关联客户'), { target: { value: selected } });
  fireEvent.click(screen.getByLabelText('第 2 行确认补充变更'));
  fireEvent.click(screen.getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body)).rows[0]).toMatchObject({ action: 'SUPPLEMENT', targetId: id, customerId: selected || null, fields: { customerName: '来源原文', quantity: '2' } });
});

async function findRetryButton(label: string) {
  const button = (await screen.findByText(label, { selector: 'button > span' })).closest('button')!;
  expect(button).toHaveAccessibleName(label);
  expect(button).toBeVisible();
  return button;
}

it.each([['candidates', '工程师'], ['customers', '客户']] as const)('retries a failed on-demand %s lookup without replacing the detail or reloading successful resources', async (resource, label) => {
  let failed = false;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.includes(`/${resource}`) && !failed) { failed = true; throw new ApiError({ code: 'SERVICE_UNAVAILABLE', message: '' }, 503); }
    if (path.includes('/customers')) return [{ id, organization_id: org, code: 'C-RETRY', name: '重试读取的客户', active: true, version: 1 }];
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  const detail = await screen.findByRole('region', { name: '客诉详情' });
  const retry = await findRetryButton(`重试${label}选项`);
  const sibling = resource === 'customers' ? 'candidates' : 'customers';
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.endsWith(`/${sibling}`))).toHaveLength(1));
  if (resource === 'candidates') expect(screen.queryByLabelText('编辑登记')).not.toBeInTheDocument();
  const detailReads = vi.mocked(apiRequest).mock.calls.filter(([path]) => path === `${base}/${id}`).length;
  fireEvent.click(retry);
  expect(await screen.findByLabelText('编辑登记')).toBeVisible();
  expect(screen.getByLabelText('关闭台账')).toBeVisible();
  await waitFor(() => expect(screen.queryByText(`重试${label}选项`, { selector: 'button > span' })).not.toBeInTheDocument());
  expect(screen.getByRole('region', { name: '客诉详情' })).toBe(detail);
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.endsWith(`/${resource}`))).toHaveLength(2);
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.endsWith(`/${sibling}`))).toHaveLength(1);
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path === `${base}/${id}`)).toHaveLength(detailReads);
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.includes('/my-permissions'))).toHaveLength(1);
  expect(writes()).toHaveLength(0);
}, 60000);

it.each([401, 403])('clears ledger and detail when an on-demand lookup retry returns %s', async status => {
  let candidateReads = 0;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.endsWith('/candidates')) {
      if (++candidateReads === 1) throw new Error('候选人员读取失败');
      throw new ApiError({ code: status === 401 ? 'AUTH_SESSION_REQUIRED' : 'FEATURE_PERMISSION_DENIED', message: '' }, status);
    }
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  expect(await screen.findByRole('region', { name: '客诉详情' })).toBeVisible();
  fireEvent.click(await findRetryButton('重试工程师选项'));
  expect(await screen.findByText(/访问已失效/)).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '客诉详情' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '真实故障' })).not.toBeInTheDocument();
  expect(candidateReads).toBe(2);
  expect(screen.queryByLabelText('编辑登记')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('关闭台账')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('aborts an on-demand lookup retry on scope change and ignores its late denial', async () => {
  let candidateReads = 0;
  let reject!: (cause: unknown) => void; let signal: AbortSignal | undefined;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.endsWith('/candidates')) {
      if (++candidateReads === 1) throw new Error('候选人员读取失败');
      signal = init?.signal ?? undefined;
      return new Promise((_resolve, fail) => { reject = fail; });
    }
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  fireEvent.click(await findRetryButton('重试工程师选项'));
  await waitFor(() => expect(reject).toBeDefined());
  vi.mocked(getSession).mockResolvedValue({ userId: 'other', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  act(() => useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:other`));
  expect(await findDescription()).toBeVisible();
  expect(signal?.aborted).toBe(true);
  await act(async () => { reject(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403)); });
  expect(screen.queryByText(/访问已失效/)).not.toBeInTheDocument();
  expect(await findDescription()).toBeVisible();
});

it('lets the corresponding QE edit investigation while FOLLOWING without requiring or forcing closure', async () => {
  showContent(detailContent());
  fireEvent.click(screen.getByLabelText('编辑登记'));
  const dialog = screen.getByRole('dialog', { name: '编辑台账' });
  const investigation = within(dialog).getByLabelText('调查情况');
  expect(investigation).not.toBeRequired();
  fireEvent.change(investigation, { target: { value: '  跟进中的实际调查  ' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]?.[0]).toBe(`${base}/${id}`);
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, fields: { investigation: '  跟进中的实际调查  ' } });
});

it('does not expose investigation at registration or replay a protected original field from registrar fact edits', async () => {
  const view = showContent(<CustomerLedgerEditor onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => undefined} />);
  const create = screen.getByRole('dialog', { name: '人工登记客诉' });
  expect(within(create).queryByLabelText('调查情况')).not.toBeInTheDocument();
  view.unmount();
  showContent(detailContent({ ...item, qualityEngineerId: null, qualityEngineerAssignmentId: null, qualityEngineerSource: null, raw: { ...item.raw, investigation: '保留的历史调查' } }));
  fireEvent.click(screen.getByLabelText('编辑登记'));
  const edit = screen.getByRole('dialog', { name: '编辑台账' });
  expect(within(edit).queryByLabelText('调查情况')).not.toBeInTheDocument();
  fireEvent.change(within(edit).getByLabelText('件数'), { target: { value: '4' } });
  fireEvent.click(within(edit).getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body)).fields).toEqual({ quantity: '4' });
});
