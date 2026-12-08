import { LanguageProvider } from '../../i18n/Language';
import { fireEvent, render as testingRender, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { apiRequest, csrfToken } from '../../api/client';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { CustomerMasterSection } from './CustomerMasterSection';

vi.setConfig({ testTimeout: 60_000 });
const render = (children: ReactNode) => testingRender(<ConfigProvider theme={{ token: { motion: false } }}>{children}</ConfigProvider>);

vi.mock('../../api/client', async () => ({ ...(await vi.importActual<typeof import('../../api/client')>('../../api/client')), apiRequest: vi.fn(), csrfToken: vi.fn() }));

const customers = [{ id: 'c1', code: 'C-1', name: '客户一', active: true, version: 1 }, { id: 'c2', code: 'C-2', name: '客户二', active: true, version: 1 }];

beforeEach(() => {
  vi.mocked(csrfToken).mockReset().mockResolvedValue('csrf');
  vi.mocked(apiRequest).mockReset().mockImplementation(async (url) => {
    if (url.includes('/my-permissions')) return { organizationId: 'org', permissions: ['customer-quality:complaints:read', 'customer-quality:complaints:write'] };
    if (url.endsWith('/customers')) return customers;
    return [];
  });
});

async function selectCustomer(label: string) {
  fireEvent.mouseDown(await screen.findByLabelText('选择客户'));
  fireEvent.click(await screen.findByText(label));
}

it.each(['cancel', 'close', 'mask', 'escape'] as const)('protects an edited customer name on %s', async (action) => {
  render(<LanguageProvider><MemoryRouter><UnsavedChangesProvider><CustomerMasterSection /></UnsavedChangesProvider></MemoryRouter></LanguageProvider>);
  await selectCustomer('C-1 · 客户一');
  fireEvent.click(screen.getByRole('button', { name: '编辑客户' }));
  fireEvent.change(screen.getByLabelText('编辑名称'), { target: { value: '未保存名称' } });
  const dialog = screen.getByRole('dialog', { name: '编辑客户' });
  if (action === 'cancel') fireEvent.click(within(dialog).getByRole('button', { name: /取\s*消/ }));
  if (action === 'close') fireEvent.click(within(dialog).getByRole('button', { name: /close|关闭/i }));
  const wrap = dialog.closest('.ant-modal-wrap')!;
  if (action === 'mask') { fireEvent.mouseDown(wrap); fireEvent.mouseUp(wrap); fireEvent.click(wrap); }
  if (action === 'escape') fireEvent.keyDown(wrap, { key: 'Escape', keyCode: 27 });
  await waitFor(() => expect(screen.getByText('当前草稿尚未保存，继续将放弃修改。')).toBeVisible(), { timeout: 5000 });
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  expect(screen.getByLabelText('编辑名称')).toHaveValue('未保存名称');
});

it.each(['refresh', 'switch'] as const)('protects a new relation on customer %s', async (action) => {
  render(<LanguageProvider><MemoryRouter><UnsavedChangesProvider><CustomerMasterSection /></UnsavedChangesProvider></MemoryRouter></LanguageProvider>);
  await selectCustomer('C-1 · 客户一');
  fireEvent.change(screen.getByLabelText('关系代码'), { target: { value: 'UNSAVED' } });
  if (action === 'refresh') fireEvent.click(screen.getByRole('button', { name: '刷新客户' }));
  else await selectCustomer('C-2 · 客户二');
  await waitFor(() => expect(screen.getByText('当前草稿尚未保存，继续将放弃修改。')).toBeVisible(), { timeout: 5000 });
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  expect(screen.getByLabelText('关系代码')).toHaveValue('UNSAVED');
});

beforeEach(() => { localStorage.clear(); vi.stubEnv('NODE_ENV', 'development'); });
afterEach(() => vi.unstubAllEnvs());
