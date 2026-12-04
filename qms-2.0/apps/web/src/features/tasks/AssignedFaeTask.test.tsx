import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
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

function mount() {
  return render(<MemoryRouter initialEntries={[`/app/my-tasks?fae=${taskId}`]}><LanguageProvider><UnsavedChangesProvider>
    <AssignedFaeTask taskId={taskId} />
  </UnsavedChangesProvider></LanguageProvider></MemoryRouter>);
}

function delayRevalidation() {
  let resolve!: (value: typeof detail) => void;
  let reject!: (cause: unknown) => void;
  const pending = new Promise<typeof detail>((onSuccess, onError) => { resolve = onSuccess; reject = onError; });
  vi.mocked(apiRequest).mockResolvedValueOnce(detail).mockReturnValueOnce(pending);
  return { resolve, reject };
}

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

it('preserves the same-version draft and its leave guard without showing the editor during revalidation', async () => {
  const pending = delayRevalidation();
  mount();
  const editor = await screen.findByLabelText('失效分析');
  fireEvent.change(editor, { target: { value: 'Unsaved analysis' } });
  act(() => publishSessionSignal('revalidate'));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
  expect(editor).toBeInTheDocument();
  expect(editor).not.toBeVisible();
  expect(editor.closest('[inert]')).not.toBeNull();
  fireEvent.click(screen.getByRole('link', { name: '返回我的待办' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('当前草稿尚未保存');
  fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
  pending.resolve(detail);
  await waitFor(() => expect(editor).toBeVisible());
  expect(editor).toBeVisible();
  expect(editor).toHaveValue('Unsaved analysis');
});

it('clears the hidden draft and its leave guard after assignment is lost on revalidation', async () => {
  const pending = delayRevalidation();
  mount();
  expect(await screen.findByText('FAE-123')).toBeVisible();
  fireEvent.change(screen.getByLabelText('失效分析'), { target: { value: 'Unsaved analysis' } });
  act(() => publishSessionSignal('revalidate'));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
  pending.reject(new ApiError({ code: 'CUSTOMER_ANALYSIS_NOT_FOUND', message: '' }, 404));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByText('FAE-123')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('失效分析')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '保存解析' })).not.toBeInTheDocument();
  const beforeUnload = new Event('beforeunload', { cancelable: true });
  fireEvent(window, beforeUnload);
  expect(beforeUnload.defaultPrevented).toBe(false);
  expect(vi.mocked(apiRequest).mock.calls.map(([path]) => path)).toEqual([detailPath, detailPath]);
});

it('keeps the draft hidden on a temporary read failure and restores it on retry', async () => {
  const pending = delayRevalidation();
  vi.mocked(apiRequest).mockResolvedValueOnce(detail);
  mount();
  const editor = await screen.findByLabelText('失效分析');
  fireEvent.change(editor, { target: { value: 'Unsaved analysis' } });
  act(() => publishSessionSignal('revalidate'));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
  pending.reject(new ApiError({ code: 'HTTP_503', message: '' }, 503));
  const retry = await screen.findByRole('button', { name: /^重\s*试$/ });
  expect(editor).toBeInTheDocument();
  expect(editor).not.toBeVisible();
  const beforeUnload = new Event('beforeunload', { cancelable: true });
  fireEvent(window, beforeUnload);
  expect(beforeUnload.defaultPrevented).toBe(true);
  fireEvent.click(retry);
  await waitFor(() => expect(editor).toBeVisible());
  expect(editor).toHaveValue('Unsaved analysis');
});

it('does not restore the draft when the revalidated task version changed', async () => {
  const pending = delayRevalidation();
  mount();
  fireEvent.change(await screen.findByLabelText('失效分析'), { target: { value: 'Unsaved analysis' } });
  act(() => publishSessionSignal('revalidate'));
  await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(2));
  pending.resolve({ ...detail, analysis: { ...record, version: 4 } });
  await waitFor(() => expect(screen.getByLabelText('失效分析')).toHaveValue(''));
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
