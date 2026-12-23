import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { apiRequest, csrfToken } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { supportsEvidencePhotoCompression } from '../attachments/evidence-image';
import { MaterialAnalysisSourceActions } from './MaterialAnalysisSourceActions';
import { MaterialAnalysisPage } from './MaterialAnalysisPage';

vi.mock('../../api/client', async load => ({ ...await load<typeof import('../../api/client')>(), apiRequest: vi.fn(), csrfToken: vi.fn() }));

const organizationId = 'b4f73cd9-55f5-4959-a1ce-f46614445bec';
const sourceId = '8f3dae12-6888-47d8-8b04-87910ccd8fa8';
const previousId = '5b649fb1-aa3a-4475-aa93-a55c50a94a93';
const endpoint = '/api/v1/material-analysis';

beforeEach(() => {
  vi.mocked(csrfToken).mockReset().mockResolvedValue('test');
  vi.mocked(apiRequest).mockReset().mockImplementation(async path => {
    if (path.startsWith(endpoint + '/source?')) return { sourceVersion: 3, eligible: true, analysisCompleted: true, canCreate: true, responsibleSqeId: 'sqe', latestRequestId: previousId, latestRequestNumber: 'MA-241', latestRequestStatus: 'TERMINATED' };
    if (path === endpoint) return { id: 'next-analysis' };
    return { organizationId, permissions: ['material-analysis:requests:read'] };
  });
});

it('carries the last closed request and a required reason into the new application', async () => {
  render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisSourceActions sourceDomain="INCOMING" sourceId={sourceId} organizationId={organizationId} />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  const previous = await screen.findByText('MA-241');
  expect(previous.closest('a')?.getAttribute('href')).toContain('id=' + previousId);
  expect(screen.getByText('已终止')).toBeVisible();
  fireEvent.click(screen.getByText('再次发起物料解析'));
  fireEvent.change(await screen.findByLabelText('计划完成日期'), { target: { value: '2027-01-06' } });
  fireEvent.click(screen.getByText('提交申请'));
  expect(await screen.findByText('请填写再次发起原因')).toBeVisible();
  expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path === endpoint)).toBe(false);
  fireEvent.change(screen.getByLabelText('再次发起原因'), { target: { value: '追加批次样品' } });
  fireEvent.click(screen.getByText('提交申请'));
  await waitFor(() => {
    const request = vi.mocked(apiRequest).mock.calls.find(([path]) => path === endpoint)?.[1];
    expect(request?.method).toBe('POST');
    expect(JSON.parse(String(request?.body))).toMatchObject({ previousId, reason: '追加批次样品' });
  });
});

it('enables evidence photo conversion for analysis photos', () => {
  expect(supportsEvidencePhotoCompression('material-analysis-photo')).toBe(true);
});

it('reopens the applied progress filter from the toolbar and restores column focus', async () => {
  vi.mocked(apiRequest).mockImplementation(async path => path.startsWith(endpoint)
    ? { items: [{ id: previousId, number: 'MA-241', sourceDomain: 'INCOMING', status: 'IN_ANALYSIS', dueOn: '2026-12-26',
      updatedAt: '2026-12-23T21:40:00.000Z', overdue: true }], total: 1 }
    : { organizationId, permissions: [] });
  const { container } = render(<MemoryRouter><LanguageProvider><ConfigProvider theme={{ token: { motion: false } }}>
    <MaterialAnalysisPage />
  </ConfigProvider></LanguageProvider></MemoryRouter>);
  await screen.findByText('MA-241');
  expect(screen.getByText('已逾期')).toBeVisible();
  const trigger = within(container.querySelector('thead')!).getByLabelText('按解析进度筛选', { selector: 'button' });
  fireEvent.click(trigger);
  const panel = await screen.findByLabelText('解析筛选', { selector: '[role="dialog"]' });
  fireEvent.change(within(panel).getByLabelText('进度'), { target: { value: 'PENDING' } });
  fireEvent.click(within(panel).getByText('应用筛选'));
  await waitFor(() => expect(vi.mocked(apiRequest).mock.calls.some(([path]) => path.includes('status=PENDING'))).toBe(true));
  await waitFor(() => expect(within(container.querySelector('thead')!).getByLabelText('按解析进度筛选', { selector: 'button' })).toHaveFocus());
  fireEvent.click(screen.getByLabelText('解析筛选', { selector: 'button' }));
  expect(within(await screen.findByLabelText('解析筛选', { selector: '[role="dialog"]' })).getByLabelText('进度')).toHaveValue('PENDING');
});
