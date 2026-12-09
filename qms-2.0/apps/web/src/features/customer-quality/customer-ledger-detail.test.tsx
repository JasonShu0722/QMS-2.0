import { fireEvent, render, screen, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { CustomerLedgerDetail } from './customer-ledger-detail';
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

it('uses the process field grid across the five sections and keeps the formal ledger history', () => {
  render(content());
  const detail = within(screen.getByRole('region', { name: '客诉详情' }));
  const headings = detail.getAllByRole('heading', { level: 5 });
  expect(headings.map(heading => heading.textContent)).toEqual(['基本信息', '失效分析', '责任判断', '处置跟进', '关闭跟进']);
  for (const heading of headings) {
    expect(heading.closest('header')).toHaveClass('process-quality-registration-header');
    expect(heading.closest('section')?.querySelector('dl')).toHaveClass('process-quality-registration-fields');
  }
  expect(detail.getByText('项目号', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^P-258$/);
  expect(detail.getByText('追溯码', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^LEGACY-258$/);
  expect(detail.queryByText('登记事实与原填写（含待补正值）')).not.toBeInTheDocument();
  fireEvent.click(detail.getByText('台账历史（1）'));
  expect(detail.getByRole('cell', { name: '首次登记' })).toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.split('?')[0].endsWith('/8d'))).toBe(false);
});

it('shows every canonical barcode once in the basic section', () => {
  const normalized = { ...record.normalized, barcode: 'CODE-1', barcodes: ['CODE-1', 'CODE-2'] };
  render(content({ ...record, normalized }));
  const field = screen.getByText('追溯码', { selector: 'dt' }).nextElementSibling! as HTMLElement;
  expect(within(field).getByText('CODE-1')).toBeVisible();
  expect(within(field).getByText('CODE-2')).toBeVisible();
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

it('keeps analysis maintenance and receiving in their respective section headers', async () => {
  render(content(record, null));
  const analysis = screen.getByRole('region', { name: '失效分析' });
  const disposition = screen.getByRole('region', { name: '处置跟进' });
  const edit = within(analysis).getByRole('button', { name: '编辑失效分析' });
  expect(within(disposition).getByRole('button', { name: '编辑处置跟进' })).toBeVisible();
  expect(within(disposition).getByRole('button', { name: '维护收件' })).toBeVisible();
  fireEvent.click(edit);
  expect(await screen.findByRole('dialog', { name: '编辑失效分析' })).toBeInTheDocument();
});
