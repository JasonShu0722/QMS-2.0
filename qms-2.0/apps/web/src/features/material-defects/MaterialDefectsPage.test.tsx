import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
const materials = [{ materialCode: 'PART-01', materialName: '外壳' }, { materialCode: 'PART-02', materialName: '压接端子' }];
const incoming = { id: incomingId, source: 'INCOMING', sourceNumber: 'OA-101', problemDate: '2026-12-20', description: '来料表面划伤', defectQuantity: 2, status: 'DRAFT', materials, eightDs: [] };
const problem = { id: problemId, version: 3, deletionEligible: true, reportNumber: 'IQ-001', title: '来料划伤调查', sources: [incoming, { ...incoming, id: 'other-incoming' }, { ...incoming, id: 'process', source: 'PROCESS' }], domainCode: 'supplier-quality', sourceType: 'supplier-quality', sourceId: problemId, status: 'OPEN', severity: 'LOW', materials };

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

it('keeps the same incoming drawer and original source link before and after detail loading', async () => {
  let complete!: (value: unknown) => void;
  const delayed = new Promise(resolve => { complete = resolve; });
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path.includes('/supplier-incoming/defects/' + incomingId)) return delayed;
    if (path.includes('/supplier-incoming/defects/capabilities')) return { canRegister: false, canIssue: false };
    if (path === '/api/v1/system/my-permissions') return { organizationId, permissions: [] };
    return path.startsWith(ledgerPath) ? { items: [incoming], total: 1 } : { items: [], total: 0 };
  });
  renderPage();
  fireEvent.click(await screen.findByText(incoming.description));
  const panel = await screen.findByRole('dialog', { name: '来料不良详情' });
  expect(within(panel).getByRole('link', { name: '打开原台账' })).toHaveAttribute('href', expect.stringContaining(incomingId));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('/supplier-incoming/defects/' + incomingId))).toBe(true), { timeout: 8000 });
  await act(async () => complete({ id: incomingId, version: 1, status: 'SUBMITTED', disposition: 'OPEN', evidenceFileIds: [], materialCode: 'PART-01', defectDescription: incoming.description }));
  expect(await within(panel).findByLabelText('OA 单号', {}, { timeout: 5000 })).toBeVisible();
  expect(screen.getByRole('dialog', { name: '来料不良详情' })).toBe(panel);
  expect(within(panel).getByRole('link', { name: '打开原台账' })).toBeVisible();
});

it('shows persisted incoming drafts in the ledger and the associated 8D in the independent tab', async () => {
  renderPage();
  const source = await screen.findByText(incoming.description);
  expect(source.closest('tr')).toHaveTextContent('草稿');
  expect(screen.queryByText(problem.reportNumber)).toBeNull();
  fireEvent.click(screen.getByText('问题清单（8D）'));
  expect(await screen.findByText(problem.reportNumber)).toBeVisible();
  expect(screen.queryByText(incoming.description)).toBeNull();
});

it('shows type and separates multi-material codes and names in both views', async () => {
  renderPage();
  const ledgerRow = (await screen.findByText(incoming.description)).closest('tr')!;
  expect(within(ledgerRow).getByText(incoming.description)).toHaveClass('process-quality-detail-link');
  expect(within(ledgerRow).getByText('来料不良')).toBeVisible();
  expect(screen.getByRole('columnheader', { name: /类型/ })).toBeVisible();
  expect(screen.queryByRole('columnheader', { name: '明细' })).toBeNull();
  expect(within(ledgerRow).getByText('PART-01').closest('td')).toHaveTextContent('PART-02');
  expect(within(ledgerRow).getByText('PART-01').closest('td')).not.toHaveTextContent('外壳');
  expect(within(ledgerRow).getByText('外壳').closest('td')).toHaveTextContent('压接端子');
  fireEvent.click(screen.getByText('问题清单（8D）'));
  const problemRow = (await screen.findByText(problem.title)).closest('tr')!;
  expect(within(problemRow).getAllByText('来料不良')).toHaveLength(1);
  expect(within(problemRow).getByText('制程不良')).toBeVisible();
  expect(within(problemRow).getByText('外壳').closest('td')).not.toHaveTextContent('PART-01');
});

it('retains result count and column settings in the empty 8D toolbar', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path === '/api/v1/system/my-permissions'
    ? { organizationId, permissions: [] } : { items: [], total: 0 });
  renderPage();
  fireEvent.click(screen.getByText('问题清单（8D）'));
  expect(await screen.findByText('暂无关联 8D')).toBeVisible();
  const controls = screen.getByRole('button', { name: '列设置' }).closest('.qms-ledger__tools')!;
  expect(within(controls as HTMLElement).getByText('共 0 条')).toBeVisible();
});

it('only offers selection when the current organization has a defined 8D batch action', async () => {
  renderPage();
  fireEvent.click(screen.getByText('问题清单（8D）'));
  await screen.findByText(problem.reportNumber);
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
});

it('offers deletion with an authorized selection and drops the selection when sorting', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path.includes('/followup-deletion-capability')
    ? { organizationId, allowed: true } : { items: [problem], total: 1 });
  renderPage();
  fireEvent.click(screen.getByText('问题清单（8D）'));
  await screen.findByText(problem.reportNumber);
  const selection = await screen.findByLabelText(`选择 ${problem.reportNumber}`, { selector: 'input' });
  await waitFor(() => expect(selection).toBeEnabled());
  fireEvent.click(selection);
  expect(screen.getByText('删除所选').closest('button')).toBeEnabled();
  fireEvent.click(screen.getByRole('columnheader', { name: '最近更新' }));
  await waitFor(() => expect(screen.queryByText('删除所选')).not.toBeInTheDocument());
});

it('does not select a supplier response that is ineligible for internal 8D deletion', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path.includes('/followup-deletion-capability')
    ? { organizationId, allowed: true } : { items: [{ ...problem, deletionEligible: false }], total: 1 });
  renderPage();
  fireEvent.click(screen.getByText('问题清单（8D）'));
  const selection = await screen.findByLabelText(`选择 ${problem.reportNumber}`, { selector: 'input' });
  expect(selection).toBeDisabled();
  expect(screen.queryByText('删除所选')).not.toBeInTheDocument();
});

it.each([['台账', /问题日期/, ledgerPath], ['问题清单（8D）', /最近更新/, problemPath]])('cycles the %s header sort and clears the server parameter', async (view, headerName, endpoint) => {
  renderPage();
  if (view !== '台账') fireEvent.click(screen.getByText(view));
  const header = await screen.findByRole('columnheader', { name: headerName });
  const latestQuery = () => new URL(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.startsWith(endpoint)).at(-1)![0], 'http://localhost').searchParams;
  await waitFor(() => expect(latestQuery().get('sortDirection')).toBeNull());
  expect(header).not.toHaveAttribute('aria-sort');
  for (const [direction, attr] of [['asc', 'ascending'], ['desc', 'descending'], [null, null]]) {
    fireEvent.click(header);
    await waitFor(() => expect(latestQuery().get('sortDirection')).toBe(direction));
    expect(header.getAttribute('aria-sort')).toBe(attr);
  }
});

it('applies a column filter to the server query and opens the same condition from the toolbar', async () => {
  const { container } = renderPage();
  await screen.findByText(incoming.description);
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
