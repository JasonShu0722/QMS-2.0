import { base, id, org, item, permissions, testContent, showContent, show, DetailWithHeader, writes, findDescription, selectDropdownOption } from './customer-ledger-test-setup';
import { fireEvent, isInaccessible, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from '../../api/client';
import { CustomerQualityPage } from './CustomerQualityPage';
import { CustomerFailureMaterials } from './CustomerFailureMaterials';
import { CustomerLedgerEditor } from './customer-ledger-editor';

it('loads the first ledger page without eagerly loading customer or engineer picks', async () => {
  show();
  expect(await findDescription()).toBeVisible();
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('/candidates') || path.includes('/customers'))).toBe(false);
  expect(screen.queryByText('重试候选人员与客户')).not.toBeInTheDocument();
});

async function filterButton(name: string) {
  // The table also renders hidden copies of column headings for layout.
  const buttons = (await screen.findAllByLabelText(name, { selector: 'button' })).filter(node => !isInaccessible(node));
  expect(buttons).toHaveLength(1);
  const button = buttons[0]!;
  expect(button).toBeVisible();
  expect(button).toHaveAccessibleName(name);
  return button;
}

it('shares complaint type between column filters and shortcut views and queries the displayed fields', async () => {
  show();
  await findDescription();
  const currentQuery = () => new URL(vi.mocked(apiRequest).mock.calls.filter(([path, init]) => path.startsWith(base + '?') && !init?.method).at(-1)![0], 'http://localhost').searchParams;
  fireEvent.click(await filterButton('零公里'));
  await waitFor(() => expect(currentQuery().get('complaintType')).toBe('ZERO_KM'));
  fireEvent.click(await filterButton('按客诉类型筛选'));
  const type = await screen.findByLabelText('筛选客诉类型');
  expect(type).toHaveValue('ZERO_KM');
  fireEvent.change(type, { target: { value: 'AFTER_SALES' } });
  fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(currentQuery().get('complaintType')).toBe('AFTER_SALES'));
  expect(await filterButton('售后')).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(await filterButton('按客诉类型筛选'));
  fireEvent.click(await screen.findByRole('button', { name: '清空筛选' }));
  fireEvent.click(await screen.findByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(currentQuery().has('complaintType')).toBe(false));
  expect(await filterButton('全部')).toHaveAttribute('aria-pressed', 'true');
}, 60_000);

it('submits displayed product-category and description filters through the same filter panel', async () => {
  show();
  await findDescription();
  const currentQuery = () => new URL(vi.mocked(apiRequest).mock.calls.filter(([path, init]) => path.startsWith(base + '?') && !init?.method).at(-1)![0], 'http://localhost').searchParams;
  fireEvent.click(await filterButton('按问题描述筛选'));
  fireEvent.change(await screen.findByLabelText('筛选问题描述'), { target: { value: '故障' } });
  fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(currentQuery().get('defectDescription')).toBe('故障'));
  fireEvent.click(await filterButton('按产品类型筛选'));
  const category = await screen.findByLabelText('筛选产品类型');
  await waitFor(() => { expect(category).toBeVisible(); expect(category).toBeEnabled(); });
  fireEvent.change(category, { target: { value: 'BMS' } });
  fireEvent.click(screen.getByRole('button', { name: '应用筛选' }));
  await waitFor(() => expect(currentQuery().get('productCategory')).toBe('BMS'));
  expect(currentQuery().get('defectDescription')).toBe('故障');
}, 60_000);

it('places only the RMA number immediately after selection in the complaint ledger', async () => {
  const view = show();
  await findDescription();
  await screen.findAllByLabelText('选择当前页客诉');
  const headers = [...view.container.querySelectorAll<HTMLElement>('thead th')];
  expect(within(headers[0]!).getByLabelText('选择当前页客诉')).toBeInTheDocument();
  expect(headers[1]).toHaveTextContent('客诉单号');
  expect(headers[2]).toHaveTextContent('发生日期');
  expect(headers.some(header => header.textContent?.includes('FA 单号'))).toBe(false);
});

it('renders only the grade letters in separate semantic colors', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  const levels = ['S', 'A', 'B', 'C'] as const;
  vi.mocked(apiRequest).mockImplementation((path, init) => path.startsWith(base + '?') ? Promise.resolve({
    items: levels.map((severity, index) => ({ ...item, id: item.id.slice(0, -1) + index, severity })), total: 4,
  }) : read(path, init));
  show();
  for (const [index, color] of ['error', 'warning', 'processing', 'default'].entries()) {
    expect(await screen.findByText(levels[index]!, { exact: true })).toHaveClass(color === 'default' ? 'ant-tag-default' : 'ant-tag-' + color);
  }
});

it('clears the stored complaint grade with an explicit null', async () => {
  const record = { ...item, severity: 'B' as const };
  showContent(<CustomerLedgerEditor record={record} onDenied={vi.fn()} onSaved={vi.fn()} onClose={vi.fn()} refreshDetail={async () => record} />);
  const select = await screen.findByLabelText('严重度');
  fireEvent.mouseDown(select);
  await selectDropdownOption('B类 · 一般功能/外观问题');
  const clear = select.closest('.ant-select')?.querySelector<HTMLElement>('.ant-select-clear');
  expect(clear).toBeInTheDocument();
  fireEvent.mouseDown(clear!);
  fireEvent.click(clear!);
  fireEvent.click(screen.getByLabelText('保存台账'));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]?.[1]?.body))).toMatchObject({ severity: null, fields: {} });
});

it('saves the FA switch inline and restores the same FA number when re-enabled', async () => {
  let current = { ...item, complaintNumber: 'ZX-RMA-20260001', analysisUserId: 'analyst', analysisDueOn: '2026-12-31', faNumber: null as string | null, faOpen: false };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    const resource = path.split('?')[0];
    if (resource === base + '/' + id && init?.method === 'PUT') {
      const faOpen = JSON.parse(String(init.body)).faOpen;
      current = { ...current, version: current.version + 1, faNumber: 'ZX-FA-20260001', faOpen };
      return Promise.resolve(current);
    }
    if (resource === base + '/' + id) return Promise.resolve(current);
    if (resource === base || resource === base + '/failure-analyses') {
      const items = resource === base || current.faOpen ? [current] : [];
      return Promise.resolve({ items, total: items.length });
    }
    return read(path, init);
  });
  const candidates = [{ assignmentId: 'assignment', userId: 'user', fullName: '实际工程师', username: 'qe', positionName: '项目质量', departmentName: '质量' }];
  function Detail() {
    const [record, setRecord] = useState<typeof item>(current);
    return <DetailWithHeader record={record} candidates={candidates} permissions={permissions} stages={['REGISTRATION', 'ANALYSIS', 'DISPOSITION']} userId="user"
      onDenied={vi.fn()} onSaved={value => setRecord({ ...record, ...value, faNumber: value.faNumber ?? null, faOpen: value.faOpen === true })} refreshDetail={async () => current} />;
  }
  showContent(<Detail />);
  const basics = await screen.findByRole('region', { name: '基本信息' });
  expect(within(basics).getByText('是否启动客诉解析')).toBeVisible();
  const oldParts = screen.getByRole('region', { name: '旧件物流跟进' });
  expect(within(oldParts).getByRole('button', { name: '维护收件' })).toBeVisible();
  expect(within(oldParts).getByText('快递单号')).toBeVisible();
  const faSwitch = within(basics).getByRole('switch', { name: '是否启动客诉解析' });
  fireEvent.click(faSwitch);
  await waitFor(() => expect(writes().map(([, options]) => JSON.parse(String(options?.body)).faOpen)).toEqual([true]));
  const analysisLink = await screen.findByRole('link', { name: '查看客诉解析' });
  expect(analysisLink).toHaveAttribute('href', '/app/customer-quality/analyses?complaintId=' + id);
  fireEvent.click(faSwitch);
  await waitFor(() => expect(writes().map(([, options]) => JSON.parse(String(options?.body)).faOpen)).toEqual([true, false]));
  await waitFor(() => expect(faSwitch).not.toBeChecked());
  expect(screen.getByRole('link', { name: '查看客诉解析' })).toHaveAttribute('href', '/app/customer-quality/analyses?complaintId=' + id);
  fireEvent.click(faSwitch);
  await waitFor(() => expect(faSwitch).toBeChecked());
  expect(await screen.findByText('ZX-FA-20260001')).toBeVisible();
  expect(writes().map(([, options]) => JSON.parse(String(options?.body)))).toEqual([
    { fields: {}, expectedVersion: item.version, faOpen: true },
    { fields: {}, expectedVersion: item.version + 1, faOpen: false },
    { fields: {}, expectedVersion: item.version + 2, faOpen: true },
  ]);
});

it('shows only the FA number on the analysis list and opens the original complaint from the details', async () => {
  const registered = { ...item, complaintNumber: 'ZX-RMA-20260001', faNumber: 'ZX-FA-20260001', faOpen: true };
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    const resource = path.split('?')[0];
    if (resource === base + '/' + id) return Promise.resolve(registered);
    if (resource === base + '/failure-analyses') return Promise.resolve({ items: [registered], total: 1, page: 1, pageSize: 20 });
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  const number = await screen.findByRole('button', { name: 'ZX-FA-20260001' }, { timeout: 8000 });
  expect((await screen.findAllByRole('columnheader'))[1]).toHaveTextContent('FA 单号');
  expect(screen.queryByRole('columnheader', { name: '客诉单号' })).not.toBeInTheDocument();
  fireEvent.click(number);
  const detail = await screen.findByRole('region', { name: '客诉解析详情' });
  expect(within(detail).getByText('ZX-FA-20260001')).toBeVisible();
  expect(within(detail).queryByRole('region', { name: '责任判断' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '关闭客诉解析' })).not.toBeInTheDocument();
  const original = within(detail).getByRole('link', { name: 'ZX-RMA-20260001' });
  expect(original).toHaveAttribute('href', '/app/customer-quality?complaintId=' + id);
});

it('stops selected analyses using their versions and leaves a failed item selected for retry', async () => {
  const first = { ...item, faNumber: 'ZX-FA-20260001', faOpen: true };
  const second = { ...item, id: '33333333-3333-4333-8333-333333333333', faNumber: 'ZX-FA-20260002', faOpen: true, version: 3 };
  let active = [first, second];
  let rejectSecond = true;
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    const resource = path.split('?')[0];
    if (resource === base + '/failure-analyses') return { items: active, total: active.length, page: 1, pageSize: 20 };
    if (resource.endsWith('/failure-analysis') && init?.method === 'POST') {
      if (resource.includes(second.id) && rejectSecond) {
        rejectSecond = false;
        throw new ApiError({ code: 'CONCURRENCY_CONFLICT', message: '版本已更新' }, 409);
      }
      const matched = active.find(row => resource.includes(row.id))!;
      active = active.filter(row => row.id !== matched.id);
      return { ...matched, faOpen: false, version: matched.version + 1 };
    }
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  await screen.findByText(first.faNumber, { selector: 'button', exact: true }, { timeout: 8000 });
  fireEvent.click((await screen.findAllByLabelText('选择当前页客诉解析', { exact: true }, { timeout: 8000 }))[0]!);
  const stopButton = () => screen.getByText('批量停用客诉解析', { selector: 'button span', exact: true });
  fireEvent.click(stopButton());
  const confirm = async () => {
    const dialog = await screen.findByRole('dialog', { name: '批量停用客诉解析' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认停用' }));
  };
  await confirm();
  expect(await screen.findByText(/已停用 1 条客诉解析，1 条未停用/)).toBeVisible();
  await waitFor(() => expect(screen.queryByText(first.faNumber, { selector: 'button', exact: true })).not.toBeInTheDocument());
  expect(screen.getByLabelText('选择客诉解析 ' + second.faNumber)).toBeChecked();
  expect(writes().map(([path, init]) => [path, JSON.parse(String(init?.body))])).toEqual([
    [base + '/' + id + '/failure-analysis', { action: 'CLOSE', expectedVersion: 1 }],
    [base + '/' + second.id + '/failure-analysis', { action: 'CLOSE', expectedVersion: 3 }],
  ]);
  fireEvent.click(stopButton());
  await confirm();
  expect(await screen.findByText('已停用 1 条客诉解析')).toBeVisible();
  await waitFor(() => expect(screen.queryByText(second.faNumber, { selector: 'button', exact: true })).not.toBeInTheDocument());
});

it('omits analysis selection when the user cannot stop any visible analysis', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.startsWith(base + '/failure-analyses')) return { items: [{ ...item, faNumber: 'ZX-FA-20260001', faOpen: true }], total: 1, page: 1, pageSize: 20 };
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: ['customer-quality:complaints:read'] };
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  expect(await screen.findByText('ZX-FA-20260001', { selector: 'button', exact: true }, { timeout: 8000 })).toBeVisible();
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '批量停用客诉解析' })).not.toBeInTheDocument();
});

it('clears a selected analysis that is still visible but cannot be stopped after refresh', async () => {
  const first = { ...item, faNumber: 'ZX-FA-20260001', faOpen: true };
  const second = { ...first, id: '33333333-3333-4333-8333-333333333333', faNumber: 'ZX-FA-20260002' };
  let active: (typeof first)[] = [first, second];
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path.startsWith(base + '/failure-analyses')) return { items: active, total: active.length, page: 1, pageSize: 20 };
    if (path.includes('/my-permissions')) return { organizationId: org, permissions: permissions.filter(permission => !permission.endsWith(':closed-edit')) };
    return read(path, init);
  });
  showContent(<CustomerQualityPage analysis />, '/app/customer-quality/analyses');
  const selected = await screen.findByLabelText('选择客诉解析 ' + first.faNumber, {}, { timeout: 8000 });
  await waitFor(() => expect(selected).toBeEnabled());
  fireEvent.click(selected);
  expect(selected).toBeChecked();
  active = [{ ...first, version: first.version + 1, status: 'CLOSED' }, second];
  fireEvent.click(screen.getByLabelText('刷新', { exact: true }));
  await waitFor(() => {
    expect(screen.getByLabelText('选择客诉解析 ' + second.faNumber)).toBeEnabled();
    expect(screen.getByLabelText('选择客诉解析 ' + first.faNumber)).toBeDisabled();
  }, { timeout: 8000 });
  expect(screen.getByLabelText('选择客诉解析 ' + first.faNumber)).not.toBeChecked();
  expect(screen.queryByLabelText('台账批量操作')).not.toBeInTheDocument();
  expect(screen.queryByText('所选来源版本已更新。')).not.toBeInTheDocument();
  expect(writes()).toHaveLength(0);
});

it('updates only the current follow-up contact even when the responsible engineer is selected', async () => {
  showContent(<DetailWithHeader record={item} candidates={[]} userId="user" permissions={permissions} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => item} />);
  fireEvent.click(screen.getByRole('button', { name: '调整当前跟进人' }));
  const dialog = within(await screen.findByRole('dialog', { name: '调整当前跟进人' }));
  fireEvent.mouseDown(dialog.getByRole('combobox', { name: '当前跟进人' }));
  await selectDropdownOption('解析工程师 / 质量');
  fireEvent.click(dialog.getByRole('button', { name: /^保 *存$/ }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]![1]?.body))).toEqual({ expectedVersion: 1, stage: 'FOLLOWER', followerUserId: item.qualityEngineerId });
});

it('keeps the PCBA reminder independent of each material toggle and separates the linked analysis from editing', async () => {
  const material = { id: 'first', materialCode: 'M-01', manufacturer: '原厂甲', failurePosition: 'R1', materialName: '电阻', supplierName: null, notes: '待复测' };
  const record = { ...item, maintenance: {
    analysisUserId: null, analysisUserName: null, analysisNotes: null, analysisCompletedOn: null, materialCode: null, materialName: null,
    supplierProfileId: null, supplierName: null, dispositionNote: null, pcbaNumbers: ['A'], materials: [material, { ...material, id: 'second', materialCode: 'M-02', pcbaNumber: 'A' }],
  } };
  vi.mocked(apiRequest).mockImplementation(async path => path.includes('/my-permissions')
    ? { organizationId: org, permissions: ['material-analysis:requests:read', 'material-analysis:requests:create'] }
    : { sourceVersion: 1, materialCode: 'M-01', canCreate: false, latestRequestId: 'analysis', latestRequestNumber: 'ZX-MFA-1', latestRequestStatus: 'IN_ANALYSIS' });
  showContent(<CustomerFailureMaterials record={record} canEdit canLaunch onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => record} />);
  const toggle = screen.getByRole('button', { name: 'M-01 · 原厂甲 · R1' });
  const reminder = screen.getByRole('button', { name: '尚未关联 PCBA 编号' });
  expect(toggle.nextElementSibling).toBe(reminder);
  fireEvent.click(reminder);
  expect(await screen.findByRole('tooltip')).toHaveTextContent('尚未关联 PCBA 编号');
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('button', { name: /M-02/ })).toHaveAttribute('aria-expanded', 'false');
  const body = within(document.getElementById(toggle.getAttribute('aria-controls')!)!);
  for (const label of ['物料名称', '供应商', '备注']) expect(body.getByText(label).parentElement).toHaveClass('qms-detail-field-wide');
  expect(body.getByText('供应商').nextElementSibling).toHaveTextContent('—');
  const link = await body.findByRole('link', { name: '查看解析 ZX-MFA-1' });
  expect(link.parentElement).toHaveTextContent('解析中');
  const edit = body.getByRole('button', { name: '编辑物料 M-01' });
  expect(edit.parentElement).not.toContainElement(link);
  expect(body.getByRole('button', { name: '发起物料解析 M-01' })).toBeDisabled();
  fireEvent.click(reminder);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(edit).not.toBeVisible();
});

it('confirms shared material differences, retains edits on cancellation and submits one change', async () => {
  const material = { id: '33333333-3333-4333-8333-333333333333', materialCode: 'M-OLD', materialName: '已有物料', supplierName: null, failureQuantity: 1, pcbaNumber: 'A' };
  const record = { ...item, analysisReferences: [{ id: 'mfa', number: 'ZX-MFA-20260001', materialId: material.id }], maintenance: {
    analysisUserId: null, analysisUserName: null, analysisNotes: null, analysisCompletedOn: null, materialCode: null, materialName: null,
    supplierProfileId: null, supplierName: null, dispositionNote: null, pcbaNumbers: ['A', 'B'], materials: [material],
  } };
  showContent(<CustomerFailureMaterials record={record} canEdit canLaunch={false} onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => record} />);
  const summary = screen.getByRole('button', { name: 'M-OLD · 原厂未记录 · 位号未记录' });
  expect(summary).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(summary);
  fireEvent.click(screen.getByRole('button', { name: '编辑物料 M-OLD' }));
  const dialog = within(await screen.findByRole('dialog', { name: '编辑失效物料' }));
  fireEvent.change(dialog.getByLabelText('PCBA 编号'), { target: { value: 'B' } });
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  const review = await screen.findByRole('dialog', { name: '确认同步失效物料' });
  expect(review).toHaveTextContent('ZX-MFA-20260001');
  expect(review).toHaveTextContent('PCBA 编号：A → B');
  fireEvent.click(within(review).getByRole('button', { name: '返回修改' }));
  expect(writes()).toHaveLength(0);
  expect(dialog.getByLabelText('PCBA 编号')).toHaveValue('B');
  fireEvent.click(dialog.getByRole('button', { name: '保存' }));
  fireEvent.click(await screen.findByRole('button', { name: '确认同步' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0]![1]?.body))).toMatchObject({ confirmMaterialSync: true, expectedVersion: 1, materials: [{ id: material.id, pcbaNumber: 'B' }] });
});

it('adds a searched failure material without requiring a supplier and keeps the saved row', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => path.includes('/maintenance-options')
    ? Promise.resolve({ items: path.includes('kind=materials') && path.includes('search=M-NEW') ? [{ id: 'M-NEW', label: 'M-NEW 新物料' }] : [], total: 1 })
    : read(path, init));
  const savedMaterial = { id: '33333333-3333-4333-8333-333333333333', materialCode: 'M-OLD', materialName: '已有物料', supplierName: null };
  const record = { ...item, maintenance: {
    analysisUserId: null, analysisUserName: null, analysisNotes: null, analysisCompletedOn: null, materialCode: null, materialName: null,
    supplierProfileId: null, supplierName: null, dispositionNote: null, materials: [savedMaterial],
  } };
  const next = { ...record, version: 2, maintenance: { ...record.maintenance, materials: [savedMaterial, { ...savedMaterial, id: 'new', materialCode: 'M-NEW' }] } };
  const view = (value: typeof record) => <CustomerFailureMaterials record={value} canEdit canLaunch onDenied={vi.fn()} onSaved={vi.fn()} refreshDetail={async () => value} />;
  const mounted = showContent(view(record));
  fireEvent.click(screen.getByRole('button', { name: '新增失效物料' }));
  const material = await screen.findByLabelText('失效物料', { selector: 'input' });
  fireEvent.mouseDown(material);
  fireEvent.change(material, { target: { value: 'M-NEW' } });
  fireEvent.click(await screen.findByText('M-NEW 新物料'));
  expect(screen.queryByLabelText('PCBA 编号')).not.toBeInTheDocument();
  fireEvent.click(within(screen.getByRole('dialog', { name: '新增失效物料' })).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0][1]?.body))).toMatchObject({ expectedVersion: 1, stage: 'ANALYSIS', materials: [
    { id: savedMaterial.id, materialCode: 'M-OLD', supplierProfileId: null }, { materialCode: 'M-NEW' },
  ] });
  mounted.rerender(testContent(view(next)));
  expect(screen.getByRole('button', { name: /^M-OLD/ })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('button', { name: /^M-NEW/ })).toHaveAttribute('aria-expanded', 'true');
  expect(screen.queryByLabelText('尚未关联 PCBA 编号')).not.toBeInTheDocument();
  mounted.unmount();
  showContent(view(next));
  expect(screen.getByRole('button', { name: /^M-NEW/ })).toHaveAttribute('aria-expanded', 'false');
});
