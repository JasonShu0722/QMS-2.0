import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { publishSessionSignal } from '../auth/session-invalidation';
import { AssignedFaeTask } from './AssignedFaeTask';

vi.mock('../../api/client', async importOriginal => ({ ...await importOriginal<typeof import('../../api/client')>(), apiRequest: vi.fn(), csrfToken: vi.fn(), getSession: vi.fn() }));
vi.mock('../attachments/AttachmentPanel', () => ({ AttachmentPanel: () => null }));

const taskId = '10000000-0000-4000-8000-000000000001';
const complaintId = '10000000-0000-4000-8000-000000000002';
const base = '/api/v1/customer-quality/analysis';
const detailPath = `${base}/fae-tasks/${taskId}`;
const record = { id: taskId, complaintId, version: 3, text: null, completedOn: null, failedPart: 'Motor', failedMaterialCode: 'M1', supplierAnalysisRequired: false, fileIds: [] };
const detail = { complaintNumber: 'FAE-123', defectDescription: 'Intermittent start', analysis: record };

function mount() { return render(<MemoryRouter><LanguageProvider><AssignedFaeTask taskId={taskId} /></LanguageProvider></MemoryRouter>); }

beforeEach(() => {
  useWorkTabsStore.getState().bindSession('INTERNAL:org:user');
  vi.mocked(getSession).mockResolvedValue({ organizationId: 'org', userId: 'user', accountType: 'INTERNAL', landingPath: '/app/workbench' });
  vi.mocked(csrfToken).mockResolvedValue('csrf');
});
afterEach(() => { vi.resetAllMocks(); useWorkTabsStore.getState().reset(); });

it('reads only the assigned projection and saves structured FAE data with the existing command', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === detailPath) return detail;
    if (path === `${base}/${taskId}/fae`) return { ...record, version: 4, organizationId: 'org', section: 'FAE', faeStatus: 'ANALYSED' };
    throw new Error(`Unexpected request: ${path}`);
  });
  mount();
  expect(await screen.findByText('FAE-123')).toBeVisible();
  expect(screen.getByText('Intermittent start')).toBeVisible();
  expect(screen.getByLabelText('失效零件')).toHaveValue('Motor');
  fireEvent.change(screen.getByLabelText('失效分析'), { target: { value: 'Confirmed intermittent failure' } });
  fireEvent.click(screen.getByRole('button', { name: '保存解析' }));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
  const [path, init] = vi.mocked(apiRequest).mock.calls[1]!;
  expect(path).toBe(`${base}/${taskId}/fae`);
  expect(init).toMatchObject({ method: 'PUT', headers: { 'x-csrf-token': 'csrf', 'Idempotency-Key': expect.any(String) } });
  expect(JSON.parse(String(init?.body))).toMatchObject({ expectedVersion: 3, text: 'Confirmed intermittent failure', failedPart: 'Motor', failedMaterialCode: 'M1', supplierAnalysisRequired: false });
  expect(await screen.findByText('解析已保存，待办已完成。')).toBeVisible();
});

it('clears task data and disables actions after assignment is lost on revalidation', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce(detail).mockRejectedValue(new ApiError({ code: 'CUSTOMER_ANALYSIS_NOT_FOUND', message: '' }, 404));
  mount();
  expect(await screen.findByText('FAE-123')).toBeVisible();
  act(() => publishSessionSignal('revalidate'));
  await waitFor(() => expect(screen.queryByText('FAE-123')).not.toBeInTheDocument());
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByRole('button', { name: '保存解析' })).not.toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([detailPath, detailPath]);
});

it('transfers through the existing FAE commands and removes the editor on success', async () => {
  const candidate = { userId: 'next', assignmentId: 'appointment', username: 'fae-next', positionName: 'Engineer' };
  const candidatesPath = `${base}/complaints/${complaintId}/candidates/FAE?limit=21&offset=0`;
  vi.mocked(apiRequest).mockImplementation(async path => {
    if (path === detailPath) return detail;
    if (path === candidatesPath) return [candidate];
    if (path === `${base}/${taskId}/transfer`) return { ...record, version: 4, organizationId: 'org', section: 'FAE', assigneeUserId: candidate.userId };
    throw new Error(`Unexpected request: ${path}`);
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: '同部门转派 FAE' }));
  await screen.findByRole('option', { name: 'fae-next · Engineer' });
  fireEvent.change(screen.getByRole('combobox', { name: '选择候选人' }), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: '确认转派' }));
  expect(await screen.findByText('FAE 待办已转派。')).toBeVisible();
  expect(screen.queryByLabelText('失效分析')).not.toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([detailPath, candidatesPath, `${base}/${taskId}/transfer`]);
  expect(JSON.parse(String(vi.mocked(apiRequest).mock.calls[2]?.[1]?.body))).toEqual({ expectedVersion: 3, assigneeUserId: 'next', assigneeAssignmentId: 'appointment' });
});
