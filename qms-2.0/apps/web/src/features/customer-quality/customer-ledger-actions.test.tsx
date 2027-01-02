import { base, id, org, item, permissions, preview, showContent, show, writes, findDescription } from './customer-ledger-test-setup';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApiError, apiRequest, getSession } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { publishSessionSignal } from '../auth/session-invalidation';
import { CustomerQualityPage } from './CustomerQualityPage';
import { CustomerLedgerDetail } from './customer-ledger-detail';

it('rechecks cross-organization deletion and read grants despite stale capabilities', async () => {
  const home = '33333333-3333-4333-8333-333333333333';
  useWorkTabsStore.getState().bindSession(`INTERNAL:${home}:user`);
  vi.mocked(getSession).mockResolvedValue({ userId: 'user', organizationId: home, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  const targetPath = `/api/v1/system/permissions?organizationId=${org}`;
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  let targetPermissions = [...permissions, 'customer-quality:complaints:delete'];
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path === targetPath) return { organizationId: org, permissions: targetPermissions };
    if (path.includes('/capabilities')) return { stages: [], canIssue: false, canDelete: true };
    return read(path, init);
  });
  show(`/app/customer-quality?organizationId=${org}`);
  fireEvent.click(await findDescription());
  expect(await screen.findByRole('button', { name: /删除台账/ })).toBeVisible();
  const gate = document.querySelector<HTMLDialogElement>('dialog.qms-session-verification')!;
  Object.assign(gate, { showModal: () => gate.setAttribute('open', ''), close: () => gate.removeAttribute('open') });
  targetPermissions = permissions;
  await act(async () => publishSessionSignal('revalidate'));
  expect(await findDescription()).toBeVisible();
  expect(screen.queryByRole('button', { name: /删除台账/ })).not.toBeInTheDocument();
  targetPermissions = [];
  await act(async () => publishSessionSignal('revalidate'));
  expect(await screen.findByText(/访问已失效/)).toBeVisible();
  expect(screen.queryByText('真实故障', { selector: 'button' })).not.toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path === targetPath)).toHaveLength(3);
});

it('does not fall back to legacy reports when the formal detail is missing', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const legacyPath = `/api/v1/customer-quality/complaints/${id}`;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    const unscoped = path.split('?')[0];
    if (unscoped === `${base}/${id}`) throw new ApiError({ code: 'CUSTOMER_COMPLAINT_NOT_FOUND', message: '' }, 404);
    return read(path, init);
  });
  show(`/app/customer-quality?complaintId=${id}&organizationId=${org}`);
  const drawer = await screen.findByRole('dialog', { name: '客诉详情' });
  expect(await within(drawer).findByRole('button', { name: '重试详情读取' })).toBeVisible();
  expect(within(drawer).queryByRole('region', { name: '客诉详情' })).not.toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.startsWith(legacyPath))).toBe(false);
});

it('shows the compact registration columns and the separate old-part section in the complaint details', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: [...permissions, 'customer-quality:issues:issue'] };
    if (path.includes('/capabilities')) return { stages: [], canIssue: true };
    if (path.startsWith(`${base}?`)) return { items: [{ ...item, stage: 'DISCONTINUED' }], total: 1 };
    return read(path, init);
  });
  show();
  const description = await findDescription();
  expect(screen.getAllByRole('columnheader').map(header => header.getAttribute('aria-label') ?? header.textContent)).toEqual([
    '选择', '客诉单号', '发生日期', '客户名称', '产品类型', '项目号', '问题描述', '严重度', '客诉类型', '项目状态', '追溯信息', '不良数量', '责任类型', '当前跟进人', '台账状态',
  ]);
  expect(screen.getByText('停产')).toBeVisible();
  expect(screen.getByRole('button', { name: item.complaintNumber })).toBeVisible();
  expect(screen.queryByRole('button', { name: '历史台账' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '按项目状态筛选' }));
  fireEvent.change(screen.getByLabelText('筛选项目状态'), { target: { value: 'DISCONTINUED' } });
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('stage=DISCONTINUED'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('stage=DISCONTINUED'))).toBe(true));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '筛选面板' })).not.toBeInTheDocument());
  fireEvent.click(description.isConnected ? description : await findDescription());
  const drawer = await screen.findByRole('dialog', { name: '客诉详情' });
  await within(drawer).findByRole('heading', { name: '基本信息' }, { timeout: 10_000 });
  expect(within(drawer).getAllByRole('heading').map(heading => heading.textContent)).toEqual(['基本信息', '旧件物流跟进', '失效分析', '责任判断', '处置跟进', '关闭跟进', '更新记录']);
  expect(within(drawer).getByText(item.complaintNumber)).toBeVisible();
});

it.each([false, true])('uses canIssue=%s to authorize ledger selection and issuing', async canIssue => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: canIssue ? permissions : [...permissions, 'customer-quality:issues:issue'] };
    if (path.includes('/capabilities')) return { stages: [], canIssue };
    return read(path, init);
  });
  show();
  await findDescription();
  if (canIssue) {
    const toolbar = within(screen.getByRole('group', { name: '台账工具栏' }));
    expect(toolbar.getByRole('button', { name: '发起客户8D' })).toBeDisabled();
    fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
    expect(toolbar.getByRole('button', { name: '发起客户8D' })).toBeEnabled();
  } else {
    expect(screen.queryByLabelText('选择客诉 真实故障')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '发起客户8D' })).not.toBeInTheDocument();
  }
});

it('shows the assigned maintenance stage and saves only that section at the displayed version', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const responsibility = { ...item, responsibilityCategory: 'MATERIAL' };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/capabilities')) return { stages: ['RESPONSIBILITY'] };
    if (path.endsWith('/maintenance')) return responsibility;
    if (path.endsWith('/analysis-attachments')) return [];
    return read(path, init);
  });
  show();
  fireEvent.click(await findDescription());
  fireEvent.click(await screen.findByRole('button', { name: '编辑责任判断' }, { timeout: 10_000 }));
  expect(screen.queryByRole('button', { name: '编辑失效分析' })).not.toBeInTheDocument();
  const editor = within(screen.getByRole('dialog', { name: '编辑责任判断' }));
  fireEvent.change(editor.getByLabelText('责任类型'), { target: { value: 'MATERIAL' } });
  fireEvent.click(editor.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(writes().some(([path, init]) => path.endsWith('/maintenance') && init?.method === 'PUT' && init.body === JSON.stringify({ expectedVersion: 1, stage: 'RESPONSIBILITY', responsibilityCategory: 'MATERIAL' }))).toBe(true));
});

it.each([false, true])('confirms deletion using the selected source version, bulk=%s', async bulk => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const second = { ...item, id: '33333333-3333-4333-8333-333333333333', version: 4, normalized: { ...item.normalized, defectDescription: '第二条故障' } };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.endsWith('/capabilities')) return { stages: [], canIssue: false, canDelete: true };
    if (init?.method === 'DELETE' || path.endsWith('/bulk-delete')) return { deletedIds: bulk ? [id, second.id] : [id] };
    if (path.startsWith(`${base}?`)) return { items: [item, second], total: 2 };
    return read(path, init);
  });
  show();
  await findDescription();
  if (bulk) {
    fireEvent.click(screen.getByRole('checkbox', { name: '选择当前页客诉' }));
    fireEvent.click(screen.getByRole('button', { name: '删除所选' }));
  } else {
    fireEvent.click(await findDescription());
    const drawer = within(await screen.findByRole('dialog', { name: '客诉详情' }));
    fireEvent.click(await drawer.findByRole('button', { name: '删除台账' }));
  }
  expect(writes()).toHaveLength(0);
  const confirmation = within(await screen.findByRole('dialog', { name: '删除客诉台账' }));
  fireEvent.click(confirmation.getByRole('button', { name: '确认删除' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0][0]).toBe(bulk ? `${base}/bulk-delete` : `${base}/${id}`);
  expect(writes()[0][1]?.method).toBe(bulk ? 'POST' : 'DELETE');
  expect(JSON.parse(String(writes()[0][1]?.body))).toEqual(bulk ? { items: [{ id, expectedVersion: 1 }, { id: second.id, expectedVersion: 4 }] } : { expectedVersion: 1 });
  expect(await screen.findByText(bulk ? '已删除 2 条客诉' : '已删除 1 条客诉')).toBeVisible();
});

it('shows the pending return and analysis reasons when batch closure is blocked', async () => {
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => path.startsWith(base + '?')
    ? { items: [{ ...item, returnRequired: true, faOpen: true, analysisStatus: 'PENDING' }], total: 1 } : fallback(path, init));
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  const close = screen.getByRole('button', { name: '批量关闭跟进' });
  expect(close).toBeDisabled();
  fireEvent.focus(close.parentElement!);
  const reason = await screen.findByRole('tooltip', {}, { timeout: 5000 });
  expect(reason).toHaveTextContent(/涉及退件.*客诉解析尚未完成/);
});

it.each([
  ['RESPONSIBILITY', '责任判断', '责任类型', 'NTF', { responsibilityCategory: 'NTF' }],
  ['DISPOSITION', '处置跟进', '旧件处置方案', '共用处置', { dispositionPlan: '共用处置' }],
  ['CLOSURE', '关闭跟进', '调查结论 / 关闭结果', '共用结论', { note: '共用结论' }],
] as const)('applies only changed fields for the %s batch', async (stage, label, field, value, changes) => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.endsWith('/my-permissions')) return { organizationId: org, permissions: [...permissions, 'customer-quality:complaints:close'] };
    if (path.endsWith('/capabilities')) return { stages: [stage], canIssue: false, canDelete: false };
    if (path.endsWith('/bulk-maintenance')) return { updatedIds: [id] };
    if (path.startsWith(`${base}?`)) return { items: [{ ...item, qualityEngineerId: 'user' }], total: 1 };
    return read(path, init);
  });
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  fireEvent.click(screen.getByRole('button', { name: `批量${label}` }));
  const dialog = within(await screen.findByRole('dialog', { name: `批量${label}` }));
  fireEvent.change(dialog.getByLabelText(field), { target: { value } });
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0][0]).toBe(`${base}/bulk-maintenance`);
  expect(writes()[0][1]?.method).toBe('PATCH');
  expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({ stage, items: [{ id, expectedVersion: 1 }], ...changes });
  expect(await screen.findByText('已更新 1 条客诉')).toBeVisible();
});

it('confirms recurrence and the target version before associating a complaint with a formal 8D', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const problemId = '33333333-3333-4333-8333-333333333333';
  const relatedId = '44444444-4444-4444-8444-444444444444';
  const eightD = '/api/v1/customer-quality/eight-d';
  const report = { organizationId: org, problemId, reportNumber: 'ZX8D-CQ0-2612-001', version: 7, status: 'IN_REVIEW', allowedActions: ['sources'], sources: [] };
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.endsWith('/my-permissions')) return { organizationId: org, permissions: ['customer-quality:complaints:read', 'problem-index:read', 'customer-quality:issues:read', 'customer-quality:issues:sources'] };
    if (path.startsWith('/api/v1/problem-index?')) return { items: [{ ...report, id: problemId, summary: { title: '目标问题' } }] };
    if (path.startsWith(`${eightD}/${problemId}?`)) return report;
    if (path === `${eightD}/sources/preview`) return [{ sourceId: id, relatedSetToken: 'related-token', hasHiddenRelations: false,
      relatedProblems: [{ problemId: relatedId, reportNumber: 'ZX8D-CQ0-2611-001', title: '已有问题' }] }];
    if (path === `${eightD}/${problemId}/sources`) return report;
    return read(path, init);
  });
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  fireEvent.click(screen.getByRole('button', { name: '关联已有问题' }));
  const dialog = within(await screen.findByRole('dialog', { name: '关联已有问题' }));
  fireEvent.change(dialog.getByLabelText('搜索已有 8D'), { target: { value: report.reportNumber } });
  fireEvent.click(dialog.getByRole('button', { name: '搜索' }));
  fireEvent.click(await dialog.findByRole('radio', { name: /目标问题/ }));
  const recurrence = await dialog.findByLabelText(`复发关联结论 ${id}`);
  const confirm = dialog.getByRole('button', { name: '确认关联' });
  expect(confirm).toBeDisabled();
  fireEvent.change(recurrence, { target: { value: 'NOT_RECURRENCE' } });
  fireEvent.click(dialog.getByRole('checkbox', { name: '确认取消当前审批' }));
  expect(confirm).toBeDisabled();
  fireEvent.change(dialog.getByLabelText(`关联说明 ${id}`), { target: { value: '已核实为不同故障' } });
  fireEvent.click(confirm);
  expect(await screen.findByText(`已关联到 8D ${report.reportNumber}`)).toBeVisible();
  expect(writes().map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body))])).toEqual([
    [`${eightD}/sources/preview`, 'POST', { organizationId: org, problemId, sources: [{ sourceId: id, expectedVersion: 1 }] }],
    [`${eightD}/${problemId}/sources`, 'PUT', { organizationId: org, expectedVersion: 7, add: [{ sourceId: id, expectedVersion: 1 }], removeSourceIds: [],
      sourceConfirmations: [{ sourceId: id, relatedProblemIds: [relatedId], relatedSetToken: 'related-token', recurrence: 'NOT_RECURRENCE', reason: '已核实为不同故障' }], confirmCancelApproval: true }],
  ]);
});

it('changes the real ledger page size and retains the selected source version', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: [...permissions, 'customer-quality:issues:issue'] };
    if (path.includes('/capabilities')) return { stages: [], canIssue: true };
    return read(path, init);
  });
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  const columnSettings = screen.getByText('列设置', { selector: 'button span' }).closest('button')!;
  fireEvent.click(columnSettings);
  fireEvent.click(screen.getByLabelText('上移 责任类型', { selector: 'button' }));
  expect(screen.getByLabelText('选择客诉 真实故障')).toBeChecked();
  fireEvent.click(columnSettings);
  fireEvent.click(screen.getByTitle('2'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('page=2&pageSize=20'))).toBe(true));
  await screen.findByLabelText('选择客诉 真实故障');
  fireEvent.mouseDown(document.querySelector('.ant-pagination-options-size-changer [role="combobox"]')!);
  fireEvent.click(await screen.findByText('50 条/页', { selector: '.ant-select-item-option-content' }));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('page=1&pageSize=50'))).toBe(true));
  expect(await screen.findByLabelText('选择客诉 真实故障')).toBeChecked();
  expect(screen.getByText('已选择 1/100 条（跨页保留）')).toBeVisible();
});

it('does not expose supplier draft copy or selection with copy-only access', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: ['customer-quality:complaints:read', 'supplier-quality:issues:copy'] };
    if (path.includes('/reference-options')) return { items: [{ id: org, label: '复制目标档案' }], total: 1 };
    if (path.endsWith('/source-copies/preview')) return { token: id, expiresAt: '2099-01-01T00:00:00Z', facts: [] };
    return read(path, init);
  });
  show();
  await findDescription();
  expect(screen.queryByRole('button', { name: '复制为供应商草稿' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('选择客诉 真实故障')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '发起客户8D' })).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('allows section maintenance without exposing supplier copy or 8D issuance', async () => {
  show();
  fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  expect(screen.getByRole('button', { name: '批量责任判断' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: '批量失效分析' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '复制为供应商草稿' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '发起客户8D' })).not.toBeInTheDocument();
});

it('selects across pages, customers and complaint types for the actual issuer instead of limiting to the source QE', async () => {
  const second = { ...item, id: '33333333-3333-4333-8333-333333333333', complaintNumber: 'CQ-N4-2', qualityEngineerId: 'another-qe', normalized: { ...item.normalized, customerName: '其他客户', complaintType: 'ZERO_KM', defectDescription: '第二条故障' } };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: [...permissions, 'customer-quality:issues:issue'] };
    if (path.includes('/capabilities')) return { stages: [], canIssue: true };
    if (path.includes('/eight-d/sources/preview')) return [item, second].map(row => ({ sourceId: row.id, relatedProblems: [], hasHiddenRelations: false, relatedSetToken: `token-${row.id}` }));
    if (path.includes('/assignment-options')) return { departments: [], users: [], departmentTotal: 0, userTotal: 0 };
    if (path.startsWith(`${base}?`)) return { items: [path.includes('page=2') ? second : item], total: 21, pageSize: 20 };
    return read(path, init);
  });
  show(); fireEvent.click(await screen.findByLabelText('选择客诉 真实故障'));
  fireEvent.click(screen.getByTitle('2'));
  fireEvent.click(await screen.findByLabelText('选择客诉 第二条故障'));
  fireEvent.click(screen.getByText('发起客户8D', { selector: 'button span' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/customer-quality/eight-d/sources/preview', expect.objectContaining({ body: JSON.stringify({ sources: [{ sourceId: id, expectedVersion: 1 }, { sourceId: second.id, expectedVersion: 1 }] }) })));
  const preview = await screen.findByRole('region', { name: '发单来源预览' });
  expect(preview).toHaveTextContent(item.normalized.defectDescription!);
  expect(preview).toHaveTextContent(second.normalized.defectDescription);
});

it('mounts the authorized stale-engineer handoff in the formal ledger detail', async () => {
  const stale = { ...item, warnings: [{ field: 'qualityEngineerId', code: 'ENGINEER_NO_LONGER_ELIGIBLE' }] };
  showContent(<CustomerLedgerDetail record={stale} candidates={[]} permissions={[...permissions, 'customer-quality:complaints:reassign']} organizationId={org}
    onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={vi.fn().mockResolvedValue(stale)} />);
  const handoff = within(screen.getByRole('region', { name: '基本信息' })).getByRole('button', { name: '配置客诉责任工程师' });
  await act(async () => { fireEvent.click(handoff); });
  await waitFor(() => expect(screen.getByRole('combobox', { name: '接任客诉责任工程师' })).toBeVisible(), { timeout: 5000 });
  expect(screen.getByLabelText('交接原因')).toBeVisible();
  expect(writes()).toHaveLength(0);
});

it('loads three formal views and paginates at the server without the legacy strict importer', async () => {
  show();
  expect(await findDescription()).toBeVisible();
  fireEvent.click(screen.getByLabelText('零公里'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('complaintType=ZERO_KM'))).toBe(true));
  fireEvent.click(screen.getByLabelText('售后'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('complaintType=AFTER_SALES'))).toBe(true));
  fireEvent.click(screen.getByTitle('2'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('page=2'))).toBe(true));
  expect(screen.queryByText(/severityPolicyVersion/)).not.toBeInTheDocument();
  expect(screen.queryByText('客户主数据保留入口')).not.toBeInTheDocument();
});
it('preserves declared ledger column widths for long descriptions', async () => {
  show();
  const description = await findDescription();
  expect(description.closest('table')).toHaveStyle({ tableLayout: 'fixed' });
  expect(description).toHaveClass('process-quality-detail-link');
});
it('opens the same ledger filter from the column header and toolbar', async () => {
  show();
  await findDescription();
  const header = screen.getByRole('button', { name: '按客户筛选' });
  await act(async () => { fireEvent.click(header); });
  const panel = await screen.findByLabelText('筛选面板', { selector: '[role="dialog"]' });
  await waitFor(() => expect(panel).toBeVisible());
  expect(within(panel).getByLabelText('筛选客户')).toBeInTheDocument();
  await act(async () => { fireEvent.keyDown(panel, { key: 'Escape' }); });
  expect(header).toHaveFocus();
  await waitFor(() => expect(panel).not.toBeInTheDocument());
  const toolbar = screen.getByLabelText('筛选条件', { selector: 'button' });
  await act(async () => { toolbar.focus(); fireEvent.click(toolbar); });
  const reopenedPanel = await screen.findByRole('dialog', { name: '筛选面板' }, { timeout: 5000 });
  await waitFor(() => expect(reopenedPanel).toBeVisible());
  fireEvent.click(within(reopenedPanel).getByRole('button', { name: '添加筛选条件' }));
  expect(within(reopenedPanel).getByLabelText('筛选客户')).toBeInTheDocument();
});
it('loads controlled deep-link detail and attachment resources in the target organization', async () => {
  show(`/app/customer-quality?complaintId=${id}&organizationId=${org}`);
  const detail = await screen.findByRole('region', { name: '客诉详情' });
  expect(await within(detail).findByText('实际工程师', { exact: true })).toBeVisible();
  await waitFor(() => {
    const paths = vi.mocked(apiRequest).mock.calls.map(([path]) => path);
    for (const resource of ['', '/attachments']) expect(paths).toContain(`${base}/${id}${resource}?organizationId=${org}`);
    expect(paths).not.toContain(`${base}/${id}/analysis-attachments?organizationId=${org}`);
  });
  expect(screen.getAllByText('未计算').length).toBeGreaterThan(0);
});
it('clears the ledger when the on-demand analysis attachment read is denied', async () => {
  let reject!: (cause: unknown) => void;
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const registered = { ...item, faNumber: 'ZX-FA-20260001', faOpen: true };
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (path === `${base}/${id}/analysis-attachments`) return new Promise((_resolve, fail) => { reject = fail; });
    if (path.split('?')[0] === `${base}/${id}`) return Promise.resolve(registered);
    if (path.startsWith(`${base}/failure-analyses?`)) return Promise.resolve({ items: [registered], total: 1 });
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  fireEvent.click(await findDescription());
  const detail = await screen.findByRole('region', { name: '客诉解析详情' });
  expect(within(detail).getByRole('region', { name: '失效分析附件' })).toBeVisible();
  await waitFor(() => expect(reject).toBeDefined());
  await act(async () => reject(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403)));
  expect(await screen.findByText(/访问已失效/)).toBeVisible();
  expect(screen.queryByRole('region', { name: '客诉解析详情' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '真实故障' })).not.toBeInTheDocument();
});
it('rejects invalid query identifiers rather than issuing arbitrary detail requests', async () => {
  show('/app/customer-quality?complaintId=../private&organizationId=invalid');
  expect(await screen.findByText('客诉链接参数无效')).toBeVisible();
  expect(apiRequest).not.toHaveBeenCalled();
});
