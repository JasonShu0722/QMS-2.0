import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { CustomerLedgerDetail } from './customer-ledger-detail';
import { CustomerFailureAnalysisDetail } from './CustomerFailureAnalysisDetail';
import type { LedgerDetail } from './customer-ledger-ui';

vi.mock('../../api/client', async () => ({ ...(await vi.importActual<typeof import('../../api/client')>('../../api/client')), apiRequest: vi.fn(), csrfToken: vi.fn(), getSession: vi.fn() }));

const record: LedgerDetail = {
  analysisUserId: 'analyst', analysisDueOn: '2026-12-31', id: 'complaint', organizationId: 'org', complaintNumber: 'CQ-258', version: 1, status: 'FOLLOWING', legacyStatus: 'OPEN', customerId: null,
  normalized: {
    complaintType: 'AFTER_SALES', customerName: '客户', terminalCustomerName: null, projectCode: 'P-258', componentCode: null,
    productModel: null, defectDescription: '接头开裂', quantity: 2, vin: null, barcode: 'LEGACY-258', batch: null, mileage: null,
    occurredOn: null, productionOn: null, purchaseOn: null, vehicleDeliveryOn: null, vehicleOfflineOn: null, onlineOn: null,
    occurredAtLocation: null, occurredAtRegion: null, serviceMode: null, interceptionStatus: null, investigation: null,
  },
  raw: { barcode: 'LEGACY-258' }, warnings: [], registeredByUserId: 'registrar', qualityEngineerId: null, qualityEngineerAssignmentId: null,
  qualityEngineerSource: null, stage: null, mapping: null, mileageBand: null, serviceMonths: null, misTag: null, courierNumber: 'EXP-258',
  receivedOn: null, closedAt: null, closedByUserId: null, closureNote: null, createdAt: '2026-12-09T01:00:00Z',
  history: [{ id: 'event', sequence: 1, eventType: 'REGISTERED', fromStatus: '', toStatus: 'FOLLOWING', note: '首次登记', actorUserId: 'registrar', createdAt: '2026-12-09T01:00:00Z' }],
};

beforeEach(() => {
  vi.mocked(csrfToken).mockReset().mockResolvedValue('csrf');
  vi.mocked(getSession).mockReset().mockResolvedValue({ userId: 'registrar', organizationId: 'org', accountType: 'INTERNAL', landingPath: '/app/workbench' });
  vi.mocked(apiRequest).mockReset().mockImplementation(async path => {
    if (path.split('?')[0].endsWith('/8d')) throw new ApiError({ code: 'CUSTOMER_LEDGER_ROUTE_REQUIRED', message: '' }, 409);
    return [];
  });
});

function content(item = record, headerActions?: HTMLElement | null, permissions = ['customer-quality:complaints:write'], onSaved = vi.fn(), refreshDetail = async () => item) {
  return <ConfigProvider theme={{ token: { motion: false } }}><LanguageProvider><MemoryRouter><UnsavedChangesProvider>
    <CustomerLedgerDetail record={item} candidates={[]} userId="registrar" permissions={permissions} stages={['REGISTRATION', 'ANALYSIS', 'DISPOSITION']}
      headerActions={headerActions} onDenied={vi.fn()} onSaved={onSaved} refreshDetail={refreshDetail} />
  </UnsavedChangesProvider></MemoryRouter></LanguageProvider></ConfigProvider>;
}

it('uses the process field grid across the detail sections and keeps the formal ledger history', () => {
  render(content());
  const detail = within(screen.getByRole('region', { name: '客诉详情' }));
  const headings = detail.getAllByRole('heading', { level: 5 }).filter(heading => heading.textContent !== '更新记录');
  expect(headings.map(heading => heading.textContent)).toEqual(['基本信息', '旧件物流跟进', '失效分析', '责任判断', '处置跟进', '关闭跟进']);
  for (const heading of headings) {
    expect(heading.closest('header')).toHaveClass('process-quality-registration-header');
    expect(heading.closest('section')?.querySelector('dl')).toHaveClass('process-quality-registration-fields');
  }
  expect(detail.getByText('项目号', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^P-258$/);
  expect(detail.getByText('追溯码', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^LEGACY-258$/);
  expect(detail.queryByText('登记事实与原填写（含待补正值）')).not.toBeInTheDocument();
  const toggle = detail.getByRole('button', { name: '更新记录' });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(detail.queryByRole('table', { name: '更新记录' })).not.toBeInTheDocument();
  fireEvent.click(toggle);
  const updates = detail.getByRole('table', { name: '更新记录' });
  expect(within(updates).getByText('2026-12-09', { selector: 'time' })).toHaveAttribute('datetime', '2026-12-09T01:00:00Z');
  expect(within(updates).getAllByRole('columnheader').map(column => column.textContent)).toEqual(['时间', '更新内容', '更新人']);
  expect(detail.getByRole('cell', { name: '首次登记' })).toBeInTheDocument();
  expect(within(updates).queryByText('REGISTERED')).not.toBeInTheDocument();
  expect(within(updates).queryByText('registrar')).not.toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.split('?')[0].endsWith('/8d'))).toBe(false);
});

it('shows a reconstructed change once and hides the raw history continuation rows', () => {
  const original = record.history[0]!;
  render(content({ ...record, history: [
    { ...original, content: '更新客诉登记 · 发生日期：2026-12-01 → 2026-12-03' },
    { ...original, id: 'second', sequence: 2, content: '', note: '{"part":2}' },
  ] }));
  fireEvent.click(screen.getByRole('button', { name: '更新记录' }));
  const updates = within(screen.getByRole('table', { name: '更新记录' }));
  expect(updates.getAllByRole('row')).toHaveLength(2);
  fireEvent.click(updates.getByRole('button', { name: '更新客诉登记' }));
  expect(updates.getByText('发生日期：2026-12-01 → 2026-12-03')).toBeVisible();
});

it('shows every canonical barcode once in the basic section', () => {
  const normalized = { ...record.normalized, barcode: 'CODE-1', barcodes: ['CODE-1', 'CODE-2'] };
  render(content({ ...record, normalized }));
  const field = screen.getByText('追溯码', { selector: 'dt' }).nextElementSibling! as HTMLElement;
  expect(within(field).getByText('CODE-1')).toBeVisible();
  expect(within(field).getByText('CODE-2')).toBeVisible();
});

it.each(['AFTER_SALES', 'ZERO_KM'] as const)('shows FA source facts with the original %s field rules', complaintType => {
  const source = { ...record, faNumber: 'ZX-FA-20260001', faOpen: true, mileageBand: '≤5000', misTag: '3MIS', serviceMonths: 2,
    normalized: { ...record.normalized, complaintType, quantity: 5, vin: 'VIN-TEST', barcodes: ['TRACE-1', 'TRACE-2'], productionOn: '2026-12-07', mileage: 3000 },
  };
  render(<LanguageProvider><MemoryRouter><CustomerFailureAnalysisDetail record={source} permissions={[]} stages={[]}
    onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => source} /></MemoryRouter></LanguageProvider>);
  const summary = within(screen.getByRole('region', { name: '原单信息' }));
  expect(summary.getByText('当前跟进人', { selector: 'dt' }).nextElementSibling).toHaveTextContent('未分配');
  expect(summary.getByText('件数', { selector: 'dt' }).nextElementSibling).toHaveTextContent('5');
  expect(summary.getByText('2026-12-07')).toBeVisible();
  expect(summary.getByText('TRACE-1')).toBeVisible();
  expect(summary.getByText('TRACE-2')).toBeVisible();
  if (complaintType === 'AFTER_SALES') {
    expect(summary.getByText('VIN-TEST')).toBeVisible();
    expect(summary.getByText('3000')).toBeVisible();
    expect(summary.getByText('≤5000')).toBeVisible();
    expect(summary.getByText('3MIS')).toBeVisible();
  } else {
    expect(summary.queryByText('VIN-TEST')).not.toBeInTheDocument();
    expect(summary.queryByText('3000')).not.toBeInTheDocument();
    expect(summary.queryByText('3MIS')).not.toBeInTheDocument();
  }
});

it('portals the edit registration action and removes it when write permission is lost', async () => {
  render(<div data-testid="drawer-header-actions" />);
  const host = screen.getByTestId('drawer-header-actions');
  const view = render(content(record, null));
  expect(screen.queryByRole('button', { name: '编辑登记' })).not.toBeInTheDocument();
  view.rerender(content(record, host));
  const button = within(host).getByRole('button', { name: '编辑登记' });
  expect(within(screen.getByRole('region', { name: '客诉详情' })).queryByRole('button', { name: '编辑登记' })).not.toBeInTheDocument();
  fireEvent.click(button);
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  view.rerender(content(record, host, []));
  expect(within(host).queryByRole('button', { name: '编辑登记' })).not.toBeInTheDocument();
});

it('shows FA startup in basic information and moves receipt controls into their own section', () => {
  render(content(record, null));
  const analysis = screen.getByRole('region', { name: '失效分析' });
  const disposition = screen.getByRole('region', { name: '处置跟进' });
  const basics = screen.getByRole('region', { name: '基本信息' });
  const receipt = screen.getByRole('region', { name: '旧件物流跟进' });
  expect(within(basics).getByRole('switch', { name: '是否启动客诉解析' })).not.toBeChecked();
  expect(within(basics).getByText('客诉责任工程师', { selector: 'dt' }).nextElementSibling).toHaveTextContent('待分配');
  expect(screen.queryByText('人员来源')).not.toBeInTheDocument();
  expect(within(analysis).queryByRole('button', { name: '登记客诉解析' })).not.toBeInTheDocument();
  expect(within(analysis).getByRole('button', { name: '编辑失效分析' })).toBeVisible();
  expect(within(analysis).getByText('旧件处置意见')).toBeVisible();
  expect(within(disposition).queryByText('旧件处置意见')).toBeNull();
  expect(within(disposition).getByRole('button', { name: '编辑处置跟进' })).toBeVisible();
  expect(within(disposition).queryByRole('button', { name: '维护收件' })).not.toBeInTheDocument();
  expect(within(receipt).getByRole('button', { name: '维护收件' })).toBeVisible();
  expect(basics.nextElementSibling).toBe(receipt);
  expect(receipt.nextElementSibling).toBe(analysis);
});

it('does not show internal warning codes or the closer account identifier', async () => {
  render(content({ ...record, closedByUserId: 'hidden-user-id', warnings: [
    { field: 'qualityEngineerId', code: 'ENGINEER_NOT_CONFIGURED' }, { field: 'stage', code: 'PROJECT_STAGE_CHANGED' }, { field: 'newApiField', code: 'UNKNOWN_NEW_CODE' },
  ] }));
  fireEvent.focus(screen.getByRole('button', { name: /待补正说明/ }));
  const tooltip = await screen.findByRole('tooltip');
  expect(tooltip).toHaveTextContent('客诉责任工程师：未配置可用人员');
  expect(tooltip).toHaveTextContent('项目阶段已变化，请核对客诉责任工程师');
  expect(tooltip).toHaveTextContent('请核对登记信息');
  expect(tooltip).not.toHaveTextContent(/qualityEngineerId|newApiField|UNKNOWN_NEW_CODE/);
  expect(screen.getByText('关闭人', { selector: 'dt' }).nextElementSibling).toHaveTextContent('姓名不可用');
  expect(screen.queryByText('hidden-user-id')).not.toBeInTheDocument();
});

it('keeps the saved switch state on conflict and reloads the current version before retrying', async () => {
  const latest = { ...record, version: 2, faOpen: false };
  const saved = { ...latest, faOpen: true, version: 3 };
  const onSaved = vi.fn();
  const refresh = vi.fn().mockResolvedValue(latest);
  const baseline = vi.mocked(apiRequest).getMockImplementation()!;
  let rejected = false;
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (init?.method !== 'PUT') return baseline(path, init);
    if (rejected) return Promise.resolve(saved);
    rejected = true;
    return Promise.reject(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409));
  });
  const view = render(content(record, null, undefined, onSaved, refresh));
  const control = screen.getByRole('switch', { name: '是否启动客诉解析' });
  fireEvent.click(control);
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(control).not.toBeChecked();
  expect(onSaved).not.toHaveBeenCalled();
  view.rerender(content(latest, null, undefined, onSaved, refresh));
  await waitFor(() => expect(control).toBeEnabled());
  fireEvent.click(control);
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
  expect(vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => JSON.parse(String(init?.body)).expectedVersion)).toEqual([1, 2]);
});

it('does not update a read-only switch when clicked', () => {
  render(content({ ...record, faOpen: true }, null, []));
  const control = screen.getByRole('switch', { name: '是否启动客诉解析' });
  expect(control).toBeChecked();
  expect(control).toBeDisabled();
  fireEvent.click(control);
  expect(vi.mocked(apiRequest).mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
});

it('keeps the original switch request available for an uncertain save', async () => {
  const saved = { ...record, faOpen: true, version: 2 };
  const onSaved = vi.fn();
  const baseline = vi.mocked(apiRequest).getMockImplementation()!;
  let lost = false;
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (init?.method !== 'PUT') return baseline(path, init);
    if (lost) return Promise.resolve(saved);
    lost = true;
    return Promise.reject(new TypeError('network disconnected'));
  });
  render(content(record, null, undefined, onSaved));
  const control = screen.getByRole('switch', { name: '是否启动客诉解析' });
  fireEvent.click(control);
  const retry = await screen.findByRole('button', { name: '核对并重试开关' });
  expect(control).not.toBeChecked();
  expect(control).toBeDisabled();
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
  const writes = vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
});
