import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { components } from '@qms/contracts';
import { ApiError, apiRequest, csrfToken } from '../../api/client';
import { CustomerComplaintProcessing } from './CustomerComplaintProcessing';
import { CustomerLegacyQualityPage as CustomerQualityPage } from './CustomerLegacyQualityPage';
import { CustomerComplaintEntry } from './CustomerComplaintEntry';
import { MemoryRouter, Link } from 'react-router-dom';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';

vi.mock('../attachments/AttachmentPanel', () => ({ AttachmentPanel: ({ onReady, onFilesChanged, readOnly }: { onReady?: (file: { id: string; status: string; scanStatus: string }) => void; onFilesChanged?: (files: unknown[]) => void; readOnly?: boolean }) => readOnly ? null : <><button onClick={() => onReady?.({ id: 'scanned-file', status: 'AVAILABLE', scanStatus: 'CLEAN' })}>模拟扫描完成</button><button onClick={() => onFilesChanged?.([{ id: 'pending', originalName: '恢复附件.txt', status: 'AVAILABLE', scanStatus: 'CLEAN' }])}>恢复附件扫描完成</button></> }));

vi.mock('../../api/client', async () => {
  const actual = await vi.importActual<typeof import('../../api/client')>('../../api/client');
  return { ...actual, apiRequest: vi.fn(), csrfToken: vi.fn() };
});

const complaint = {
  id: 'complaint-1', organization_id: 'organization-1', complaint_number: 'CQ-1', status: 'IN_ANALYSIS', version: 2,
  category: 'PRODUCT_QUALITY', category_note: null, responsible_department_id: 'department-1', owner_user_id: 'user-1',
} as unknown as components['schemas']['CustomerComplaintDetailDto'];
const historyPath = '/api/v1/customer-quality/complaints/complaint-1/8d?organizationId=organization-1';
const missingHistory = new ApiError({ code: 'CUSTOMER_8D_REQUIRES_FORMAL_ISSUE', message: 'CUSTOMER_8D_REQUIRES_FORMAL_ISSUE' }, 409);

beforeEach(() => {
  vi.mocked(apiRequest).mockReset();
  vi.mocked(csrfToken).mockReset().mockResolvedValue('csrf');
  vi.mocked(apiRequest).mockImplementation((path) => path === historyPath ? Promise.reject(missingHistory) : Promise.resolve(path.endsWith('/events') ? [{ id: 'event-1', seq: 1, event_type: 'TRIAGED', note: '已分诊' }] : path.endsWith('/issues') || path.endsWith('/attachments') ? [] : { departments: [{ id: 'department-1', name: '质量部' }], users: [{ id: 'user-1', username: '经办人' }] }));
});

it('restores only the available actions in the legacy complaint detail', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => path === historyPath ? Promise.resolve({
    complaintId: complaint.id, problemId: 'legacy-problem', workflowInstanceId: 'legacy-instance',
    reportNumber: 'CQ-OLD', version: complaint.version, eightDVersion: 1, status: 'DRAFT',
    legacyWorkflowActive: true, canSaveDraft: true, canSubmit: false, canApprove: false, rootCause: '在途根因',
  }) : read(path, init));
  render(<MemoryRouter><CustomerComplaintProcessing complaint={complaint} canWrite refresh={vi.fn()} /></MemoryRouter>);

  const history = within(await screen.findByRole('region', { name: '历史客诉 8D' }));
  expect(await history.findByRole('button', { name: '保存 8D 草稿' })).toBeEnabled();
  expect(history.getByRole('textbox', { name: 'D4 根本原因' })).toHaveValue('在途根因');
  expect(history.queryByRole('button', { name: '提交分级审批' })).not.toBeInTheDocument();
  expect(history.queryByRole('button', { name: '审批通过' })).not.toBeInTheDocument();
});

it('shows an authorized standalone approved 8D when the complaint has no linked workflow', async () => {
  const read = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => path === historyPath ? Promise.resolve({
    complaintId: complaint.id, problemId: null, reportNumber: null, workflowInstanceId: null, status: 'APPROVED',
    eightDVersion: 2, rootCause: '独立历史报告根因', approvedById: 'historical-reviewer', verificationEvidenceFileIds: [],
  }) : read(path, init));
  render(<MemoryRouter><CustomerComplaintProcessing complaint={{ ...complaint, status: 'CLOSED' }} canWrite refresh={vi.fn()} /></MemoryRouter>);

  const history = within(await screen.findByRole('region', { name: '历史客诉 8D' }));
  expect(await history.findByText('独立历史报告根因')).toBeVisible();
  expect(history.getByText('已批准')).toBeVisible();
  expect(history.getByText('historical-reviewer')).toBeVisible();
  expect(history.queryByRole('link')).not.toBeInTheDocument();
  expect(history.queryByRole('button')).not.toBeInTheDocument();
  expect(apiRequest).toHaveBeenCalledWith(historyPath, { signal: expect.any(AbortSignal) });
});

it('shows a neutral empty history state while complaint processing remains usable', async () => {
  render(<MemoryRouter><CustomerComplaintProcessing complaint={complaint} canWrite refresh={vi.fn()} /></MemoryRouter>);

  const history = within(await screen.findByRole('region', { name: '历史客诉 8D' }));
  expect(await history.findByText('暂无历史客诉 8D 报告')).toBeVisible();
  expect(history.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.getByText(/已分诊/)).toBeVisible();
  fireEvent.change(screen.getByLabelText('处理说明'), { target: { value: '继续跟进' } });
  expect(screen.getByRole('button', { name: '记录进展' })).toBeEnabled();
});

it('shows the event history without write controls for readers', async () => {
  render(<CustomerComplaintProcessing complaint={complaint} canWrite={false} refresh={vi.fn()} />);
  expect(await screen.findByText(/已分诊/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '记录进展' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '模拟扫描完成' })).not.toBeInTheDocument();
  expect(apiRequest).not.toHaveBeenCalledWith('/api/v1/customer-quality/complaints/assignees');
});

it('submits a versioned progress event and refreshes the complaint', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(<CustomerComplaintProcessing complaint={complaint} canWrite refresh={refresh} />);
  fireEvent.change(await screen.findByLabelText('处理说明'), { target: { value: '已确认现场样件' } });
  fireEvent.click(screen.getByRole('button', { name: '记录进展' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/customer-quality/complaints/complaint-1/progress', expect.objectContaining({ method: 'POST', body: JSON.stringify({ expectedVersion: 2, note: '已确认现场样件' }) })));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
});

it('confirms removal from the active complaint list before archiving the closed complaint', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(<CustomerComplaintProcessing complaint={{ ...complaint, status: 'CLOSED' }} canWrite refresh={refresh} />);
  const archive = await screen.findByRole('button', { name: /^归\s*档$/ });
  fireEvent.click(archive);
  const confirmation = within(await screen.findByRole('tooltip'));
  await waitFor(() => expect(confirmation.getByText('归档客诉 · CQ-1')).toBeVisible());
  expect(confirmation.getByText('从当前台账移除，处理历史保留。')).toBeVisible();
  expect(confirmation.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.click(confirmation.getByRole('button', { name: /^取\s*消$/ }));
  expect(apiRequest).not.toHaveBeenCalledWith(expect.stringMatching(/\/archive$/), expect.anything());
  fireEvent.click(archive);
  fireEvent.click(confirmation.getByRole('button', { name: '确认归档' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(`/api/v1/customer-quality/complaints/${complaint.id}/archive`, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ expectedVersion: 2 }) })));
  expect(refresh).toHaveBeenCalledOnce();
});

it('registers a complaint with the supplied severity policy snapshot', async () => {
  const created = vi.fn().mockResolvedValue(undefined);
  vi.mocked(apiRequest).mockImplementation((path) => Promise.resolve(path.endsWith('/customers') ? [{ id: 'customer-1', code: 'C-1', name: '客户一', active: true }] : { id: 'new-complaint' }));
  render(<CustomerComplaintEntry onCreated={created} />);
  fireEvent.click(screen.getByRole('button', { name: '人工登记客诉' }));
  fireEvent.mouseDown(await screen.findByLabelText('登记客户'));
  fireEvent.click(await screen.findByText('C-1 · 客户一'));
  fireEvent.change(screen.getByLabelText('不良描述'), { target: { value: '尺寸超差' } });
  fireEvent.change(screen.getByLabelText('严重度策略版本'), { target: { value: 'policy-1' } });
  fireEvent.change(screen.getByLabelText('严重度策略快照 JSON'), { target: { value: '{"level":"LOW","policyVersion":"policy-1"}' } });
  fireEvent.click(screen.getByRole('button', { name: '登 记' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/customer-quality/complaints', expect.objectContaining({ method: 'POST', body: expect.stringContaining('"severitySnapshot":{"level":"LOW","policyVersion":"policy-1"}') })));
  expect(created).toHaveBeenCalledWith('new-complaint');
});

it('protects an unsaved complaint entry when leaving through page navigation', async () => {
  render(<MemoryRouter><UnsavedChangesProvider><CustomerComplaintEntry onCreated={vi.fn()} /><Link to="/app/workbench">返回工作台</Link></UnsavedChangesProvider></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '人工登记客诉' }));
  fireEvent.change(await screen.findByLabelText('不良描述'), { target: { value: '尚未登记的不良描述' } });
  fireEvent.click(screen.getByRole('link', { name: '返回工作台' }));
  await waitFor(() => expect(screen.getByText('当前草稿尚未保存，继续将放弃修改。')).toBeVisible());
  await waitFor(() => expect(screen.getByRole('button', { name: '继续编辑' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  expect(screen.getByLabelText('不良描述')).toHaveValue('尚未登记的不良描述');
});

it('protects an unfinished complaint progress note when navigating away', async () => {
  render(<MemoryRouter><UnsavedChangesProvider><CustomerComplaintProcessing complaint={complaint} canWrite refresh={vi.fn()} /><Link to="/app/workbench">返回工作台</Link></UnsavedChangesProvider></MemoryRouter>);
  await screen.findByText(/已分诊/);
  fireEvent.change(screen.getByLabelText('处理说明'), { target: { value: '尚未提交的处理记录' } });
  fireEvent.click(screen.getByRole('link', { name: '返回工作台' }));
  await waitFor(() => expect(screen.getByText('当前草稿尚未保存，继续将放弃修改。')).toBeVisible());
  await waitFor(() => expect(screen.getByRole('button', { name: '继续编辑' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  expect(screen.getByLabelText('处理说明')).toHaveValue('尚未提交的处理记录');
});

it('binds only a scanned complaint attachment to a progress event', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  render(<CustomerComplaintProcessing complaint={complaint} canWrite refresh={refresh} />);
  fireEvent.change(await screen.findByLabelText('处理说明'), { target: { value: '现场照片已核验' } });
  fireEvent.click(screen.getByRole('button', { name: '模拟扫描完成' }));
  fireEvent.click(screen.getByRole('button', { name: '记录进展' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/customer-quality/complaints/complaint-1/progress', expect.objectContaining({
    body: JSON.stringify({ expectedVersion: 2, note: '现场照片已核验', evidenceFileObjectId: 'scanned-file' }),
  })));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('recovers unbound attachments and requires an explicit single evidence selection', async () => {
  vi.mocked(apiRequest).mockImplementation((path) => Promise.resolve(path.endsWith('/attachments') ? [
    { id: 'ready-one', originalName: '照片一.txt', status: 'AVAILABLE', scanStatus: 'CLEAN' },
    { id: 'ready-two', originalName: '照片二.txt', status: 'AVAILABLE', scanStatus: 'CLEAN' },
    { id: 'pending', originalName: '待扫描.txt', status: 'QUARANTINED', scanStatus: 'PENDING' },
  ] : path.endsWith('/events') || path.endsWith('/issues') ? [] : { departments: [], users: [] }));
  render(<CustomerComplaintProcessing complaint={complaint} canWrite refresh={vi.fn()} />);
  fireEvent.mouseDown(await screen.findByLabelText('进展附件证据'));
  fireEvent.click(await screen.findByText('照片一.txt'));
  expect(screen.queryByText('待扫描.txt')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '模拟扫描完成' }));
  fireEvent.change(screen.getByLabelText('处理说明'), { target: { value: '证据确认' } });
  fireEvent.click(screen.getByRole('button', { name: '记录进展' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/customer-quality/complaints/complaint-1/progress', expect.objectContaining({ body: JSON.stringify({ expectedVersion: 2, note: '证据确认', evidenceFileObjectId: 'ready-one' }) })));
});

it('offers a restored file after polling observes a clean scan without a page refresh', async () => {
  const refresh = vi.fn();
  vi.mocked(apiRequest).mockImplementation((path) => Promise.resolve(path.endsWith('/attachments') ? [{ id: 'pending', originalName: '恢复附件.txt', status: 'QUARANTINED', scanStatus: 'PENDING' }] : path.endsWith('/events') || path.endsWith('/issues') ? [] : { departments: [], users: [] }));
  render(<CustomerComplaintProcessing complaint={complaint} canWrite refresh={refresh} />);
  fireEvent.click(await screen.findByRole('button', { name: '恢复附件扫描完成' }));
  fireEvent.mouseDown(screen.getByLabelText('进展附件证据'));
  fireEvent.click(await screen.findByText('恢复附件.txt'));
  fireEvent.change(screen.getByLabelText('处理说明'), { target: { value: '扫描恢复完成' } });
  fireEvent.click(screen.getByRole('button', { name: '记录进展' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith('/api/v1/customer-quality/complaints/complaint-1/progress', expect.objectContaining({ body: JSON.stringify({ expectedVersion: 2, note: '扫描恢复完成', evidenceFileObjectId: 'pending' }) })));
});

const latestComplaint = {
  ...complaint, version: 7, category: 'OTHER', category_note: '服务端最新分类说明',
  responsible_department_id: 'department-server', owner_user_id: 'user-server',
} as unknown as typeof complaint;

function mockRefreshAssignment() {
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  vi.mocked(apiRequest).mockImplementation((path, init) => path.endsWith('/assignees') ? Promise.resolve({
    departments: [{ id: 'department-1', name: '质量部' }, { id: 'department-draft', name: '草稿部门' }, { id: 'department-server', name: '最新部门' }],
    users: [{ id: 'user-1', username: '经办人' }, { id: 'user-draft', username: '草稿经办人' }, { id: 'user-server', username: '最新经办人' }],
  }) : previous(path, init));
}

async function chooseProcessingOption(label: string, option: string) {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByText(option, { selector: '.ant-select-item-option-content' }));
}

async function editProcessingDraft() {
  await chooseProcessingOption('业务分类', '其他');
  fireEvent.change(screen.getByLabelText('其他分类说明'), { target: { value: '未保存的分类说明' } });
  await chooseProcessingOption('业务分类', '交付');
  await chooseProcessingOption('责任部门', '草稿部门');
  await chooseProcessingOption('经办人', '草稿经办人');
  fireEvent.change(screen.getByLabelText('处理说明'), { target: { value: '未保存的处理说明' } });
  fireEvent.click(screen.getByRole('button', { name: '恢复附件扫描完成' }));
  await chooseProcessingOption('进展附件证据', '恢复附件.txt');
}

it('discards drafts only after confirmed error refresh and uses the same-id server assignment in the next write', async () => {
  mockRefreshAssignment();
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  let failProgress = true;
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (path.endsWith('/progress') && failProgress) { failProgress = false; return Promise.reject(new ApiError({ code: 'CONFLICT', message: '版本冲突' }, 409)); }
    return previous(path, init);
  });
  const refresh = vi.fn();
  const content = (current: typeof complaint) => <MemoryRouter><UnsavedChangesProvider><CustomerComplaintProcessing key={current.id} complaint={current} canWrite refresh={refresh} /></UnsavedChangesProvider></MemoryRouter>;
  const view = render(content(complaint));
  refresh.mockImplementation(async () => { view.rerender(content(latestComplaint)); return latestComplaint; });
  await screen.findByText(/已分诊/);
  fireEvent.change(screen.getByLabelText('处理说明'), { target: { value: '触发冲突' } });
  fireEvent.click(screen.getByRole('button', { name: '记录进展' }));
  await screen.findByRole('alert');
  await editProcessingDraft();
  fireEvent.click(screen.getByRole('button', { name: /^刷\s*新$/ }));
  fireEvent.click(await screen.findByRole('button', { name: '继续编辑' }));
  expect(refresh).not.toHaveBeenCalled();
  expect(screen.getByLabelText('处理说明')).toHaveValue('未保存的处理说明');
  expect(screen.getByLabelText('业务分类').closest('.ant-select')).toHaveTextContent('交付');
  expect(screen.getByLabelText('责任部门').closest('.ant-select')).toHaveTextContent('草稿部门');
  expect(screen.getByRole('combobox', { name: '经办人' }).closest('.ant-select')).toHaveTextContent('草稿经办人');
  expect(screen.getByLabelText('进展附件证据').closest('.ant-select')).toHaveTextContent('恢复附件.txt');
  fireEvent.click(screen.getByRole('button', { name: /^刷\s*新$/ }));
  fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole('button', { name: '恢复附件扫描完成' })).toBeEnabled());
  expect.soft(screen.getByLabelText('处理说明')).toHaveValue('');
  expect.soft(screen.getByLabelText('业务分类').closest('.ant-select')).toHaveTextContent('其他');
  expect.soft(screen.queryByLabelText('其他分类说明')).toHaveValue('服务端最新分类说明');
  expect.soft(screen.getByLabelText('责任部门').closest('.ant-select')).toHaveTextContent('最新部门');
  expect.soft(screen.getByRole('combobox', { name: '经办人' }).closest('.ant-select')).toHaveTextContent('最新经办人');
  expect.soft(screen.getByLabelText('进展附件证据').closest('.ant-select')).not.toHaveTextContent(/恢复附件.txt|pending/);
  fireEvent.change(screen.getByLabelText('处理说明'), { target: { value: '基于最新分派继续处理' } });
  fireEvent.click(screen.getByRole('button', { name: '分诊或改派' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(expect.stringContaining('/triage'), expect.anything()));
  const triage = vi.mocked(apiRequest).mock.calls.find(([path]) => path.endsWith('/triage'))!;
  expect.soft(JSON.parse(String(triage[1]?.body))).toEqual({ expectedVersion: 7, category: 'OTHER', categoryNote: '服务端最新分类说明', responsibleDepartmentId: 'department-server', ownerUserId: 'user-server', note: '基于最新分派继续处理' });
  await waitFor(() => expect(screen.getByLabelText('处理说明')).toHaveValue(''));
  await waitFor(() => expect(screen.getByRole('button', { name: '恢复附件扫描完成' })).toBeEnabled());
  fireEvent.change(screen.getByLabelText('处理说明'), { target: { value: '新进展不复用旧证据' } });
  fireEvent.click(screen.getByRole('button', { name: '记录进展' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(expect.stringContaining('/progress'), expect.objectContaining({ body: JSON.stringify({ expectedVersion: 7, note: '新进展不复用旧证据' }) })));
}, 60_000);

it('keeps unsaved assignment fields during ordinary same-id readback and progress save refresh', async () => {
  mockRefreshAssignment();
  const refresh = vi.fn();
  const view = render(<CustomerComplaintProcessing complaint={complaint} canWrite refresh={refresh} />);
  await screen.findByText(/已分诊/);
  await editProcessingDraft();
  view.rerender(<CustomerComplaintProcessing complaint={latestComplaint} canWrite refresh={refresh} />);
  await waitFor(() => expect(screen.getByRole('button', { name: '恢复附件扫描完成' })).toBeEnabled());
  expect(screen.getByLabelText('处理说明')).toHaveValue('未保存的处理说明');
  expect(screen.getByLabelText('进展附件证据').closest('.ant-select')).toHaveTextContent('恢复附件.txt');
  refresh.mockResolvedValue(latestComplaint);
  fireEvent.click(screen.getByRole('button', { name: '记录进展' }));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(screen.getByLabelText('业务分类').closest('.ant-select')).toHaveTextContent('交付');
  expect(screen.getByLabelText('责任部门').closest('.ant-select')).toHaveTextContent('草稿部门');
  expect(screen.getByRole('combobox', { name: '经办人' }).closest('.ant-select')).toHaveTextContent('草稿经办人');
  await chooseProcessingOption('业务分类', '其他');
  expect(screen.getByLabelText('其他分类说明')).toHaveValue('未保存的分类说明');
}, 60_000);

it('returns the refreshed server detail through the real parent error-refresh callback', async () => {
  mockRefreshAssignment();
  const previous = vi.mocked(apiRequest).getMockImplementation()!;
  let detailReads = 0;
  vi.mocked(apiRequest).mockImplementation((path, init) => {
    if (path.endsWith('/my-permissions')) return Promise.resolve({ permissions: ['customer-quality:complaints:read', 'customer-quality:complaints:write'] });
    if (path.endsWith('/customers')) return Promise.resolve([]);
    if (path.endsWith('/complaints')) return Promise.resolve([complaint]);
    if (path.endsWith('/complaints/complaint-1')) return Promise.resolve(++detailReads === 1 ? complaint : latestComplaint);
    if (path.endsWith('/progress')) return Promise.reject(new Error('offline'));
    return previous(path, init);
  });
  render(<MemoryRouter><UnsavedChangesProvider><CustomerQualityPage /></UnsavedChangesProvider></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'CQ-1' }));
  fireEvent.change(await screen.findByLabelText('处理说明'), { target: { value: '失败后丢弃' } });
  fireEvent.click(screen.getByRole('button', { name: '记录进展' }));
  const alert = await screen.findByRole('alert');
  fireEvent.click(alert.querySelector('button')!);
  fireEvent.click(await screen.findByRole('button', { name: '放弃修改' }));
  await waitFor(() => expect(detailReads).toBe(2));
  await waitFor(() => expect(screen.getByLabelText('处理说明')).toHaveValue(''));
  expect(screen.getByLabelText('其他分类说明')).toHaveValue('服务端最新分类说明');
  expect(screen.getByLabelText('责任部门').closest('.ant-select')).toHaveTextContent('最新部门');
  expect(screen.getByRole('combobox', { name: '经办人' }).closest('.ant-select')).toHaveTextContent('最新经办人');
}, 60_000);
