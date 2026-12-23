import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest } from '../../api/client';
import { MaterialAnalysisRelated } from './MaterialAnalysisRelated';

const canRead = vi.hoisted(() => vi.fn(() => true));
vi.mock('../supplier-incoming/incomingUi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../supplier-incoming/incomingUi')>(),
  useIncomingGrants: () => ({ has: canRead }),
}));
vi.mock('../../api/client', async (importOriginal) => ({ ...await importOriginal<typeof import('../../api/client')>(), apiRequest: vi.fn() }));

const organizationId = 'b4f73cd9-55f5-4959-a1ce-f46614445bec';
const processId = '8f3dae12-6888-47d8-8b04-87910ccd8fa8';
const incomingId = '5b649fb1-aa3a-4475-aa93-a55c50a94a93';
const customerId = '0c2f8157-ec8b-4cd2-a779-5fa8dceaa452';
const source = { sourceId: processId, sourceDomain: 'process-quality', sourceType: 'process-defect' };
const incoming = { sourceId: incomingId, sourceDomain: 'supplier-incoming', sourceType: 'supplier-incoming-defect' };
const customer = { sourceId: customerId, sourceDomain: 'customer-quality', sourceType: 'customer-complaint' };
const fetcher = vi.mocked(apiRequest);

beforeEach(() => { fetcher.mockReset(); canRead.mockReturnValue(true); });

it('deduplicates concrete sources and rows and hides unavailable source references', async () => {
  fetcher.mockImplementation(async (path) => {
    const query = new URL(path, 'https://qms.example').searchParams;
    const sourceId = query.get('sourceId');
    const sourceDomain = query.get('sourceDomain');
    if (sourceDomain === 'CUSTOMER') throw new ApiError({ code: 'MATERIAL_ANALYSIS_SOURCE_NOT_FOUND', message: 'Source unavailable' }, 404);
    return { items: [
      { id: 'analysis', organizationId, sourceId, sourceDomain, number: 'MA-01', status: 'IN_ANALYSIS' },
      { id: 'wrong-source', organizationId, sourceId: customerId, sourceDomain, number: 'MA-OTHER', status: 'IN_ANALYSIS' },
    ], total: 2, page: 1, pageSize: 100 } as never;
  });
  render(<MemoryRouter><MaterialAnalysisRelated organizationId={organizationId} sources={[source, source, incoming, customer]} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: '查看关联解析' }));
  const region = await screen.findByRole('region', { name: '关联物料解析' });
  const link = await within(region).findByRole('link', { name: 'MA-01' });
  const destination = new URL(link.getAttribute('href')!, 'https://qms.example');
  expect(destination.pathname).toBe('/app/material-analysis');
  expect(Object.fromEntries(destination.searchParams)).toEqual({ organizationId, id: 'analysis' });
  expect(within(region).queryByText('MA-OTHER')).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('does not request association data for users without read permission', async () => {
  canRead.mockReturnValue(false);
  render(<MemoryRouter><MaterialAnalysisRelated organizationId={organizationId} sources={[source]} /></MemoryRouter>);
  await waitFor(() => expect(screen.queryByRole('button', { name: '查看关联解析' })).not.toBeInTheDocument());
  expect(fetcher).not.toHaveBeenCalled();
});
