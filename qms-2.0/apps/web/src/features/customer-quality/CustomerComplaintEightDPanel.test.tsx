import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiRequest } from '../../api/client';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { CustomerComplaintEightDPanel } from './CustomerComplaintEightDPanel';

vi.mock('../../api/client', async original => ({ ...await original<typeof import('../../api/client')>(), apiRequest: vi.fn() }));
vi.mock('../attachments/AttachmentPanel', () => ({ AttachmentPanel: vi.fn(() => null) }));

beforeEach(() => vi.clearAllMocks());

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
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('/api/v1/customer-quality/complaints/complaint-1/8d?organizationId=org-1', { signal: expect.any(AbortSignal) });
});
