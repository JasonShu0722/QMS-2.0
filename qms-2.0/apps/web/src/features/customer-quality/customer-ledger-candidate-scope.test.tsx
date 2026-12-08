import type { components } from '@qms/contracts';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { CustomerLedgerEditor } from './customer-ledger-editor';

vi.mock('../../api/client', async () => ({ ...(await vi.importActual<typeof import('../../api/client')>('../../api/client')), apiRequest: vi.fn(), csrfToken: vi.fn(), getSession: vi.fn() }));

type MasterOptions = components['schemas']['CustomerLedgerMasterOptionsDto'];
const org = '22222222-2222-4222-8222-222222222222';
const mapped: MasterOptions['items'][number] = { code: 'COMP-42', name: '现有组件', projectCode: 'PRJ-42', stage: 'NEW_PRODUCT' };
const project: MasterOptions['items'][number] = { code: 'PRJ-17', name: '现有项目', projectCode: 'PRJ-17', stage: 'MASS_PRODUCTION' };
const readOptions = vi.fn<(kind: 'component' | 'project', search: string, signal?: AbortSignal | null) => Promise<MasterOptions>>();
const writes = () => vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method);

function mount() {
  const props = { organizationId: org, onDenied: vi.fn(), onSaved: vi.fn(), onClose: vi.fn(), refreshDetail: async () => undefined };
  return { ...render(<CustomerLedgerEditor {...props} />), props };
}

function search(label: string, term: string) {
  const field = screen.getByRole('combobox', { name: label });
  fireEvent.mouseDown(field);
  fireEvent.change(field, { target: { value: term } });
  return field;
}

beforeEach(() => {
  useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:user`);
  vi.mocked(getSession).mockReset().mockResolvedValue({ userId: 'user', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  vi.mocked(csrfToken).mockReset().mockResolvedValue('csrf');
  readOptions.mockReset().mockImplementation(async (kind, term) => {
    const item = kind === 'project' ? project : mapped;
    return { exactMatch: item.code === term, items: item.code.includes(term) ? [item] : [] };
  });
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path, init) => {
    const url = new URL(path, 'http://localhost');
    if (url.pathname.endsWith('-options')) {
      expect(url.searchParams.get('organizationId')).toBe(org);
      return readOptions(url.pathname.endsWith('component-options') ? 'component' : 'project', url.searchParams.get('search')!, init?.signal);
    }
    if (init?.method) return { id: 'saved', version: 1 };
    throw new Error(`Unexpected API: ${path}`);
  });
});

it('shows the selected registration fields and sends only those facts', async () => {
  mount();
  expect(screen.getByLabelText('追溯码')).toBeInTheDocument();
  expect(screen.queryByLabelText('VIN')).not.toBeInTheDocument();
  const region = screen.getByLabelText('发生区域');
  expect(region).toHaveRole('combobox');
  fireEvent.change(region, { target: { value: '海外' } });
  fireEvent.change(screen.getByLabelText('追溯码'), { target: { value: 'zero-km-only' } });
  fireEvent.change(screen.getByLabelText('客诉类型'), { target: { value: 'AFTER_SALES' } });
  expect(screen.getByLabelText('VIN')).toBeInTheDocument();
  expect(screen.getByLabelText('生产日期')).not.toBeRequired();
  expect(screen.getByText('补充信息').closest('details')).not.toHaveAttribute('open');
  expect(screen.queryByLabelText('追溯码')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('实际跟进质量工程师')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '登记' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({ organizationId: org, fields: { complaintType: 'AFTER_SALES', occurredAtRegion: '海外' } });
  expect(readOptions).not.toHaveBeenCalled();
});

it('selects an existing component and brings in its project and stage without reading engineer candidates', async () => {
  mount();
  search('组件号', mapped.code);
  fireEvent.click(await screen.findByRole('option', { name: /现有组件/ }));
  expect(screen.getByLabelText('项目号')).toHaveValue('PRJ-42');
  expect(screen.getByText('新品')).toBeInTheDocument();
  expect(vi.mocked(apiRequest).mock.calls.every(([path]) => !path.includes('/candidates'))).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '登记' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({ organizationId: org, fields: { complaintType: 'ZERO_KM', componentCode: mapped.code } });
});

it('adds a missing component with an explicit selection and optionally chooses an existing project', async () => {
  mount();
  search('组件号', 'NEW-42');
  fireEvent.click(await screen.findByRole('option', { name: '新建待配置组件「NEW-42」' }));
  expect(writes()).toHaveLength(0);
  search('项目号', 'PRJ');
  fireEvent.click(await screen.findByRole('option', { name: /现有项目/ }));
  fireEvent.click(screen.getByRole('button', { name: '登记' }));
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(JSON.parse(String(writes()[0][1]?.body))).toEqual({ organizationId: org, registerPendingComponent: true, fields: { complaintType: 'ZERO_KM', componentCode: 'NEW-42', projectCode: project.code } });
});

it('ignores an obsolete option lookup denial while the latest search remains usable', async () => {
  let oldSignal: AbortSignal | null | undefined;
  let rejectOld!: (error: unknown) => void;
  readOptions.mockImplementation((_kind, term, signal) => {
    if (term !== 'old') return Promise.resolve({ exactMatch: true, items: [mapped] });
    oldSignal = signal;
    return new Promise((_resolve, reject) => { rejectOld = reject; });
  });
  const { props } = mount();
  const field = search('组件号', 'old');
  await waitFor(() => expect(oldSignal).toBeDefined());
  fireEvent.change(field, { target: { value: mapped.code } });
  fireEvent.click(await screen.findByRole('option', { name: /现有组件/ }));
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => rejectOld(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403)));
  expect(props.onDenied).not.toHaveBeenCalled();
  expect(screen.getByLabelText('项目号')).toHaveValue('PRJ-42');
});
