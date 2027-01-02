import { base, id, org, item, permissions, preview, testContent, showContent, show, DetailWithHeader, writes, findDescription, selectDropdownOption } from './customer-ledger-test-setup';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { CustomerLedgerDetail } from './customer-ledger-detail';
import { CustomerLedgerEditor } from './customer-ledger-editor';
import { CustomerLedgerImportPanel } from './customer-ledger-import-panel';
import { CustomerLedgerMaintenance } from './customer-ledger-maintenance';

it('requires a selected customer and preserves long descriptions and multi-quantity input', async () => {
  const customer = { id, organization_id: org, code: 'C-1', name: '客户主数据名称', active: true, version: 1 };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => path.endsWith('/customers') ? Promise.resolve([customer]) : read(path, init));
  show();
  fireEvent.click(await screen.findByLabelText('人工登记客诉'));
  const dialog = screen.getByRole('dialog', { name: '人工登记客诉' });
  const editor = within(dialog);
  await waitFor(() => expect(dialog).toBeVisible());
  const select = editor.getByRole('combobox', { name: '客户' });
  fireEvent.mouseDown(select);
  fireEvent.change(select, { target: { value: '未建档客户' } });
  fireEvent.mouseDown(editor.getByLabelText('件数'));
  const description = `  ${'异'.repeat(2000)}  `;
  await fillRegistrationFacts(editor, description, '20');
  const register = editor.getByRole('button', { name: '登记' });
  fireEvent.click(register);
  expect(await editor.findByText('请选择有效客户')).toBeVisible();
  expect(writes()).toHaveLength(0);
  fireEvent.mouseDown(select);
  fireEvent.change(select, { target: { value: customer.code } });
  await selectDropdownOption(customer.name);
  fireEvent.click(register);
  await waitFor(() => expect(writes()).toHaveLength(1));
  const body = JSON.parse(String(writes()[0]?.[1]?.body));
  expect(body).toMatchObject({ customerId: id, fields: { complaintType: 'ZERO_KM', quantity: '20', defectDescription: description } });
  expect(body).not.toHaveProperty('severity');
});

async function fillRegistrationFacts(editor: ReturnType<typeof within>, description: string, quantity: string) {
  const component = editor.getByRole('combobox', { name: '组件号' });
  fireEvent.mouseDown(component);
  fireEvent.change(component, { target: { value: 'C001' } });
  await selectDropdownOption('C001 · 测试组件');
  fireEvent.change(editor.getByLabelText('件数'), { target: { value: quantity } });
  fireEvent.change(editor.getByLabelText('详细故障描述'), { target: { value: description } });
  const date = editor.getByLabelText('发生日期');
  fireEvent.mouseDown(date);
  fireEvent.focus(date);
  fireEvent.change(date, { target: { value: '2026-12-01' } });
  fireEvent.keyDown(date, { key: 'Enter' });
}

it('previews Chinese paste, explicitly selects a versioned supplement and reports actual results', async () => {
  show();
  fireEvent.click(await screen.findByLabelText('粘贴 / Excel 导入'));
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\t故障里程\n未知客户\t2\t异常2000' } });
  fireEvent.click(screen.getByLabelText('预览'));
  await screen.findByLabelText('第 2 行操作');
  fireEvent.change(screen.getByLabelText('第 2 行操作'), { target: { value: 'SUPPLEMENT' } });
  expect(screen.getByLabelText('继续，保留原文')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('第 2 行补充目标'), { target: { value: id } });
  fireEvent.click(screen.getByLabelText('第 2 行确认补充变更'));
  fireEvent.click(screen.getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes().some(([path]) => path.endsWith('/import/commit'))).toBe(true));
  const call = writes().find(([path]) => path.endsWith('/import/commit'))!;
  expect(JSON.parse(String(call[1]?.body))).toMatchObject({ mode: 'CONTINUE', rows: [{ action: 'SUPPLEMENT', targetId: id, expectedVersion: 1, fields: { mileage: '异常2000' } }] });
  expect(await screen.findByText(/实际新增 1/)).toBeVisible();
});
it('exposes detailed warning raw values on keyboard focus', async () => {
  show();
  const hint = await screen.findByLabelText('真实故障 待补正说明');
  fireEvent.focus(hint);
  expect(await screen.findByRole('tooltip')).toHaveTextContent('2000异常');
  expect(screen.getByRole('tooltip')).toHaveTextContent('故障里程');
});
it('keeps the edited draft and refreshes the expectedVersion after a conflict', async () => {
  let version = 1;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path === `${base}/${id}` && init?.method === 'PUT') { if (version === 1) { version = 2; throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409); } return { ...item, version: 3 }; }
    if (path === `${base}/${id}`) return { ...item, version };
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  fireEvent.click(await screen.findByLabelText('编辑登记'));
  fireEvent.change(screen.getByLabelText('详细故障描述', { selector: 'textarea' }), { target: { value: '保留草稿' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(screen.getByText(/已刷新服务器版本，草稿保留/)).toBeVisible(), { timeout: 5000 });
  expect(screen.getByLabelText('详细故障描述', { selector: 'textarea' })).toHaveValue('保留草稿');
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toMatchObject({ expectedVersion: 2, fields: { defectDescription: '保留草稿' } });
});
it.each([401, 403])('clears sensitive list/detail/draft on %s rather than leaving stale evidence', async status => {
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (init?.method === 'PUT') throw new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, status);
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  fireEvent.click(await screen.findByLabelText('编辑登记'));
  fireEvent.change(screen.getByLabelText('详细故障描述', { selector: 'textarea' }), { target: { value: '敏感草稿' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  expect(await screen.findByText(/访问已失效/)).toBeVisible();
  expect(screen.queryByDisplayValue('敏感草稿')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '真实故障' })).not.toBeInTheDocument();
});
it('does not allow a non-responsible feature holder to edit or close another engineer record', async () => {
  vi.mocked(getSession).mockResolvedValue({ userId: 'other', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:other`);
  show();
  fireEvent.click(await findDescription());
  const detail = await screen.findByRole('region', { name: '客诉详情' });
  expect(await within(detail).findByText('实际工程师', { exact: true })).toBeVisible();
  expect(screen.queryByRole('button', { name: '编辑登记' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '关闭台账' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '维护收件' })).not.toBeInTheDocument();
});
it('ignores an old scope detail that resolves after session change', async () => {
  let resolve!: (value: typeof item) => void;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => path === `${base}/${id}` ? new Promise(done => { resolve = done; }) : previous(path, init, options));
  show();
  fireEvent.click(await findDescription());
  await waitFor(() => expect(resolve).toBeDefined());
  vi.mocked(getSession).mockResolvedValue({ userId: 'other', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  act(() => useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:other`));
  await act(async () => { resolve(item); });
  expect(await findDescription()).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '客诉详情' })).not.toBeInTheDocument();
});

const assignedCandidates = [{ assignmentId: 'assignment', userId: 'user', fullName: '实际工程师', username: 'qe', positionName: '项目质量', departmentName: '质量' }];
it('keeps accepted CQE editing with responsibility assigned separately', async () => {
  const candidates = [{ ...assignedCandidates[0], projectQualified: false }, { ...assignedCandidates[0], assignmentId: 'project-assignment', userId: 'project-user', fullName: '项目工程师', projectQualified: true }];
  showContent(<DetailWithHeader record={item} candidates={candidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => item} />);
  await act(async () => { fireEvent.click(screen.getByLabelText('编辑登记')); });
  expect(screen.queryByLabelText('实际跟进质量工程师')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('调查情况'), { target: { value: '保留已接受责任的更新' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  const body = JSON.parse(String(writes()[0][1]?.body));
  expect(body.fields.investigation).toBe('保留已接受责任的更新');
  expect(body).not.toHaveProperty('qualityEngineerAssignmentId');
});

it.each(['FOLLOWING', 'CLOSED'] as const)('retains the owner while editing %s facts', async status => {
  const record = { ...item, status };
  showContent(<CustomerLedgerEditor record={record} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => record} />);
  expect(screen.queryByLabelText('实际跟进质量工程师')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('详细故障描述'), { target: { value: '允许正常补充事实' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ fields: { defectDescription: '允许正常补充事实' }, expectedVersion: 1 });
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).not.toHaveProperty('qualityEngineerAssignmentId');
});

function detailContent(record = item) {
  return <DetailWithHeader record={record} candidates={assignedCandidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => record} />;
}
it.each(['close', 'receiving'] as const)('discards only the confirmed local unknown %s attempt before starting the other action', async first => {
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => init?.method && writes().length === 1 ? Promise.reject(new TypeError('lost response')) : fallback(path, init, options));
  showContent(detailContent());
  fireEvent.click(screen.getByLabelText(first === 'close' ? '关闭台账' : '维护收件'));
  const label = first === 'close' ? '调查结论 / 关闭结果' : '快递单号';
  fireEvent.change(screen.getByLabelText(label), { target: { value: '原动作原文' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await screen.findByText(/保存结果未知/);
  await waitFor(() => expect(screen.getByText(/不会撤销服务端/)).toBeVisible(), { timeout: 5000 });
  const original = writes()[0]!;
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('继续编辑', { selector: 'button span' }));
  expect(screen.getByLabelText(label)).toHaveValue('原动作原文');
  expect(screen.getByLabelText(label)).toBeDisabled();
  expect(writes()).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('放弃修改并关闭', { selector: 'button span' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(writes()).toHaveLength(1);
  fireEvent.click(screen.getByLabelText(first === 'close' ? '维护收件' : '关闭台账'));
  const nextLabel = first === 'close' ? '快递单号' : '调查结论 / 关闭结果';
  expect(screen.getByLabelText(nextLabel)).toBeEnabled();
  fireEvent.change(screen.getByLabelText(nextLabel), { target: { value: '新动作原文' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  const next = writes()[1]!;
  expect(next[0]).toBe(`${base}/${id}/${first === 'close' ? 'receiving' : 'close'}`);
  expect(JSON.parse(String(next[1]?.body))).toEqual({ expectedVersion: 1, ...(first === 'close' ? { courierNumber: '新动作原文' } : { note: '新动作原文' }) });
  expect(next[1]?.headers).not.toEqual(original[1]?.headers);
}, 30000);

it.each(['close', 'receiving'] as const)('keeps the exact unknown %s attempt when retrying without confirmed discard', async action => {
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => init?.method && writes().length === 1 ? Promise.reject(new TypeError('lost response')) : fallback(path, init, options));
  showContent(detailContent());
  fireEvent.click(screen.getByLabelText(action === 'close' ? '关闭台账' : '维护收件'));
  fireEvent.change(screen.getByLabelText(action === 'close' ? '调查结论 / 关闭结果' : '快递单号'), { target: { value: '同一原文' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await screen.findByText(/保存结果未知/);
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1]).toEqual(writes()[0]);
});

it.each(['archived', 'legacy'] as const)('retains archived %s read/history but excludes edit, receiving, reopening and source upload', async mode => {
  const record = Object.assign({ ...item, status: 'CLOSED' as const }, mode === 'archived' ? { archived: true } : { legacyStatus: 'ARCHIVED' });
  showContent(detailContent(record));
  await waitFor(() => expect(screen.queryByLabelText('正在读取来源附件')).not.toBeInTheDocument());
  expect(screen.getByRole('region', { name: '客诉详情' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '更新记录' }));
  expect(screen.getByText('暂无更新记录')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: '基本信息' })).toBeVisible();
  for (const name of ['编辑登记', '维护收件', '恢复跟进', '关闭台账']) expect(screen.queryByLabelText(name)).not.toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: '客诉来源附件' })).queryByLabelText('选择附件')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it.each(['edit', 'close', 'receiving'] as const)('blocks an open %s dispatch if the source becomes archived while CSRF is pending', async action => {
  let resolve!: (token: string) => void;
  const view = showContent(detailContent());
  fireEvent.click(screen.getByLabelText(action === 'edit' ? '编辑登记' : action === 'close' ? '关闭台账' : '维护收件'));
  fireEvent.change(screen.getByLabelText(action === 'edit' ? '详细故障描述' : action === 'close' ? '调查结论 / 关闭结果' : '快递单号'), { target: { value: '归档前的本地输入' } });
  vi.mocked(csrfToken).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  fireEvent.click(screen.getByLabelText(action === 'edit' ? '保存台账' : '保存台账动作'));
  await waitFor(() => expect(csrfToken).toHaveBeenCalledTimes(1));
  view.rerender(testContent(detailContent(Object.assign({ ...item, version: 2 }, { archived: true }))));
  await act(async () => { resolve('late'); });
  expect(writes()).toHaveLength(0);
});

it('blocks an already open editor as soon as its source becomes archived', async () => {
  const view = showContent(detailContent());
  fireEvent.click(screen.getByLabelText('编辑登记'));
  fireEvent.change(screen.getByLabelText('详细故障描述'), { target: { value: '本地草稿' } });
  view.rerender(testContent(detailContent(Object.assign({ ...item, version: 2 }, { archived: true }))));
  expect(screen.queryByRole('dialog', { name: '编辑台账' })).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('keeps the closed receipt exception limited to courier and receipt without closed edit permission', async () => {
  showContent(<CustomerLedgerDetail record={{ ...item, status: 'CLOSED', returnRequired: true }} candidates={assignedCandidates} userId="user"
    permissions={permissions.filter(permission => !permission.endsWith(':closed-edit'))} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => undefined} />);
  fireEvent.click(screen.getByLabelText('维护收件'));
  const dialog = within(await screen.findByRole('dialog', { name: '维护收件' }));
  expect(dialog.getByRole('switch', { name: '是否涉及退件' })).toBeDisabled();
  expect(dialog.getByLabelText('故障件退库日期')).toBeDisabled();
  expect(dialog.getByLabelText('收件日期')).toBeEnabled();
  fireEvent.change(dialog.getByLabelText('快递单号'), { target: { value: 'YTO-1' } });
  fireEvent.click(dialog.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, courierNumber: 'YTO-1' });
});

it('keeps ordinary CLOSED records editable with closed-edit and leaves reopening available', async () => {
  showContent(detailContent(Object.assign({ ...item, status: 'CLOSED' as const }, { archived: false })));
  expect(screen.getByLabelText('恢复跟进')).toBeEnabled();
  expect(screen.getByLabelText('维护收件')).toBeEnabled();
  fireEvent.click(screen.getByLabelText('编辑登记'));
  fireEvent.change(screen.getByLabelText('详细故障描述'), { target: { value: '关闭后补充的事实' } });
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, fields: { defectDescription: '关闭后补充的事实' } });
});

it('uses CAS after a local unknown discard instead of undoing or replaying the original server action', async () => {
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => {
    if (init?.method && writes().length === 1) throw new TypeError('lost close response');
    if (init?.method && writes().length === 2) throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409);
    return fallback(path, init, options);
  });
  const latest = { ...item, status: 'CLOSED' as const, version: 2 };
  const refresh = vi.fn().mockResolvedValue(latest);
  showContent(<CustomerLedgerDetail record={item} candidates={assignedCandidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={refresh} />);
  fireEvent.click(screen.getByLabelText('关闭台账'));
  fireEvent.change(screen.getByLabelText('调查结论 / 关闭结果'), { target: { value: '服务端可能已经关闭' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await screen.findByText(/保存结果未知/);
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('放弃修改并关闭', { selector: 'button span' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getByLabelText('维护收件'));
  fireEvent.change(screen.getByLabelText('快递单号'), { target: { value: '新收件原文' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await screen.findByText(/已刷新服务器版本，草稿保留/);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('快递单号')).toHaveValue('新收件原文');
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(3));
  expect(writes().map(([path]) => path)).toEqual([`${base}/${id}/close`, `${base}/${id}/receiving`, `${base}/${id}/receiving`]);
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 1, courierNumber: '新收件原文' });
  expect(JSON.parse(String(writes()[2]?.[1]?.body))).toEqual({ expectedVersion: 2, courierNumber: '新收件原文' });
});

it('maintains only courier and received date, with no fabricated received quantity or date', async () => {
  showContent(detailContent());
  fireEvent.click(screen.getByLabelText('维护收件'));
  expect(screen.getByLabelText('收件日期')).toHaveValue('');
  expect(screen.queryByLabelText('实收数量')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('快递单号'), { target: { value: 'SF123' } });
  fireEvent.change(screen.getByLabelText('收件日期'), { target: { value: '2026-10-27' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]?.[0]).toBe(`${base}/${id}/receiving`);
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, courierNumber: 'SF123', receivedOn: '2026-10-27' });
});
it.each([['FOLLOWING', '关闭台账', '调查结论 / 关闭结果', 'close'], ['CLOSED', '恢复跟进', '恢复原因', 'reopen']] as const)('keeps %s ledger action separate from 8D', async (status, button, label, endpoint) => {
  showContent(detailContent({ ...item, status }));
  fireEvent.click(screen.getByLabelText(button));
  expect(screen.getByLabelText('保存台账动作')).toBeDisabled();
  fireEvent.change(screen.getByLabelText(label), { target: { value: '  实际结论或原因  ' } });
  fireEvent.click(screen.getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]?.[0]).toBe(`${base}/${id}/${endpoint}`);
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, note: '  实际结论或原因  ' });
});
it('does not grant close or edit from a stale engineer assignment flagged by the server', () => {
  showContent(detailContent({ ...item, warnings: [{ field: 'qualityEngineerId', code: 'ENGINEER_NO_LONGER_ELIGIBLE' }] }));
  expect(screen.queryByLabelText('编辑登记')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('关闭台账')).not.toBeInTheDocument();
});
it('protects manual raw input on cancel and only discards after explicit confirmation', async () => {
  const close = vi.fn();
  showContent(<CustomerLedgerEditor onDenied={vi.fn()} onSaved={vi.fn()} onClose={close} refreshDetail={async () => undefined} />);
  fireEvent.change(screen.getByLabelText('详细故障描述'), { target: { value: '  未保存原文  ' } });
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('继续编辑', { selector: 'button span' }));
  expect(screen.getByLabelText('详细故障描述')).toHaveValue('  未保存原文  ');
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
  fireEvent.click(await screen.findByText('放弃修改并关闭', { selector: 'button span' }));
  expect(close).toHaveBeenCalledTimes(1);
});
it('searches existing customers and saves the selected identity with the FA switch', async () => {
  const customer = { id, organization_id: org, code: 'C-1', name: '客户主数据名称', active: true, version: 1 };
  showContent(<CustomerLedgerEditor canToggleAnalysis customers={[customer]} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => undefined} />);
  await waitFor(() => expect(screen.getByRole('dialog', { name: '人工登记客诉' })).toBeVisible());
  const select = screen.getByLabelText('客户');
  fireEvent.mouseDown(select);
  fireEvent.change(select, { target: { value: 'C-1' } });
  await selectDropdownOption(customer.name);
  expect(screen.queryByLabelText('关联客户主数据')).not.toBeInTheDocument();
  await fillRegistrationFacts(within(screen.getByRole('dialog', { name: '人工登记客诉' })), '匹配客户的故障', '1');
  const control = screen.getByRole('switch', { name: '是否启动客诉解析' });
  expect(control).not.toBeChecked();
  fireEvent.click(control);
  expect(control).toBeChecked();
  fireEvent.mouseDown(screen.getByRole('combobox', { name: 'FAE 解析人员' }));
  await selectDropdownOption('解析工程师 / 质量');
  const due = screen.getByLabelText('要求完成日期');
  fireEvent.mouseDown(due); fireEvent.focus(due);
  fireEvent.change(due, { target: { value: '2026-12-30' } });
  fireEvent.keyDown(due, { key: 'Enter' });
  fireEvent.click(screen.getByLabelText('登记'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ customerId: id, returnRequired: true, faOpen: true, analysisUserId: 'user', analysisDueOn: '2026-12-30', fields: { customerName: customer.name } });
});
it('edits the customer association without overwriting an imported customer cell', async () => {
  const customer = { id, organization_id: org, code: 'C-1', name: '客户主数据名称', active: true, version: 1 };
  const record = { ...item, customerId: null, raw: { ...item.raw, customerName: '  客户原文  ' } };
  showContent(<CustomerLedgerEditor record={record} customers={[customer]} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => record} />);
  await waitFor(() => expect(screen.getByRole('dialog', { name: '编辑台账' })).toBeVisible());
  const select = screen.getByLabelText('客户');
  fireEvent.mouseDown(select);
  fireEvent.change(select, { target: { value: customer.code } });
  await selectDropdownOption(customer.name);
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ customerId: id, fields: {} });
  expect(JSON.parse(String(writes()[0]?.[1]?.body)).fields).toEqual({});
});

it('shows the matched customer from import preview and preserves the raw name when opting out', async () => {
  const customer = { id, organization_id: org, code: 'C-1', name: '客户主数据名称', active: true, version: 1 };
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => path.endsWith('/import/preview')
    ? Promise.resolve({ ...preview, items: [{ ...preview.items[0], customerId: id }] }) : previous(path, init, options));
  showContent(<CustomerLedgerImportPanel existing={[]} customers={[customer]} onDenied={vi.fn()} onClose={vi.fn()} onCommitted={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n  C-1  \t2' } });
  fireEvent.click(screen.getByLabelText('预览'));
  const selection = await screen.findByLabelText('第 2 行关联客户');
  expect(selection).toHaveDisplayValue('自动匹配：C-1 · 客户主数据名称');
  fireEvent.change(selection, { target: { value: '' } });
  fireEvent.click(screen.getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body)).rows[0]).toMatchObject({ customerId: null, fields: { customerName: '  C-1  ' } });
});
it.each(['CANCEL', 'SKIP_ERRORS'] as const)('sends explicit %s choice without turning warnings into fake success', async mode => {
  showContent(<CustomerLedgerImportPanel existing={[]} onDenied={vi.fn()} onClose={vi.fn()} onCommitted={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n未知客户\t错误原文' } });
  fireEvent.click(screen.getByLabelText('预览'));
  await screen.findByLabelText('第 2 行操作');
  fireEvent.click(screen.getByLabelText(mode === 'CANCEL' ? '取消本次导入' : '跳过错误行'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toMatchObject({ mode });
  expect(writes()[1]?.[0]).toBe(`${base}/import/commit`);
});
it('retains a failed supplement raw row and refreshes its target version instead of retrying successful rows', async () => {
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.endsWith('/import/commit')) return { ...preview, items: [{ ...preview.items[0], outcome: 'FAILED', errorCode: 'CONCURRENCY_CONFLICT' }], created: 0, failed: 1 };
    if (path === `${base}/${id}`) return { ...item, version: 8 };
    return previous(path, init, options);
  });
  showContent(<CustomerLedgerImportPanel existing={[item]} onDenied={vi.fn()} onClose={vi.fn()} onCommitted={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n  原客户  \t异常件数' } });
  fireEvent.click(screen.getByLabelText('预览'));
  await screen.findByLabelText('第 2 行操作');
  fireEvent.change(screen.getByLabelText('第 2 行操作'), { target: { value: 'SUPPLEMENT' } });
  fireEvent.change(screen.getByLabelText('第 2 行补充目标'), { target: { value: id } });
  fireEvent.click(screen.getByLabelText('第 2 行确认补充变更'));
  fireEvent.click(screen.getByLabelText('继续，保留原文'));
  fireEvent.click(await screen.findByText('保留失败行并刷新版本，重新预览', { selector: 'button span' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(`${base}/${id}`, expect.anything()));
  await waitFor(() => expect(screen.getByLabelText('预览')).toBeEnabled());
  fireEvent.click(screen.getByLabelText('预览'));
  await screen.findByLabelText('第 2 行操作');
  const lastPreview = writes().filter(([path]) => path.endsWith('/import/preview')).at(-1)!;
  expect(JSON.parse(String(lastPreview[1]?.body))).toMatchObject({ rows: [{ fields: { customerName: '  原客户  ', quantity: '异常件数' }, targetId: id, expectedVersion: 8 }] });
  expect(screen.getByLabelText('第 2 行确认补充变更')).not.toBeChecked();
});

it('rebases an edit onto fresh concurrent facts and sends only the local diff, not old quantity or protected investigation', async () => {
  const original = { ...item, raw: { ...item.raw, defectDescription: '原故障', investigation: '已有调查' } };
  const latest = { ...original, version: 2, raw: { ...original.raw, quantity: '3', productModel: '服务器新增型号' }, normalized: { ...original.normalized, quantity: 3 } };
  vi.mocked(apiRequest).mockRejectedValueOnce(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409)).mockResolvedValueOnce({ ...latest, version: 3 });
  showContent(<CustomerLedgerEditor record={original} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = screen.getByRole('dialog', { name: '编辑台账' });
  fireEvent.change(within(dialog).getByLabelText('详细故障描述'), { target: { value: '  本地故障  ' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  await waitFor(() => expect(within(dialog).getByLabelText('件数')).toHaveValue('3'));
  expect(within(dialog).queryByLabelText('产品型号')).not.toBeInTheDocument();
  expect(within(dialog).getByLabelText('详细故障描述')).toHaveValue('  本地故障  ');
  expect(JSON.parse(String(writes()[0]?.[1]?.body)).fields).toEqual({ defectDescription: '  本地故障  ' });
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, fields: { defectDescription: '  本地故障  ' } });
});

it('keeps an edited VIN recoverable when the server switches the complaint type', async () => {
  const original = { ...item, raw: { complaintType: 'AFTER_SALES', vin: '原VIN' } };
  const latest = { ...original, version: 2, raw: { ...original.raw, complaintType: 'ZERO_KM' } };
  vi.mocked(apiRequest).mockRejectedValueOnce(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409)).mockResolvedValueOnce({ ...latest, version: 3 });
  showContent(<CustomerLedgerEditor record={original} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = within(screen.getByRole('dialog', { name: '编辑台账' }));
  fireEvent.change(dialog.getByLabelText('VIN'), { target: { value: '本地VIN' } });
  fireEvent.click(dialog.getByLabelText('保存台账'));
  const confirmation = await dialog.findByLabelText('确认保留本地冲突值');
  expect(dialog.getByLabelText('保存台账')).toBeDisabled();
  expect(dialog.getByLabelText('VIN')).toHaveValue('本地VIN');
  fireEvent.click(confirmation);
  fireEvent.click(dialog.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body)).fields).toEqual({ complaintType: 'AFTER_SALES', vin: '本地VIN' });
});

it.each([
  ['CONCURRENCY_CONFLICT', false],
  ['CUSTOMER_LEDGER_PROJECT_MISMATCH', false],
  ['CUSTOMER_LEDGER_PROJECT_MISMATCH', true],
] as const)('recovers a newly mapped project after %s (local component change: %s)', async (errorCode, localComponentChange) => {
  const original = { ...item, raw: { complaintType: 'AFTER_SALES', componentCode: 'PENDING' } };
  const version = errorCode === 'CONCURRENCY_CONFLICT' ? 2 : 1;
  const latest = { ...original, version, raw: { ...original.raw, componentCode: version === 2 ? 'MAPPED' : 'PENDING' }, mapping: localComponentChange ? null : {
    outcome: 'matched', project: { status: 'ACTIVE', code: 'PROJECT-B', stage: 'MASS_PRODUCTION' },
  } as NonNullable<typeof item.mapping> };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  let updateCount = 0;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.includes('/project-options?')) return { exactMatch: true, items: path.includes('search=PROJECT-A') ? [{ code: 'PROJECT-A', name: '项目 A', projectCode: 'PROJECT-A', stage: 'MASS_PRODUCTION' }] : [] };
    if (path.includes('/component-options?')) return { exactMatch: true, items: path.includes('search=LOCAL') ? [{ code: 'LOCAL', name: '本地组件', projectCode: updateCount ? 'PROJECT-B' : null, stage: null }] : [] };
    if (init?.method === 'PUT' && ++updateCount === 1) throw new ApiError({ code: errorCode, message: '' }, 409);
    return read(path, init, options);
  });
  showContent(<CustomerLedgerEditor record={original} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = within(screen.getByRole('dialog', { name: '编辑台账' }));
  async function chooseMasterOption(label: string, search: string, option: string) {
    const field = dialog.getByRole('combobox', { name: label });
    act(() => field.focus());
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveAttribute('aria-expanded', 'true');
    fireEvent.change(field, { target: { value: search } });
    const choice = await waitFor(() => {
      const list = document.getElementById(field.getAttribute('aria-controls') ?? '');
      if (!list) throw new Error(`未找到${label}下拉选项`);
      const match = within(list).getByRole('option', { name: option });
      expect(match).toBeVisible();
      return match;
    }, { timeout: 5000 });
    fireEvent.click(choice);
  }
  if (localComponentChange) await chooseMasterOption('组件号', 'LOCAL', 'LOCAL · 本地组件');
  await chooseMasterOption('项目号', 'PROJECT-A', 'PROJECT-A · 项目 A');
  fireEvent.change(dialog.getByLabelText('详细故障描述'), { target: { value: '保留其他修改' } });
  fireEvent.click(dialog.getByLabelText('保存台账'));
  const adopt = await dialog.findByRole('button', { name: '采用组件映射项目' });
  expect(dialog.getByLabelText('项目号')).toHaveValue('PROJECT-B');
  expect(dialog.getByLabelText('保存台账')).toBeDisabled();
  fireEvent.click(adopt);
  fireEvent.click(dialog.getByLabelText('保存台账'));
  await waitFor(() => expect(updateCount).toBe(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: version, fields: { defectDescription: '保留其他修改', ...(localComponentChange ? { componentCode: 'LOCAL' } : {}) } });
}, 60000);

it('shows original, server and local values for an actual edit conflict and requires explicit confirmation', async () => {
  const original = { ...item, raw: { ...item.raw, defectDescription: '原故障' } };
  const latest = { ...original, version: 2, raw: { ...original.raw, defectDescription: '服务器故障' } };
  vi.mocked(apiRequest).mockRejectedValueOnce(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409)).mockResolvedValueOnce({ ...latest, version: 3 });
  showContent(<CustomerLedgerEditor record={original} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = screen.getByRole('dialog', { name: '编辑台账' });
  fireEvent.change(within(dialog).getByLabelText('详细故障描述'), { target: { value: '本地故障' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  const conflict = await within(dialog).findByRole('region', { name: '字段冲突核对' });
  expect(conflict).toHaveTextContent('原：原故障');
  expect(conflict).toHaveTextContent('服务器：服务器故障');
  expect(conflict).toHaveTextContent('本地：本地故障');
  expect(within(dialog).getByLabelText('保存台账')).toBeDisabled();
  expect(writes()).toHaveLength(1);
  fireEvent.click(within(conflict).getByLabelText('确认保留本地冲突值'));
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toMatchObject({ expectedVersion: 2, fields: { defectDescription: '本地故障' } });
});

it('shows known customer names and an explicit fallback for an unresolved server choice during a conflict', async () => {
  const originalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const serverId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const localId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const original = { ...item, customerId: originalId };
  const latest = { ...original, customerId: serverId, version: 2, normalized: { ...item.normalized, customerName: null } };
  const customers = [{ id: originalId, code: 'C-A', name: '原合作客户' }, { id: localId, code: 'C-C', name: '拟关联客户' }]
    .map(customer => ({ ...customer, organization_id: org, active: true, version: 1 }));
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  let attempts = 0;
  vi.mocked(apiRequest).mockImplementation((path, init, options) => {
    if (init?.method !== 'PUT') return fallback(path, init, options);
    if (++attempts === 1) return Promise.reject(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409));
    return Promise.resolve({ ...latest, version: 3, customerId: localId });
  });
  showContent(<CustomerLedgerEditor record={original} customers={customers} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = within(await screen.findByRole('dialog', { name: '编辑台账' }));
  fireEvent.mouseDown(dialog.getByLabelText('客户'));
  fireEvent.change(dialog.getByLabelText('客户'), { target: { value: 'C-C' } });
  await selectDropdownOption('拟关联客户');
  fireEvent.click(dialog.getByLabelText('保存台账'));
  const conflict = await dialog.findByRole('region', { name: '字段冲突核对' });
  expect(conflict).toHaveTextContent('原：原合作客户');
  expect(conflict).toHaveTextContent('服务器：服务器选项名称不可用');
  expect(conflict).toHaveTextContent('本地：拟关联客户');
  for (const value of [originalId, serverId, localId]) expect(conflict).not.toHaveTextContent(value);
  expect(dialog.getByLabelText('保存台账')).toBeDisabled();
  fireEvent.click(within(conflict).getByLabelText('确认保留本地冲突值'));
  fireEvent.click(dialog.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, fields: {}, customerId: localId });
});

it.each([
  ['analysisUserId', '人员', 'ANALYSIS', 'personnel', 'FAE 解析人员', 'analysisUserName'],
  ['supplierProfileId', '供应商', 'ANALYSIS', 'suppliers', '供应商', 'supplierName'],
  ['responsibleDepartmentId', '部门', 'RESPONSIBILITY', 'departments', '责任部门', 'responsibleDepartmentName'],
] as const)('shows the selected %s name during maintenance conflict review', async (field, type, stage, kind, inputLabel, nameField) => {
  const beforeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const serverId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const localId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const maintenance = { analysisUserId: null, analysisUserName: null, analysisNotes: null, analysisCompletedOn: null, materialCode: null,
    materialName: null, supplierProfileId: null, supplierName: null, dispositionNote: null };
  const original = { ...item, maintenance: { ...maintenance, [field]: beforeId, [nameField]: '原' + type } };
  const latest = { ...original, version: 2, maintenance: { ...maintenance, [field]: serverId, [nameField]: '服务器' + type } };
  const options = [{ id: beforeId, label: '原' + type }, { id: localId, label: '新选' + type }];
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  let attempts = 0;
  vi.mocked(apiRequest).mockImplementation((path, init, config) => {
    if (path.includes('/business-people/candidates')) return Promise.resolve({ items: options.map(option => ({ userId: option.id, name: option.label, departments: [] })), total: 2 });
    if (path.includes('/maintenance-options?kind=' + kind)) return Promise.resolve({ items: path.includes('selectedId=') ? options.filter(option => path.includes(option.id)) : options, total: options.length });
    if (init?.method !== 'PUT') return fallback(path, init, config);
    if (++attempts === 1) return Promise.reject(new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409));
    return Promise.resolve({ ...latest, version: 3 });
  });
  showContent(<CustomerLedgerMaintenance record={original} stage={stage} allowed pending={false} canDispatch={() => true}
    onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => latest} />);
  const dialog = within(await screen.findByRole('dialog'));
  fireEvent.mouseDown(dialog.getByLabelText(inputLabel, { selector: 'input' }));
  await selectDropdownOption('新选' + type);
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  const conflict = await dialog.findByRole('region', { name: '字段冲突核对' });
  expect(conflict).toHaveTextContent('原：原' + type);
  expect(conflict).toHaveTextContent('服务器：服务器' + type);
  expect(conflict).toHaveTextContent('本地：新选' + type);
  for (const value of [beforeId, serverId, localId]) expect(conflict).not.toHaveTextContent(value);
  fireEvent.click(within(conflict).getByLabelText('确认保留本地冲突值'));
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, stage, [field]: localId });
});

it('rebases receiving onto the latest untouched date and sends only the changed courier', async () => {
  const original = { ...item, courierNumber: '原单号', receivedOn: '2026-10-25' };
  const latest = { ...original, version: 2, receivedOn: '2026-10-27' };
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  let receivingWrites = 0;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path === `${base}/${id}/receiving` && init?.method === 'PUT') {
      if (++receivingWrites === 1) throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409);
      return { ...latest, version: 3 };
    }
    return fallback(path, init, options);
  });
  showContent(<CustomerLedgerDetail record={original} candidates={assignedCandidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => latest} />);
  fireEvent.click(screen.getByLabelText('维护收件'));
  const dialog = screen.getByRole('dialog', { name: '维护收件' });
  fireEvent.change(within(dialog).getByLabelText('快递单号'), { target: { value: '本地单号' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账动作'));
  await waitFor(() => expect(within(dialog).getByLabelText('收件日期')).toHaveValue('2026-10-27'));
  expect(within(dialog).getByLabelText('快递单号')).toHaveValue('本地单号');
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, courierNumber: '本地单号' });
  fireEvent.click(within(dialog).getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, courierNumber: '本地单号' });
});

it('requires confirmation of a same-field receiving conflict instead of blindly advancing the version', async () => {
  const original = { ...item, courierNumber: '原单号' };
  const latest = { ...original, version: 2, courierNumber: '服务器单号' };
  const fallback = vi.mocked(apiRequest).getMockImplementation()!;
  let receivingWrites = 0;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path === `${base}/${id}/receiving` && init?.method === 'PUT') {
      if (++receivingWrites === 1) throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '' }, 409);
      return { ...latest, version: 3 };
    }
    return fallback(path, init, options);
  });
  showContent(<CustomerLedgerDetail record={original} candidates={assignedCandidates} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => latest} />);
  fireEvent.click(screen.getByLabelText('维护收件'));
  const dialog = screen.getByRole('dialog', { name: '维护收件' });
  fireEvent.change(within(dialog).getByLabelText('快递单号'), { target: { value: '本地单号' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账动作'));
  const conflict = await within(dialog).findByRole('region', { name: '字段冲突核对' });
  expect(conflict).toHaveTextContent('原：原单号');
  expect(conflict).toHaveTextContent('服务器：服务器单号');
  expect(conflict).toHaveTextContent('本地：本地单号');
  expect(within(dialog).getByLabelText('保存台账动作')).toBeDisabled();
  fireEvent.click(within(conflict).getByLabelText('确认保留本地冲突值'));
  fireEvent.click(within(dialog).getByLabelText('保存台账动作'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body))).toEqual({ expectedVersion: 2, courierNumber: '本地单号' });
});

it('sends imported additions without an engineer choice', async () => {
  show();
  fireEvent.click(await screen.findByLabelText('粘贴 / Excel 导入'));
  const dialog = screen.getByRole('dialog', { name: '粘贴 / Excel 导入' });
  fireEvent.change(within(dialog).getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n  人工行  \t2\n  待分配行  \t\n  映射行  \t' } });
  fireEvent.click(within(dialog).getByLabelText('预览'));
  await within(dialog).findByLabelText('第 2 行操作');
  expect(within(dialog).queryByLabelText(/实际跟进质量工程师/)).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  const rows = JSON.parse(String(writes()[1]?.[1]?.body)).rows;
  expect(rows).toEqual([
    { rowNumber: 2, action: 'ADD', fields: { customerName: '  人工行  ', quantity: '2' } },
    { rowNumber: 3, action: 'ADD', fields: { customerName: '  待分配行  ', quantity: '' } },
    { rowNumber: 4, action: 'ADD', fields: { customerName: '  映射行  ', quantity: '' } },
  ]);
});

it('keeps engineer responsibility outside SUPPLEMENT preview and commit', async () => {
  show();
  fireEvent.click(await screen.findByLabelText('粘贴 / Excel 导入'));
  const dialog = screen.getByRole('dialog', { name: '粘贴 / Excel 导入' });
  fireEvent.change(within(dialog).getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n  原文  \t2' } });
  fireEvent.click(within(dialog).getByLabelText('预览'));
  fireEvent.change(await within(dialog).findByLabelText('第 2 行操作'), { target: { value: 'SUPPLEMENT' } });
  expect(within(dialog).queryByLabelText('第 2 行实际跟进质量工程师')).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByLabelText('预览'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body)).rows[0]).not.toHaveProperty('qualityEngineerAssignmentId');
  fireEvent.change(await within(dialog).findByLabelText('第 2 行补充目标'), { target: { value: id } });
  fireEvent.click(within(dialog).getByLabelText('第 2 行确认补充变更'));
  fireEvent.click(within(dialog).getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes()).toHaveLength(3));
  const row = JSON.parse(String(writes()[2]?.[1]?.body)).rows[0];
  expect(row).toMatchObject({ action: 'SUPPLEMENT', targetId: id, expectedVersion: 1, fields: { customerName: '  原文  ', quantity: '2' } });
  expect(row).not.toHaveProperty('qualityEngineerAssignmentId');
  expect(row.fields).not.toHaveProperty('investigation');
});

it.each(['changed', 'unresolved', 'unchanged', 'empty'] as const)('F1QUALITY2P2 confirms only an effective %s customer association when ADD becomes SUPPLEMENT', async mode => {
  const customerA = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', organization_id: org, code: 'C-A', name: '原关联客户', active: true, version: 1 };
  const customerB = { ...customerA, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', code: 'C-B', name: '新关联客户' };
  const oldId = mode === 'unresolved' ? 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' : customerA.id;
  const target = { ...item, customerId: oldId };
  showContent(<CustomerLedgerImportPanel existing={[target]} customers={[customerA, customerB]} onDenied={vi.fn()} onClose={vi.fn()} onCommitted={vi.fn()} />);
  fireEvent.change(screen.getByLabelText('中文 TSV 粘贴'), { target: { value: '客户\t件数\n来源原文\t2' } });
  fireEvent.click(screen.getByLabelText('预览'));
  const selected = mode === 'empty' ? '' : mode === 'unchanged' ? customerA.id : customerB.id;
  fireEvent.change(await screen.findByLabelText('第 2 行关联客户'), { target: { value: selected } });
  fireEvent.change(screen.getByLabelText('第 2 行操作'), { target: { value: 'SUPPLEMENT' } });
  fireEvent.change(screen.getByLabelText('第 2 行补充目标'), { target: { value: id } });
  const changes = screen.getByText(/核对具体变更/).closest('details')!;
  if (mode === 'changed' || mode === 'unresolved') {
    expect(changes).toHaveTextContent(`客户主数据关联原：${mode === 'unresolved' ? '已关联，客户名称不可用' : 'C-A · 原关联客户'} → 补充：C-B · 新关联客户`);
  } else expect(within(changes).queryByText('客户主数据关联')).not.toBeInTheDocument();
  expect(screen.getByLabelText('继续，保留原文')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('第 2 行确认补充变更'));
  fireEvent.change(screen.getByLabelText('第 2 行关联客户'), { target: { value: customerA.id } });
  expect(screen.getByLabelText('第 2 行确认补充变更')).not.toBeChecked();
  expect(screen.getByLabelText('继续，保留原文')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('第 2 行关联客户'), { target: { value: selected } });
  fireEvent.click(screen.getByLabelText('第 2 行确认补充变更'));
  fireEvent.click(screen.getByLabelText('继续，保留原文'));
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(JSON.parse(String(writes()[1]?.[1]?.body)).rows[0]).toMatchObject({ action: 'SUPPLEMENT', targetId: id, customerId: selected || null, fields: { customerName: '来源原文', quantity: '2' } });
});

async function findRetryButton(label: string) {
  const button = (await screen.findByText(label, { selector: 'button > span' })).closest('button')!;
  expect(button).toHaveAccessibleName(label);
  expect(button).toBeVisible();
  return button;
}

it.each([['candidates', '客诉责任工程师'], ['customers', '客户']] as const)('retries a failed on-demand %s lookup without replacing the detail or reloading successful resources', async (resource, label) => {
  let failed = false;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.includes(`/${resource}`) && !failed) { failed = true; throw new ApiError({ code: 'SERVICE_UNAVAILABLE', message: '' }, 503); }
    if (path.includes('/customers')) return [{ id, organization_id: org, code: 'C-RETRY', name: '重试读取的客户', active: true, version: 1 }];
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  const detail = await screen.findByRole('region', { name: '客诉详情' });
  const retry = await findRetryButton(`重试${label}选项`);
  const sibling = resource === 'customers' ? 'candidates' : 'customers';
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.endsWith(`/${sibling}`))).toHaveLength(1));
  if (resource === 'candidates') expect(screen.queryByLabelText('编辑登记')).not.toBeInTheDocument();
  const detailReads = vi.mocked(apiRequest).mock.calls.filter(([path]) => path === `${base}/${id}`).length;
  fireEvent.click(retry);
  expect(await screen.findByLabelText('编辑登记')).toBeVisible();
  expect(screen.getByLabelText('关闭台账')).toBeVisible();
  await waitFor(() => expect(screen.queryByText(`重试${label}选项`, { selector: 'button > span' })).not.toBeInTheDocument());
  expect(screen.getByRole('region', { name: '客诉详情' })).toBe(detail);
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.endsWith(`/${resource}`))).toHaveLength(2);
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.endsWith(`/${sibling}`))).toHaveLength(1);
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path === `${base}/${id}`)).toHaveLength(detailReads);
  expect(vi.mocked(apiRequest).mock.calls.filter(([path]) => path.includes('/my-permissions'))).toHaveLength(1);
  expect(writes()).toHaveLength(0);
}, 60000);

it.each([401, 403])('clears ledger and detail when an on-demand lookup retry returns %s', async status => {
  let candidateReads = 0;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.endsWith('/candidates')) {
      if (++candidateReads === 1) throw new Error('候选人员读取失败');
      throw new ApiError({ code: status === 401 ? 'AUTH_SESSION_REQUIRED' : 'FEATURE_PERMISSION_DENIED', message: '' }, status);
    }
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  expect(await screen.findByRole('region', { name: '客诉详情' })).toBeVisible();
  fireEvent.click(await findRetryButton('重试客诉责任工程师选项'));
  expect(await screen.findByText(/访问已失效/)).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '客诉详情' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '真实故障' })).not.toBeInTheDocument();
  expect(candidateReads).toBe(2);
  expect(screen.queryByLabelText('编辑登记')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('关闭台账')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('aborts an on-demand lookup retry on scope change and ignores its late denial', async () => {
  let candidateReads = 0;
  let reject!: (cause: unknown) => void; let signal: AbortSignal | undefined;
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init, options) => {
    if (path.endsWith('/candidates')) {
      if (++candidateReads === 1) throw new Error('候选人员读取失败');
      signal = init?.signal ?? undefined;
      return new Promise((_resolve, fail) => { reject = fail; });
    }
    return previous(path, init, options);
  });
  show();
  fireEvent.click(await findDescription());
  fireEvent.click(await findRetryButton('重试客诉责任工程师选项'));
  await waitFor(() => expect(reject).toBeDefined());
  vi.mocked(getSession).mockResolvedValue({ userId: 'other', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  act(() => useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:other`));
  expect(await findDescription()).toBeVisible();
  expect(signal?.aborted).toBe(true);
  await act(async () => { reject(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403)); });
  expect(screen.queryByText(/访问已失效/)).not.toBeInTheDocument();
  expect(await findDescription()).toBeVisible();
});

it('lets the corresponding QE edit investigation while FOLLOWING without requiring or forcing closure', async () => {
  showContent(detailContent());
  fireEvent.click(screen.getByLabelText('编辑登记'));
  const dialog = screen.getByRole('dialog', { name: '编辑台账' });
  const investigation = within(dialog).getByLabelText('调查情况');
  expect(investigation).not.toBeRequired();
  fireEvent.change(investigation, { target: { value: '  跟进中的实际调查  ' } });
  fireEvent.click(within(dialog).getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]?.[0]).toBe(`${base}/${id}`);
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toEqual({ expectedVersion: 1, fields: { investigation: '  跟进中的实际调查  ' } });
});

it('does not expose investigation at registration or replay a protected original field from registrar fact edits', async () => {
  const view = showContent(<CustomerLedgerEditor onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => undefined} />);
  const create = screen.getByRole('dialog', { name: '人工登记客诉' });
  expect(within(create).queryByLabelText('调查情况')).not.toBeInTheDocument();
  view.unmount();
  showContent(detailContent({ ...item, qualityEngineerId: null, qualityEngineerAssignmentId: null, qualityEngineerSource: null, raw: { ...item.raw, investigation: '保留的历史调查' } }));
  fireEvent.click(screen.getByLabelText('编辑登记'));
  const edit = screen.getByRole('dialog', { name: '编辑台账' });
  expect(within(edit).queryByLabelText('调查情况')).not.toBeInTheDocument();
  fireEvent.change(within(edit).getByLabelText('件数'), { target: { value: '4' } });
  fireEvent.click(within(edit).getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body)).fields).toEqual({ quantity: '4' });
});
