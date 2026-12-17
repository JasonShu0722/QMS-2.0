import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken } from '../../api/client';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { useInternalAccess } from '../navigation/InternalAccess';
import { SupplierPerformancePage } from './SupplierPerformancePage';

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, apiRequest: vi.fn(), csrfToken: vi.fn() };
});

vi.mock('../navigation/InternalAccess', () => ({ useInternalAccess: vi.fn() }));

function grant(...permissions: string[]) {
  vi.mocked(useInternalAccess).mockReturnValue({ snapshot: { status: 'ready', grants: new Set(permissions) }, retry: vi.fn() });
}

beforeEach(() => {
  vi.mocked(apiRequest).mockReset(); vi.mocked(csrfToken).mockReset(); vi.mocked(csrfToken).mockResolvedValue('csrf-test');
  grant('supplier-performance:cards:read', 'supplier-performance:cards:write', 'supplier-performance:cards:publish',
    'supplier-performance:appeals:read', 'supplier-performance:appeals:review', 'supplier-quality:profiles:read');
});

it.each([
  ['supplier-performance:cards:read', '/api/v1/supplier-performance/cards?page=1&pageSize=20', '暂无月度绩效卡'],
  ['supplier-performance:appeals:read', '/api/v1/supplier-performance/appeals', '暂无绩效申诉'],
])('only requests the authorized resource with %s', async (permission, endpoint, emptyText) => {
  grant(permission);
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path !== endpoint) throw new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: 'Forbidden' }, 403);
    return { items: [], total: 0 } as never;
  });
  render(<SupplierPerformancePage />);
  expect(await screen.findByText(emptyText)).toBeVisible();
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([endpoint]);
});

it('preserves the internal appeal review note when closing is declined', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => path === '/api/v1/supplier-performance/appeals'
    ? { items: [{ id: 'appeal-1', cardId: 'card-1', reason: '批次需复核', status: 'SUBMITTED', version: 2 }], total: 1 } as never
    : { items: [], total: 0 } as never);
  render(<MemoryRouter><UnsavedChangesProvider><SupplierPerformancePage /></UnsavedChangesProvider></MemoryRouter>);
  const ledger = within(screen.getByLabelText('供应商绩效申诉', { selector: 'section' }));
  fireEvent.click(await ledger.findByRole('button', { name: '复核申诉' }));
  const modal = screen.getByLabelText('绩效申诉复核', { selector: '[role="dialog"]' });
  fireEvent.change(within(modal).getByRole('textbox', { name: '复核说明' }), { target: { value: '正在核对原始检验记录' } });
  fireEvent.click(within(modal).getByRole('button', { name: 'Close' }));
  const confirmation = screen.getByText('当前草稿尚未保存，继续将放弃修改。', { selector: '.ant-modal-title' }).closest('[role="dialog"]') as HTMLElement;
  fireEvent.click(await within(confirmation).findByRole('button', { name: '继续编辑' }));
  expect(within(modal).getByRole('textbox', { name: '复核说明' })).toHaveValue('正在核对原始检验记录');
  expect(apiRequest).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: 'PUT' }));
});

it('shows a source-backed monthly card and its scoring policy', async () => {
  vi.mocked(apiRequest)
    .mockResolvedValueOnce({ items: [{ id: 'card-1', supplierName: '供应商甲', month: '2026-09', inspectionCount: 4, passCount: 3, incomingScore: 75, cooperationScore: 90, incomingWeight: 60, cooperationWeight: 40, totalScore: 81, sourceInspections: [], cooperationNote: '按期回复' }], total: 1 })
    .mockResolvedValueOnce({ items: [], total: 0, canManage: false })
    .mockResolvedValueOnce({ items: [], total: 0 });
  render(<SupplierPerformancePage />);
  const ledger = await screen.findByRole('region', { name: '月度绩效卡台账' });
  expect(within(ledger).getByText('供应商甲')).toBeVisible();
  expect(within(ledger).getByText('4 / 3')).toBeVisible();
  expect(within(ledger).getByText('81')).toBeVisible();
  expect(screen.getByRole('spinbutton', { name: '来料权重（%）' })).toHaveValue('60');
  expect(screen.getByRole('spinbutton', { name: '配合度权重（%）' })).toHaveValue('40');
});

it('distinguishes no cards from loading failure', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: [], total: 0, canManage: false }).mockResolvedValueOnce({ items: [], total: 0 });
  render(<SupplierPerformancePage />);
  expect(await screen.findByText('绩效卡加载失败，请重试')).toBeVisible();
  expect(screen.queryByText('暂无月度绩效卡')).not.toBeInTheDocument();
});

it('reads supplier profiles only when the create selector opens and can retry a failed read', async () => {
  const path = '/api/v1/supplier-quality/profiles?page=1&pageSize=100';
  let attempts = 0;
  vi.mocked(apiRequest).mockImplementation(async endpoint => {
    if (endpoint !== path) return { items: [], total: 0 } as never;
    attempts += 1;
    if (attempts === 1) throw new Error('offline');
    return { items: [{ id: 'profile-1', businessCode: 'SUP-1', displayName: '供应商甲' }], total: 1 } as never;
  });
  render(<SupplierPerformancePage />);
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/supplier-performance/cards?page=1&pageSize=20'));
  expect(attempts).toBe(0);
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '供应商' }));
  fireEvent.click(await screen.findByRole('button', { name: '重试加载供应商资料' }));
  await waitFor(() => expect(attempts).toBe(2));
  if (screen.getByRole('combobox', { name: '供应商' }).getAttribute('aria-expanded') !== 'true') {
    fireEvent.mouseDown(screen.getByRole('combobox', { name: '供应商' }));
  }
  expect((await screen.findAllByText('SUP-1 · 供应商甲')).some(item => item.classList.contains('ant-select-item-option-content'))).toBe(true);
  expect(attempts).toBe(2);
});

it('publishes a draft card with CAS and a stable idempotency key', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === '/api/v1/supplier-performance/cards?page=1&pageSize=20') return { items: [{ id: 'card-1', supplierName: '供应商甲', month: '2026-09', status: 'DRAFT', version: 2, inspectionCount: 4, passCount: 3, incomingScore: 75, cooperationScore: 90, incomingWeight: 60, cooperationWeight: 40, totalScore: 81, sourceInspections: [], cooperationNote: '按期回复' }], total: 1 } as never;
    if (path === '/api/v1/supplier-quality/profiles?page=1&pageSize=100') return { items: [], total: 0 } as never;
    if (path === '/api/v1/supplier-performance/cards/card-1/publish') return { id: 'card-1', status: 'PUBLISHED', version: 3 } as never;
    throw new Error(String(path));
  });
  render(<SupplierPerformancePage />);
  fireEvent.click(await screen.findByRole('button', { name: '发布绩效卡' }));
  await waitFor(() => expect(vi.mocked(apiRequest)).toHaveBeenCalledWith('/api/v1/supplier-performance/cards/card-1/publish', expect.objectContaining({ method: 'PUT', headers: expect.objectContaining({ 'Idempotency-Key': expect.any(String), 'x-csrf-token': 'csrf-test' }), body: JSON.stringify({ expectedVersion: 2 }) })));
});

it('reviews a submitted supplier appeal from the internal page', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (String(path).startsWith('/api/v1/supplier-performance/cards?')) return { items: [], total: 0 } as never;
    if (path === '/api/v1/supplier-quality/profiles?page=1&pageSize=100') return { items: [], total: 0 } as never;
    if (path === '/api/v1/supplier-performance/appeals') return { items: [{ id: 'appeal-1', cardId: 'card-1', reason: '检验批次有误', status: 'SUBMITTED', version: 2 }], total: 1 } as never;
    if (path === '/api/v1/supplier-performance/appeals/appeal-1/review') return { id: 'appeal-1', status: 'ACCEPTED', version: 3 } as never;
    throw new Error(String(path));
  });
  render(<SupplierPerformancePage />);
  const ledger = within(screen.getByLabelText('供应商绩效申诉', { selector: 'section' }));
  expect((await ledger.findByText('检验批次有误')).closest('.qms-ledger')).toHaveClass('qms-ledger--sticky');
  fireEvent.click(ledger.getByRole('button', { name: '复核申诉' }));
  const modal = within(screen.getByLabelText('绩效申诉复核', { selector: '[role="dialog"]' }));
  fireEvent.change(modal.getByRole('textbox', { name: '复核说明' }), { target: { value: '核实检验记录，确认需要更正' } });
  fireEvent.click(modal.getByRole('button', { name: '采纳申诉' }));
  await waitFor(() => expect(vi.mocked(apiRequest)).toHaveBeenCalledWith('/api/v1/supplier-performance/appeals/appeal-1/review', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ expectedVersion: 2, decision: 'ACCEPTED', note: '核实检验记录，确认需要更正' }) })));
});
