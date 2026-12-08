import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiRequest, csrfToken } from '../../api/client';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { CustomerComplaintEightDPanel } from './CustomerComplaintEightDPanel';

vi.mock('../../api/client', async original => ({ ...await original<typeof import('../../api/client')>(), apiRequest: vi.fn(), csrfToken: vi.fn() }));
vi.mock('../attachments/AttachmentPanel', () => ({ AttachmentPanel: vi.fn(() => null) }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(csrfToken).mockResolvedValue('csrf');
});

const legacyRecord = {
  complaintId: 'complaint-1', problemId: 'problem-1', reportNumber: 'OLD-CQ-8D', workflowInstanceId: 'instance-1',
  version: 10, eightDVersion: 5, status: 'DRAFT', rootCause: '在途根因', verificationEvidenceFileIds: ['evidence-1'],
  archiveChecklist: ['SOURCE_CONFIRMED', 'CONTAINMENT_VERIFIED', 'ROOT_CAUSE_VERIFIED', 'PREVENTION_DEPLOYED', 'HORIZONTAL_DEPLOYMENT_RECORDED', 'EVIDENCE_COMPLETE'],
  legacyWorkflowActive: true, canSaveDraft: true, canSubmit: true, canApprove: false,
};
const historyPath = '/api/v1/customer-quality/complaints/complaint-1/8d';

it('saves and submits an authorized in-flight legacy draft with fresh versions and scoped writes', async () => {
  let record = legacyRecord;
  vi.mocked(apiRequest).mockImplementation(async (path, init) => {
    if (path === `${historyPath}?organizationId=org-1`) return record;
    if (path === `${historyPath}/draft` || path === `${historyPath}/submit`) {
      const { content } = JSON.parse(String(init?.body));
      const submitted = path.endsWith('/submit');
      record = { ...record, rootCause: content.rootCause, version: record.version + 1, status: submitted ? 'SUBMITTED' : 'DRAFT', canSaveDraft: !submitted, canSubmit: !submitted };
      return { complaintId: record.complaintId, version: record.version, status: record.status };
    }
    throw new Error(`Unexpected request ${path}`);
  });
  render(<MemoryRouter><CustomerComplaintEightDPanel complaintId="complaint-1" organizationId="org-1" canWrite /></MemoryRouter>);
  fireEvent.change(await screen.findByRole('textbox', { name: 'D4 根本原因' }), { target: { value: '补充根因' } });
  expect(vi.mocked(AttachmentPanel).mock.lastCall?.[0]).toMatchObject({ readOnly: false, fileIds: ['evidence-1'] });
  fireEvent.click(screen.getByRole('button', { name: '保存 8D 草稿' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(`${historyPath}/draft`, expect.objectContaining({
    method: 'PUT', headers: { 'x-csrf-token': 'csrf', 'Idempotency-Key': expect.any(String) },
    body: expect.any(String),
  })));
  expect(JSON.parse(String(vi.mocked(apiRequest).mock.calls.find(([path]) => path.endsWith('/draft'))?.[1]?.body))).toMatchObject({
    organizationId: 'org-1', expectedVersion: 10, content: { rootCause: '补充根因', verificationEvidenceFileIds: ['evidence-1'] },
  });
  const submit = screen.getByRole('button', { name: '提交分级审批' });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '提交分级审批' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(`${historyPath}/submit`, expect.objectContaining({ method: 'POST' })));
  expect(JSON.parse(String(vi.mocked(apiRequest).mock.calls.find(([path]) => path.endsWith('/submit'))?.[1]?.body))).toMatchObject({
    organizationId: 'org-1', expectedVersion: 11, content: { rootCause: '补充根因', archiveChecklist: legacyRecord.archiveChecklist },
  });
  expect(await screen.findByText('已提交')).toBeVisible();
  expect(screen.queryByRole('button', { name: '审批通过' })).not.toBeInTheDocument();
});

it('normalizes an empty legacy draft when only the root cause is edited', async () => {
  const blankDraft = {
    complaintId: 'complaint-1', problemId: 'problem-1', reportNumber: 'OLD-CQ-8D', workflowInstanceId: 'instance-1',
    version: 10, eightDVersion: 0, status: 'DRAFT',
    legacyWorkflowActive: true, canSaveDraft: true, canSubmit: false, canApprove: false,
  };
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === `${historyPath}?organizationId=org-1`) return blankDraft;
    if (path === `${historyPath}/draft`) return { complaintId: blankDraft.complaintId, version: 11, status: 'DRAFT' };
    throw new Error(`Unexpected request ${path}`);
  });
  render(<MemoryRouter><CustomerComplaintEightDPanel complaintId="complaint-1" organizationId="org-1" canWrite /></MemoryRouter>);
  fireEvent.change(await screen.findByRole('textbox', { name: 'D4 根本原因' }), { target: { value: '仅填写根因' } });
  fireEvent.click(screen.getByRole('button', { name: '保存 8D 草稿' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledWith(`${historyPath}/draft`, expect.objectContaining({ method: 'PUT' })));
  const request = vi.mocked(apiRequest).mock.calls.find(([path]) => path.endsWith('/draft'))?.[1];
  expect(JSON.parse(String(request?.body)).content).toEqual({
    what: '', why: '', where: '', when: '', who: '', how: '', howMuch: '', containment: '',
    rootCause: '仅填写根因', verification: '', preventiveAction: '', horizontalDeployment: '', lessonsLearned: '',
    verificationEvidenceFileIds: [], archiveChecklist: [],
  });
});

it('approves an authorized submitted legacy report and shows the read-only signed history', async () => {
  let record = { ...legacyRecord, status: 'SUBMITTED', submittedById: 'submitter', approvedById: null as string | null, canSaveDraft: false, canSubmit: false, canApprove: true };
  vi.mocked(apiRequest).mockImplementation(async (path) => {
    if (path === `${historyPath}?organizationId=org-1`) return record;
    if (path === `${historyPath}/approve`) {
      record = { ...record, status: 'APPROVED', version: 11, legacyWorkflowActive: false, canApprove: false, approvedById: 'reviewer' };
      return { complaintId: record.complaintId, version: record.version, status: record.status };
    }
    throw new Error(`Unexpected request ${path}`);
  });
  render(<MemoryRouter><CustomerComplaintEightDPanel complaintId="complaint-1" organizationId="org-1" canWrite /></MemoryRouter>);
  fireEvent.change(await screen.findByRole('textbox', { name: '8D 审批意见' }), { target: { value: '批准归档' } });
  fireEvent.click(screen.getByRole('button', { name: '审批通过' }));
  expect(await screen.findByText('已批准')).toBeVisible();
  expect(screen.getByText('reviewer')).toBeVisible();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(apiRequest).toHaveBeenCalledWith(`${historyPath}/approve`, expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ organizationId: 'org-1', expectedVersion: 10, note: '批准归档' }),
  }));
});

it.each([
  { legacyWorkflowActive: undefined, canWrite: true, status: 'DRAFT', canApprove: false },
  { legacyWorkflowActive: false, canWrite: true, status: 'SUBMITTED', canApprove: true },
  { legacyWorkflowActive: true, canWrite: true, status: 'SUBMITTED', canApprove: false },
  { legacyWorkflowActive: true, canWrite: false, status: 'DRAFT', canApprove: false },
  { legacyWorkflowActive: true, canWrite: true, status: 'APPROVED', canApprove: true },
])('keeps linked history read-only without an authorized in-flight action (%j)', async ({ canWrite, ...state }) => {
  vi.mocked(apiRequest).mockResolvedValue({ ...legacyRecord, ...state });
  render(<MemoryRouter><CustomerComplaintEightDPanel complaintId="complaint-1" organizationId="org-1" canWrite={canWrite} /></MemoryRouter>);
  expect(await screen.findByRole('link', { name: 'OLD-CQ-8D' })).toBeVisible();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(vi.mocked(AttachmentPanel).mock.lastCall?.[0]).toMatchObject({ readOnly: true });
  expect(csrfToken).not.toHaveBeenCalled();
});

it.each([['APPROVED', '已批准'], ['SUBMITTED', '已提交'], ['DRAFT', '草稿']])('renders %s historical content and evidence through a read-only request', async (status, label) => {
  vi.mocked(apiRequest).mockResolvedValue({ complaintId: 'complaint-1', problemId: 'problem-1', reportNumber: 'OLD-CQ-8D', workflowInstanceId: 'instance-1', eightDVersion: 5,
    status, submittedById: 'submitter', approvedById: status === 'APPROVED' ? 'approver' : null, approvedAt: status === 'APPROVED' ? '2026-10-26T02:00:00Z' : null,
    rootCause: '历史根因', verificationEvidenceFileIds: ['evidence-1'] });
  render(<MemoryRouter><CustomerComplaintEightDPanel complaintId="complaint-1" organizationId="org-1" title="历史客诉原始标题" /></MemoryRouter>);
  const report = await screen.findByRole('link', { name: 'OLD-CQ-8D' });
  expect(report).toHaveAttribute('href', '/app/problem-workspace/problem-1?instanceId=instance-1&view=report&organizationId=org-1');
  expect(screen.getByRole('heading', { name: '历史客诉原始标题' })).toBeVisible();
  expect(screen.getByText(label)).toBeVisible();
  expect(screen.getByText('历史根因')).toBeVisible();
  if (status === 'APPROVED') expect(screen.getByText(/approver/)).toBeVisible();
  expect(vi.mocked(AttachmentPanel).mock.lastCall?.[0]).toMatchObject({ readOnly: true, fileIds: ['evidence-1'] });
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('/api/v1/customer-quality/complaints/complaint-1/8d?organizationId=org-1', { signal: expect.any(AbortSignal) }, { replayAfterReauthentication: false });
});
