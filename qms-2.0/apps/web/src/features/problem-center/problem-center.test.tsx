import type { components } from '@qms/contracts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { preferenceKey } from '../../ui/ledger/model';
import { ProblemCenterPage } from './ProblemCenterPage';
import * as api from './problem-center-api';

vi.mock('../../api/client', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/client')>(), apiRequest: vi.fn(),
}));

vi.mock('./problem-center-api', () => ({
  getProblemOrganizationId: vi.fn(),
  getProblemIndex: vi.fn(),
  getProcessFollowup: vi.fn(),
  getCustomerFollowup: vi.fn(),
  getProblemViews: vi.fn(),
  createProblemView: vi.fn(),
  updateProblemView: vi.fn(),
  deleteProblemView: vi.fn(),
}));

const emptyPage: components['schemas']['ProblemIndexPageResponseDto'] = { items: [], total: 0, page: 1, pageSize: 25, statusCounts: [] };
const problem = (id: string, reportNumber: string): components['schemas']['ProblemIndexResponseDto'] => ({
  id,
  organizationId: 'organization-b',
  reportNumber,
  domainCode: 'supplier',
  problemType: 'SCAR',
  sourceType: 'supplier-corrective-action',
  sourceId: `${id}-source`,
  status: 'OPEN' as const,
  severity: 'HIGH',
  responsibleParty: '供应商 A',
  ownerId: null,
  dueAt: '2026-09-20T12:00:00.000Z',
  createdAt: '2026-09-18T12:00:00.000Z',
  updatedAt: '2026-09-19T12:00:00.000Z',
  version: 1,
  summary: { title: reportNumber, description: '描述', domainUiKey: 'supplier-scar' },
});
const savedView: components['schemas']['ProblemSavedViewDto'] = {
  id: 'view-1',
  organizationId: 'organization-b',
  name: '我的逾期问题',
  configuration: {
    schemaVersion: 1 as const,
    filters: { status: 'OPEN' as const, search: 'QMS-OLD' },
    sort: { sortBy: 'dueAt' as const, sortDirection: 'desc' as const },
    visibleColumns: ['reportNumber', 'status', 'dueAt'],
    columnOrder: ['reportNumber', 'status', 'dueAt'],
  },
  version: 3,
  createdAt: '2026-09-18T12:00:00.000Z',
  updatedAt: '2026-09-19T12:00:00.000Z',
};
const savedViewWithUnknownFilter = {
  ...savedView,
  configuration: {
    ...savedView.configuration,
    filters: { ...savedView.configuration.filters, injectedSql: 'drop table problems' },
  },
} as components['schemas']['ProblemSavedViewDto'];

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  useWorkTabsStore.getState().reset();
  vi.mocked(apiRequest).mockResolvedValue(undefined);
  vi.mocked(api.getProblemOrganizationId).mockResolvedValue('organization-a');
  vi.mocked(api.getProblemIndex).mockResolvedValue(emptyPage);
  vi.mocked(api.getProcessFollowup).mockResolvedValue({ ...emptyPage, items: [] });
  vi.mocked(api.getCustomerFollowup).mockResolvedValue({ ...emptyPage, items: [] });
  vi.mocked(api.getProblemViews).mockResolvedValue({ items: [], total: 0 });
});
afterEach(() => useWorkTabsStore.getState().reset());

const renderPage = (path = '/app/problem-center') => render(
  <MemoryRouter initialEntries={[path]}><LanguageProvider><ProblemCenterPage /></LanguageProvider></MemoryRouter>,
);

it.each([
  { processQuality: true }, { eightDDomain: 'customer-quality' }, { eightDDomain: 'new-product-quality' },
] as const)('only exposes follow-up selection for an allowed target organization (%j)', async props => {
  vi.mocked(apiRequest).mockResolvedValue({ organizationId: 'organization-b', allowed: true });
  const current = problem('problem-1', '8D-001');
  const archived = { ...problem('problem-2', '8D-002'), status: 'ARCHIVED' } as const;
  vi.mocked(api.getProblemIndex).mockResolvedValue({ ...emptyPage, items: [current, archived], total: 2 });
  const followupRows = [
    { ...current, stage: 'ANALYSIS', responsibleSectionDepartmentId: 'section-1' },
    { ...archived, stage: 'ARCHIVED', responsibleSectionDepartmentId: 'section-1' },
  ] as const;
  vi.mocked(api.getProcessFollowup).mockResolvedValue({ ...emptyPage, items: [...followupRows], total: 2 });
  vi.mocked(api.getCustomerFollowup).mockResolvedValue({ ...emptyPage, items: [...followupRows], total: 2 });
  render(<MemoryRouter initialEntries={['/app/followup?organizationId=organization-b']}><LanguageProvider><ProblemCenterPage {...props} /></LanguageProvider></MemoryRouter>);
  expect(await screen.findByRole('checkbox', { name: '选择 8D-001' })).toBeEnabled();
  expect(screen.getByRole('checkbox', { name: '选择 8D-002' })).toBeDisabled();
  expect(apiRequest).toHaveBeenCalledWith('/api/v1/problem-index/followup-deletion-capability?organizationId=organization-b', expect.anything(), expect.anything());
});

it('keeps selection out of the generic problem center', async () => {
  vi.mocked(apiRequest).mockResolvedValue({ organizationId: 'organization-a', allowed: true });
  vi.mocked(api.getProblemIndex).mockResolvedValue({ ...emptyPage, items: [problem('problem-1', '8D-001')], total: 1 });
  renderPage();
  expect(await screen.findByRole('link', { name: '8D-001' })).toBeVisible();
  expect(apiRequest).not.toHaveBeenCalled();
  expect(screen.queryByRole('checkbox', { name: '选择当前页' })).toBeNull();
});

const preferenceSession = 'INTERNAL:organization-a:problem-preferences';
const defaultColumnKeys = ['reportNumber', 'title', 'domainCode', 'problemType', 'status', 'severity', 'responsibleParty', 'ownerId', 'dueAt', 'updatedAt'];
function seedDefaultLayout(organizationId: string, order: string[], visible: string[]) {
  const key = preferenceKey({ sessionScope: preferenceSession, organizationId, portal: 'business' }, 'problem-center', 'columns', 'default-layout')!;
  localStorage.setItem(key, JSON.stringify({ schema: 1, value: { order, visible } }));
  return key;
}
function openColumnSettings() {
  const button = within(document.querySelector('.qms-ledger__tools') as HTMLElement).getByRole('button', { name: '列设置' });
  expect(button).toHaveAccessibleName('列设置');
  fireEvent.click(button);
}

it('ignores process-only columns and filters when applying a view in the general center', { timeout: 20_000 }, async () => {
  const processConfiguration = {
    ...savedView.configuration,
    filters: { status: 'OPEN' as const, stage: 'ANALYSIS' as const, responsibleSectionDepartmentId: 'section-a', ownerName: '负责人甲', responsibleSectionName: '焊接质量' },
    visibleColumns: ['reportNumber', 'processStage', 'status'] as const,
    columnOrder: ['reportNumber', 'processStage', 'status'] as const,
  };
  vi.mocked(api.getProblemViews).mockResolvedValue({ items: [{ ...savedView, configuration: {
    ...processConfiguration, visibleColumns: [...processConfiguration.visibleColumns], columnOrder: [...processConfiguration.columnOrder],
  } }], total: 1 });
  renderPage();
  await screen.findByRole('option', { name: savedView.name }, { timeout: 8_000 });
  fireEvent.change(await screen.findByLabelText('保存视图'), { target: { value: savedView.id } });
  const applyView = screen.getByRole('button', { name: /^应用视图$/ });
  expect(applyView).toBeEnabled();
  fireEvent.click(applyView);
  await waitFor(() => expect(api.getProblemIndex).toHaveBeenLastCalledWith({ organizationId: 'organization-a', page: 1, pageSize: 20,
    status: 'OPEN', sortBy: 'dueAt', sortDirection: 'desc' }, expect.any(AbortSignal)), { timeout: 8_000 });
  expect(screen.queryByRole('columnheader', { name: /当前阶段|当前环节/ })).not.toBeInTheDocument();
});

it('keeps exactly one problem pager and the real total above the table with column settings', async () => {
  vi.mocked(api.getProblemIndex).mockResolvedValue({ ...emptyPage, total: 51 });
  const view = renderPage();
  const total = await screen.findByText('51', { exact: false, selector: '.qms-ledger__tools .ant-typography' });
  const ledger = view.container.querySelector('.qms-ledger')!;
  const tools = ledger.querySelector('.qms-ledger__tools')!;
  expect(tools).toContainElement(total);
  expect(view.container.querySelectorAll('.ant-pagination')).toHaveLength(1);
  expect(tools.querySelector('.ant-pagination')).toBeInTheDocument();
  expect(tools.compareDocumentPosition(ledger.querySelector('.ant-table-wrapper')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('persists the default layout across remounts and saves the displayed order and visibility without losing widths', async () => {
  useWorkTabsStore.getState().bindSession(preferenceSession);
  const first = renderPage('/app/problem-center?organizationId=organization-b');
  await waitFor(() => expect(api.getProblemIndex).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'organization-b' }), expect.any(AbortSignal)));
  openColumnSettings();
  const width = screen.getByLabelText('列宽 标题', { selector: 'input' });
  fireEvent.change(width, { target: { value: '320' } });
  fireEvent.blur(width);
  fireEvent.click(document.querySelector('button[aria-label="下移 标题"]')!);
  fireEvent.click(screen.getByLabelText('显示 问题类型', { selector: 'input' }));
  first.unmount();

  const second = renderPage('/app/problem-center?organizationId=organization-b');
  await waitFor(() => expect(second.container.querySelector('[role="separator"][aria-label="调整列宽 标题"]')).toHaveAttribute('aria-valuenow', '320'));
  expect(Array.from(second.container.querySelectorAll('thead th')).map(header => header.getAttribute('aria-label')).slice(0, 3)).toEqual(['报告编号', '领域', '标题']);
  expect(second.container.querySelector('th[aria-label="问题类型"]')).toBeNull();
  fireEvent.change(screen.getByLabelText('视图名称'), { target: { value: '默认布局副本' } });
  vi.mocked(api.createProblemView).mockImplementation(async (_organizationId, body) => ({ ...savedView, ...body }));
  fireEvent.click(screen.getByText('保存新视图', { selector: 'button span' }));
  await waitFor(() => expect(api.createProblemView).toHaveBeenCalledWith('organization-b', expect.objectContaining({ configuration: expect.objectContaining({
    columnOrder: ['reportNumber', 'domainCode', 'title', ...defaultColumnKeys.slice(3)],
    visibleColumns: defaultColumnKeys.filter(key => key !== 'problemType'),
  }) })));
  expect(Array.from(second.container.querySelectorAll('thead th')).map(header => header.getAttribute('aria-label')).slice(0, 3)).toEqual(['报告编号', '领域', '标题']);
  expect(second.container.querySelector('th[aria-label="问题类型"]')).toBeNull();
});

it('keeps explicit server views authoritative without replacing the cached default layout', async () => {
  useWorkTabsStore.getState().bindSession(preferenceSession);
  const defaultOrder = ['reportNumber', 'status', 'title', ...defaultColumnKeys.filter(key => !['reportNumber', 'status', 'title'].includes(key))];
  const defaultVisible = defaultColumnKeys.filter(key => key !== 'dueAt');
  const key = seedDefaultLayout('organization-b', defaultOrder, defaultVisible);
  vi.mocked(api.getProblemViews).mockResolvedValue({ items: [savedView], total: 1 });
  const view = renderPage('/app/problem-center?organizationId=organization-b');
  const selection = await screen.findByLabelText('保存视图');
  fireEvent.change(selection, { target: { value: 'view-1' } });
  expect(Array.from(view.container.querySelectorAll('thead th')).map(header => header.getAttribute('aria-label')).slice(0, 3)).toEqual(['报告编号', '状态', '标题']);
  fireEvent.click(screen.getByText('应用视图', { selector: 'button span' }));
  expect(view.container.querySelector('th[aria-label="标题"]')).toBeNull();
  expect(view.container.querySelector('th[aria-label="截止时间"]')).not.toBeNull();
  expect(JSON.parse(localStorage.getItem(key)!).value).toMatchObject({ order: defaultOrder, visible: defaultVisible });
  fireEvent.change(selection, { target: { value: '' } });
  expect(view.container.querySelector('th[aria-label="标题"]')).not.toBeNull();
  expect(view.container.querySelector('th[aria-label="截止时间"]')).toBeNull();
});

it('resolves default layouts from the actual target organization instead of the session home', async () => {
  useWorkTabsStore.getState().bindSession(preferenceSession);
  seedDefaultLayout('organization-a', defaultColumnKeys, ['reportNumber', 'domainCode']);
  seedDefaultLayout('organization-b', defaultColumnKeys, ['reportNumber', 'status']);
  const first = renderPage('/app/problem-center?organizationId=organization-b');
  await waitFor(() => expect(api.getProblemIndex).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'organization-b' }), expect.any(AbortSignal)));
  expect(first.container.querySelector('th[aria-label="状态"]')).not.toBeNull();
  expect(first.container.querySelector('th[aria-label="领域"]')).toBeNull();
  first.unmount();
  const home = renderPage('/app/problem-center');
  await waitFor(() => expect(api.getProblemIndex).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'organization-a' }), expect.any(AbortSignal)));
  expect(home.container.querySelector('th[aria-label="领域"]')).not.toBeNull();
  expect(home.container.querySelector('th[aria-label="状态"]')).toBeNull();
});

it('requests twenty rows by default and resets the server page when the page size changes', async () => {
  vi.mocked(api.getProblemIndex).mockResolvedValue({ ...emptyPage, total: 101 });
  renderPage('/app/problem-center?organizationId=organization-b');
  await waitFor(() => expect(api.getProblemIndex).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, pageSize: 20 }), expect.any(AbortSignal)));
  fireEvent.click(screen.getByTitle('2'));
  await waitFor(() => expect(api.getProblemIndex).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, pageSize: 20 }), expect.any(AbortSignal)));
  fireEvent.mouseDown(document.querySelector('.ant-pagination-options-size-changer [role="combobox"]')!);
  fireEvent.click(await screen.findByText('50 条/页', { selector: '.ant-select-item-option-content' }));
  await waitFor(() => expect(api.getProblemIndex).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: 'organization-b', page: 1, pageSize: 50 }), expect.any(AbortSignal)));
});

it.each([['new-product-quality', 'new-product-defect-selection']] as const)('keeps %s follow-up constrained after reset and foreign saved views', async (domainCode, sourceType) => {
  render(<MemoryRouter><LanguageProvider><ProblemCenterPage eightDDomain={domainCode as 'customer-quality' | 'new-product-quality'} /></LanguageProvider></MemoryRouter>);
  await waitFor(() => expect(api.getProblemIndex).toHaveBeenCalledWith(expect.objectContaining({ domainCode, sourceType, responseForm: 'EIGHT_D', excludeArchived: true }), expect.any(AbortSignal)));
  expect(screen.queryByLabelText('领域代码')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText(/重\s*置/, { selector: 'button span' }));
  fireEvent.click(screen.getByText(/查\s*询/, { selector: 'button span' }));
  await waitFor(() => expect(vi.mocked(api.getProblemIndex).mock.lastCall?.[0]).toEqual(expect.objectContaining({ domainCode, sourceType, responseForm: 'EIGHT_D', excludeArchived: true })));
});

it('queries the customer 8D read model and exposes the shared anchored filters', async () => {
  vi.mocked(api.getCustomerFollowup).mockResolvedValue({ ...emptyPage, items: [] });
  render(<MemoryRouter initialEntries={['/app/customer-quality/problems?organizationId=organization-b']}><LanguageProvider><ProblemCenterPage eightDDomain="customer-quality" /></LanguageProvider></MemoryRouter>);
  await waitFor(() => expect(api.getCustomerFollowup).toHaveBeenCalled());
  const search = screen.getByLabelText('搜索报告编号或问题标题');
  fireEvent.change(search, { target: { value: '客诉标题' } });
  fireEvent.keyDown(search, { key: 'Enter', code: 'Enter' });
  await waitFor(() => expect(api.getCustomerFollowup).toHaveBeenLastCalledWith(expect.objectContaining({ organizationId: 'organization-b', search: '客诉标题', page: 1, pageSize: 20 }), expect.any(AbortSignal)));
  expect(screen.getByRole('button', { name: '按责任科室筛选' })).toBeVisible();
  expect(api.getProblemIndex).not.toHaveBeenCalled();
  expect(api.getProblemViews).not.toHaveBeenCalled();
});

it('uses the explicit organization query and never lets its stale response overwrite a newly selected organization', async () => {
  let resolveOld: (value: typeof emptyPage & { items: ReturnType<typeof problem>[] }) => void = () => undefined;
  vi.mocked(api.getProblemIndex).mockImplementation(({ organizationId }) => {
    if (organizationId === 'organization-b') return new Promise((resolve) => { resolveOld = resolve; });
    return Promise.resolve({ ...emptyPage, items: [problem('new', 'NEW-ORG')], total: 1 });
  });
  renderPage('/app/problem-center?organizationId=organization-b');
  await waitFor(() => expect(api.getProblemIndex).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'organization-b' }), expect.any(AbortSignal)));

  fireEvent.change(screen.getByLabelText('组织上下文'), { target: { value: 'organization-c' } });
  fireEvent.click(screen.getByText('切换组织', { selector: 'button span' }));
  expect((await screen.findAllByText('NEW-ORG')).length).toBeGreaterThan(0);
  resolveOld({ ...emptyPage, items: [problem('old', 'OLD-ORG')], total: 1 });

  await waitFor(() => expect(screen.queryByText('OLD-ORG')).not.toBeInTheDocument());
  expect(screen.getAllByText('NEW-ORG').length).toBeGreaterThan(0);
});

it('shows a controlled read error and trace instead of claiming the result is empty', async () => {
  vi.mocked(api.getProblemIndex).mockRejectedValue(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: 'private detail', traceId: 'problem-trace' }));
  renderPage();

  expect(await screen.findByText('无权执行此操作')).toBeVisible();
  expect(screen.getByText('problem-trace')).toBeVisible();
  expect(screen.queryByText('暂无问题')).not.toBeInTheDocument();
});

it('restores only whitelisted saved-view filters, sorting, and visible columns', async () => {
  vi.mocked(api.getProblemViews).mockResolvedValue({ items: [savedViewWithUnknownFilter], total: 1 });
  vi.mocked(api.getProblemIndex).mockResolvedValue({ ...emptyPage, items: [problem('one', 'QMS-001')], total: 1 });
  renderPage('/app/problem-center?organizationId=organization-b');

  fireEvent.change(await screen.findByLabelText('保存视图'), { target: { value: 'view-1' } });
  fireEvent.click(screen.getByText('应用视图', { selector: 'button span' }));

  await waitFor(() => expect(api.getProblemIndex).toHaveBeenLastCalledWith(expect.objectContaining({
    organizationId: 'organization-b', status: 'OPEN', search: 'QMS-OLD', sortBy: 'dueAt', sortDirection: 'desc', page: 1,
  }), expect.any(AbortSignal)));
  expect(vi.mocked(api.getProblemIndex).mock.lastCall?.[0]).not.toHaveProperty('injectedSql');
  expect(screen.getByRole('columnheader', { name: '报告编号' })).toBeVisible();
  expect(screen.getByRole('columnheader', { name: '状态' })).toBeVisible();
  expect(screen.queryByRole('columnheader', { name: '标题' })).not.toBeInTheDocument();
});

it('disables saved-view writes after a scope denial', async () => {
  vi.mocked(api.getProblemViews).mockRejectedValue(new ApiError({ code: 'ORGANIZATION_SCOPE_DENIED', message: 'private detail', traceId: 'scope-trace' }));
  renderPage();

  expect(await screen.findByText('无权访问该组织')).toBeVisible();
  expect(screen.getByText('scope-trace')).toBeVisible();
  expect(screen.getByRole('button', { name: '保存新视图' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '更新视图' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '删除视图' })).toBeDisabled();
});

it('keeps the local draft on a CAS conflict and reloads only when explicitly requested', async () => {
  vi.mocked(api.getProblemViews).mockResolvedValue({ items: [savedView], total: 1 });
  vi.mocked(api.updateProblemView).mockRejectedValue(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: 'private detail', traceId: 'conflict-trace' }));
  renderPage('/app/problem-center?organizationId=organization-b');
  fireEvent.change(await screen.findByLabelText('保存视图'), { target: { value: 'view-1' } });
  fireEvent.click(screen.getByText('应用视图', { selector: 'button span' }));
  const search = screen.getByLabelText('报告编号检索');
  fireEvent.change(search, { target: { value: 'LOCAL-DRAFT' } });

  fireEvent.click(screen.getByText('更新视图', { selector: 'button span' }));
  expect(await screen.findByText('记录已被其他用户更新，请刷新后重试')).toBeVisible();
  expect(screen.getByText('conflict-trace')).toBeVisible();
  expect(search).toHaveValue('LOCAL-DRAFT');
  expect(api.updateProblemView).toHaveBeenCalledWith('organization-b', 'view-1', expect.objectContaining({ expectedVersion: 3 }));

  fireEvent.click(screen.getByText('重新加载保存视图', { selector: 'button span' }));
  await waitFor(() => expect(search).toHaveValue('QMS-OLD'));
});

it('keeps the newest same-scope saved-view reload when an older request finishes last', async () => {
  let resolveSlowReload: (value: { items: components['schemas']['ProblemSavedViewDto'][]; total: number }) => void = () => undefined;
  let resolveNewestReload: (value: { items: components['schemas']['ProblemSavedViewDto'][]; total: number }) => void = () => undefined;
  let viewRead = 0;
  const slowView = { ...savedView, configuration: { ...savedView.configuration, filters: { ...savedView.configuration.filters, search: 'SERVER-OLD' } } };
  const newestView = { ...savedView, version: 4, configuration: { ...savedView.configuration, filters: { ...savedView.configuration.filters, search: 'SERVER-NEW' } } };
  vi.mocked(api.getProblemViews).mockImplementation(() => {
    viewRead += 1;
    if (viewRead === 1) return Promise.resolve({ items: [savedView], total: 1 });
    if (viewRead === 2) return new Promise((resolve) => { resolveSlowReload = resolve; });
    return new Promise((resolve) => { resolveNewestReload = resolve; });
  });
  vi.mocked(api.updateProblemView).mockRejectedValue(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: 'private detail' }));
  renderPage('/app/problem-center?organizationId=organization-b');
  fireEvent.change(await screen.findByLabelText('保存视图'), { target: { value: 'view-1' } });
  fireEvent.click(screen.getByText('应用视图', { selector: 'button span' }));
  fireEvent.click(screen.getByText('更新视图', { selector: 'button span' }));

  const reload = (await screen.findByText('重新加载保存视图', { selector: 'button span' })).closest('button')!;
  act(() => { reload.click(); reload.click(); });
  await waitFor(() => expect(api.getProblemViews).toHaveBeenCalledTimes(3));
  expect(reload).toBeDisabled();
  await act(async () => { resolveNewestReload({ items: [newestView], total: 1 }); });
  await waitFor(() => expect(screen.getByLabelText('报告编号检索')).toHaveValue('SERVER-NEW'));

  await act(async () => { resolveSlowReload({ items: [slowView], total: 1 }); });
  expect(screen.getByLabelText('报告编号检索')).toHaveValue('SERVER-NEW');
});

it('does not duplicate a pending write or render its result after switching organizations', async () => {
  let resolveCreate: (view: components['schemas']['ProblemSavedViewDto']) => void = () => undefined;
  vi.mocked(api.createProblemView).mockImplementation(() => new Promise((resolve) => { resolveCreate = resolve; }));
  renderPage('/app/problem-center?organizationId=organization-b');
  await waitFor(() => expect(api.getProblemViews).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'organization-b' }), expect.any(AbortSignal)));
  fireEvent.change(screen.getByLabelText('视图名称'), { target: { value: '迟到视图' } });

  const save = screen.getByText('保存新视图', { selector: 'button span' }).closest('button')!;
  act(() => { save.click(); save.click(); });
  expect(api.createProblemView).toHaveBeenCalledTimes(1);

  fireEvent.change(screen.getByLabelText('组织上下文'), { target: { value: 'organization-c' } });
  fireEvent.click(screen.getByText('切换组织', { selector: 'button span' }));
  await waitFor(() => expect(api.getProblemViews).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'organization-c' }), expect.any(AbortSignal)));
  await act(async () => { resolveCreate({ ...savedView, name: '迟到视图' }); });

  await waitFor(() => expect(screen.queryByRole('option', { name: '迟到视图' })).not.toBeInTheDocument());
  expect(screen.getByLabelText('组织上下文')).toHaveValue('organization-c');
});

it('names the personal view and explains the delete scope before sending DELETE', async () => {
  vi.mocked(api.getProblemViews).mockResolvedValue({ items: [savedView], total: 1 });
  renderPage('/app/problem-center?organizationId=organization-b');
  fireEvent.change(await screen.findByLabelText('保存视图'), { target: { value: 'view-1' } });
  fireEvent.click(screen.getByText('删除视图', { selector: 'button span' }));
  const dialog = await screen.findByRole('tooltip');
  await waitFor(() => expect(within(dialog).getByText('删除个人视图 · 我的逾期问题')).toBeVisible());
  expect(within(dialog).getByText('仅移除视图配置，问题记录保留。')).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: /^取\s*消$/ }));
  expect(api.deleteProblemView).not.toHaveBeenCalled();
});
