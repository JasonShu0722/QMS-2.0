import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { components } from '@qms/contracts';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { apiRequest } from '../../api/client';
import { SupplierQualityPage } from '../supplier-quality/SupplierQualityPage';
import { SupplierEightDWorkspace } from './SupplierEightDWorkspace';
import { SupplierControlledReport } from './SupplierControlledReport';

type Report = components['schemas']['SupplierEightDReportDto'];
const previewFingerprint = 'd'.repeat(64);
const workspaceTheme = { token: { motion: false }, zeroRuntime: true };
const report: Report = {
  supplierProblemId: 'supplier-1', problemId: 'problem-1', organizationId: 'org-1', instanceId: 'instance-1', workflowVersionId: 'flow-1',
  title: '供应商正式整改', reportNumber: 'SQ-001', severity: 'HIGH', status: 'PROCESSING', rowVersion: 4, contentVersion: 6, instanceVersion: 2,
  sqeUserId: 'sqe-1', sqeAssignmentId: 'assignment-1', responsibleSectionDepartmentId: 'section-1',
  submittedRevisionId: null, approvedRevisionId: null, analysisDueAt: null, analysisCompletedAt: null, submissionDueAt: null, submittedAt: null,
  closureDueAt: null, closedAt: null, releasedToSupplierAt: null, closure: null, allowedActions: ['read', 'save', 'team-options', 'analysis-complete', 'submit'],
  document: { description: '供应商实际问题', okFileIds: [], ngFileIds: [], temporaryMeasures: [], containment: [], optionalAffectedContainment: [], analysisProcess: '', analysisFileIds: [], occurrenceCause: '', escapeCause: '', systemCause: '', correctiveActions: [], horizontalDeployment: [], standardization: [], closureSummary: '' },
};
let current: Report;
let writes: { path: string; init: RequestInit; body: Record<string, unknown> }[];
let failure: number | 'network' | undefined;
let fetcher: ReturnType<typeof vi.fn>;
let actor: { accountType: 'INTERNAL' | 'SUPPLIER'; organizationId: string; id: string };
function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }
function mount(portal = false, id = 'supplier-1', onDenied = vi.fn(), path = '/') {
  if (portal) actor = { accountType: 'SUPPLIER', organizationId: 'vendor-1', id: 'vendor-user' };
  useWorkTabsStore.getState().bindSession(`${actor.accountType}:${actor.organizationId}:${actor.id}`);
  return render(<ConfigProvider theme={workspaceTheme}><LanguageProvider><MemoryRouter initialEntries={[path]}><UnsavedChangesProvider><SupplierEightDWorkspace supplierProblemId={id} portal={portal} onDenied={onDenied} /></UnsavedChangesProvider></MemoryRouter></LanguageProvider></ConfigProvider>);
}
function workspaceHeader() {
  return within(document.querySelector<HTMLElement>('[data-eight-d-workspace] > header')!);
}
function actionForm() {
  return within(screen.getByRole('region', { name: '操作表单' }));
}
function workspaceTabs() {
  return within(document.querySelector<HTMLElement>('[data-eight-d-workspace] [role="tablist"]')!);
}
function chapterBody(chapter: string) {
  return within(document.getElementById(`eight-d-supplier-1-${chapter}`)!);
}
function openChapter(chapter: string) {
  const navigation = document.getElementById('eight-d-supplier-1-chapters')!;
  expect(navigation).toHaveAccessibleName('8D 内容分区');
  const directory = within(navigation);
  const name = new RegExp(`^${chapter} ·`);
  const entry = directory.getByRole('button', { name });
  fireEvent.click(entry);
  expect(entry).toHaveAttribute('aria-current', 'step');
  const controlledId = entry.getAttribute('aria-controls');
  const content = controlledId ? within(document.getElementById(controlledId)!) : chapterBody(chapter);
  expect(content.getByRole('heading', { name, level: 3 })).toBeVisible();
  return content;
}
async function visibleDialog(name: string) {
  const title = await screen.findByText(name, { selector: '.ant-modal-title' });
  const dialog = title.closest<HTMLElement>('[role="dialog"]')!;
  expect(dialog).toHaveAccessibleName(name);
  await waitFor(() => expect(dialog).toBeVisible());
  return within(dialog);
}
function openFlowLog() {
  fireEvent.click(workspaceHeader().getByRole('button', { name: '流程日志' }));
  return visibleDialog('流程日志');
}
function clickWorkspaceAction(name: string) {
  const button = workspaceHeader().queryByRole('button', { name });
  if (button) { fireEvent.click(button); return; }
  fireEvent.click(workspaceHeader().getByRole('button', { name: '更多' }));
  fireEvent.click(screen.getByRole('menuitem', { name }));
}
function openReportPreview() {
  const preview = workspaceTabs().getByRole('tab', { name: /^(报告|报告预览)$/ });
  fireEvent.click(preview);
  expect(preview).toHaveAttribute('aria-selected', 'true');
}
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.unstubAllGlobals();
  localStorage.clear(); useWorkTabsStore.getState().reset(); useWorkTabsStore.getState().bindSession('INTERNAL:org-1:sqe-1');
  actor = { accountType: 'INTERNAL', organizationId: 'org-1', id: 'sqe-1' };
  current = structuredClone(report); writes = []; failure = undefined;
  fetcher = vi.fn(async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/auth/csrf') return json({ csrfToken: 'csrf' });
    if (path === '/api/v1/auth/session') return json({ user: actor, securityState: 'AUTHENTICATED', landingPath: actor.accountType === 'INTERNAL' ? '/app/workbench' : '/supplier/inbox' });
    if (path.endsWith('/closure-check') && init.method === 'POST') return json([]);
    if (init.method && init.method !== 'GET') {
      const body = JSON.parse(String(init.body)); writes.push({ path, init, body });
      if (failure === 'network') throw new TypeError('network');
      if (failure) return json({ code: 'CONCURRENCY_CONFLICT', message: 'refused', fields: {} }, failure);
      current = { ...current, rowVersion: current.rowVersion + 1, ...(body.document ? { document: body.document } : {}) };
      return json(current);
    }
    if (path.includes('/revisions?')) return json({ items: [...new Set([current.submittedRevisionId, current.approvedRevisionId].filter(Boolean))].map((id, index) => ({ id, revision: index + 1, createdAt: '2026-10-28T00:00:00Z', approved: id === current.approvedRevisionId })), nextBefore: null });
    if (path.includes('deadline-extensions') || path.includes('/rounds') || path.endsWith('/approval-history')) return json([]);
    return json(current);
  });
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => vi.unstubAllEnvs());

it.each([false, true])('limits related analyses to standalone internal incoming 8D (portal=%s)', async portal => {
  const organizationId = '14f97a24-8a2c-4336-96bb-92db3174d24c';
  const sourceId = '8f3dae12-6888-47d8-8b04-87910ccd8fa8';
  current.organizationId = organizationId;
  current.incomingSources = [{ sourceId, sourceType: 'supplier-incoming-defect', sourceDomain: 'supplier-incoming', sourceVersion: 1, sourceSnapshot: {} }];
  actor.organizationId = organizationId;
  const previous = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((path: string, init?: RequestInit) => {
    if (path === '/api/v1/system/my-permissions') return Promise.resolve(json({ organizationId, permissions: ['material-analysis:requests:read'] }));
    if (path.startsWith('/api/v1/material-analysis?')) return Promise.resolve(json({ items: [{ id: 'analysis', organizationId, sourceId,
      sourceDomain: 'INCOMING', number: 'MA-01', status: 'IN_ANALYSIS' }], total: 1, page: 1, pageSize: 100 }));
    return previous(path, init);
  });
  mount(portal, 'supplier-1', vi.fn(), '/app/supplier-quality/eight-d/supplier-1');
  await screen.findByDisplayValue('供应商实际问题');
  fireEvent.click(screen.getByRole('button', { name: '问题输入与风险评估' }));
  if (portal) {
    expect(screen.queryByRole('button', { name: '查看关联解析' })).not.toBeInTheDocument();
    expect(fetcher.mock.calls.some(([path]) => String(path).startsWith('/api/v1/material-analysis'))).toBe(false);
  } else {
    fireEvent.click(await screen.findByRole('button', { name: '查看关联解析' }));
    expect(await screen.findByRole('link', { name: 'MA-01' })).toBeVisible();
  }
});

it('manages incoming report collaborators with the shared personnel picker', async () => {
  current.allowedActions.push('collaborators');
  const previous = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((path: string, init?: RequestInit) => path.includes('/team-options?')
    ? Promise.resolve(json({ items: [{ userId: 'helper-1', username: 'helper', name: '李工', assignmentId: 'appointment-1', department: '质量科' }], page: 1, pageSize: 10, total: 1 }))
    : previous(path, init));
  mount();
  await screen.findByDisplayValue('供应商实际问题');
  clickWorkspaceAction('维护协作者');
  await visibleDialog('操作表单');
  const form = actionForm();
  fireEvent.click(form.getByRole('button', { name: '添加协作者' }));
  const picker = await visibleDialog('选择团队成员');
  fireEvent.click(await picker.findByRole('button', { name: /选择 · helper/ }));
  expect(form.getByText('李工', { exact: false, selector: 'li' })).toBeVisible();
  fireEvent.click(form.getByRole('button', { name: '保存协作者' }));
  await waitFor(() => expect(writes).toContainEqual(expect.objectContaining({ path: '/api/v1/supplier-quality/eight-d/supplier-1/collaborators',
    body: { expectedRowVersion: 4, expectedInstanceVersion: 2, userIds: ['helper-1'] } })));
});

it('keeps the draft editable for a report maintainer without directory access', async () => {
  current.allowedActions = ['read', 'save'];
  const onDenied = vi.fn();
  mount(false, 'supplier-1', onDenied);
  await screen.findByDisplayValue('供应商实际问题');
  fireEvent.change(openChapter('D2').getByLabelText('D2 问题描述'), { target: { value: '发单人草稿' } });
  expect(openChapter('D1').queryByRole('button', { name: '增加团队成员' })).not.toBeInTheDocument();
  expect(openChapter('D2').getByLabelText('D2 问题描述')).toHaveValue('发单人草稿');
  expect(fetcher.mock.calls.some(([path]) => String(path).includes('/team-options'))).toBe(false);
  expect(onDenied).not.toHaveBeenCalled();
  fireEvent.click(workspaceHeader().getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(writes).toContainEqual(expect.objectContaining({
    path: '/api/v1/supplier-quality/eight-d/supplier-1', body: expect.objectContaining({ document: expect.objectContaining({ description: '发单人草稿' }) }),
  })));
});

it.each([false, true])('shows authorized approval history and preserves the current review lock (portal=%s)', async portal => {
  current.status = 'IN_REVIEW'; current.allowedActions = ['read', 'report'];
  const timestamp = '2026-10-28T00:00:00Z';
  const activeRound: NonNullable<Report['closure']> = { id: 'round-3', problemId: 'problem-1', instanceId: 'instance-1', workflowVersionId: 'flow-1', contentVersion: 6, roundNumber: 3, version: 1, status: 'PENDING', createdAt: timestamp, updatedAt: timestamp, duties: [{ id: 'duty-3', duty: 'PROFESSIONAL', userId: 'sqe-1', status: 'PENDING', version: 1, decidedBy: null, comment: null, decidedAt: null }] };
  const previousRound = { ...activeRound, id: 'round-2', contentVersion: 5, roundNumber: 2, status: 'RETURNED', duties: [{ ...activeRound.duties[0], id: 'duty-2', status: 'RETURNED', userDisplayName: '内部审核人', comment: '历史轮次审核意见', decidedAt: timestamp }] };
  current.closure = portal ? { ...activeRound, duties: [] } : activeRound;
  const internalHistory = '/api/v1/workflow-closure/problems/problem-1/rounds';
  const portalHistory = '/api/v1/supplier-portal/eight-d/supplier-1/approval-history';
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path === internalHistory || path === portalHistory) return json([activeRound, previousRound]);
    return original(path, init);
  });
  mount(portal); await screen.findByDisplayValue('供应商实际问题');
  expect(screen.getByDisplayValue('供应商实际问题')).toBeDisabled();
  expect(screen.queryByRole('heading', { name: '审批历史' })).not.toBeInTheDocument();
  expect(fetcher.mock.calls.map(([path]) => path)).not.toContain(portal ? portalHistory : internalHistory);
  const log = await openFlowLog();
  expect(await log.findByRole('heading', { name: '轮次 3 待处理' })).toBeVisible();
  expect(log.getByRole('heading', { name: '轮次 2 已退回' })).toBeVisible();
  expect(log.queryByText(/内容版本 5/)).not.toBeInTheDocument();
  const requestedPaths = fetcher.mock.calls.map(([path]) => path);
  expect(requestedPaths).toContain(portal ? portalHistory : internalHistory);
  expect(requestedPaths).not.toContain(portal ? internalHistory : portalHistory);
  if (portal) {
    expect(log.queryByText(/历史轮次审核意见|内部审核人|sqe-1/)).not.toBeInTheDocument();
    expect(log.queryByRole('button', { name: '打开关闭职责待办' })).not.toBeInTheDocument();
  } else {
    expect(log.getByText('历史轮次审核意见')).toBeVisible();
    expect(log.getByText(/内部审核人/)).toBeVisible();
  }
  expect(writes).toHaveLength(0);
});

it.each([false, true])('preserves the draft only when optional internal approval history is denied (portal=%s)', async portal => {
  const original = fetcher.getMockImplementation()!;
  const denied = vi.fn();
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.endsWith('/rounds') || path.endsWith('/approval-history')) return json({ code: 'FEATURE_PERMISSION_DENIED', message: 'denied' }, 403);
    return original(path, init);
  });
  mount(portal, 'supplier-1', denied); await screen.findByDisplayValue('供应商实际问题');
  fireEvent.change(screen.getByLabelText('D2 问题描述'), { target: { value: '未保存正文' } });
  fireEvent.click(workspaceHeader().getByRole('button', { name: '流程日志' }));
  if (portal) {
    await waitFor(() => expect(denied).toHaveBeenCalledOnce());
    expect(screen.queryByDisplayValue('未保存正文')).not.toBeInTheDocument();
  } else {
    await waitFor(() => expect(screen.getByText('审批历史加载失败')).toBeVisible());
    expect(screen.getByLabelText('D2 问题描述')).toHaveValue('未保存正文');
    expect(denied).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.filter(([path]) => path === '/api/v1/supplier-quality/eight-d/supplier-1')).toHaveLength(2);
  }
});

it('clears supplier portal content when its live approval history reports lost disclosure', async () => {
  const original = fetcher.getMockImplementation()!;
  const denied = vi.fn();
  fetcher.mockImplementation((path: string, init: RequestInit = {}) => path.endsWith('/approval-history')
    ? json({ code: 'SUPPLIER_RECORD_NOT_FOUND', message: 'not found' }, 404) : original(path, init));
  mount(true, 'supplier-1', denied);
  fireEvent.change(await screen.findByDisplayValue('供应商实际问题'), { target: { value: '未保存正文' } });
  fireEvent.click(workspaceHeader().getByRole('button', { name: '流程日志' }));
  await waitFor(() => expect(denied).toHaveBeenCalledOnce());
  expect(screen.queryByDisplayValue('未保存正文')).not.toBeInTheDocument();
});

it.each([false, true])('C SPEC idle extension copy excludes internal process introductions (portal=%s)', async portal => {
  current.allowedActions = ['read', 'deadline-extensions'];
  mount(portal); await screen.findByDisplayValue('供应商实际问题');
  clickWorkspaceAction('期限与延期');
  await screen.findByText('暂无延期申请');
  expect(screen.queryByText(/低 \/ 中风险由SQE审核/) !== null).toBe(portal);
  expect(screen.queryByText('批准前原期限继续有效。')).not.toBeInTheDocument();
  expect(actionForm().queryByRole('button', { name: '提交延期申请' })).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it.each(['request', 'review'] as const)('C SPEC extension deadline advice accompanies actual %s actions', async kind => {
  current.allowedActions = kind === 'request' ? ['read', 'request-extension'] : ['read', 'deadline-extensions'];
  if (kind === 'review') {
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => path.endsWith('/deadline-extensions') && !init.method
      ? json([{ id: 'extension-1', stage: 'CLOSURE', status: 'QUALITY_PENDING', originalDueAt: '2026-10-27T00:00:00Z', requestedDueAt: '2026-11-10T00:00:00Z', reason: '当前对象的延期申请', version: 3, allowedActions: ['approve-sqe', 'return-sqe'] }])
      : original(path, init));
  }
  mount(); await screen.findByDisplayValue('供应商实际问题');
  clickWorkspaceAction('期限与延期');
  const button = await actionForm().findByRole('button', { name: kind === 'request' ? '提交延期申请' : 'SQE · 同意延期' });
  const context = button.closest(kind === 'request' ? 'fieldset' : 'article')!;
  expect(within(context).getByText('批准前原期限继续有效。')).toBeVisible();
  expect(screen.queryByText(/低 \/ 中风险由SQE审核/)).not.toBeInTheDocument();
  if (kind === 'review') expect(within(context).getByText(/2026-10-27.*2026-11-10/)).toBeVisible();
  expect(writes).toHaveLength(0);
});

it.each([[false, null], [false, '2026-10-28T00:00:00Z'], [true, null]] as const)('does not mount portal disclosure for portal=%s released=%s', async (portal, released) => {
  current.releasedToSupplierAt = released;
  mount(portal); await screen.findByDisplayValue('供应商实际问题');
  expect(screen.queryByRole('region', { name: '已披露附件' })).not.toBeInTheDocument();
  expect(fetcher.mock.calls.some(([path]) => String(path).endsWith('/disclosure-attachments'))).toBe(false);
});

it.each([false, true])('loads the issued document and saves all D2-D8 to the correct portal=%s endpoint', async portal => {
  mount(portal);
  expect(await screen.findByDisplayValue('供应商实际问题')).toBeVisible();
  fireEvent.change(openChapter('D4').getByLabelText('分析过程描述'), { target: { value: '现场分析' } });
  const planning = openChapter('D5');
  fireEvent.click(planning.getByRole('button', { name: '增加永久措施' }));
  fireEvent.change(planning.getByLabelText('措施 1 对策'), { target: { value: '真实对策' } });
  const verification = openChapter('D6');
  expect(verification.getByRole('heading', { name: '措施 1 · 真实对策' })).toBeVisible();
  expect(verification.getByLabelText('开始日期')).toHaveValue('');
  expect(verification.getByLabelText('跟踪批次或单号')).toHaveValue('');
  fireEvent.change(verification.getByLabelText('跟踪批次或单号'), { target: { value: 'ORDER-1' } });
  fireEvent.change(openChapter('D8').getByLabelText('结案总结'), { target: { value: '结案总结草稿' } });
  fireEvent.click(workspaceHeader().getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].path).toBe(`/api/v1/${portal ? 'supplier-portal' : 'supplier-quality'}/eight-d/supplier-1`);
  expect(writes[0].body).toMatchObject({ expectedRowVersion: 4, expectedInstanceVersion: 2, document: {
    description: '供应商实际问题', analysisProcess: '现场分析', correctiveActions: [{ action: '真实对策' }],
    effectTracking: { startOrderNumber: 'ORDER-1', startDate: null }, closureSummary: '结案总结草稿',
  } });
});

it('requires explicit submission plan on analysis-complete and never invents a deadline', async () => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  fireEvent.click(workspaceHeader().getByRole('button', { name: '确认分析完成' }));
  const form = actionForm();
  expect(form.getByRole('button', { name: '确认提交' })).toBeDisabled();
  fireEvent.change(form.getByLabelText('正式提交期限'), { target: { value: '2026-11-10T12:00' } });
  fireEvent.click(form.getByRole('button', { name: '确认提交' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].path).toMatch(/\/analysis-complete$/);
  expect(writes[0].body).toEqual({ expectedRowVersion: 4, expectedInstanceVersion: 2, submissionDueAt: new Date('2026-11-10T12:00').toISOString() });
});

it.each([409, 'network'] as const)('keeps recovery reachable inside the internal action dialog on %s', async outcome => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  fireEvent.click(workspaceHeader().getByRole('button', { name: '确认分析完成' }));
  const dialog = await visibleDialog('操作表单');
  fireEvent.change(dialog.getByLabelText('正式提交期限'), { target: { value: '2026-11-10T12:00' } });
  failure = outcome;
  fireEvent.click(dialog.getByRole('button', { name: '确认提交' }));
  const recovery = await dialog.findByRole('button', { name: outcome === 409 ? '刷新基线并保留草稿' : '重试原请求' });
  failure = undefined;
  fireEvent.click(recovery);
  if (outcome === 'network') {
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1].init.body).toBe(writes[0].init.body);
    expect(writes[1].init.headers).toEqual(writes[0].init.headers);
  } else {
    await waitFor(() => expect(dialog.getByRole('button', { name: '确认提交' })).toBeEnabled());
    expect(dialog.getByLabelText('正式提交期限')).toHaveValue('2026-11-10T12:00');
  }
});
it('locks in-review documents and never displays write actions absent from the GET', async () => {
  current.allowedActions = ['read']; current.status = 'IN_REVIEW';
  mount(); expect(await screen.findByLabelText('D2 问题描述')).toBeDisabled();
  expect(workspaceHeader().queryByRole('button', { name: '保存草稿' })).not.toBeInTheDocument();
  expect(workspaceHeader().queryByRole('button', { name: '完整提交' })).not.toBeInTheDocument();
});

it('retains the complete draft on 409 and refreshes only the baseline explicitly', async () => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  fireEvent.change(screen.getByLabelText('D2 问题描述'), { target: { value: '本地保留草稿' } });
  failure = 409; fireEvent.click(workspaceHeader().getByRole('button', { name: '保存草稿' }));
  fireEvent.click(await screen.findByText('刷新基线并保留草稿', { selector: 'button span' }));
  await waitFor(() => expect(workspaceHeader().getByRole('button', { name: '保存草稿' })).toBeEnabled());
  expect(screen.getByLabelText('D2 问题描述')).toHaveValue('本地保留草稿');
});

it('freezes unknown writes, including the exact body and key, until explicit retry', async () => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  failure = 'network'; fireEvent.click(workspaceHeader().getByRole('button', { name: '保存草稿' }));
  const retry = await screen.findByText('重试原请求', { selector: 'button span' });
  expect(screen.getByLabelText('D2 问题描述')).toBeDisabled();
  failure = undefined; fireEvent.click(retry);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1].init.body).toBe(writes[0].init.body);
  expect(writes[1].init.headers).toEqual(writes[0].init.headers);
});

it.each([401, 403])('clears sensitive state and aborts the scope on %s', async status => {
  const denied = vi.fn(); mount(false, 'supplier-1', denied); await screen.findByDisplayValue('供应商实际问题');
  failure = status; fireEvent.click(workspaceHeader().getByRole('button', { name: '保存草稿' }));
  await screen.findByText(/敏感内容已清除/);
  expect(screen.queryByDisplayValue('供应商实际问题')).not.toBeInTheDocument();
  expect(denied).toHaveBeenCalledTimes(1);
  expect((writes[0].init.signal as AbortSignal).aborted).toBe(true);
});

it('blocks refresh while there is an unknown write', async () => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  failure = 'network'; fireEvent.click(workspaceHeader().getByRole('button', { name: '保存草稿' }));
  await screen.findByText('重试原请求', { selector: 'button span' });
  expect(workspaceHeader().getByRole('button', { name: '刷新工作区' })).toBeDisabled();
});

it('protects unsaved edits on refresh and can keep editing', async () => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  fireEvent.change(screen.getByLabelText('D2 问题描述'), { target: { value: '未保存正文' } });
  fireEvent.click(workspaceHeader().getByRole('button', { name: '刷新工作区' }));
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.click(dialog.getByRole('button', { name: '继续编辑' }));
  expect(screen.getByLabelText('D2 问题描述')).toHaveValue('未保存正文');
});

it('locks the issued workspace through both stages of a detail reload', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const detail = { id, organizationId: 'org-1', title: '供应商详情', stage: 'ISSUED', controlledEightD: true };
  const detailPath = `/api/v1/supplier-quality/eight-d/${id}?organizationId=org-1`;
  current.supplierProblemId = id;
  const original = fetcher.getMockImplementation()!;
  let reloading = false;
  let finishDetail: ((response: Response) => void) | undefined;
  let finishReport: ((response: Response) => void) | undefined;
  fetcher.mockImplementation((path: string, init?: RequestInit) => {
    if (path.includes(`/problems/${id}?revisionPage=`)) {
      return reloading ? new Promise<Response>(resolve => { finishDetail = resolve; }) : Promise.resolve(json(detail));
    }
    if (reloading && path === detailPath) return new Promise<Response>(resolve => { finishReport = resolve; });
    return original(path, init);
  });
  render(<ConfigProvider theme={workspaceTheme}><LanguageProvider><MemoryRouter initialEntries={[`/app/supplier-quality/problems/${id}`]}>
    <UnsavedChangesProvider><SupplierQualityPage /></UnsavedChangesProvider>
  </MemoryRouter></LanguageProvider></ConfigProvider>);
  const description = await screen.findByLabelText('D2 问题描述', { selector: 'textarea' });
  expect(description).toBeEnabled();
  expect(fetcher).toHaveBeenCalledWith(detailPath, expect.anything());
  reloading = true;
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  expect(description).toBeVisible();
  expect(description).toBeDisabled();
  expect(workspaceHeader().getByRole('button', { name: '确认分析完成' })).toBeDisabled();
  await act(async () => finishDetail!(json(detail)));
  await waitFor(() => expect(finishReport).toBeTypeOf('function'));
  expect(description).toBeDisabled();
  await act(async () => finishReport!(json({ ...current, document: { ...current.document, description: '刷新后的正文' } })));
  expect(description).toHaveValue('刷新后的正文');
  expect(description).toBeEnabled();
});

it('guards unsaved edits when switching to report preview and restores the saved workspace after discard', async () => {
  current.allowedActions.push('report');
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => path.endsWith('/report?view=CURRENT') ? json(savedReport()) : original(path, init));
  mount(); await screen.findByDisplayValue('供应商实际问题');
  const workspace = workspaceTabs().getByRole('tab', { name: '工作区' });
  const preview = workspaceTabs().getByRole('tab', { name: /^(报告|报告预览)$/ });
  expect(workspace).toHaveAttribute('aria-selected', 'true');
  fireEvent.change(chapterBody('D2').getByRole('textbox', { name: 'D2 问题描述' }), { target: { value: '切换前未保存正文' } });
  fireEvent.click(preview);
  const guardName = '当前草稿尚未保存，继续将放弃修改。';
  fireEvent.click((await visibleDialog(guardName)).getByRole('button', { name: '继续编辑' }));
  expect(workspace).toHaveAttribute('aria-selected', 'true');
  expect(chapterBody('D2').getByRole('textbox', { name: 'D2 问题描述' })).toHaveValue('切换前未保存正文');
  expect(fetcher.mock.calls.some(([path]) => String(path).includes('/report?'))).toBe(false);

  fireEvent.click(preview);
  fireEvent.click((await visibleDialog(guardName)).getByRole('button', { name: '放弃修改' }));
  expect(await screen.findByRole('article', { name: 'SQ-001' })).toBeVisible();
  expect(preview).toHaveAttribute('aria-selected', 'true');
  expect(screen.queryByDisplayValue('切换前未保存正文')).not.toBeInTheDocument();
  fireEvent.click(workspace);
  expect(workspace).toHaveAttribute('aria-selected', 'true');
  expect(chapterBody('D2').getByRole('textbox', { name: 'D2 问题描述' })).toHaveValue('供应商实际问题');
  expect(writes).toHaveLength(0);
});

it('aborts old identity reads on session replacement', async () => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  const signal = fetcher.mock.calls.find(([path]) => String(path).includes('/eight-d/supplier-1'))![1].signal as AbortSignal;
  await act(async () => useWorkTabsStore.getState().bindSession('INTERNAL:org-2:other'));
  expect(signal.aborted).toBe(true);
});

it('resubmits the entire saved version after a returned closure round', async () => {
  current.closure = { id: 'round-old', problemId: 'problem-1', instanceId: 'instance-1', workflowVersionId: 'flow-1', contentVersion: 5, roundNumber: 1, status: 'RETURNED', version: 3, duties: [], createdAt: '', updatedAt: '' };
  mount(); expect(await screen.findByLabelText('D2 问题描述')).toBeEnabled();
  clickWorkspaceAction('完整提交');
  fireEvent.click(actionForm().getByRole('button', { name: '确认提交' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].path).toMatch(/\/submit$/);
  expect(writes[0].body).toEqual({ expectedRowVersion: 4, expectedInstanceVersion: 2 });
});

it('saves closed internal supplements only when explicitly allowed', async () => {
  current.closedAt = '2026-10-28T00:00:00Z'; current.allowedActions = ['read', 'supplement'];
  mount(); await screen.findByDisplayValue('供应商实际问题');
  const summary = openChapter('D8').getByLabelText('结案总结');
  expect(summary).toBeVisible();
  expect(summary).toBeEnabled();
  fireEvent.change(summary, { target: { value: '闭后内部补充' } });
  fireEvent.click(workspaceHeader().getByRole('button', { name: '保存内部补充' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toMatchObject({ document: { closureSummary: '闭后内部补充' } });
});

it('never enables private supplement, disclosure or internal approval in portal even with stray actions', async () => {
  current.closedAt = '2026-10-28T00:00:00Z'; current.allowedActions = ['read', 'supplement', 'disclosure-preview', 'release'];
  mount(true); await screen.findByDisplayValue('供应商实际问题');
  expect(openChapter('D8').getByLabelText('结案总结')).toBeDisabled();
  expect(workspaceHeader().queryByRole('button', { name: '保存内部补充' })).not.toBeInTheDocument();
  expect(workspaceHeader().queryByRole('button', { name: '披露预览与释放' })).not.toBeInTheDocument();
  const log = await openFlowLog();
  expect(log.queryByRole('button', { name: '打开关闭职责待办' })).not.toBeInTheDocument();
});

it('requires disclosure preview then explicit confirmation, releasing the original selected list', async () => {
  current.allowedActions = ['read', 'disclosure-preview', 'release'];
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.endsWith('/disclosure-preview')) {
      writes.push({ path, init, body: JSON.parse(String(init.body)) });
      return json({ previewToken: 'preview-1', supplierOrganizationId: 'vendor-1', supplierName: '供应商甲', rowVersion: 4, expiresAt: '2099-01-01T00:00:00Z', publicFacts: { title: '待外发事实', materialCode: 'MAT-1', defectDescription: '最小不良事实', defectQuantity: 1, severity: 'HIGH', reportNumber: 'SQ-001' }, selectedFileIds: [], attachments: [], warnings: ['自由文本须人工核对'] });
    }
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题');
  clickWorkspaceAction('披露预览与释放');
  expect(actionForm().queryByRole('button', { name: '确认释放给供应商' })).not.toBeInTheDocument();
  fireEvent.click(actionForm().getByRole('button', { name: '生成披露预览' }));
  expect(await screen.findByText('待外发事实')).toBeVisible();
  expect(screen.queryByText(/通知排队/)).not.toBeInTheDocument();
  expect(actionForm().getByRole('button', { name: '确认释放给供应商' })).toBeDisabled();
  fireEvent.click(actionForm().getByRole('checkbox', { name: '我已核对外发事实、目标供应商与所选附件' }));
  fireEvent.click(actionForm().getByRole('button', { name: '确认释放给供应商' }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1].body).toEqual({ expectedRowVersion: 4, selectedFileIds: [], previewToken: 'preview-1', confirmed: true });
  expect(writes[1].path).toMatch(/\/release$/);
});

it('requests a supplier-specific extension with all real optimistic versions', async () => {
  current.allowedActions.push('request-extension', 'deadline-extensions');
  mount(true); await screen.findByDisplayValue('供应商实际问题');
  clickWorkspaceAction('期限与延期');
  fireEvent.change(screen.getByLabelText('延期阶段'), { target: { value: 'SUBMISSION' } });
  fireEvent.change(screen.getByLabelText('申请到期时间'), { target: { value: '2026-11-12T15:00' } });
  fireEvent.change(screen.getByLabelText('延期理由'), { target: { value: '等待验证批次' } });
  fireEvent.click(actionForm().getByRole('button', { name: '提交延期申请' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].path).toBe('/api/v1/supplier-portal/eight-d/supplier-1/deadline-extensions');
  expect(writes[0].body).toEqual({ expectedRowVersion: 4, expectedContentVersion: 6, expectedInstanceVersion: 2, stage: 'SUBMISSION', requestedDueAt: new Date('2026-11-12T15:00').toISOString(), reason: '等待验证批次' });
});

it('reads server-saved controlled reports and switches current, approved and known history', async () => {
  current.allowedActions.push('report'); current.approvedRevisionId = 'approved-1'; current.submittedRevisionId = 'submitted-2';
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/report?')) {
      const selected = new URL(path, 'http://localhost').searchParams;
      const revisionId = selected.get('revisionId');
      const view = revisionId ? 'HISTORICAL' : selected.get('view');
      const saved = savedReport();
      return json({ ...saved, view, revisionId: revisionId ?? (view === 'APPROVED' ? current.approvedRevisionId : null), status: view === 'APPROVED' ? 'APPROVED' : saved.status, snapshot: { ...saved.snapshot, document: { ...current.document, description: '服务端保存的报告正文' } } });
    }
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题');
  openReportPreview();
  const preview = within(await screen.findByRole('article', { name: 'SQ-001' }));
  expect(preview.getByText('服务端保存的报告正文')).toBeVisible();
  expect(preview.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('报告版本'), { target: { value: 'APPROVED' } });
  await waitFor(() => expect(fetcher.mock.calls.some(([path]) => String(path).includes('view=APPROVED'))).toBe(true));
  await waitFor(() => expect(within(screen.getByLabelText('报告版本')).getAllByRole('option').some(option => (option as HTMLOptionElement).value === 'submitted-2')).toBe(true));
  fireEvent.change(screen.getByLabelText('报告版本'), { target: { value: 'submitted-2' } });
  await waitFor(() => expect(fetcher.mock.calls.some(([path]) => String(path).includes('revisionId=submitted-2'))).toBe(true));
});

it.each([
  [false, false, 'supplier-quality'], [true, false, 'supplier-quality'], [false, true, 'supplier-eight-d-supplement'],
] as const)('uploads only CLEAN evidence to the correct resource portal=%s closed=%s', async (portal, closed, resourceType) => {
  vi.stubGlobal('crypto', webcrypto);
  if (closed) { current.closedAt = '2026-10-28T00:00:00Z'; current.allowedActions = ['read', 'supplement']; }
  let file: components['schemas']['FileDto'] = { id: 'file-1', resourceType, resourceId: 'supplier-1', originalName: 'evidence.txt', contentType: 'text/plain', sizeBytes: 6, sha256: 'a'.repeat(64), status: 'QUARANTINED', scanStatus: 'WAITING_UPLOAD', scanReason: null, version: 1, uploadExpiresAt: '2099-01-01T00:00:00Z', scannedAt: null, deletedAt: null, retainUntil: '2099-01-01T00:00:00Z' };
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/files/uploads') return json({ file, uploadUrl: 'https://objects.example.test/upload', headers: {} }, 201);
    if (path === 'https://objects.example.test/upload') return new Response(null);
    if (path === '/api/v1/files/file-1/complete') { file = { ...file, version: 2, scanStatus: 'PENDING' }; return json(file, 202); }
    if (path === '/api/v1/files/file-1') return json(file);
    return original(path, init);
  });
  mount(portal); await screen.findByDisplayValue('供应商实际问题');
  const panel = openChapter('D4');
  expect(panel.getByRole('button', { name: '选择附件' })).toBeEnabled();
  expect(panel.getByRole('button', { name: '拍照上传' })).toBeEnabled();
  const selected = new File(['sample'], 'evidence.txt', { type: 'text/plain' });
  Object.defineProperty(selected, 'arrayBuffer', { value: async () => new TextEncoder().encode('sample').buffer });
  fireEvent.change(await panel.findByLabelText('选择附件'), { target: { files: [selected] } });
  await panel.findByText('等待安全扫描');
  expect(workspaceHeader().getByRole('button', { name: closed ? '保存内部补充' : '保存草稿' })).toBeDisabled();
  if (!closed) expect(workspaceHeader().getByRole('button', { name: '确认分析完成' })).toBeDisabled();
  expect(writes).toHaveLength(0);
  await waitFor(() => expect(panel.getByRole('button', { name: '刷新附件' })).toBeEnabled());
  file = { ...file, version: 3, status: 'AVAILABLE', scanStatus: 'CLEAN' };
  fireEvent.click(panel.getByRole('button', { name: '刷新附件' }));
  expect(await panel.findByRole('button', { name: '下载附件' })).toBeEnabled();
  await waitFor(() => expect(workspaceHeader().getByRole('button', { name: closed ? '保存内部补充' : '保存草稿' })).toBeEnabled());
  fireEvent.click(workspaceHeader().getByRole('button', { name: closed ? '保存内部补充' : '保存草稿' }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toMatchObject({ document: { analysisFileIds: ['file-1'] } });
  const initialize = fetcher.mock.calls.find(([path]) => path === '/api/v1/files/uploads')!;
  expect(JSON.parse(initialize[1].body)).toMatchObject({ resourceType, resourceId: 'supplier-1' });
});

it('stages disclosure files separately and never releases PENDING files', async () => {
  vi.stubGlobal('crypto', webcrypto);
  current.allowedActions = ['read', 'disclosure-preview', 'release'];
  let file = { id: 'disclosure-file', resourceType: 'supplier-eight-d-disclosure', resourceId: 'supplier-1', originalName: 'public.txt', contentType: 'text/plain', sizeBytes: 6, sha256: 'a'.repeat(64), status: 'QUARANTINED', scanStatus: 'WAITING_UPLOAD', version: 1 };
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path === '/api/v1/files/uploads') return json({ file, uploadUrl: 'https://objects.example.test/upload', headers: {} }, 201);
    if (path === 'https://objects.example.test/upload') return new Response(null);
    if (path === '/api/v1/files/disclosure-file/complete') { file = { ...file, version: 2, scanStatus: 'PENDING' }; return json(file, 202); }
    if (path === '/api/v1/files/disclosure-file') return json(file);
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题');
  clickWorkspaceAction('披露预览与释放');
  const selected = new File(['sample'], 'public.txt', { type: 'text/plain' });
  Object.defineProperty(selected, 'arrayBuffer', { value: async () => new TextEncoder().encode('sample').buffer });
  fireEvent.change(screen.getByLabelText('选择附件'), { target: { files: [selected] } });
  await screen.findByText('等待安全扫描');
  expect(actionForm().getByRole('button', { name: '生成披露预览' })).toBeDisabled();
  expect(actionForm().queryByRole('button', { name: '确认释放给供应商' })).not.toBeInTheDocument();
  const initialize = fetcher.mock.calls.find(([path]) => path === '/api/v1/files/uploads')!;
  expect(JSON.parse(initialize[1].body)).toMatchObject({ resourceType: 'supplier-eight-d-disclosure', resourceId: 'supplier-1' });
});

it.each([
  ['QUALITY_PENDING', ['approve-sqe', 'return-sqe'], 'SQE · 同意延期', 'SQE'],
  ['MANAGER_PENDING', ['approve-manager', 'return-manager'], '经理 · 同意延期', 'MANAGER'],
] as const)('uses server-supplied extension actions at %s without skipping duties', async (status, actions, button, duty) => {
  current.allowedActions = ['read', 'deadline-extensions'];
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.endsWith('/deadline-extensions') && !init.method) return json([{ id: 'extension-1', supplierProblemId: 'supplier-1', severity: 'HIGH', stage: 'CLOSURE', status, originalDueAt: '2026-10-27T00:00:00Z', requestedDueAt: '2026-11-10T00:00:00Z', originallyOverdue: true, reason: '真实延期', version: 3, createdAt: '', allowedActions: actions }]);
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题');
  clickWorkspaceAction('期限与延期');
  const approve = await actionForm().findByRole('button', { name: button }); expect(approve).toBeDisabled();
  const otherDuty = duty === 'SQE' ? '经理 · 同意延期' : 'SQE · 同意延期';
  expect(actionForm().queryByRole('button', { name: otherDuty })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('延期处理意见'), { target: { value: '核对后同意' } });
  fireEvent.click(approve); await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].path).toBe('/api/v1/supplier-quality/eight-d/supplier-1/deadline-extensions/extension-1/decide');
  expect(writes[0].body).toEqual({ expectedVersion: 3, duty, decision: 'APPROVE', comment: '核对后同意' });
});

it('does not infer extension approval eligibility from HIGH risk and pending status', async () => {
  current.allowedActions = ['read', 'deadline-extensions'];
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => path.endsWith('/deadline-extensions') && !init.method ? json([{ id: 'extension-1', severity: 'HIGH', stage: 'CLOSURE', status: 'QUALITY_PENDING', originalDueAt: '', requestedDueAt: '', reason: '真实延期', version: 3 }]) : original(path, init));
  mount(); await screen.findByDisplayValue('供应商实际问题'); clickWorkspaceAction('期限与延期');
  await screen.findByText('真实延期');
  expect(actionForm().queryByRole('button', { name: /同意延期|退回延期|取消延期申请/ })).not.toBeInTheDocument();
});

it.each([
  { portal: false, action: 'return-sqe', duty: 'SQE', label: 'SQE · 退回延期' },
  { portal: false, action: 'return-manager', duty: 'MANAGER', label: '经理 · 退回延期' },
  { portal: true, action: 'cancel', duty: undefined, label: '取消延期申请' },
] as const)('dispatches only the server-authorized extension $action with the original request version', async ({ portal, action, duty, label }) => {
  current.allowedActions = ['read', 'deadline-extensions'];
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.endsWith('/deadline-extensions') && !init.method) return json([{ id: 'extension-1', supplierProblemId: 'supplier-1', severity: 'HIGH', stage: 'CLOSURE', status: duty === 'MANAGER' ? 'MANAGER_PENDING' : 'QUALITY_PENDING', originalDueAt: '', requestedDueAt: '', originallyOverdue: false, reason: '真实延期', version: 3, createdAt: '', allowedActions: portal ? [action, 'approve-sqe'] : [action] }]);
    return original(path, init);
  });
  mount(portal); await screen.findByDisplayValue('供应商实际问题'); clickWorkspaceAction('期限与延期');
  const button = await actionForm().findByRole('button', { name: label }); expect(button).toBeDisabled();
  if (portal) expect(actionForm().queryByRole('button', { name: /同意延期|退回延期/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('延期处理意见'), { target: { value: '核对后退回或撤销' } });
  fireEvent.click(button); await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].path).toBe(`/api/v1/${portal ? 'supplier-portal' : 'supplier-quality'}/eight-d/supplier-1/deadline-extensions/extension-1/${duty ? 'decide' : 'cancel'}`);
  expect(writes[0].body).toEqual({ expectedVersion: 3, comment: '核对后退回或撤销', ...(duty ? { duty, decision: 'RETURN' } : {}) });
});

it.each([1440, 375])('keeps the complete editable document reachable at simulated %spx (not browser geometry)', async width => {
  vi.stubGlobal('innerWidth', width);
  mount(); await screen.findByDisplayValue('供应商实际问题');
  expect(openChapter('D1').getByRole('button', { name: '增加团队成员' })).toBeEnabled();
  const problem = openChapter('D2');
  expect(problem.getByRole('textbox', { name: 'D2 问题描述' })).toBeEnabled();
  for (const tone of ['OK', 'NG']) {
    const card = within(problem.getByRole('region', { name: `${tone} 图片` }));
    fireEvent.click(card.getByRole('button', { name: '添加图片描述' }));
    expect(card.getByRole('textbox', { name: `${tone} 图片说明` })).toBeEnabled();
  }
  expect(openChapter('D3').getByRole('button', { name: '增加临时措施' })).toBeEnabled();
  const analysis = openChapter('D4');
  for (const name of ['分析过程描述', '发生因', '流出因']) expect(analysis.getByRole('textbox', { name })).toBeEnabled();
  expect(openChapter('D5').getByRole('button', { name: '增加永久措施' })).toBeEnabled();
  expect(openChapter('D6').getByRole('textbox', { name: '确认结果' })).toBeEnabled();
  const deployment = openChapter('D7');
  for (const name of ['增加横向展开', '增加标准化文件']) expect(deployment.getByRole('button', { name })).toBeEnabled();
  expect(openChapter('D8').getByRole('textbox', { name: '结案总结' })).toBeEnabled();
}, 30000);

function savedReport(): components['schemas']['SupplierEightDControlledReportDto'] {
  return {
    supplierProblemId: 'supplier-1', problemId: 'problem-1', reportNumber: 'SQ-001', view: 'CURRENT', revisionId: null,
    status: 'DRAFT', label: '受控保存版', contentVersion: 6, rowVersion: 4, generatedAt: '', attachments: [], previewFingerprint,
    snapshot: { document: current.document, sources: [], problem: {}, instance: {}, deadlines: {}, contentVersion: 6, rowVersion: 4, ownerUserId: null, professionalUserId: 'sqe-1', responsibleSectionDepartmentId: 'section-1', collaboratorUserIds: [], analysisCompletedAt: null, submittedAt: null },
  };
}

it('shows incoming snapshots and report-scoped source attachments', async () => {
  current.allowedActions.push('report');
  const saved = savedReport();
  saved.snapshot.sources = [{ sourceId: 'inspection-1', sourceVersion: 2, sourceType: 'supplier-incoming', sourceDomain: 'supplier-incoming',
    sourceSnapshot: { batchCode: 'BATCH-SNAPSHOT', conclusion: 'NG', inspectionItems: [{ name: '外观', measuredValue: '裂纹', result: 'NG' }] } }];
  saved.attachments = [{ id: 'photo-1', originalName: '检验照片.png', contentType: 'image/png', sizeBytes: 84, sha256: 'a'.repeat(64),
    objectVersionId: 'version-1', version: 2, rendering: 'EMBEDDED', uses: ['来料来源附件'], note: '' }];
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/revisions?')) return json({ items: [], nextBefore: null });
    if (path.includes('/report?')) return json(saved);
    if (path.includes(`/report/source-files?view=CURRENT&previewFingerprint=${previewFingerprint}`)) return json([{
      id: 'photo-1', originalName: '检验照片.png', status: 'AVAILABLE', scanStatus: 'CLEAN', version: 2, resourceType: 'supplier-quality',
      resourceId: 'supplier-1', contentType: 'image/png', sizeBytes: 84,
    }]);
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题'); openReportPreview();
  expect(await screen.findByText('BATCH-SNAPSHOT')).toBeInTheDocument();
  expect(screen.getByText('裂纹')).toBeInTheDocument();
  expect(await screen.findByText('检验照片.png')).toBeInTheDocument();
  expect(fetcher.mock.calls.some(([path]) => String(path).includes('/files/photo-1'))).toBe(false);
});

it.each([false, true])('enumerates and keyset-pages real historical revisions for portal=%s without guessing IDs', async portal => {
  current.allowedActions.push('report');
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/revisions?')) {
      const query = new URL(path, 'http://localhost').searchParams;
      expect(query.get('pageSize')).toBe('20'); expect(query.has('organizationId')).toBe(false);
      return json(query.has('before') ? { items: [{ id: 'historical-1', revision: 1, createdAt: '2026-10-01T00:00:00Z', approved: false }], nextBefore: null } : { items: [{ id: 'historical-21', revision: 21, createdAt: '2026-10-27T00:00:00Z', approved: true }], nextBefore: 21 });
    }
    if (path.includes('/report?')) return json(savedReport());
    return original(path, init);
  });
  mount(portal); await screen.findByDisplayValue('供应商实际问题'); openReportPreview();
  const selector = screen.getByLabelText('报告版本');
  await waitFor(() => expect(within(selector).getByRole('option', { name: /历史修订.*21/ })).toHaveValue('historical-21'));
  fireEvent.click(screen.getByRole('button', { name: '加载更多历史版本' }));
  await waitFor(() => expect(within(selector).getByRole('option', { name: /^历史修订 · 1 ·/ })).toHaveValue('historical-1'));
  expect(within(selector).getAllByRole('option')).toHaveLength(4);
  expect(screen.queryByRole('button', { name: '加载更多历史版本' })).not.toBeInTheDocument();
  expect(fetcher.mock.calls.some(([path]) => String(path).includes('/revisions?pageSize=20&before=21'))).toBe(true);
  fireEvent.change(selector, { target: { value: 'historical-1' } });
  await waitFor(() => expect(fetcher.mock.calls.some(([path]) => String(path).includes('/report?revisionId=historical-1'))).toBe(true));
});

it('preserves already enumerated history on a failed next page and retries the same keyset cursor', async () => {
  current.allowedActions.push('report'); let fail = true;
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/revisions?')) return path.includes('before=21') ? fail ? json({ code: 'INTERNAL_ERROR', message: 'unavailable' }, 503) : json({ items: [{ id: 'older-1', revision: 1, createdAt: '', approved: false }], nextBefore: null }) : json({ items: [{ id: 'recent-21', revision: 21, createdAt: '', approved: false }], nextBefore: 21 });
    if (path.includes('/report?')) return json(savedReport());
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题'); openReportPreview();
  fireEvent.click(await screen.findByRole('button', { name: '加载更多历史版本' }));
  const retry = await screen.findByRole('button', { name: '重试历史版本' });
  expect(within(screen.getByLabelText('报告版本')).getByRole('option', { name: /历史修订.*21/ })).toHaveValue('recent-21');
  fail = false; fireEvent.click(retry);
  await waitFor(() => expect(within(screen.getByLabelText('报告版本')).getByRole('option', { name: /^历史修订 · 1 ·/ })).toHaveValue('older-1'));
  expect(fetcher.mock.calls.filter(([path]) => String(path).includes('/revisions?pageSize=20&before=21'))).toHaveLength(2);
});

it('clears all sensitive content when permission is revoked while paging historical revisions', async () => {
  current.allowedActions.push('report');
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/revisions?')) return path.includes('before=21') ? json({ code: 'FEATURE_PERMISSION_DENIED', message: 'revoked' }, 403) : json({ items: [{ id: 'recent-21', revision: 21, createdAt: '', approved: false }], nextBefore: 21 });
    if (path.includes('/report?')) return json(savedReport());
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题'); openReportPreview();
  fireEvent.click(await screen.findByRole('button', { name: '加载更多历史版本' }));
  await screen.findByText(/敏感内容已清除/); expect(screen.queryByRole('option', { name: /历史修订/ })).not.toBeInTheDocument();
});

it('aborts a dismissed history page and ignores its late response after reopening the report', async () => {
  current.allowedActions.push('report'); let release!: (response: Response) => void; let signal!: AbortSignal;
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/revisions?')) {
      if (path.includes('before=21')) { signal = init.signal as AbortSignal; return new Promise<Response>(resolve => { release = resolve; }); }
      return json({ items: [{ id: 'recent-21', revision: 21, createdAt: '', approved: false }], nextBefore: 21 });
    }
    if (path.includes('/report?')) return json(savedReport());
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题'); openReportPreview();
  fireEvent.click(await screen.findByRole('button', { name: '加载更多历史版本' })); await waitFor(() => expect(release).toBeTypeOf('function'));
  fireEvent.click(workspaceTabs().getByRole('tab', { name: '工作区' })); expect(signal.aborted).toBe(true);
  openReportPreview();
  await waitFor(() => expect(within(screen.getByLabelText('报告版本')).getByRole('option', { name: /历史修订.*21/ })).toHaveValue('recent-21'));
  await act(async () => release(json({ items: [{ id: 'late-private', revision: 1, createdAt: '不应回填', approved: false }], nextBefore: null })));
  expect(screen.queryByRole('option', { name: /不应回填/ })).not.toBeInTheDocument();
});

it('rehydrates a new row baseline without keeping a hidden historical selection from the old page', async () => {
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/revisions?')) return json({ items: [{ id: current.rowVersion === 4 ? 'old-history' : 'new-history', revision: current.rowVersion, createdAt: '', approved: false }], nextBefore: null });
    if (path.includes('/report?')) return json(savedReport());
    return original(path, init);
  });
  const view = () => <LanguageProvider><SupplierControlledReport report={current} base="/api/v1/supplier-quality/eight-d/supplier-1" portal={false} read={apiRequest} /></LanguageProvider>;
  const mounted = render(view());
  await waitFor(() => expect(within(screen.getByLabelText('报告版本')).getByRole('option', { name: /历史修订/ })).toHaveValue('old-history'));
  fireEvent.change(screen.getByLabelText('报告版本'), { target: { value: 'old-history' } });
  await waitFor(() => expect(fetcher.mock.calls.some(([path]) => String(path).includes('revisionId=old-history'))).toBe(true));
  current = { ...current, rowVersion: 5 }; mounted.rerender(view());
  await waitFor(() => expect(within(screen.getByLabelText('报告版本')).getByRole('option', { name: /历史修订/ })).toHaveValue('new-history'));
  await waitFor(() => expect(fetcher.mock.calls.filter(([path]) => String(path).includes('/report?')).at(-1)![0]).toContain('view=CURRENT'));
  expect(screen.getByLabelText('报告版本')).toHaveValue('CURRENT');
});

it('omits the internal owner organization from portal report and PDF queries for a different vendor principal', async () => {
  current.organizationId = 'internal-owner-org'; current.allowedActions.push('report');
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/report?') || path.includes('/report/pdf?')) {
      const organizationId = new URL(path, 'http://localhost').searchParams.get('organizationId');
      if (organizationId && organizationId !== actor.organizationId) return json({ code: 'ORGANIZATION_SCOPE_DENIED', message: 'query must match the actual vendor principal' }, 403);
      return path.includes('/report/pdf?') ? new Response('%PDF-1.7\nportal report', { headers: { 'content-type': 'application/pdf' } }) : json(savedReport());
    }
    return original(path, init);
  });
  const oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn(() => 'blob:portal-report'); URL.revokeObjectURL = vi.fn();
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    mount(true); expect(actor.organizationId).not.toBe(current.organizationId);
    await screen.findByDisplayValue('供应商实际问题'); openReportPreview();
    await screen.findByText('受控保存版');
    fireEvent.click(screen.getByRole('button', { name: '授权下载 PDF' }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    const paths = fetcher.mock.calls.map(([path]) => String(path)).filter(path => path.includes('/report?') || path.includes('/report/pdf?'));
    expect(paths).toHaveLength(2);
    paths.forEach(path => { expect(path).toContain('/supplier-portal/eight-d/supplier-1/report'); expect(new URL(path, 'http://localhost').searchParams.has('organizationId')).toBe(false); });
    expect(new URL(paths[1], 'http://localhost').searchParams.get('previewFingerprint')).toBe(previewFingerprint);
  } finally { URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; click.mockRestore(); }
});

it.each([200, 401, 403, 500])('authorizes and validates binary PDF downloads (HTTP %s)', async status => {
  current.allowedActions.push('report');
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/report?')) return json(savedReport());
    if (path.includes('/report/pdf?')) return new Response(status === 200 ? '%PDF-1.7\ncontrolled' : 'refused', { status, headers: { 'content-type': status === 200 ? 'application/pdf' : 'text/plain' } });
    return original(path, init);
  });
  const create = vi.fn(() => 'blob:report'), revoke = vi.fn();
  const oldCreate = URL.createObjectURL, oldRevoke = URL.revokeObjectURL;
  URL.createObjectURL = create; URL.revokeObjectURL = revoke;
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    mount(); await screen.findByDisplayValue('供应商实际问题'); openReportPreview();
    const button = await screen.findByRole('button', { name: '授权下载 PDF' });
    await waitFor(() => expect(button).toBeEnabled()); fireEvent.click(button);
    await waitFor(() => expect(fetcher.mock.calls.some(([path]) => String(path).includes('/report/pdf?'))).toBe(true));
    if (status === 200) { await waitFor(() => expect(create).toHaveBeenCalledTimes(1)); expect(revoke).toHaveBeenCalledWith('blob:report'); expect(click).toHaveBeenCalledTimes(1); }
    else if ([401, 403].includes(status)) { await screen.findByText(/敏感内容已清除/); expect(create).not.toHaveBeenCalled(); }
    else { await screen.findByText(/报告读取或下载失败/); expect(create).not.toHaveBeenCalled(); }
  } finally { URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; click.mockRestore(); }
});

it('does not publish a fake PDF when the response is JSON or has invalid bytes', async () => {
  current.allowedActions.push('report');
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.includes('/report?')) return json(savedReport());
    if (path.includes('/report/pdf?')) return new Response('not pdf', { headers: { 'content-type': 'application/pdf' } });
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题'); openReportPreview();
  const button = await screen.findByRole('button', { name: '授权下载 PDF' }); await waitFor(() => expect(button).toBeEnabled()); fireEvent.click(button);
  await screen.findByText(/报告读取或下载失败/);
});

it('clears the scope rather than rehydrating a write receipt from another organization', async () => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  current.organizationId = 'other-org'; current.document.description = '其他组织敏感正文';
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await screen.findByText(/敏感内容已清除/);
  expect(screen.queryByDisplayValue('其他组织敏感正文')).not.toBeInTheDocument();
});

it('shows business status and risk labels instead of internal codes', async () => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  const header = within(screen.getByRole('heading', { name: current.title, level: 2 }).closest('header')!);
  expect(header.getByText(current.reportNumber)).toBeVisible();
  expect(header.getByText('办理中')).toBeVisible(); expect(header.getByText('高风险')).toBeVisible();
});

it('never renders a portal private supplement even if a report response is accidentally misprojected', async () => {
  current.allowedActions.push('report');
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => path.includes('/report?') ? json({ ...savedReport(), status: 'CLOSED_SUPPLEMENT', snapshot: { ...savedReport().snapshot, document: { ...current.document, description: '不应对外的补充' } } }) : original(path, init));
  mount(true); await screen.findByDisplayValue('供应商实际问题'); openReportPreview();
  await screen.findByText(/敏感内容已清除/); expect(screen.queryByText('不应对外的补充')).not.toBeInTheDocument();
});

it('checks the actual portal account type before dispatching and does not impersonate INTERNAL', async () => {
  mount(true); await screen.findByDisplayValue('供应商实际问题');
  actor = { accountType: 'INTERNAL', organizationId: 'org-1', id: 'sqe-1' };
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await screen.findByText(/敏感内容已清除/); expect(writes).toHaveLength(0);
});

it('clears the whole workspace and aborts sensitive requests when the shared closure inbox loses access', async () => {
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.startsWith('/api/v1/tasks/closure?')) return json({ code: 'FEATURE_PERMISSION_DENIED', message: 'denied' }, 403);
    if (path.startsWith('/api/v1/notifications/closure?')) return json({ items: [], total: 0 });
    return original(path, init);
  });
  const denied = vi.fn(); mount(false, 'supplier-1', denied); await screen.findByDisplayValue('供应商实际问题');
  const signal = fetcher.mock.calls.find(([path]) => path === '/api/v1/supplier-quality/eight-d/supplier-1')![1].signal as AbortSignal;
  expect(screen.queryByRole('button', { name: '打开关闭职责待办' })).not.toBeInTheDocument();
  fireEvent.click((await openFlowLog()).getByRole('button', { name: '打开关闭职责待办' }));
  await screen.findByText(/敏感内容已清除/);
  expect(screen.queryByDisplayValue('供应商实际问题')).not.toBeInTheDocument();
  expect(denied).toHaveBeenCalledTimes(1); expect(signal.aborted).toBe(true);
}, 30000);

it('does not dispatch when the actual principal changes during CSRF preparation', async () => {
  let release!: (response: Response) => void;
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation((path: string, init: RequestInit = {}) => path === '/api/v1/auth/csrf' ? new Promise<Response>(resolve => { release = resolve; }) : original(path, init));
  mount(); await screen.findByDisplayValue('供应商实际问题'); fireEvent.click(screen.getByRole('button', { name: '保存草稿' }));
  await waitFor(() => expect(release).toBeTypeOf('function'));
  actor = { accountType: 'INTERNAL', organizationId: 'org-1', id: 'replacement' };
  await act(async () => release(json({ csrfToken: 'late-token' })));
  await screen.findByText(/敏感内容已清除/); expect(writes).toHaveLength(0);
}, 30000);

it('preserves optional rows as optional instead of inserting suggested containment into saved content', async () => {
  mount(); await screen.findByDisplayValue('供应商实际问题');
  fireEvent.click(screen.getByRole('button', { name: '保存草稿' })); await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toMatchObject({ document: { containment: [], optionalAffectedContainment: [], okFileIds: [], ngFileIds: [], analysisFileIds: [], systemCause: '' } });
});

it.each(['PROFESSIONAL', 'JOINT'] as const)('reuses the real closure inbox with explicit %s duty decisions', async kind => {
  const duties: components['schemas']['WorkflowClosureRoundDto']['duties'] = (kind === 'JOINT' ? ['SECTION_MANAGER', 'MINISTER'] as const : ['PROFESSIONAL'] as const).map((duty, index) => ({ id: `duty-${index}`, duty, userId: 'sqe-1', status: 'PENDING', version: 1, decidedBy: null, comment: null, decidedAt: null }));
  const round: components['schemas']['WorkflowClosureRoundDto'] = { id: 'round-1', problemId: 'problem-1', instanceId: 'instance-1', workflowVersionId: 'flow-1', contentVersion: 6, roundNumber: 1, version: 3, status: 'PENDING', createdAt: '', updatedAt: '', duties };
  current.closure = round; current.status = 'IN_REVIEW'; current.allowedActions = ['read'];
  const task: components['schemas']['ClosureTaskDto'] = { id: 'task-1', roundId: round.id, roundVersion: 3, problemId: 'problem-1', reportNumber: 'SQ-001', workflowVersionId: 'flow-1', duty: duties[0].duty, status: 'PENDING', contentVersion: 6, createdAt: '', userId: 'sqe-1', canAct: true, requiresJointConfirmation: kind === 'JOINT', jointDuties: kind === 'JOINT' ? ['SECTION_MANAGER', 'MINISTER'] : [] };
  const original = fetcher.getMockImplementation()!;
  fetcher.mockImplementation(async (path: string, init: RequestInit = {}) => {
    if (path.startsWith('/api/v1/tasks/closure?')) return json({ items: [task], total: 1 });
    if (path.startsWith('/api/v1/notifications/closure?')) return json({ items: [], total: 0 });
    if (path.endsWith('/rounds')) return json([round]);
    if (path.endsWith('/round-1/decide')) { writes.push({ path, init, body: JSON.parse(String(init.body)) }); return json({ ...round, version: 4, status: 'APPROVED' }); }
    return original(path, init);
  });
  mount(); await screen.findByDisplayValue('供应商实际问题');
  const log = await openFlowLog();
  fireEvent.click(log.getByRole('button', { name: '打开关闭职责待办' }));
  const inbox = within((await log.findByText('关闭职责待办', { selector: 'h4' })).closest('section')!);
  const review = (await inbox.findByText('审核关闭职责', { selector: 'button span' })).closest('button')!;
  expect(review).toHaveAccessibleName('审核关闭职责');
  await waitFor(() => expect(review).toBeEnabled());
  fireEvent.click(review);
  const dialog = await visibleDialog('关闭职责审核');
  await dialog.findByText('固定内容版本：6');
  fireEvent.change(dialog.getByLabelText('审核意见'), { target: { value: '核对完整受控版本后同意' } });
  const submit = dialog.getByText('提交审核', { selector: 'button span' }).closest('button')!;
  if (kind === 'JOINT') { expect(submit).toBeDisabled(); fireEvent.click(dialog.getByLabelText('我确认同时审核科室经理与部长两份职责')); }
  expect(submit).toBeEnabled();
  fireEvent.click(submit); await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toEqual({ expectedRoundVersion: 3, duties: duties.map(item => item.duty), decision: 'APPROVE', comment: '核对完整受控版本后同意' });
}, 35_000);
