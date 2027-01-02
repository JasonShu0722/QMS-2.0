import type { components } from '@qms/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { CustomerLedgerEditor } from './customer-ledger-editor';

vi.mock('../../api/client', async () => ({ ...(await vi.importActual<typeof import('../../api/client')>('../../api/client')), apiRequest: vi.fn(), csrfToken: vi.fn(), getSession: vi.fn() }));
vi.setConfig({ testTimeout: 30_000 });

type MasterOptions = components['schemas']['CustomerLedgerMasterOptionsDto'];
const org = '22222222-2222-4222-8222-222222222222';
const mapped: MasterOptions['items'][number] = { code: 'COMP-42', name: '现有组件', projectCode: 'PRJ-42', stage: 'NEW_PRODUCT' };
const project: MasterOptions['items'][number] = { code: 'PRJ-17', name: '现有项目', projectCode: 'PRJ-17', stage: 'MASS_PRODUCTION' };
const customer: components['schemas']['CustomerMasterDto'] = { id: 'customer', organization_id: org, code: 'C-42', name: '有效客户', active: true, version: 1 };
const projectEngineer = { assignmentId: 'project', userId: 'person-project', fullName: '项目工程师张岚', username: 'zhanglan', departmentName: null, positionName: null };
const customerEngineer = { assignmentId: 'customer', userId: 'person-customer', fullName: '客户工程师李华', username: 'lihua', departmentName: null, positionName: null };
const mappingResponse = vi.fn();
const readOptions = vi.fn<(kind: 'component' | 'project', search: string, signal?: AbortSignal | null) => Promise<MasterOptions>>();
const writes = () => vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method);

async function mount(canToggleAnalysis = false) {
  const props = { organizationId: org, onDenied: vi.fn(), onSaved: vi.fn(), onClose: vi.fn(), refreshDetail: async () => undefined };
  const view = render(<CustomerLedgerEditor canToggleAnalysis={canToggleAnalysis} {...props} customers={[customer, { ...customer, id: 'inactive', name: '停用客户', active: false }]} />);
  await waitFor(() => expect(view.getByRole('dialog')).toBeVisible(), { timeout: 4000 });
  return { ...view, props };
}

function search(label: string, term: string) {
  const field = screen.getByRole('combobox', { name: label });
  fireEvent.mouseDown(field);
  fireEvent.change(field, { target: { value: term } });
  return field;
}

async function fillRequiredFacts() {
  search('客户', 'C-42');
  await choose('有效客户');
  fireEvent.change(screen.getByLabelText('详细故障描述'), { target: { value: '实测异常' } });
  fireEvent.change(screen.getByLabelText('件数'), { target: { value: '2' } });
  const date = screen.getByLabelText('发生日期');
  fireEvent.mouseDown(date);
  fireEvent.focus(date);
  fireEvent.change(date, { target: { value: '2026-12-01' } });
  fireEvent.keyDown(date, { key: 'Enter' });
}

async function choose(name: string | RegExp) {
  fireEvent.click(await screen.findByText(name, { selector: '.ant-select-item-option-content' }, { timeout: 5000 }));
}

beforeEach(() => {
  useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:user`);
  vi.mocked(getSession).mockReset().mockResolvedValue({ userId: 'user', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  vi.mocked(csrfToken).mockReset().mockResolvedValue('csrf');
  mappingResponse.mockReset().mockReturnValue({ items: [projectEngineer, customerEngineer] });
  readOptions.mockReset().mockImplementation(async (kind, term) => {
    const item = kind === 'project' ? project : mapped;
    return { exactMatch: item.code === term, items: item.code.includes(term) ? [item] : [] };
  });
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path, init) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname.endsWith('-options')) {
      expect(url.searchParams.get('organizationId')).toBe(org);
      return readOptions(url.pathname.endsWith('component-options') ? 'component' : 'project', url.searchParams.get('search')!, init?.signal);
    }
    if (url.pathname.endsWith('/candidates')) {
      expect(url.searchParams.get('organizationId')).toBe(org);
      return mappingResponse(url.searchParams);
    }
    if (init?.method) return { id: 'saved', version: 1 };
    throw new Error(`Unexpected API: ${path}`);
  });
});

it('shows return by default and requires FAE and due date when analysis is enabled', async () => {
  await mount(true);
  expect(screen.getByRole('switch', { name: '是否涉及退件' })).toBeChecked();
  expect(screen.getByLabelText('快递单号')).toBeVisible();
  fireEvent.click(screen.getByRole('switch', { name: '是否涉及退件' }));
  expect(screen.queryByLabelText('快递单号')).toBeNull();
  fireEvent.click(screen.getByRole('switch', { name: '是否启动客诉解析' }));
  expect(screen.getByLabelText('要求完成日期')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '登记' }));
  expect(await screen.findByText('请选择 FAE 解析人员并填写要求完成日期')).toBeVisible();
  expect(writes()).toHaveLength(0);
});

it('requires the five registration facts for after-sales and keeps all date inputs inside their pickers', async () => {
  await mount();
  expect(screen.getByLabelText('追溯码')).toBeInTheDocument();
  expect(screen.queryByLabelText('VIN')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('上线日期')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('批次')).not.toBeInTheDocument();
  const region = screen.getByLabelText('发生区域');
  expect(region).toHaveRole('combobox');
  fireEvent.change(region, { target: { value: '海外' } });
  fireEvent.change(screen.getByLabelText('客诉类型'), { target: { value: 'AFTER_SALES' } });
  expect(screen.getByLabelText('VIN')).toBeInTheDocument();
  expect(screen.getByLabelText('生产日期')).not.toBeRequired();
  fireEvent.click(screen.getByRole('button', { name: '登记' }));
  await waitFor(() => expect(screen.getByText('请选择有效客户')).toBeVisible(), { timeout: 3000 });
  expect(screen.getByText('请选择或登记待配置组件')).toBeVisible();
  expect(screen.getByText('请填写详细故障描述')).toBeVisible();
  expect(screen.getByText('请输入正整数件数')).toBeVisible();
  expect(screen.getByText('请选择发生日期')).toBeVisible();
  expect(writes()).toHaveLength(0);
  expect(readOptions).not.toHaveBeenCalled();
  const occurrence = screen.getByLabelText('发生日期');
  const occurrenceField = occurrence.closest('.customer-ledger-editor-field')!;
  fireEvent.click(occurrenceField.firstElementChild!);
  fireEvent.click(occurrenceField);
  expect(screen.getByLabelText('发生日期')).not.toHaveFocus();
  expect(screen.getByLabelText('发生日期').closest('.ant-picker')).not.toBeNull();
  const extras = screen.getByText('补充信息').closest('details');
  expect(extras).not.toHaveAttribute('open');
  for (const label of ['购车日期', '车辆交付日期', '车辆下线日期', '生产日期']) {
    expect(screen.getByLabelText(label).closest('.ant-picker')).not.toBeNull();
  }
  search('客户', '停用客户');
  expect(screen.queryByText('停用客户', { selector: '.ant-select-item-option-content' })).not.toBeInTheDocument();
  fireEvent.mouseDown(screen.getByLabelText('件数'));
  search('组件号', mapped.code);
  await choose(/现有组件/);
  await fillRequiredFacts();
  for (const quantity of ['0', '-1', '1.2', '1e2']) {
    fireEvent.change(screen.getByLabelText('件数'), { target: { value: quantity } });
    fireEvent.click(screen.getByRole('button', { name: '登记' }));
    expect(screen.getByText('请输入正整数件数')).toBeVisible();
    expect(writes()).toHaveLength(0);
  }
  fireEvent.change(screen.getByLabelText('件数'), { target: { value: '2' } });
  fireEvent.click(screen.getByRole('button', { name: '登记' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0][1]?.body)).fields).toMatchObject({ complaintType: 'AFTER_SALES', occurredOn: '2026-12-01', occurredAtRegion: '海外' });
});

it.each(['NEW_PRODUCT', 'MASS_PRODUCTION', 'DISCONTINUED'] as const)('shows the named %s default and persists a manual override with trace codes', async stage => {
  readOptions.mockResolvedValue({ exactMatch: true, items: [{ ...mapped, stage }] });
  mappingResponse.mockImplementation((query: URLSearchParams) => {
    expect(query.get('componentCode')).toBe(mapped.code);
    return { items: [projectEngineer, customerEngineer], mapping: { outcome: 'matched', project: { stage }, projectEngineer, customerEngineer } };
  });
  await mount();
  search('组件号', mapped.code);
  await choose(/现有组件/);
  expect(screen.getByLabelText('项目号')).toHaveValue('PRJ-42');
  const suggested = stage === 'NEW_PRODUCT' ? projectEngineer : customerEngineer;
  const override = stage === 'NEW_PRODUCT' ? customerEngineer : projectEngineer;
  expect(await screen.findByText(new RegExp(suggested.fullName))).toBeVisible();
  expect(screen.getByRole('combobox', { name: '当前跟进人' })).toBeVisible();
  search('客诉责任工程师', override.fullName);
  await choose(new RegExp(override.fullName));
  await fillRequiredFacts();
  for (const code of ['TR-1', 'TR-2']) {
    search('追溯码', code);
    await choose(code);
  }
  fireEvent.click(screen.getByRole('button', { name: '登记' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0][1]?.body))).toMatchObject({ organizationId: org, customerId: customer.id,
    qualityEngineerId: override.userId,
    fields: { complaintType: 'ZERO_KM', componentCode: mapped.code, occurredOn: '2026-12-01', barcodes: ['TR-1', 'TR-2'] } });
});

it('adds a missing component with an explicit selection and optionally chooses an existing project', async () => {
  await mount();
  search('组件号', 'NEW-42');
  await choose('新建待配置组件「NEW-42」');
  expect(writes()).toHaveLength(0);
  search('项目号', 'PRJ');
  await choose(/现有项目/);
  await fillRequiredFacts();
  expect(screen.getByRole('combobox', { name: '客诉责任工程师' }).closest('.ant-select')).toHaveTextContent('搜索姓名或部门');
  fireEvent.click(screen.getByRole('button', { name: '登记' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0][1]?.body))).toMatchObject({ organizationId: org, registerPendingComponent: true, fields: { complaintType: 'ZERO_KM', componentCode: 'NEW-42', projectCode: project.code } });
});

it('ignores an obsolete option lookup denial while the latest search remains usable', async () => {
  let oldSignal: AbortSignal | null | undefined;
  let rejectOld!: (error: unknown) => void;
  readOptions.mockImplementation((_kind, term, signal) => {
    if (term !== 'old') return Promise.resolve({ exactMatch: true, items: [mapped] });
    oldSignal = signal;
    return new Promise((_resolve, reject) => { rejectOld = reject; });
  });
  const { props } = await mount();
  expect(readOptions).not.toHaveBeenCalled();
  const field = search('组件号', 'old');
  await waitFor(() => expect(oldSignal).toBeDefined());
  fireEvent.change(field, { target: { value: mapped.code } });
  await choose(/现有组件/);
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => rejectOld(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403)));
  expect(props.onDenied).not.toHaveBeenCalled();
  expect(screen.getByLabelText('项目号')).toHaveValue('PRJ-42');
});
