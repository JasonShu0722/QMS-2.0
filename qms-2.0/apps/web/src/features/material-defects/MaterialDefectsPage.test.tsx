import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { MaterialDefectsPage } from './MaterialDefectsPage';

vi.mock('../../api/client', async load => ({ ...await load<typeof import('../../api/client')>(), apiRequest: vi.fn() }));

const organizationId = '11111111-0000-4000-8000-111111111111';
const incomingId = '22222222-0000-4000-8000-222222222222';
const problemId = '33333333-0000-4000-8000-333333333333';
const ledgerPath = '/api/v1/material-defects/ledger';
const problemPath = '/api/v1/material-defects/eight-d';
const incoming = { id: incomingId, source: 'INCOMING', sourceNumber: 'OA-101', problemDate: '2026-12-20', description: '来料表面划伤', defectQuantity: 2, status: 'DRAFT', materials: [], eightDs: [] };
const problem = { id: problemId, reportNumber: 'IQ-001', title: '来料划伤调查', sources: [incoming], domainCode: 'supplier-quality', sourceType: 'supplier-quality', sourceId: problemId, status: 'OPEN', severity: 'LOW', materials: [] };

beforeEach(() => {
  localStorage.clear();
  useWorkTabsStore.getState().bindSession('INTERNAL:' + organizationId + ':test-user');
  vi.mocked(apiRequest).mockReset().mockImplementation(async path => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: [] };
    return path.startsWith(problemPath) ? { items: [problem], total: 1 } : { items: [incoming], total: 1 };
  });
});

afterEach(() => { useWorkTabsStore.getState().reset(); });

function renderPage() {
  return render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialDefectsPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
}

it('shows persisted incoming drafts in the ledger and the associated 8D in the independent tab', async () => {
  renderPage();
  const source = await screen.findByText(incoming.sourceNumber);
  expect(source.closest('tr')).toHaveTextContent('草稿');
  expect(screen.queryByText(problem.reportNumber)).toBeNull();
  fireEvent.click(screen.getByText('问题清单（8D）'));
  expect(await screen.findByText(problem.reportNumber)).toBeVisible();
  expect(screen.queryByText(incoming.description)).toBeNull();
});

it('applies a column filter to the server query and opens the same condition from the toolbar', async () => {
  const { container } = renderPage();
  await screen.findByText(incoming.sourceNumber);
  fireEvent.click(within(container.querySelector('thead')!).getByLabelText('按台账状态筛选', { selector: 'button' }));
  const dialog = await screen.findByRole('dialog', { name: '台账筛选' });
  fireEvent.change(within(dialog).getByRole('combobox', { name: '状态值' }), { target: { value: 'DRAFT' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => {
    const [endpoint, query] = path.split('?');
    const params = new URLSearchParams(query);
    return endpoint === ledgerPath && params.get('page') === '1' && params.get('filters') === JSON.stringify({ logic: 'ALL', items: [{ field: 'status', operator: 'EQ', value: 'DRAFT' }] });
  })).toBe(true));
  fireEvent.click(screen.getByLabelText('筛选', { selector: 'button' }));
  expect(within(await screen.findByRole('dialog', { name: '台账筛选' })).getByRole('combobox', { name: '状态值' })).toHaveValue('DRAFT');
});

it('clears the prior view when the requested page is forbidden', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: [] };
    if (path.startsWith(problemPath)) throw new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403);
    return { items: [incoming], total: 1 };
  });
  renderPage();
  await screen.findByText(incoming.description);
  fireEvent.click(screen.getByText('问题清单（8D）'));
  expect(await screen.findByText('暂无物料不良一元表访问权限')).toBeVisible();
  expect(screen.queryByText(incoming.description)).toBeNull();
});
