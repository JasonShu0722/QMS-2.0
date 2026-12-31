import { fireEvent, render as renderView, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiRequest, csrfToken } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { SupplierIncomingPage } from './SupplierIncomingPage';

vi.setConfig({ testTimeout: 60_000 });
import { AttachmentPanel } from '../attachments/AttachmentPanel';

vi.mock('../attachments/AttachmentPanel', () => ({ AttachmentPanel: vi.fn(({ onReady }: { onReady?: (file: unknown) => void }) => <div>照片上传与扫描<button onClick={() => onReady?.({ id: 'photo-1', status: 'AVAILABLE', scanStatus: 'CLEAN' })}>模拟扫描通过</button></div>) }));

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, apiRequest: vi.fn(), csrfToken: vi.fn().mockResolvedValue('csrf-token') };
});

const render = (ui: ReactElement) => renderView(<LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>{ui}</ConfigProvider></LanguageProvider>);
beforeEach(() => {
  // Keep rc-component Modal and Select IDs unique, as in existing admin tests.
  vi.stubEnv('NODE_ENV', 'development');
  localStorage.setItem('qms:locale:v1', 'zh-CN');
  vi.mocked(apiRequest).mockReset(); vi.mocked(csrfToken).mockResolvedValue('csrf-token');
});
afterEach(() => vi.unstubAllEnvs());

const inspectionGrants = { permissions: ['supplier-incoming:inspections:write'] };

const record = { id: 'inspection-1', organizationId: 'org-1', profileId: 'profile-1', supplierOrganizationId: 'supplier-1', supplierBusinessCode: 'SUP-01', supplierName: '测试供应商', materialCode: 'MAT-01', incomingBatch: 'B-01', receivedQuantity: 100, sampledQuantity: 10, conclusion: null, status: 'DRAFT', inspectorId: 'user-1', inspectedAt: null, sourceSystem: 'MANUAL', externalRecordKey: null, externalBatchKey: null, observedAt: null, correctionReason: null, version: 1, createdAt: '2026-09-24T00:00:00.000Z', updatedAt: '2026-09-24T00:00:00.000Z' } as const;

it.each([
  { title: '新建来料检验草稿', trigger: '新建检验草稿', field: '来料批次', value: 'B-UNSAVED' },
  { title: '更正检验结论', trigger: '发起更正', field: '更正原因', value: '待核查的更正原因' },
])('keeps $title input when cancellation is declined', async ({ title, trigger, field, value }) => {
  const user = userEvent.setup();
  const ng = { ...record, conclusion: 'NG', status: 'COMPLETED', items: [], photos: [], problemLinks: [] };
  vi.mocked(apiRequest).mockImplementation(async (path) => String(path).includes('my-permissions') ? inspectionGrants : String(path).endsWith('/inspection-1') ? ng as never : { items: [ng], total: 1 } as never);
  render(<MemoryRouter><UnsavedChangesProvider><SupplierIncomingPage /></UnsavedChangesProvider></MemoryRouter>);
  if (trigger !== '新建检验草稿') {
    await user.click(await screen.findByRole('button', { name: '测试供应商' }));
    expect(await screen.findByText('检验记录 ID')).toBeVisible();
  }
  await user.click(await screen.findByRole('button', { name: trigger }));
  const input = await screen.findByRole('textbox', { name: field });
  const modal = input.closest('[role="dialog"]') as HTMLElement;
  await waitFor(() => expect(modal).toBeVisible());
  expect(within(modal).getByText(title, { selector: '.ant-modal-title' })).toBeVisible();
  await user.click(input);
  await user.paste(value);
  expect(input).toHaveValue(value);
  await user.click(within(modal).getByRole('button', { name: /^取\s*消$/ }));
  const confirmation = await screen.findByRole('dialog', { name: '当前草稿尚未保存，继续将放弃修改。' });
  await waitFor(() => expect(confirmation).toBeVisible());
  await user.click(within(confirmation).getByRole('button', { name: '继续编辑' }));
  await waitFor(() => expect(confirmation).not.toBeVisible());
  expect(modal).toBeVisible();
  expect(within(modal).getByLabelText(field)).toHaveValue(value);
  expect(apiRequest).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: expect.stringMatching(/POST|PUT/) }));
});

it('shows the ledger and opens an inspection detail', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ items: [record], total: 1, page: 1, pageSize: 20 }).mockResolvedValueOnce(inspectionGrants).mockResolvedValueOnce({ ...record, items: [], photos: [] });
  render(<SupplierIncomingPage />);
  expect(await screen.findByText('来料检验台账')).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: '测试供应商' }));
  expect(await screen.findByText('检验项目')).toBeVisible();
  expect(screen.getByText('检验记录 ID')).toBeVisible();
  expect(screen.getByText('inspection-1')).toBeVisible();
  expect(apiRequest).toHaveBeenCalledWith('/api/v1/supplier-incoming/inspections/inspection-1');
});

it('creates a manual inspection draft', async () => {
  vi.mocked(apiRequest).mockImplementation(async (path, request) => {
    if (String(path).includes('my-permissions')) return inspectionGrants;
    if (String(path).includes('/reference-options')) return { items: [{ id: record.profileId, label: 'SUP-01 · 测试供应商' }], total: 1 };
    if (String(path).includes('/material-options')) return { items: [{ id: 'material-1', materialCode: record.materialCode, materialName: '端子', version: 1 }], total: 1, page: 1, pageSize: 20 };
    if (request?.method === 'POST') return record;
    return { items: [], total: 0, page: 1, pageSize: 20 };
  });
  render(<SupplierIncomingPage />);
  fireEvent.click(await screen.findByRole('button', { name: '新建检验草稿' }));
  const supplier = screen.getByRole('combobox', { name: '供应商' });
  fireEvent.mouseDown(supplier);
  fireEvent.change(supplier, { target: { value: 'SUP-01' } });
  fireEvent.click((await screen.findAllByText('SUP-01 · 测试供应商', undefined, { timeout: 8000 })).at(-1)!);
  const material = screen.getByRole('combobox', { name: '物料编码' });
  fireEvent.mouseDown(material);
  fireEvent.change(material, { target: { value: '端子' } });
  fireEvent.click((await screen.findAllByText('MAT-01 · 端子', undefined, { timeout: 8000 })).at(-1)!);
  expect(screen.getByRole('textbox', { name: '物料名称' })).toHaveValue('端子');
  fireEvent.change(screen.getByRole('textbox', { name: '来料批次' }), { target: { value: 'B-01' } });
  fireEvent.change(screen.getByLabelText('收货数量'), { target: { value: '100' } });
  fireEvent.change(screen.getByLabelText('抽检数量'), { target: { value: '10' } });
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/supplier-incoming/inspections', expect.objectContaining({ method: 'POST' })));
  const request = vi.mocked(apiRequest).mock.calls.find(([, init]) => init?.method === 'POST');
  expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({ sourceSystem: 'MANUAL', profileId: record.profileId, materialCode: record.materialCode });
}, 120000);

it('keeps a failed ledger request distinct from an empty ledger', async () => {
  vi.mocked(apiRequest).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(inspectionGrants);
  render(<SupplierIncomingPage />);
  expect(await screen.findByText('IQC 台账加载失败，请重试。')).toBeVisible();
  expect(screen.queryByText('暂无来料检验记录')).not.toBeInTheDocument();
});

it('discloses inspection corrections through the standard two-level history', async () => {
  const entry = { id: '3', occurredAt: '2026-12-29T01:00:00Z', actorName: '陈工', summary: '更正来料检验', content: '更正原因：复测确认' };
  vi.mocked(apiRequest).mockResolvedValueOnce({ items: [record], total: 1, page: 1, pageSize: 20 }).mockResolvedValueOnce(inspectionGrants).mockResolvedValueOnce({ ...record, items: [], photos: [], updateRecords: [entry] });
  render(<SupplierIncomingPage />);
  fireEvent.click(await screen.findByRole('button', { name: '测试供应商' }));
  fireEvent.click(await screen.findByRole('button', { name: '更新记录' }));
  expect(screen.queryByText(entry.content)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: entry.summary }));
  expect(screen.getByText(entry.content)).toBeVisible();
});

it('uses the file lifecycle panel for an IQC record instead of asking for a file UUID', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ items: [record], total: 1, page: 1, pageSize: 20 }).mockResolvedValueOnce(inspectionGrants).mockResolvedValueOnce({ ...record, items: [], photos: [] });
  render(<SupplierIncomingPage />);
  fireEvent.click(await screen.findByRole('button', { name: '测试供应商' }));
  expect(await screen.findByText('照片上传与扫描')).toBeVisible();
  expect(AttachmentPanel).toHaveBeenCalledWith(expect.objectContaining({ resource: { resourceType: 'supplier-incoming', resourceId: record.id }, fileIds: [] }), undefined);
  expect(screen.queryByLabelText('照片文件 ID')).not.toBeInTheDocument();
});

it('archives an uploaded photo only after the file lifecycle panel reports it clean', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce({ items: [record], total: 1, page: 1, pageSize: 20 }).mockResolvedValueOnce(inspectionGrants)
    .mockResolvedValueOnce({ ...record, items: [], photos: [] })
    .mockResolvedValueOnce({ id: 'photo-link-1', file_id: 'photo-1' })
    .mockResolvedValueOnce({ ...record, version: 2, items: [], photos: [{ id: 'photo-link-1', file_id: 'photo-1' }] })
    .mockResolvedValueOnce({ items: [{ ...record, version: 2 }], total: 1, page: 1, pageSize: 20 });
  render(<SupplierIncomingPage />);
  fireEvent.click(await screen.findByRole('button', { name: '测试供应商' }));
  const drawer = within(screen.getByText('来料检验详情', { selector: '.ant-drawer-title' }).closest('[role="dialog"]') as HTMLElement);
  expect(drawer.queryByRole('button', { name: '归档已扫描照片' })).not.toBeInTheDocument();
  fireEvent.click(await drawer.findByRole('button', { name: '模拟扫描通过' }));
  fireEvent.click(drawer.getByRole('button', { name: '归档已扫描照片' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/supplier-incoming/inspections/inspection-1/photos', expect.objectContaining({ method: 'POST', body: JSON.stringify({ fileId: 'photo-1', expectedVersion: 1 }) })));
}, 30000);

it('keeps the unarchived IQC photo when closing the detail is declined', async () => {
  const user = userEvent.setup();
  vi.mocked(apiRequest).mockImplementation(async (path) => String(path).includes('my-permissions') ? inspectionGrants : String(path).endsWith('/inspection-1') ? { ...record, items: [], photos: [] } as never : { items: [record], total: 1 } as never);
  render(<MemoryRouter><UnsavedChangesProvider><SupplierIncomingPage /></UnsavedChangesProvider></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: '测试供应商' }));
  const scan = await screen.findByRole('button', { name: '模拟扫描通过' });
  const drawer = scan.closest('[role="dialog"]') as HTMLElement;
  await waitFor(() => expect(drawer).toBeVisible());
  await user.click(scan);
  await user.click(within(drawer).getByRole('button', { name: '关闭' }));
  const confirmation = await screen.findByRole('dialog', { name: '当前草稿尚未保存，继续将放弃修改。' });
  await waitFor(() => expect(confirmation).toBeVisible());
  await user.click(within(confirmation).getByRole('button', { name: '继续编辑' }));
  await waitFor(() => expect(confirmation).not.toBeVisible());
  expect(drawer).toBeVisible();
  expect(within(drawer).getByRole('button', { name: '归档已扫描照片' })).toBeEnabled();
  expect(apiRequest).not.toHaveBeenCalledWith(expect.stringContaining('/photos'), expect.objectContaining({ method: 'POST' }));
});

it('opens incoming defect entry with the exact IQC source revision', async () => {
  const ng = { ...record, conclusion: 'NG', status: 'COMPLETED', version: 2 };
  vi.mocked(apiRequest).mockResolvedValueOnce({ items: [ng], total: 1, page: 1, pageSize: 20 }).mockResolvedValueOnce(inspectionGrants)
    .mockResolvedValueOnce({ ...ng, items: [], photos: [], problemLinks: [] })
    .mockResolvedValueOnce({ canRegister: true, canIssue: false });
  render(<SupplierIncomingPage />);
  fireEvent.click(await screen.findByRole('button', { name: '测试供应商' }));
  const link = await screen.findByRole('link', { name: '登记来料不良' }, { timeout: 15000 });
  const target = new URL(link.getAttribute('href')!, 'https://example.com');
  expect(target.pathname).toBe('/app/supplier-incoming/defects');
  expect(Object.fromEntries(target.searchParams)).toEqual({ sourceType: 'IQC', sourceId: 'inspection-1', sourceVersion: '2' });
  expect(screen.queryByText('创建供应商问题草稿')).not.toBeInTheDocument();
});

it('hides the IQC registration link when the current position cannot register defects', async () => {
  const ng = { ...record, conclusion: 'NG', status: 'COMPLETED', version: 2 };
  vi.mocked(apiRequest).mockResolvedValueOnce({ items: [ng], total: 1, page: 1, pageSize: 20 }).mockResolvedValueOnce(inspectionGrants)
    .mockResolvedValueOnce({ ...ng, items: [], photos: [], problemLinks: [] })
    .mockResolvedValueOnce({ canRegister: false, canIssue: true });
  render(<SupplierIncomingPage />);
  fireEvent.click(await screen.findByRole('button', { name: '测试供应商' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/supplier-incoming/defects/capabilities', expect.anything()));
  expect(screen.queryByRole('link', { name: '登记来料不良' })).not.toBeInTheDocument();
});

it('preserves the existing IQC problem link', async () => {
  const ng = { ...record, conclusion: 'NG', status: 'COMPLETED', version: 2 };
  vi.mocked(apiRequest).mockResolvedValueOnce({ items: [ng], total: 1, page: 1, pageSize: 20 }).mockResolvedValueOnce(inspectionGrants)
    .mockResolvedValueOnce({ ...ng, items: [], photos: [], problemLinks: [{ id: 'link-1', problem_id: 'problem-1' }] });
  render(<SupplierIncomingPage />);
  fireEvent.click(await screen.findByRole('button', { name: '测试供应商' }));
  const problemLink = await screen.findByRole('link', { name: '查看供应商问题' });
  expect(problemLink).toHaveAttribute('href', '/app/supplier-quality/problems/problem-1');
  expect(screen.queryByRole('link', { name: '登记来料不良' })).not.toBeInTheDocument();
});
