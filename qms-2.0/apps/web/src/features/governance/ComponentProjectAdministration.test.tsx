import { act, configure, fireEvent, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigProvider } from 'antd';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { components } from '@qms/contracts';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import type { AdminOrganization } from '../admin/admin';
import { ComponentProjectAdministration, ProjectRecordAdministration } from './ComponentProjectAdministration';

vi.setConfig({ testTimeout: 30000 });
const originalAsyncTimeout = getConfig().asyncUtilTimeout;
beforeAll(() => configure({ asyncUtilTimeout: 5000 }));
afterAll(() => configure({ asyncUtilTimeout: originalAsyncTimeout }));

type Project = components['schemas']['ComponentProjectRecordDto'];
type Mapping = components['schemas']['ComponentProjectMappingListItemDto'];
type Summary = components['schemas']['ComponentProjectSummaryDto'];
type CreateProject = components['schemas']['CreateComponentProjectRecordDto'];
type CreateMapping = components['schemas']['CreateComponentProjectMappingDto'];
type Assignment = components['schemas']['ComponentEngineerAssignmentDto'];
type BulkPreview = components['schemas']['ComponentProjectBulkPreviewResultDto'];
const organization: AdminOrganization = { id: 'org-a', code: 'A', name: '甲组织', type: 'INTERNAL', permissions: ['component-project:read', 'component-project:manage'] };
const audit = { id: 'project-a', organizationId: organization.id, version: 7, status: 'ACTIVE' as const, createdByUserId: 'creator', updatedByUserId: 'creator', createdAt: '2026-10-25T00:00:00Z', updatedAt: '2026-10-25T00:00:00Z' };
const project: Project = { ...audit, code: 'P001', name: '电驱项目', stage: 'NEW_PRODUCT', customerEngineerAssignmentId: null, projectEngineerAssignmentId: null };
const unconfigured: Assignment = { assignmentId: null, userId: null, username: null, fullName: null, positionId: null, positionName: null, departmentId: null, departmentName: null, valid: false, issues: ['ENGINEER_NOT_CONFIGURED'] };
const summary: Summary = { id: project.id, code: project.code, name: project.name, stage: project.stage, status: project.status, customerEngineer: unconfigured, projectEngineer: unconfigured };
const mapping: Mapping = { ...audit, id: 'mapping-a', componentCode: 'COMP-001', componentName: '驱动总成', projectRecordId: project.id, productCategory: '电驱', productSubcategory: null, project: summary };
const engineer: Assignment = { assignmentId: 'assignment-a', userId: 'user-a', username: 'zhangsan', fullName: '张三', positionId: 'position-a', positionName: '质量工程师', departmentId: 'department-a', departmentName: '项目质量室', valid: true, issues: [] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; };
beforeEach(() => { localStorage.clear(); useWorkTabsStore.getState().bindSession('INTERNAL:org-a:user-a'); vi.stubEnv('NODE_ENV', 'development'); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); useWorkTabsStore.getState().reset(); });

function server(options: { projects?: Project[]; mappings?: Mapping[]; failure?: number; intercept?: (url: URL, init: RequestInit) => Promise<Response> | undefined } = {}) {
  const writes: Array<{ url: URL; init: RequestInit; body: Record<string, unknown> }> = [];
  const reads: URL[] = [];
  const projects = [...(options.projects ?? [project])];
  const mappings = (options.mappings ?? [mapping]).map(row => ({ ...row }));
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost');
    if ((!init.method || init.method === 'GET') && !url.pathname.endsWith('/csrf')) reads.push(url);
    const intercepted = options.intercept?.(url, init);
    if (intercepted) return intercepted;
    if (url.pathname.endsWith('/csrf')) return json({ csrfToken: 'token' });
    if (init.method && init.method !== 'GET') {
      const body = JSON.parse(String(init.body)); writes.push({ url, init, body });
      if (options.failure) return json({ code: options.failure === 409 ? 'CONCURRENCY_CONFLICT' : 'VALIDATION_FAILED', fields: {}, traceId: 'mapping-test' }, options.failure);
      if (url.pathname.includes('/component-project-records')) {
        const input: CreateProject = body;
        const result: Project = { ...project, ...input, id: init.method === 'PATCH' ? project.id : 'created', version: 8 };
        projects.splice(0, projects.length, result);
        for (const row of mappings) {
          if (row.project?.id === result.id) row.project = { ...row.project, code: result.code, name: result.name, stage: result.stage, status: result.status };
        }
        return json(result);
      }
      const input: CreateMapping = body;
      const result: Mapping = { ...(mappings.find(item => item.id === mapping.id) ?? mapping), ...input, id: init.method === 'PATCH' ? mapping.id : 'created', version: 8 };
      mappings.splice(0, mappings.length, result);
      return json(result);
    }
    if (url.pathname.endsWith('/engineer-assignments')) return json({ items: [engineer], selected: url.searchParams.has('selectedAssignmentId') ? engineer : null, total: 1, page: 1, pageSize: 20 });
    if (url.pathname.endsWith('/component-project-records')) return json({ items: projects, total: projects.length, page: Number(url.searchParams.get('page') ?? 1), pageSize: Number(url.searchParams.get('pageSize') ?? 20) });
    if (url.pathname.endsWith(`/component-project-records/${project.id}`)) return json(projects.find(item => item.id === project.id) ?? project);
    if (url.pathname.endsWith('/component-project-mappings')) return json({ items: mappings, total: mappings.length, page: 1, pageSize: 20 });
    throw new Error(`Unexpected request ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { writes, reads, fetchMock };
}
function workspace(org: AdminOrganization, projectsOnly = false) {
  return <ConfigProvider theme={{ token: { motion: false } }}><LanguageProvider><MemoryRouter><UnsavedChangesProvider><Routes>
    <Route path="/" element={projectsOnly ? <ProjectRecordAdministration organization={org} /> : <ComponentProjectAdministration organization={org} />} />
    <Route path="/login" element={<h1>登录页</h1>} />
  </Routes></UnsavedChangesProvider></MemoryRouter></LanguageProvider></ConfigProvider>;
}
function mount(org = organization) { return render(workspace(org)); }
function mountProjects(org = organization) { return render(workspace(org, true)); }

it('uses the existing component selection for mapping deletion and never deletes shared project records', async () => {
  let removed = false;
  const requests = server({ intercept: (url) => {
    if (url.pathname.endsWith('/component-project-mappings/bulk-delete')) { removed = true; return Promise.resolve(json({ items: [{ id: mapping.id, status: 'DELETED' }], deleted: 1, referenced: 0, conflicted: 0, notFound: 0 })); }
    if (removed && url.pathname.endsWith('/component-project-mappings')) return Promise.resolve(json({ items: [], total: 0, page: 1, pageSize: 20 }));
    return undefined;
  } });
  mount(); await screen.findByText(mapping.componentCode);
  fireEvent.click(screen.getByRole('checkbox', { name: '选择当前页' }));
  expect(screen.getByRole('button', { name: '批量设置' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: '删除所选' }));
  const dialog = within(await screen.findByRole('dialog', { name: '删除组件项目映射' }));
  await waitFor(() => expect(dialog.getByText(/共享项目保留/)).toBeVisible());
  fireEvent.click(dialog.getByRole('button', { name: '删除' }));
  await screen.findByText('COMP-001 · 驱动总成：已删除');
  await waitFor(() => expect(screen.queryByText(mapping.componentCode)).not.toBeInTheDocument());
  expect(screen.queryByRole('toolbar', { name: '已选组件项目映射' })).not.toBeInTheDocument();
  expect(requests.fetchMock).toHaveBeenCalledWith('/api/v1/admin/configuration/component-project-mappings/bulk-delete', expect.objectContaining({ method: 'POST', body: JSON.stringify({ organizationId: organization.id, records: [{ id: mapping.id, expectedVersion: mapping.version }] }) }));
  expect(requests.fetchMock.mock.calls.some(([path, init]) => String(path).includes('/component-project-records') && init?.method === 'POST')).toBe(false);
});
function componentToolbar() {
  const panel = screen.getByRole('region', { name: '组件项目映射' });
  return within(panel.querySelector<HTMLElement>('.governance-toolbar')!);
}
async function openProject() {
  const add = await screen.findByRole('button', { name: '新增项目' });
  await waitFor(() => expect(add).toBeEnabled());
  fireEvent.click(add);
  return screen.findByRole('dialog', { name: '项目资料' });
}
async function openLinkedProject() {
  fireEvent.click(await screen.findByRole('button', { name: '编辑组件 COMP-001' }));
  const mappingDialog = await screen.findByRole('dialog', { name: '组件映射' });
  fireEvent.click(await within(mappingDialog).findByRole('button', { name: '编辑项目资料' }));
  return screen.findByRole('dialog', { name: '项目资料' });
}
async function confirmationButton(name: string) {
  const title = await screen.findByText('当前草稿尚未保存，继续将放弃修改。', { selector: '.ant-modal-title' });
  const dialog = title.closest<HTMLElement>('[role="dialog"]')!;
  const button = within(dialog).getByRole('button', { name });
  await waitFor(() => expect(button).toBeVisible());
  return button;
}
async function choose(label: string, text: string) {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: text }));
}
function submit(dialog: HTMLElement) { fireEvent.submit(dialog.querySelector('form')!); }

it('opens linked project maintenance only through the mapping editor and guards unsaved mapping changes', async () => {
  const { writes } = server(); mount();
  const edit = await screen.findByRole('button', { name: '编辑组件 COMP-001' });
  expect(componentToolbar().queryByRole('button', { name: '项目资料' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '编辑项目 P001' })).not.toBeInTheDocument();
  fireEvent.click(edit);
  const mappingDialog = await screen.findByRole('dialog', { name: '组件映射' });
  const componentName = within(mappingDialog).getByLabelText('组件名称');
  fireEvent.change(componentName, { target: { value: '未保存组件' } });
  const editProject = await within(mappingDialog).findByRole('button', { name: '编辑项目资料' });
  fireEvent.click(editProject);
  fireEvent.click(await confirmationButton('继续编辑'));
  expect(componentName).toHaveValue('未保存组件');
  fireEvent.click(editProject);
  fireEvent.click(await confirmationButton('放弃修改'));
  const projectDialog = await screen.findByRole('dialog', { name: '项目资料' });
  expect(within(projectDialog).getByLabelText('项目编码')).toHaveValue(project.code);
  expect(writes).toHaveLength(0);
});

it('uses compact header minimums and exposes clipped mapping values by focus or tap', async () => {
  const longName = '用于检查组件名称完整内容的长文本';
  const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(60);
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.textContent === longName ? 180 : 60;
  });
  try {
    server({ mappings: [{ ...mapping, componentName: longName }] }); mount();
    const value = await screen.findByText(longName);
    expect(screen.getByRole('columnheader', { name: '客户质量工程师' })).toHaveAttribute('data-compact-ledger-column', 'customerEngineer');
    expect(screen.getByText('COMP-001')).not.toHaveAttribute('tabindex');
    expect(value).toHaveAttribute('tabindex', '0');
    fireEvent.focus(value);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(longName);
    fireEvent.blur(value);
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
    fireEvent.click(value);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(longName);
  } finally { width.mockRestore(); scroll.mockRestore(); }
});

it('searches and pages project records on the server without loading component mappings', async () => {
  const { reads } = server({ intercept: url => {
    if (!url.pathname.endsWith('/component-project-records')) return undefined;
    const page = Number(url.searchParams.get('page'));
    return Promise.resolve(json({ items: [{ ...project, status: 'DISABLED', name: page === 2 ? '第二页项目' : project.name }], total: 45, page, pageSize: 20 }));
  } });
  mountProjects();
  const list = within(screen.getByRole('region', { name: '项目清单' }));
  await list.findByText(project.name);
  expect(list.getByText('停用')).toBeInTheDocument();
  const search = list.getByRole('searchbox', { name: '搜索项目' });
  fireEvent.change(search, { target: { value: '  P00  ' } });
  fireEvent.keyDown(search, { key: 'Enter', code: 'Enter' });
  await waitFor(() => expect(reads.some(url => url.searchParams.get('search') === 'P00' && url.searchParams.get('page') === '1')).toBe(true));
  await list.findByText(project.name);
  fireEvent.click(list.getByTitle('2'));
  expect(await list.findByText('第二页项目')).toBeInTheDocument();
  expect(reads.at(-1)?.searchParams.get('pageSize')).toBe('20');
  expect(reads.every(url => url.pathname.endsWith('/component-project-records') && url.searchParams.get('organizationId') === organization.id)).toBe(true);
});

it('uses current project detail to edit from the standalone list and rereads after saving', async () => {
  const { reads, writes } = server(); mountProjects();
  fireEvent.click(await screen.findByRole('button', { name: '编辑项目 P001' }));
  const dialog = within(await screen.findByRole('dialog', { name: '项目资料' }));
  fireEvent.change(await dialog.findByLabelText('项目名称'), { target: { value: '独立清单更新' } });
  fireEvent.click(dialog.getByRole('button', { name: /^保\s*存$/ }));
  expect(await within(screen.getByRole('table')).findByText('独立清单更新')).toBeInTheDocument();
  expect(reads.some(url => url.pathname.endsWith('/component-project-records/project-a'))).toBe(true);
  expect(writes[0].body).toMatchObject({ name: '独立清单更新', expectedVersion: project.version });
});

it('retires standalone project details when organization permissions change', async () => {
  const pending = deferred<Response>();
  const { fetchMock, writes } = server({ intercept: url => url.pathname.endsWith('/component-project-records/project-a') ? pending.promise : undefined });
  const view = mountProjects({ ...organization, permissions: ['component-project:read'] });
  fireEvent.click(await screen.findByRole('button', { name: '查看项目 P001' }));
  expect(screen.queryByRole('button', { name: '新增项目' })).not.toBeInTheDocument();
  await waitFor(() => expect(fetchMock.mock.calls.some(([path]) => String(path).includes('/component-project-records/project-a'))).toBe(true));
  fetchMock.mockClear();
  view.rerender(workspace({ ...organization, id: 'org-b', permissions: ['component-project:manage'] }, true));
  await act(async () => pending.resolve(json(project)));
  expect(screen.getByText('无项目清单读取权限')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(writes).toHaveLength(0);
});

it('offers mapping columns without remounting an unsaved component editor', async () => {
  server(); mount();
  await screen.findByText('驱动总成');
  await userEvent.click(screen.getByRole('button', { name: '新增组件' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('组件编码'), { target: { value: 'KEEP-COMPONENT' } });
  fireEvent.click(screen.getByRole('button', { name: '列设置' }));
  expect(within(dialog).getByLabelText('组件编码')).toHaveValue('KEEP-COMPONENT');
});

it('queries pending configuration on the server without changing bulk selection limits', async () => {
  const { reads } = server(); mount();
  await screen.findByText('驱动总成');
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '配置状态' }));
  fireEvent.click(await screen.findByText('待配置', { selector: '.ant-select-item-option-content' }));
  await waitFor(() => expect(reads.some(url => url.pathname.endsWith('/component-project-mappings') && url.searchParams.get('configuration') === 'PENDING' && url.searchParams.get('page') === '1')).toBe(true));
  expect(screen.getByText('已选择 0 / 1000')).toBeInTheDocument();
});

it('retires an open personnel editor after a batched session A to B to A transition', async () => {
  server(); mountProjects();
  await openProject();
  await waitFor(() => expect(screen.getByRole('combobox', { name: '客户质量工程师' })).toBeEnabled());
  act(() => { useWorkTabsStore.getState().bindSession('other'); useWorkTabsStore.getState().bindSession('INTERNAL:org-a:user-a'); });
  expect(screen.queryByRole('dialog', { name: '项目资料' })).not.toBeInTheDocument();
});

it('requires an explicit project stage and creates a project with nullable engineers using the platform mutation', async () => {
  const { writes } = server({ projects: [] }); mountProjects();
  expect(screen.queryByText('修改将影响同项目的全部组件。')).not.toBeInTheDocument();
  const dialog = await openProject();
  expect(within(dialog).queryByText('修改将影响同项目的全部组件。')).not.toBeInTheDocument();
  fireEvent.change(within(dialog).getByLabelText('项目编码'), { target: { value: 'P002' } });
  fireEvent.change(within(dialog).getByLabelText('项目名称'), { target: { value: '新项目' } });
  submit(dialog);
  await screen.findByText('请选择项目阶段');
  expect(writes).toHaveLength(0);
  await choose('项目阶段', '新品');
  submit(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toEqual({ code: 'P002', name: '新项目', stage: 'NEW_PRODUCT', customerEngineerAssignmentId: null, projectEngineerAssignmentId: null, status: 'ACTIVE' });
  expect(writes[0].url.searchParams.get('organizationId')).toBe(organization.id);
  expect(writes[0].init.headers).toMatchObject({ 'x-csrf-token': 'token', 'Idempotency-Key': expect.any(String) });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(await within(screen.getByRole('table')).findByText('新项目')).toBeInTheDocument();
});

it('edits the shared project to discontinued and shows the new stage on both mappings', async () => {
  const { writes } = server({ mappings: [{ ...mapping }, { ...mapping, id: 'mapping-b', componentCode: 'COMP-002' }] }); mount();
  const dialog = await openLinkedProject();
  expect(await within(dialog).findByText('修改将影响同项目的全部组件。')).toBeInTheDocument();
  await choose('项目阶段', '停产'); submit(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].init.method).toBe('PATCH');
  expect(writes[0].url.pathname).toMatch(/component-project-records\/project-a$/);
  expect(writes[0].body).toMatchObject({ stage: 'DISCONTINUED', expectedVersion: 7 });
  await waitFor(() => expect(within(screen.getByRole('table')).getAllByText('停产')).toHaveLength(2));
});

it.each([409, 422, 503])('keeps the project draft and stable retry identity after HTTP %s', async failure => {
  const { writes } = server({ failure }); mount();
  const dialog = await openLinkedProject();
  const input = within(dialog).getByLabelText('项目名称');
  fireEvent.change(input, { target: { value: '保留的名称' } }); submit(dialog);
  await within(dialog).findAllByRole('alert');
  expect(input).toHaveValue('保留的名称');
  if (failure >= 500) fireEvent.click(within(dialog).getByRole('button', { name: '重试原请求' })); else submit(dialog);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1].body).toEqual(writes[0].body);
  expect(writes[1].init.headers).toEqual(writes[0].init.headers);
});

it('uses async named appointments, preserves selected identities and allows clearing', async () => {
  const { writes, reads } = server({ projects: [{ ...project, customerEngineerAssignmentId: engineer.assignmentId }] }); mount();
  const dialog = await openLinkedProject();
  await within(dialog).findByText('张三 / 项目质量室（zhangsan） · 质量工程师');
  expect(reads.some(url => url.searchParams.get('selectedAssignmentId') === engineer.assignmentId)).toBe(true);
  fireEvent.click(within(dialog).getByRole('button', { name: '清空客户质量工程师' }));
  submit(dialog);
  await waitFor(() => expect(writes[0]?.body.customerEngineerAssignmentId).toBeNull());
  expect(within(dialog).queryByRole('textbox', { name: /UUID/ })).not.toBeInTheDocument();
});

it('does not grant maintenance through configuration permission and never reads without mapping read permission', async () => {
  const { fetchMock } = server();
  const view = mount({ ...organization, permissions: ['component-project:read', 'configuration:manage'] });
  await screen.findByText('P001 · 电驱项目');
  expect(screen.queryByRole('button', { name: '新增项目' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '编辑项目 P001' })).not.toBeInTheDocument();
  view.unmount(); fetchMock.mockClear();
  mount({ ...organization, permissions: ['component-project:manage'] });
  expect(await screen.findByText('无组件项目映射读取权限')).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('ignores late list responses after organization, session or permission scope changes', async () => {
  const late = deferred<Response>();
  server({ intercept: url => url.searchParams.get('organizationId') === 'org-a' && url.pathname.endsWith('/component-project-mappings') ? late.promise : undefined });
  const view = render(<MemoryRouter><LanguageProvider><ComponentProjectAdministration organization={organization} /></LanguageProvider></MemoryRouter>);
  view.rerender(<MemoryRouter><LanguageProvider><ComponentProjectAdministration organization={{ ...organization, id: 'org-b', permissions: [] }} /></LanguageProvider></MemoryRouter>);
  await act(async () => late.resolve(json({ items: [mapping], total: 1, page: 1, pageSize: 20 })));
  expect(screen.queryByText('驱动总成')).not.toBeInTheDocument();
  expect(screen.getByText('无组件项目映射读取权限')).toBeInTheDocument();
});

it('protects cancel until explicit discard', async () => {
  server(); mountProjects(); const dialog = await openProject();
  fireEvent.change(within(dialog).getByLabelText('项目名称'), { target: { value: '未保存' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭编辑器' }));
  fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
  expect(within(dialog).getByLabelText('项目名称')).toHaveValue('未保存');
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭编辑器' }));
  fireEvent.click(await screen.findByRole('button', { name: '放弃修改并关闭' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('protects a refresh and completes only the confirmed discard in the single-table workspace', async () => {
  server(); mount(); const dialog = await openLinkedProject();
  fireEvent.change(within(dialog).getByLabelText('项目名称'), { target: { value: '未保存' } });
  fireEvent.click(componentToolbar().getByRole('button', { name: /^刷\s*新$/ }));
  fireEvent.click(await confirmationButton('继续编辑'));
  expect(within(dialog).getByLabelText('项目名称')).toHaveValue('未保存');
  fireEvent.click(componentToolbar().getByRole('button', { name: /^刷\s*新$/ }));
  fireEvent.click(await confirmationButton('放弃修改'));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  expect(screen.getAllByRole('table')).toHaveLength(1);
});

it('creates a component mapping through paged named project options without copying the project stage', async () => {
  const { writes, reads } = server(); mount();
  fireEvent.click(await screen.findByRole('button', { name: '新增组件' }));
  const dialog = await screen.findByRole('dialog', { name: '组件映射' });
  fireEvent.change(within(dialog).getByLabelText('组件编码'), { target: { value: 'COMP-001' } });
  fireEvent.change(within(dialog).getByLabelText('组件名称'), { target: { value: '新组件' } });
  fireEvent.change(within(dialog).getByLabelText('产品大类'), { target: { value: '电驱' } });
  await choose('关联项目', 'P001 · 电驱项目 · 新品');
  expect(within(dialog).queryByLabelText('项目阶段')).not.toBeInTheDocument();
  await waitFor(() => expect(within(dialog).getByRole('button', { name: /^保\s*存$/ })).toBeEnabled());
  submit(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toEqual({ componentCode: 'COMP-001', componentName: '新组件', projectRecordId: project.id, productCategory: '电驱', productSubcategory: null, status: 'ACTIVE' });
  expect(reads.some(url => url.pathname.endsWith('/component-project-records') && url.searchParams.has('page') && url.searchParams.has('pageSize'))).toBe(true);
});

it('freezes inputs during a write and does not run an old completion after session replacement', async () => {
  const late = deferred<Response>();
  const { fetchMock } = server({ intercept: (_url, init) => init.method === 'PATCH' ? late.promise : undefined });
  mount(); const dialog = await openLinkedProject();
  fireEvent.change(within(dialog).getByLabelText('项目名称'), { target: { value: '在途输入' } }); submit(dialog);
  await waitFor(() => expect(within(dialog).getByLabelText('项目名称')).toBeDisabled());
  expect(within(dialog).getByRole('button', { name: '关闭编辑器' })).toBeDisabled();
  submit(dialog);
  await waitFor(() => expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1));
  act(() => useWorkTabsStore.getState().bindSession('INTERNAL:org-a:user-b'));
  const callsBefore = fetchMock.mock.calls.length;
  await act(async () => late.resolve(json({ ...project, name: '旧会话结果', version: 8 })));
  expect(screen.queryByText('旧会话结果')).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(fetchMock.mock.calls.slice(callsBefore).some(([, init]) => init?.method === 'PATCH')).toBe(false);
});

it('clears the full workspace and draft on a current 401 without a discard prompt', async () => {
  server({ intercept: (url, init) => init.method === 'PATCH' && url.pathname.includes('component-project-records') ? Promise.resolve(json({ code: 'AUTH_SESSION_REQUIRED' }, 401)) : undefined });
  mount(); const dialog = await openLinkedProject();
  fireEvent.change(within(dialog).getByLabelText('项目名称'), { target: { value: '未保存' } }); submit(dialog);
  await screen.findByRole('heading', { name: '登录页' });
  expect(useWorkTabsStore.getState().sessionScope).toBeUndefined();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('renders joined project summaries without per-row requests and restores a selected project outside the option page', async () => {
  const { reads, writes } = server({ projects: [], mappings: [mapping, { ...mapping, id: 'mapping-b', componentCode: 'COMP-002' }] }); mount();
  await screen.findByRole('button', { name: '编辑组件 COMP-001' });
  expect(screen.getAllByText('P001 · 电驱项目')).toHaveLength(2);
  expect(reads.filter(url => url.pathname.endsWith(`/component-project-records/${project.id}`))).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: '编辑组件 COMP-001' }));
  const dialog = await screen.findByRole('dialog', { name: '组件映射' });
  await waitFor(() => expect(reads.filter(url => url.pathname.endsWith(`/component-project-records/${project.id}`))).toHaveLength(1));
  await within(dialog).findByText('P001 · 电驱项目 · 新品');
  fireEvent.change(within(dialog).getByLabelText('产品细分'), { target: { value: '驱动总成' } }); submit(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toMatchObject({ productSubcategory: '驱动总成', expectedVersion: mapping.version });
  expect(writes[0].body).not.toHaveProperty('stage');
  expect(writes[0].body).not.toHaveProperty('customerEngineerAssignmentId');
});

it('retains a missing selected project with a readable error instead of silently clearing or showing its UUID', async () => {
  const { writes } = server({ mappings: [mapping], intercept: url => url.pathname.endsWith(`/component-project-records/${project.id}`) ? Promise.resolve(json({ code: 'NOT_FOUND' }, 404)) : undefined }); mount();
  fireEvent.click(await screen.findByRole('button', { name: '编辑组件 COMP-001' }));
  const dialog = await screen.findByRole('dialog', { name: '组件映射' });
  await within(dialog).findByText('已选项目不可用，请重试或重新选择');
  expect(within(dialog).queryByText(project.id)).not.toBeInTheDocument();
  expect(within(dialog).getByLabelText('关联项目')).toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it('shows invalid appointments without dropping the selection and permits explicit clearing', async () => {
  const invalid = { ...engineer, valid: false, issues: ['ASSIGNMENT_ENDED'] };
  const { writes } = server({ projects: [{ ...project, customerEngineerAssignmentId: engineer.assignmentId }], intercept: url => url.pathname.endsWith('/engineer-assignments') ? Promise.resolve(json({ items: [], selected: url.searchParams.has('selectedAssignmentId') ? invalid : null, total: 0, page: 1, pageSize: 20 })) : undefined }); mount();
  const dialog = await openLinkedProject();
  await within(dialog).findByText('已选任职失效，请重新选择或清空');
  fireEvent.click(within(dialog).getByRole('button', { name: '清空客户质量工程师' }));
  submit(dialog);
  await waitFor(() => expect(writes[0]?.body.customerEngineerAssignmentId).toBeNull());
});

it('reports candidate API failure with a retry and keeps the project draft', async () => {
  let fail = true;
  server({ intercept: url => url.pathname.endsWith('/engineer-assignments') && fail ? Promise.resolve(json({ code: 'HTTP_503' }, 503)) : undefined }); mountProjects();
  const dialog = await openProject();
  fireEvent.change(within(dialog).getByLabelText('项目名称'), { target: { value: '保留草稿' } });
  await within(dialog).findAllByRole('alert'); fail = false;
  fireEvent.click(within(dialog).getAllByRole('button', { name: /^重\s*试$/ })[0]);
  await choose('客户质量工程师', '张三 / 项目质量室（zhangsan） · 质量工程师');
  expect(within(dialog).getByLabelText('项目名称')).toHaveValue('保留草稿');
});

it('uses server search and pagination instead of filtering one downloaded page', async () => {
  const { reads } = server({ intercept: url => url.pathname.endsWith('/component-project-mappings') ? Promise.resolve(json({ items: [mapping], page: Number(url.searchParams.get('page') ?? 1), pageSize: 20, total: 45 })) : undefined }); mount();
  await screen.findByText('驱动总成');
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索组件' }), { target: { value: 'COMP' } });
  fireEvent.keyDown(screen.getByRole('searchbox', { name: '搜索组件' }), { key: 'Enter', code: 'Enter' });
  await waitFor(() => expect(reads.some(url => url.searchParams.get('search') === 'COMP' && url.searchParams.get('page') === '1')).toBe(true));
  fireEvent.click(screen.getByTitle('2'));
  await waitFor(() => expect(reads.some(url => url.searchParams.get('search') === 'COMP' && url.searchParams.get('page') === '2')).toBe(true));
});

it('retries an unknown write with the unchanged payload and key rather than allowing a new write', async () => {
  let fail = true;
  const attempts: RequestInit[] = [];
  server({ intercept: (_url, init) => {
    if (init.method !== 'PATCH') return undefined;
    attempts.push(init);
    return fail ? Promise.reject(new TypeError('network')) : Promise.resolve(json({ ...project, version: 8 }));
  } }); mount();
  const dialog = await openLinkedProject();
  fireEvent.change(within(dialog).getByLabelText('项目名称'), { target: { value: '结果未知' } }); submit(dialog);
  await within(dialog).findByText('保存结果尚未确认，请使用原请求重试。');
  expect(within(dialog).getByLabelText('项目名称')).toBeDisabled();
  fail = false;
  fireEvent.click(within(dialog).getByRole('button', { name: '重试原请求' }));
  await waitFor(() => expect(attempts).toHaveLength(2));
  expect(attempts[1].body).toEqual(attempts[0].body);
  expect(attempts[1].headers).toEqual(attempts[0].headers);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

it('has one component table and permits editing imported name/status without completing the mapping', async () => {
  const incomplete: Mapping = { ...mapping, projectRecordId: null, project: null, productCategory: null };
  const { writes } = server({ mappings: [incomplete] }); mount();
  await screen.findByText('驱动总成');
  expect(screen.getAllByRole('table')).toHaveLength(1);
  expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  const indicator = screen.getByRole('button', { name: '未映射' });
  fireEvent.click(indicator);
  await screen.findByRole('tooltip');
  fireEvent.click(screen.getByRole('button', { name: '编辑组件 COMP-001' }));
  const dialog = await screen.findByRole('dialog', { name: '组件映射' });
  fireEvent.change(within(dialog).getByLabelText('组件名称'), { target: { value: '补充名称' } }); submit(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toEqual({ componentName: '补充名称', expectedVersion: mapping.version });
  expect(writes[0].body).not.toHaveProperty('projectRecordId');
  expect(writes[0].body).not.toHaveProperty('productCategory');
});

it('keeps selected component identities across pages and clears them on organization change', async () => {
  server({ intercept: url => url.pathname.endsWith('/component-project-mappings') ? Promise.resolve(json({ items: [{ ...mapping, id: `mapping-${url.searchParams.get('page') ?? '1'}`, componentCode: `COMP-${url.searchParams.get('page') ?? '1'}` }], total: 45, page: Number(url.searchParams.get('page') ?? 1), pageSize: 20 })) : undefined });
  const view = render(<ConfigProvider theme={{ token: { motion: false } }}><LanguageProvider><MemoryRouter><ComponentProjectAdministration organization={organization} /></MemoryRouter></LanguageProvider></ConfigProvider>);
  await screen.findByText('COMP-1');
  fireEvent.click(screen.getAllByRole('checkbox')[1]);
  await screen.findByText('已选择 1 / 1000');
  fireEvent.click(screen.getByTitle('2'));
  await screen.findByText('COMP-2');
  fireEvent.click(screen.getAllByRole('checkbox')[1]);
  await screen.findByText('已选择 2 / 1000');
  view.rerender(<ConfigProvider theme={{ token: { motion: false } }}><LanguageProvider><MemoryRouter><ComponentProjectAdministration organization={{ ...organization, id: 'org-b' }} /></MemoryRouter></LanguageProvider></ConfigProvider>);
  await screen.findByText('已选择 0 / 1000');
});

it('protects keyboard Escape and restores focus to the new-component trigger after discard', async () => {
  server(); mount();
  const trigger = await screen.findByRole('button', { name: '新增组件' });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: '组件映射' });
  const input = within(dialog).getByLabelText('组件编码');
  fireEvent.change(input, { target: { value: 'KEYBOARD-DRAFT' } }); input.focus();
  await userEvent.keyboard('{Escape}');
  fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
  expect(input).toHaveValue('KEYBOARD-DRAFT');
  input.focus(); await userEvent.keyboard('{Escape}');
  fireEvent.click(await screen.findByRole('button', { name: '放弃修改并关闭' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await waitFor(() => expect(trigger).toHaveFocus());
});

const bulkPreview: BulkPreview = { selectedCount: 1, affectedMappingsCount: 5, previewToken: 'a'.repeat(64), affectedProjects: [{ id: project.id, code: project.code, name: project.name, stage: project.stage, status: 'ACTIVE', version: project.version, selectedComponentCount: 1, totalComponentCount: 5, otherComponentCount: 4 }] };
async function openBulk() {
  await screen.findByText('驱动总成'); fireEvent.click(screen.getAllByRole('checkbox')[1]);
  fireEvent.click(screen.getByRole('button', { name: '批量设置' }));
  return screen.findByRole('dialog', { name: '批量设置' });
}
function bulkServer(applyStatus = 200) {
  const requests: Array<{ url: URL; init: RequestInit }> = [];
  server({ intercept: (url, init) => {
    if (!url.pathname.endsWith('/bulk-preview') && !url.pathname.endsWith('/bulk-apply')) return undefined;
    requests.push({ url, init });
    return Promise.resolve(url.pathname.endsWith('/bulk-preview') ? json(bulkPreview) : applyStatus === 200
      ? json({ updatedMappingCount: 1, updatedProjectCount: 1, affectedComponentCount: 5 })
      : json({ code: 'CONCURRENCY_CONFLICT' }, applyStatus));
  } });
  return requests;
}

it.each(['existing', 'new', 'concurrent'] as const)('uses an exact project code in the bulk draft (%s)', async mode => {
  const target = mode === 'existing' ? { ...project, code: `P$&${'𠮷'.repeat(51)}` } : { ...project, id: 'new-project', code: 'AB911', name: '新项目' };
  const writes: Array<{ path: string; body: unknown }> = [];
  let exists = mode === 'existing';
  let failNextLookup = false;
  server({ intercept: (url, init) => {
    if (url.searchParams.has('exactCode')) {
      expect(url.searchParams.get('exactCode')).toBe(target.code);
      expect(url.searchParams.get('organizationId')).toBe(organization.id);
      if (failNextLookup) {
        failNextLookup = false;
        return Promise.resolve(json({ code: 'TEMPORARY_UNAVAILABLE', traceId: 'lookup-failed' }, 503));
      }
      const items = exists ? [target] : [];
      return Promise.resolve(json({ items, total: items.length, page: 1, pageSize: 20 }));
    }
    if (init.method === 'POST' && (/component-project-records$|bulk-preview$/.test(url.pathname))) {
      writes.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
      if (mode === 'concurrent' && url.pathname.endsWith('/component-project-records')) {
        exists = true;
        failNextLookup = true;
        return Promise.resolve(json({ code: 'CONCURRENCY_CONFLICT', traceId: 'existing-project' }, 409));
      }
      return Promise.resolve(json(url.pathname.endsWith('/bulk-preview') ? bulkPreview : target));
    }
    if (url.pathname.endsWith(`/component-project-records/${target.id}`)) return Promise.resolve(json(target));
    return undefined;
  } });
  mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置产品大类' }));
  fireEvent.change(within(dialog).getByLabelText('产品大类'), { target: { value: 'BMS' } });
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置关联项目' }));
  const selector = within(dialog).getByRole('combobox', { name: '关联项目' });
  fireEvent.mouseDown(selector);
  fireEvent.change(selector, { target: { value: target.code } });
  fireEvent.click(await screen.findByRole('option', { name: `使用项目编码 ${target.code}` }));
  if (mode !== 'existing') {
    expect(await within(dialog).findByLabelText('项目编码')).toHaveValue(target.code);
    if (mode === 'new') {
      fireEvent.click(within(dialog).getByRole('button', { name: '返回批量设置' }));
      fireEvent.mouseDown(selector);
      fireEvent.change(selector, { target: { value: target.code } });
      fireEvent.click(await screen.findByRole('option', { name: `使用项目编码 ${target.code}` }));
      expect(await within(dialog).findByLabelText('项目编码')).toHaveValue(target.code);
    }
    fireEvent.change(within(dialog).getByLabelText('项目名称'), { target: { value: target.name } });
    await choose('项目阶段', '新品');
    fireEvent.click(within(dialog).getByRole('button', { name: '新增并选中项目' }));
    if (mode === 'concurrent') {
      fireEvent.click(await within(dialog).findByRole('button', { name: '重新查询项目编码' }));
      await within(dialog).findByText('lookup-failed');
      expect(within(dialog).getByLabelText('项目名称')).toHaveValue(target.name);
      fireEvent.click(within(dialog).getByRole('button', { name: '重新查询项目编码' }));
    }
    await waitFor(() => expect(within(dialog).queryByLabelText('项目编码')).not.toBeInTheDocument());
    expect(writes[0].body).toEqual({ code: target.code, name: target.name, stage: 'NEW_PRODUCT' });
  }
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '预览影响' })).toBeEnabled());
  expect(within(dialog).getByLabelText('产品大类')).toHaveValue('BMS');
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await within(dialog).findByRole('button', { name: '确认应用' });
  expect(writes).toHaveLength(mode === 'existing' ? 1 : 2);
  expect(writes.at(-1)?.body).toEqual({ selection: [{ id: mapping.id, expectedVersion: mapping.version }], changes: { projectRecordId: target.id, productCategory: 'BMS' } });
}, 90000);

it('explains the missing project and lets the user preview classification alone', async () => {
  const changes: unknown[] = [];
  server({ mappings: [{ ...mapping, projectRecordId: null, project: null }], intercept: (url, init) => {
    if (!url.pathname.endsWith('/bulk-preview')) return undefined;
    const input = JSON.parse(String(init.body)); changes.push(input.changes);
    return Promise.resolve(input.changes.stage ? json({ code: 'COMPONENT_PROJECT_LINK_REQUIRED', traceId: 'bulk-link' }, 409) : json(bulkPreview));
  } });
  mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置项目阶段' }));
  await choose('项目阶段', '量产');
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置产品细分' }));
  fireEvent.change(within(dialog).getByLabelText('产品细分'), { target: { value: '从控' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await within(dialog).findByText('所选组件中有未关联项目的记录，请先设置关联项目');
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置项目阶段' }));
  expect(within(dialog).getByLabelText('产品细分')).toHaveValue('从控');
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await within(dialog).findByRole('button', { name: '确认应用' });
  expect(changes).toEqual([{ stage: 'MASS_PRODUCTION', productSubcategory: '从控' }, { productSubcategory: '从控' }]);
});

it('previews shared project impact and applies only explicitly enabled fields after confirmation', async () => {
  const requests = bulkServer(); mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置项目阶段' }));
  await choose('项目阶段', '停产');
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await within(dialog).findByText('同项目另有 4 条未选组件');
  expect(requests).toHaveLength(1);
  expect(JSON.parse(String(requests[0].init.body))).toEqual({ selection: [{ id: mapping.id, expectedVersion: mapping.version }], changes: { stage: 'DISCONTINUED' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '确认应用' }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1].url.searchParams.get('organizationId')).toBe(organization.id);
  expect(JSON.parse(String(requests[1].init.body))).toEqual({ selection: [{ id: mapping.id, expectedVersion: mapping.version }], changes: { stage: 'DISCONTINUED' }, previewToken: bulkPreview.previewToken });
  await screen.findByText('已更新 1 条组件资料、1 个项目；影响 5 条组件。');
});

it('invalidates the preview token when changes are edited and does not treat blank engineers as clearing', async () => {
  const requests = bulkServer(); mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置项目阶段' }));
  await choose('项目阶段', '量产');
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await within(dialog).findByRole('button', { name: '确认应用' });
  await choose('项目阶段', '新品');
  expect(within(dialog).queryByRole('button', { name: '确认应用' })).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(JSON.parse(String(requests[1].init.body)).changes).toEqual({ stage: 'NEW_PRODUCT' });
});

it('preserves the bulk draft and selection on a 409 but requires a fresh preview before apply', async () => {
  const requests = bulkServer(409); mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置项目阶段' }));
  await choose('项目阶段', '量产');
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  fireEvent.click(await within(dialog).findByRole('button', { name: '确认应用' }));
  await within(dialog).findAllByRole('alert');
  expect(within(dialog).queryByRole('button', { name: '确认应用' })).not.toBeInTheDocument();
  expect(within(dialog).getByRole('checkbox', { name: '设置项目阶段' })).toBeChecked();
  expect(screen.getByText('已选择 1 / 1000')).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await waitFor(() => expect(requests).toHaveLength(3));
  expect(JSON.parse(String(requests[2].init.body)).changes).toEqual({ stage: 'MASS_PRODUCTION' });
});

it('sends null only for explicitly enabled and explicitly cleared engineer fields', async () => {
  const requests = bulkServer(); mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await within(dialog).findByText('请至少选择一个批量字段'); expect(requests).toHaveLength(0);
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置客户质量工程师' }));
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '清空客户质量工程师' }));
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(JSON.parse(String(requests[0].init.body)).changes).toEqual({ customerEngineerAssignmentId: null });
});

it('retries an unknown bulk apply with its original token, body and idempotency key', async () => {
  let failed = false; const attempts: RequestInit[] = [];
  server({ intercept: (url, init) => {
    if (url.pathname.endsWith('/bulk-preview')) return Promise.resolve(json(bulkPreview));
    if (!url.pathname.endsWith('/bulk-apply')) return undefined;
    attempts.push(init);
    if (!failed) { failed = true; return Promise.reject(new TypeError('network')); }
    return Promise.resolve(json({ updatedMappingCount: 1, updatedProjectCount: 1, affectedComponentCount: 5 }));
  } }); mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置项目阶段' }));
  await choose('项目阶段', '量产');
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  fireEvent.click(await within(dialog).findByRole('button', { name: '确认应用' }));
  await within(dialog).findByText('保存结果尚未确认，请使用原请求重试。');
  expect(within(dialog).getByRole('combobox', { name: '项目阶段' })).toBeDisabled();
  expect(within(dialog).queryByRole('button', { name: '确认应用' })).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('button', { name: '重试原请求' }));
  await waitFor(() => expect(attempts).toHaveLength(2));
  expect(attempts[1].body).toEqual(attempts[0].body);
  expect(attempts[1].headers).toEqual(attempts[0].headers);
});

it('shows disabled project status in the bulk impact preview without implicitly enabling it', async () => {
  const requests: RequestInit[] = [];
  server({ intercept: (url, init) => {
    if (!url.pathname.endsWith('/bulk-preview')) return undefined;
    requests.push(init);
    return Promise.resolve(json({ ...bulkPreview, affectedProjects: bulkPreview.affectedProjects.map(item => ({ ...item, status: 'DISABLED' })) }));
  } }); mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置项目阶段' }));
  await choose('项目阶段', '量产');
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await within(dialog).findByText('停用');
  expect(JSON.parse(String(requests[0].body)).changes).toEqual({ stage: 'MASS_PRODUCTION' });
});

it('does not claim unselected components will change when the server reports selected-only mapping edits', async () => {
  server({ intercept: url => url.pathname.endsWith('/bulk-preview') ? Promise.resolve(json({ ...bulkPreview, affectedMappingsCount: 1 })) : undefined });
  mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置产品大类' }));
  fireEvent.change(within(dialog).getByLabelText('产品大类'), { target: { value: '新分类' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  await within(dialog).findByText('选中 1 条，影响 1 条组件');
  expect(within(dialog).queryByText('另有 4 条未选组件也将受影响')).not.toBeInTheDocument();
  expect(within(dialog).getByText('同项目另有 4 条未选组件')).toBeInTheDocument();
});

it('renders joined engineer identities on every shared component without per-row personnel or project requests', async () => {
  const joined: Summary = { ...summary, customerEngineer: engineer, projectEngineer: { ...engineer, assignmentId: 'assignment-b', userId: 'user-b', username: 'lisi', fullName: '李四', positionName: '项目工程师' } };
  const { reads } = server({ mappings: [{ ...mapping, project: joined }, { ...mapping, id: 'mapping-b', componentCode: 'COMP-002', project: joined }] }); mount();
  await screen.findAllByText('张三 / 项目质量室（zhangsan） · 质量工程师');
  expect(screen.getAllByText('张三 / 项目质量室（zhangsan） · 质量工程师')).toHaveLength(2);
  expect(screen.getAllByText('李四 / 项目质量室（lisi） · 项目工程师')).toHaveLength(2);
  expect(screen.queryByText('项目资料中查看')).not.toBeInTheDocument();
  expect(reads).toHaveLength(1);
  expect(reads[0].pathname).toMatch(/component-project-mappings$/);
});

it('treats nullable unconfigured engineers as allowed empty values without warning controls', async () => {
  server(); mount(); await screen.findByText('驱动总成');
  expect(screen.getAllByText('未配置')).toHaveLength(2);
  expect(screen.queryByRole('button', { name: '客户质量工程师任职已失效' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '项目质量工程师任职已失效' })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('preserves an invalid configured engineer identity and exposes the reason through a focusable touch tooltip', async () => {
  const joined: Summary = { ...summary, customerEngineer: { ...engineer, valid: false, issues: ['USER_DISABLED'] } };
  server({ mappings: [{ ...mapping, project: joined }] }); mount();
  await screen.findByText('张三 / 项目质量室（zhangsan） · 质量工程师');
  const hint = screen.getByRole('button', { name: '客户质量工程师任职已失效' });
  act(() => hint.focus()); expect(hint).toHaveFocus();
  fireEvent.blur(hint); fireEvent.click(hint);
  expect(await screen.findByRole('tooltip')).toHaveTextContent('用户已停用');
  expect(screen.queryByRole('button', { name: '项目质量工程师任职已失效' })).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('cleans the formal workspace when the real importer reports a current 401', async () => {
  const readScopes: Array<string | undefined> = [];
  const { reads } = server({ intercept: (url, init) => {
    if ((!init.method || init.method === 'GET') && url.pathname.endsWith('/component-project-mappings')) readScopes.push(useWorkTabsStore.getState().sessionScope);
    return init.method === 'POST' && url.pathname.endsWith('/component-project-mappings/import') ? Promise.resolve(json({ code: 'AUTH_SESSION_REQUIRED' }, 401)) : undefined;
  } });
  mount(); await screen.findByText('驱动总成');
  fireEvent.click(screen.getByRole('button', { name: '批量导入组件' }));
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('components');
  sheet.addRow(['组件号', '组件名称']); sheet.addRow(['IMPORT-401', '组件名称']);
  const bytes = await workbook.xlsx.writeBuffer();
  const file = new File([bytes], 'components.xlsx');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new Uint8Array(bytes).buffer });
  fireEvent.change(screen.getByLabelText('组件清单文件'), { target: { files: [file] } });
  await screen.findByText('IMPORT-401');
  fireEvent.click(screen.getByRole('button', { name: '导入组件' }));
  await screen.findByRole('heading', { name: '登录页' });
  expect(useWorkTabsStore.getState().sessionScope).toBeUndefined();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(readScopes).toEqual(['INTERNAL:org-a:user-a']);
  expect(reads.filter(url => url.pathname.endsWith('/component-project-mappings'))).toHaveLength(1);
});

it('disambiguates same-name valid appointment options and table identities by username while preserving the selected assignment ID', async () => {
  const other: Assignment = { ...engineer, assignmentId: 'assignment-b', userId: 'user-b', username: 'zhangsan02' };
  const identities = [engineer, other];
  const joined: Summary = { ...summary, customerEngineer: engineer, projectEngineer: other };
  const { writes } = server({
    projects: [{ ...project, customerEngineerAssignmentId: engineer.assignmentId, projectEngineerAssignmentId: other.assignmentId }],
    mappings: [{ ...mapping, project: joined }],
    intercept: url => url.pathname.endsWith('/engineer-assignments') ? Promise.resolve(json({ items: identities, selected: identities.find(item => item.assignmentId === url.searchParams.get('selectedAssignmentId')) ?? null, total: 2, page: 1, pageSize: 20 })) : undefined,
  }); mount();
  await screen.findByText('驱动总成');
  const table = screen.getByRole('table');
  const dialog = await openLinkedProject();
  fireEvent.mouseDown(within(dialog).getByRole('combobox', { name: '客户质量工程师' }));
  expect(await screen.findByRole('option', { name: '张三 / 项目质量室（zhangsan） · 质量工程师' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: '张三 / 项目质量室（zhangsan02） · 质量工程师' }));
  expect(within(table).getByText('张三 / 项目质量室（zhangsan） · 质量工程师')).toBeInTheDocument();
  expect(within(table).getByText('张三 / 项目质量室（zhangsan02） · 质量工程师')).toBeInTheDocument();
  await waitFor(() => expect(within(dialog).getByRole('button', { name: /^保\s*存$/ })).toBeEnabled());
  submit(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body.customerEngineerAssignmentId).toBe(other.assignmentId);
});

it.each([
  { fullName: '张三', username: null, expected: '张三 / 项目质量室（账号不可用） · 质量工程师' },
  { fullName: null, username: 'zhangsan', expected: '姓名未填写 / 项目质量室（zhangsan） · 质量工程师' },
])('keeps the original identity fallback when fullName or username is absent: $expected', async ({ fullName, username, expected }) => {
  server({ mappings: [{ ...mapping, project: { ...summary, customerEngineer: { ...engineer, fullName, username } } }] }); mount();
  expect(await screen.findByText(expected)).toBeInTheDocument();
});

it('keeps read-only project engineers disabled without allowing selection, clearing, dirty state or writes', async () => {
  const { writes } = server({ projects: [{ ...project, customerEngineerAssignmentId: engineer.assignmentId, projectEngineerAssignmentId: engineer.assignmentId }] });
  mount({ ...organization, permissions: ['component-project:read'] });
  expect(screen.queryByRole('button', { name: '查看项目 P001' })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: '查看组件 COMP-001' }));
  const mappingDialog = await screen.findByRole('dialog', { name: '组件映射' });
  expect(within(mappingDialog).getByLabelText('组件名称')).toBeDisabled();
  fireEvent.click(await within(mappingDialog).findByRole('button', { name: '查看项目资料' }));
  const dialog = await screen.findByRole('dialog', { name: '项目资料' });
  await waitFor(() => expect(within(dialog).getAllByText('张三 / 项目质量室（zhangsan） · 质量工程师')).toHaveLength(2));
  for (const label of ['客户质量工程师', '项目质量工程师']) {
    const picker = within(dialog).getByRole('combobox', { name: label });
    expect(picker).toBeDisabled();
    fireEvent.mouseDown(picker);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    const clear = within(dialog).getByRole('button', { name: `清空${label}` });
    expect(clear).toBeDisabled(); fireEvent.click(clear);
  }
  expect(within(dialog).getAllByText('张三 / 项目质量室（zhangsan） · 质量工程师')).toHaveLength(2);
  fireEvent.click(within(dialog).getByRole('button', { name: '关闭编辑器' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(screen.queryByText('当前草稿尚未保存，继续将放弃修改。')).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it('does not dispatch a single old-scope mutation when CSRF resolves after the scope unmounts', async () => {
  const token = deferred<Response>(); let waiting = false; let signal: AbortSignal | null | undefined;
  const { writes } = server({ intercept: (url, init) => {
    if (!url.pathname.endsWith('/csrf')) return undefined;
    waiting = true; signal = init.signal; return token.promise;
  } });
  const view = mount();
  const dialog = await openLinkedProject();
  fireEvent.change(within(dialog).getByLabelText('项目名称'), { target: { value: '等待 CSRF' } }); submit(dialog);
  await waitFor(() => expect(waiting).toBe(true));
  view.rerender(workspace({ ...organization, id: 'org-b', permissions: [] }));
  await act(async () => token.resolve(json({ csrfToken: 'late-token' })));
  expect(writes).toHaveLength(0);
  expect(signal?.aborted).toBe(true);
  expect(screen.getByText('无组件项目映射读取权限')).toBeInTheDocument();
});

it.each(['preview', 'apply'] as const)('does not dispatch an old-session bulk %s after its CSRF wait outlives the editor', async phase => {
  const token = deferred<Response>(); let csrfReads = 0; let waiting = false; let signal: AbortSignal | null | undefined;
  const requests: string[] = [];
  server({ intercept: (url, init) => {
    if (url.pathname.endsWith('/csrf')) {
      csrfReads++;
      if (phase === 'apply' && csrfReads === 1) return Promise.resolve(json({ csrfToken: 'preview-token' }));
      waiting = true; signal = init.signal; return token.promise;
    }
    if (url.pathname.endsWith('/bulk-preview')) { requests.push('preview'); return Promise.resolve(json(bulkPreview)); }
    if (url.pathname.endsWith('/bulk-apply')) { requests.push('apply'); return Promise.resolve(json({ updatedMappingCount: 1, updatedProjectCount: 1, affectedComponentCount: 5 })); }
    return undefined;
  } }); mount(); const dialog = await openBulk();
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '设置项目阶段' }));
  await choose('项目阶段', '量产');
  fireEvent.click(within(dialog).getByRole('button', { name: '预览影响' }));
  if (phase === 'apply') fireEvent.click(await within(dialog).findByRole('button', { name: '确认应用' }));
  await waitFor(() => expect(waiting).toBe(true));
  const acknowledged = [...requests];
  act(() => useWorkTabsStore.getState().bindSession('INTERNAL:org-a:user-b'));
  await act(async () => token.resolve(json({ csrfToken: 'late-token' })));
  expect(requests).toEqual(acknowledged);
  expect(requests.filter(item => item === phase)).toHaveLength(0);
  expect(signal?.aborted).toBe(true);
  expect(screen.queryByRole('dialog', { name: '批量设置' })).not.toBeInTheDocument();
});

it('shows an independent category hint for an already-linked project and removes it after the category is saved and reread', async () => {
  const { writes } = server({ mappings: [{ ...mapping, productCategory: null }] }); mount();
  await screen.findByText('P001 · 电驱项目');
  expect(screen.queryByRole('button', { name: '未映射' })).not.toBeInTheDocument();
  const hint = screen.getByRole('button', { name: '产品大类未配置' });
  act(() => hint.focus()); expect(hint).toHaveFocus();
  fireEvent.blur(hint); fireEvent.click(hint);
  expect(await screen.findByRole('tooltip')).toHaveTextContent('产品大类未配置，可稍后完善。');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '编辑组件 COMP-001' }));
  const dialog = await screen.findByRole('dialog', { name: '组件映射' });
  fireEvent.change(within(dialog).getByLabelText('产品大类'), { target: { value: '电驱' } }); submit(dialog);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toEqual({ expectedVersion: mapping.version, productCategory: '电驱' });
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await screen.findByText('电驱');
  expect(screen.queryByRole('button', { name: '产品大类未配置' })).not.toBeInTheDocument();
});
