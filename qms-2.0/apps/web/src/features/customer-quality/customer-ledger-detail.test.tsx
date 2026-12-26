import { fireEvent, render, screen, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { CustomerLedgerDetail } from './customer-ledger-detail';
import { CustomerFailureAnalysisDetail } from './CustomerFailureAnalysisDetail';
import type { LedgerDetail } from './customer-ledger-ui';

vi.mock('../../api/client', async () => ({ ...(await vi.importActual<typeof import('../../api/client')>('../../api/client')), apiRequest: vi.fn() }));

const record: LedgerDetail = {
  id: 'complaint', organizationId: 'org', complaintNumber: 'CQ-258', version: 1, status: 'FOLLOWING', legacyStatus: 'OPEN', customerId: null,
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
  vi.mocked(apiRequest).mockReset().mockImplementation(async path => {
    if (path.split('?')[0].endsWith('/8d')) throw new ApiError({ code: 'CUSTOMER_LEDGER_ROUTE_REQUIRED', message: '' }, 409);
    return [];
  });
});

function content(item = record, headerActions?: HTMLElement | null, permissions = ['customer-quality:complaints:write']) {
  return <ConfigProvider theme={{ token: { motion: false } }}><LanguageProvider><MemoryRouter><UnsavedChangesProvider>
    <CustomerLedgerDetail record={item} candidates={[]} userId="registrar" permissions={permissions} stages={['REGISTRATION', 'ANALYSIS', 'DISPOSITION']}
      headerActions={headerActions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => item} />
  </UnsavedChangesProvider></MemoryRouter></LanguageProvider></ConfigProvider>;
}

it('uses the process field grid across the detail sections and keeps the formal ledger history', () => {
  render(content());
  const detail = within(screen.getByRole('region', { name: '客诉详情' }));
  const headings = detail.getAllByRole('heading', { level: 5 }).filter(heading => heading.textContent !== '更新记录');
  expect(headings.map(heading => heading.textContent)).toEqual(['基本信息', '旧件物料跟进', '失效分析', '责任判断', '处置跟进', '关闭跟进']);
  for (const heading of headings) {
    expect(heading.closest('header')).toHaveClass('process-quality-registration-header');
    expect(heading.closest('section')?.querySelector('dl')).toHaveClass('process-quality-registration-fields');
  }
  expect(detail.getByText('项目号', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^P-258$/);
  expect(detail.getByText('追溯码', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^LEGACY-258$/);
  expect(detail.queryByText('登记事实与原填写（含待补正值）')).not.toBeInTheDocument();
  const updates = detail.getByRole('table', { name: '更新记录' });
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
  const updates = within(screen.getByRole('table', { name: '更新记录' }));
  expect(updates.getAllByRole('row')).toHaveLength(2);
  expect(updates.getByRole('cell', { name: '更新客诉登记 · 发生日期：2026-12-01 → 2026-12-03' })).toBeVisible();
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
  const receipt = screen.getByRole('region', { name: '旧件物料跟进' });
  expect(within(basics).getByText('是否启动客诉解析').nextElementSibling).toHaveTextContent('否');
  expect(within(analysis).queryByRole('button', { name: '登记客诉解析' })).not.toBeInTheDocument();
  expect(within(analysis).queryByRole('button', { name: '编辑失效分析' })).not.toBeInTheDocument();
  expect(within(disposition).getByRole('button', { name: '编辑处置跟进' })).toBeVisible();
  expect(within(disposition).queryByRole('button', { name: '维护收件' })).not.toBeInTheDocument();
  expect(within(receipt).getByRole('button', { name: '维护收件' })).toBeVisible();
  expect(basics.nextElementSibling).toBe(receipt);
  expect(receipt.nextElementSibling).toBe(analysis);
});
