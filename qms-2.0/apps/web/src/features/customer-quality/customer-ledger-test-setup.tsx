import type { components } from '@qms/contracts';
import { fireEvent, render, screen, type RenderResult } from '@testing-library/react';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, vi } from 'vitest';
import { apiRequest, csrfToken, getSession } from '../../api/client';
import { LanguageProvider } from '../../i18n/Language';
import { UnsavedChangesProvider } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { CustomerQualityPage } from './CustomerQualityPage';
import { CustomerLedgerDetail } from './customer-ledger-detail';

vi.mock('../../api/client', async () => ({ ...(await vi.importActual<typeof import('../../api/client')>('../../api/client')), apiRequest: vi.fn(), csrfToken: vi.fn(), getSession: vi.fn() }));
vi.mock('./CustomerMasterSection', () => ({ CustomerMasterSection: () => <div>客户主数据保留入口</div> }));
vi.setConfig({ testTimeout: 30_000 });
export const base = '/api/v1/customer-quality/ledger';
export const id = '11111111-1111-4111-8111-111111111111';
export const org = '22222222-2222-4222-8222-222222222222';
export const item: components['schemas']['CustomerLedgerDetailDto'] = {
  id, organizationId: org, complaintNumber: 'CQ-N4-1', version: 1, status: 'FOLLOWING', legacyStatus: 'OPEN', customerId: null,
  raw: { complaintType: 'AFTER_SALES', customerName: '待匹配客户', quantity: '2', mileage: '2000异常' },
  normalized: { complaintType: 'AFTER_SALES', customerName: '待匹配客户', terminalCustomerName: null, componentCode: 'C001', productModel: null, defectDescription: '真实故障', quantity: 2, vin: null, barcode: null, batch: null, mileage: null, occurredOn: null, productionOn: null, purchaseOn: null, vehicleDeliveryOn: null, vehicleOfflineOn: null, onlineOn: null, occurredAtLocation: null, occurredAtRegion: null, serviceMode: null, interceptionStatus: null, investigation: null },
  warnings: [{ field: 'mileage', code: 'INVALID_VALUE' }], registeredByUserId: 'user', qualityEngineerId: 'user', qualityEngineerAssignmentId: 'assignment', qualityEngineerSource: 'MANUAL', stage: 'NEW_PRODUCT', mapping: null,
  mileageBand: null, serviceMonths: null, misTag: null, courierNumber: null, receivedOn: null, closedAt: null, closedByUserId: null, closureNote: null, createdAt: '2026-10-26T01:00:00Z', history: [],
};
export const permissions = ['customer-quality:complaints:read', 'customer-quality:complaints:write', 'customer-quality:complaints:close', 'customer-quality:complaints:closed-edit'];
export const preview = { items: [{ rowNumber: 2, outcome: 'PREVIEW', complaintId: null, errorCode: null, warnings: item.warnings, record: item, similarities: [item] }], created: 0, supplemented: 0, skipped: 0, failed: 0, pendingCorrection: 1 };

beforeEach(() => {
  localStorage.clear();
  vi.stubEnv('NODE_ENV', 'development');
  useWorkTabsStore.getState().reset();
  useWorkTabsStore.getState().bindSession(`INTERNAL:${org}:user`);
  vi.mocked(getSession).mockReset().mockResolvedValue({ userId: 'user', organizationId: org, accountType: 'INTERNAL', landingPath: '/app/workbench' });
  vi.mocked(csrfToken).mockReset().mockResolvedValue('csrf');
  vi.mocked(apiRequest).mockReset().mockImplementation(async (path, init) => {
    if (path.includes('/my-permissions')) return { organizationId: org, permissions };
    if (path.includes('/capabilities')) return { stages: ['REGISTRATION', 'ANALYSIS', 'RESPONSIBILITY', 'DISPOSITION', 'CLOSURE'], canIssue: false };
    if (path.includes('/business-people/candidates')) return { items: [{ userId: 'user', name: '解析工程师', departments: ['质量'] }], total: 1 };
    if (path.includes('/candidates')) return { items: [{ assignmentId: 'assignment', userId: 'user', fullName: '实际工程师', username: 'qe', positionName: '项目质量', departmentName: '质量' }] };
    if (path.includes('/customers')) return [];
    if (path.startsWith(base + '/product-categories')) return { items: ['BMS'] };
    if (path.includes('/import/preview')) return preview;
    if (path.includes('/import/commit')) return { ...preview, created: 1 };
    if (path.split('?')[0] === `${base}/component-options`) return { exactMatch: true, items: [{ code: 'C001', name: '测试组件', projectCode: 'P001', stage: 'NEW_PRODUCT' }] };
    if (path.split('?')[0] === `${base}/${id}/attachments` && (!init?.method || init.method === 'GET')) return [];
    if (path.split('?')[0] === `${base}/${id}/analysis-attachments`) return [];
    if (init?.method) return { ...item, version: 2 };
    if (path.includes(`/${id}`)) return item;
    if (path.startsWith(base)) return { items: [item], total: 21, page: 1, pageSize: 20 };
    throw new Error(`Unexpected API: ${path}`);
  });
});
afterEach(() => vi.unstubAllEnvs());
export const testContent = (content: ReactNode, route = '/app/customer-quality') => <LanguageProvider><MemoryRouter initialEntries={[route]}><UnsavedChangesProvider>{content}</UnsavedChangesProvider></MemoryRouter></LanguageProvider>;
export function showContent(content: ReactNode, route = '/app/customer-quality'): RenderResult { return render(testContent(content, route)); }
export function show(route = '/app/customer-quality'): RenderResult { return showContent(<CustomerQualityPage />, route); }
export function DetailWithHeader(props: ComponentProps<typeof CustomerLedgerDetail>) {
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  return <><div ref={setHeader} /><CustomerLedgerDetail {...props} headerActions={header} /></>;
}
export const writes = () => vi.mocked(apiRequest).mock.calls.filter(([, init]) => init?.method);
export const findDescription = () => screen.findByText('真实故障', { selector: 'button' }, { timeout: 5000 });
export async function selectDropdownOption(label: string) {
  fireEvent.click(await screen.findByText(label, { selector: '.ant-select-item-option-content' }, { timeout: 5000 }));
}
