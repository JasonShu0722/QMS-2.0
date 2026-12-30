import type { components } from '@qms/contracts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiRequest, ApiError } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { ProcessDefectBoardMaterials, type MaterialDrafts } from './ProcessDefectBoardMaterials';
import { ProcessMaterialEntry } from './ProcessMaterialEntry';

type Defect = components['schemas']['ProcessDefectDto'];

const scanner = vi.hoisted(() => ({ value: '' }));
vi.mock('../../api/client', async () => ({ ...(await vi.importActual<typeof import('../../api/client')>('../../api/client')), apiRequest: vi.fn(), csrfToken: vi.fn(), getSession: vi.fn() }));
vi.mock('./ProcessTraceScanner', () => ({ ProcessTraceScanner: ({ onScan, onClose }: { onScan: (value: string) => void; onClose: () => void }) => <button type="button" onClick={() => { onScan(scanner.value); onClose(); }}>读取测试标签</button> }));

type Material = components['schemas']['ProcessDefectMaterialInputDto'];
const original: Material = { materialCode: 'ORIGINAL', materialName: '原物料', supplierProfileId: 'profile-a', supplierOrganizationId: 'supplier-a', materialBatch: 'OLD' };
const suppliers: components['schemas']['SupplierProfileDto'][] = [
  { id: 'profile-a', version: 1, supplierOrganizationId: 'supplier-a', businessCode: '2000428-X', displayName: '同名供应商' },
  { id: 'profile-b', version: 1, supplierOrganizationId: 'supplier-b', businessCode: '2000428', displayName: '同名供应商' },
];
const materialCode = 'D0.800.R1042-03';
const request = vi.mocked(apiRequest);

function supplierQueries() {
  return request.mock.calls.filter(([path]) => path.startsWith('/api/v1/supplier-quality/profiles?'))
    .map(([path]) => new URL(path, 'http://localhost').searchParams);
}

beforeEach(() => {
  request.mockReset().mockImplementation(async (path) => {
    const { searchParams } = new URL(path, 'http://localhost');
    const page = Number(searchParams.get('page'));
    if (path.startsWith('/api/v1/supplier-quality/profiles?')) {
      const search = searchParams.get('search');
      if (search === '2000428') return { items: [suppliers[page - 1]], total: 2 };
      if (search === 'NOT-LOADED') return { items: [{ ...suppliers[0], businessCode: 'NOT-LOADED-X' }], total: 1 };
      return { items: search ? suppliers : suppliers.slice(0, 1), total: search ? 2 : 1 };
    }
    if (path.startsWith('/api/v1/process-quality/defects/material-sqes?')) return { items: [], total: 0 };
    if (!path.startsWith('/api/v1/material-masters?')) return [];
    const code = searchParams.get('search');
    const item = { id: `master-${page}`, materialCode: page === 1 ? `${code}-OTHER` : code, materialName: page === 1 ? '相似物料' : '匹配物料', version: 1 };
    return { items: [item], total: code === materialCode ? 2 : 1, page, pageSize: 1 };
  });
});

afterEach(() => { useWorkTabsStore.getState().reset(); });

function editor(knownSuppliers = suppliers.slice(0, 1)) {
  const onSaved = vi.fn();
  const onSupplierResolved = vi.fn();
  function Harness({ organizationId, canReadSuppliers }: { organizationId: string; canReadSuppliers: boolean }) {
    const [rows, setRows] = useState<Material[]>([original]);
    return <>{rows.map((row, index) => <section key={index} aria-label={`物料明细 ${index + 1}`}>
      <ProcessMaterialEntry number={index + 1} value={row} organizationId={organizationId} suppliers={knownSuppliers} canReadSuppliers={canReadSuppliers} onSupplierResolved={onSupplierResolved}
        onChange={patch => setRows(current => current.map((value, position) => position === index ? { ...value, ...patch } : value))} />
    </section>)}<button type="button" onClick={() => setRows(current => [...current, {}])}>添加物料</button>
    <button type="button" onClick={() => onSaved(rows)}>保存</button></>;
  }
  const view = render(<Harness organizationId="org" canReadSuppliers />);
  return { onSaved, onSupplierResolved, row: within(screen.getByLabelText('物料明细 1')),
    setScope: (organizationId: string, canReadSuppliers = true) => view.rerender(<Harness organizationId={organizationId} canReadSuppliers={canReadSuppliers} />) };
}

it('looks up an exact material code across pages within the record organization', async () => {
  const { row } = editor();
  const input = row.getByLabelText('物料编码 1');
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: materialCode } });
  expect(input).toHaveValue(materialCode);
  fireEvent.blur(input);
  await waitFor(() => expect(row.getByLabelText('物料名称 1')).toHaveValue('匹配物料'));
  const queries = request.mock.calls.filter(([path]) => path.startsWith('/api/v1/material-masters?')).map(([path]) => new URL(path, 'http://localhost').searchParams);
  expect(queries.map(query => [query.get('organizationId'), query.get('search'), query.get('page')])).toEqual([['org', materialCode, '1'], ['org', materialCode, '2']]);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: 'UNKNOWN' } });
  fireEvent.blur(input);
  expect(await row.findByText(/UNKNOWN.*未匹配/)).toBeVisible();
  expect(row.getByLabelText('物料名称 1')).toHaveValue('');
});

it('keeps the manufacturer separate from supplier and clears only the edited material', () => {
  const { row, onSaved } = editor();
  fireEvent.click(screen.getByText('添加物料'));
  const second = within(screen.getByLabelText('物料明细 2'));
  fireEvent.change(row.getByRole('textbox', { name: '原厂 1' }), { target: { value: '原厂甲' } });
  fireEvent.change(second.getByRole('textbox', { name: '原厂 2' }), { target: { value: '原厂乙' } });
  fireEvent.change(row.getByRole('textbox', { name: '原厂 1' }), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(onSaved).toHaveBeenCalledWith([{ ...original, manufacturer: null }, { manufacturer: '原厂乙' }]);
});

it('opens and searches the scoped supplier directory on demand and retains an unfamiliar selection', async () => {
  const { row, onSaved, onSupplierResolved } = editor();
  const select = row.getByRole('combobox', { name: '供应商名称 1' });
  expect(row.getByText('同名供应商（2000428-X）')).toBeVisible();
  expect(supplierQueries()).toHaveLength(0);
  fireEvent.mouseDown(select);
  await waitFor(() => expect(supplierQueries().map(query => [query.get('organizationId'), query.get('search') ?? '', query.get('page')])).toEqual([['org', '', '1']]));
  fireEvent.change(select, { target: { value: '同名' } });
  const first = await screen.findByText('同名供应商（2000428-X）', { selector: '.ant-select-item-option-content' });
  await waitFor(() => expect(first).toBeVisible());
  fireEvent.click(await screen.findByText('同名供应商（2000428）', { selector: '.ant-select-item-option-content' }));
  expect(supplierQueries().at(-1)?.get('search')).toBe('同名');
  expect(row.getByText('同名供应商（2000428）')).toBeVisible();
  expect(onSupplierResolved).toHaveBeenCalledExactlyOnceWith(suppliers[1]);
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(onSaved).toHaveBeenCalledWith([expect.objectContaining({ supplierProfileId: 'profile-b', supplierOrganizationId: 'supplier-b' })]);
});

it('scans into the current row and submits its lookup results and string batch only on save', async () => {
  const { row, onSaved, onSupplierResolved } = editor();
  fireEvent.click(screen.getByText('添加物料'));
  const second = within(screen.getByLabelText('物料明细 2'));
  scanner.value = `Reel&12&2000428&022114&${materialCode}&20221114`;
  fireEvent.click(second.getByRole('button', { name: '扫描批次标签' }));
  fireEvent.click(screen.getByText('读取测试标签'));
  await waitFor(() => expect(second.getByLabelText('物料名称 2')).toHaveValue('匹配物料'));
  expect(second.getByLabelText('物料编码 2')).toHaveValue(materialCode);
  expect(second.getByLabelText('物料批次 2')).toHaveValue('022114');
  expect(second.getByText('同名供应商（2000428）')).toBeVisible();
  expect(supplierQueries().map(query => [query.get('organizationId'), query.get('search'), query.get('page')])).toEqual([['org', '2000428', '1'], ['org', '2000428', '2']]);
  expect(onSupplierResolved).toHaveBeenCalledExactlyOnceWith(suppliers[1]);
  expect(row.getByLabelText('物料编码 1')).toHaveValue('ORIGINAL');
  expect(row.getByLabelText('物料批次 1')).toHaveValue('OLD');
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(onSaved).toHaveBeenCalledWith([original, expect.objectContaining({ materialCode, materialName: '匹配物料', materialBatch: '022114', supplierProfileId: 'profile-b', supplierOrganizationId: 'supplier-b' })]);
});

it('uses the current supplier mapping when a scanned code has been reassigned', async () => {
  const { row, onSaved } = editor([{ ...suppliers[0], businessCode: '2000428' }]);
  scanner.value = `Reel&12&2000428&022114&${materialCode}&20221114`;
  fireEvent.click(row.getByRole('button', { name: '扫描批次标签' }));
  fireEvent.click(screen.getByText('读取测试标签'));
  await waitFor(() => expect(row.getByLabelText('物料名称 1')).toHaveValue('匹配物料'));
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(onSaved).toHaveBeenCalledWith([expect.objectContaining({ supplierProfileId: 'profile-b' })]);
});

it('preserves the material row after labels with missing separators or fields', async () => {
  const { row } = editor();
  for (const label of ['Reel&12&2000428&221114', 'Reel&12&&221114&MAT&20221114', 'Reel&12&2000428& &MAT&20221114', 'Reel&12&2000428&221114&&20221114']) {
    scanner.value = label;
    fireEvent.click(row.getByText('扫描批次标签'));
    fireEvent.click(screen.getByText('读取测试标签'));
    expect(await row.findByText(/请重新扫描/)).toBeVisible();
    expect(row.getByLabelText('物料编码 1')).toHaveValue('ORIGINAL');
    expect(row.getByLabelText('物料名称 1')).toHaveValue('原物料');
    expect(row.getByLabelText('物料批次 1')).toHaveValue('OLD');
    expect(row.getByText('同名供应商（2000428-X）')).toBeVisible();
  }
  expect(request.mock.calls.some(([path]) => path.includes('material-masters'))).toBe(false);
});

it('retains the existing row when supplier search only finds a fuzzy match', async () => {
  const { row } = editor();
  scanner.value = `Reel&12&NOT-LOADED&022114&${materialCode}&2022-11-14`;
  fireEvent.click(row.getByRole('button', { name: '扫描批次标签' }));
  fireEvent.click(screen.getByText('读取测试标签'));
  expect(await row.findByText(/NOT-LOADED.*原值已保留/)).toBeVisible();
  expect(row.getByText('同名供应商（2000428-X）')).toBeVisible();
  expect(row.getByLabelText('物料编码 1')).toHaveValue('ORIGINAL');
  expect(row.getByLabelText('物料批次 1')).toHaveValue('OLD');
  expect(supplierQueries().at(-1)?.get('search')).toBe('NOT-LOADED');
  expect(request.mock.calls.some(([path]) => path.includes('material-masters'))).toBe(false);
});

it.each(['organization', 'authorization', 'permission'])('ignores a pending scan after a change in %s', async boundary => {
  const { row, setScope, onSupplierResolved, onSaved } = editor();
  let resolvePending!: (value: unknown) => void;
  const pending = new Promise(resolve => { resolvePending = resolve; });
  request.mockImplementationOnce(() => pending);
  scanner.value = `Reel&12&2000428&022114&${materialCode}&2022-11-14`;
  fireEvent.click(row.getByRole('button', { name: '扫描批次标签' }));
  fireEvent.click(screen.getByText('读取测试标签'));
  expect(supplierQueries()).toHaveLength(1);
  const signal = request.mock.calls[0][1]?.signal;
  if (boundary === 'organization') setScope('other-org');
  else if (boundary === 'authorization') act(() => useWorkTabsStore.getState().invalidateProblemTitles());
  else setScope('org', false);
  expect(signal?.aborted).toBe(true);
  await act(async () => resolvePending({ items: [suppliers[1]], total: 1 }));
  expect(onSupplierResolved).not.toHaveBeenCalled();
  expect(request.mock.calls.some(([path]) => path.includes('material-masters'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(onSaved).toHaveBeenCalledWith([original]);
});

it('preserves the original row when supplier search is denied', async () => {
  const { row, onSaved, onSupplierResolved } = editor();
  request.mockRejectedValueOnce(new ApiError({ code: 'FORBIDDEN', message: 'denied' }, 403));
  scanner.value = `Reel&12&2000428&022114&${materialCode}&2022-11-14`;
  fireEvent.click(row.getByRole('button', { name: '扫描批次标签' }));
  fireEvent.click(screen.getByText('读取测试标签'));
  expect(await row.findByText(/无供应商档案读取权限.*原值已保留/)).toBeVisible();
  expect(onSupplierResolved).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(onSaved).toHaveBeenCalledWith([original]);
});

function legacyBoard(direct: boolean, sector?: string, confirmedPcba?: string) {
  const material = {
    ...(confirmedPcba ? { pcbaNumber: confirmedPcba, pcbaConfirmed: true } : {}),
    id: 'legacy-material', organizationId: 'org', defectId: 'defect', position: 0,
    materialCode: 'LEGACY', supplierOrganizationId: 'supplier-a', verification: 'UNREVIEWED',
    verificationNotes: null, verifiedById: null, verifiedAt: null, verificationHistory: [],
  } satisfies Defect['materials'][number];
  const record: Defect = {
    id: material.defectId, organizationId: material.organizationId, description: '历史制程不良',
    defectTypeCode: null, defectQuantity: 1, occurredAt: null, lineName: null, operationName: null,
    factoryCode: 'FACTORY_1', shift: null, operationSector: sector ?? null, productCategory: null,
    productSubcategory: null, projectName: null, projectStage: null, componentProject: null,
    pendingCompletion: false, pendingConfiguration: false, registrationIssues: [], registeredByName: null,
    traceCode: sector ? 'T-1' : null, analysisProgress: null, dispositionPlan: null, dispositionProgress: null,
    dispositionCompletedAt: null, dispositionHistory: [], ledgerStatus: 'FOLLOWING', closedById: null,
    closedAt: null, responsibilityCategory: 'MATERIAL', sourceKind: 'MANUAL', version: 1,
    materials: [material], materialVerificationHistory: [], ledgerHistory: [], classificationHistory: [],
    duplicateCount: 0, issues: [],
  };
  const onChange = vi.fn<(drafts: MaterialDrafts) => void>();
  const onIncompleteChange = vi.fn<(incomplete: boolean) => void>();
  render(<ProcessDefectBoardMaterials board="RESPONSIBILITY" records={[record]} materialId={direct ? material.id : undefined} organizationId="org"
    suppliers={[]} canReadSuppliers={false} disabled={false} showMaterials onChange={onChange} onIncompleteChange={onIncompleteChange}
    onPendingChange={vi.fn()} onSharedChange={vi.fn()} />);
  return { onChange, onIncompleteChange, materialId: material.id };
}

it.each([true, false])('allows notes and batch edits on legacy material without supplier profile access (direct: %s)', async direct => {
  const { onChange, onIncompleteChange, materialId } = legacyBoard(direct);
  if (!direct) fireEvent.click(screen.getByRole('checkbox', { name: 'LEGACY' }));
  fireEvent.change(screen.getByLabelText('补充信息 1'), { target: { value: '补记现场情况' } });
  await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ defect: { materials: [{ id: materialId, notes: '补记现场情况' }] } }));
  expect(onIncompleteChange).toHaveBeenLastCalledWith(false);

  fireEvent.change(screen.getByLabelText('物料批次 1'), { target: { value: 'NEW-LOT' } });
  expect(onChange).toHaveBeenLastCalledWith({ defect: { materials: [{ id: materialId, notes: '补记现场情况', materialBatch: 'NEW-LOT' }] } });
  expect(onIncompleteChange).toHaveBeenLastCalledWith(false);
  fireEvent.change(screen.getByLabelText('物料批次 1'), { target: { value: '' } });
  expect(onIncompleteChange).toHaveBeenLastCalledWith(false);
});

it('allows saving a new material with only its code', () => {
  const { onChange, onIncompleteChange } = legacyBoard(false);
  fireEvent.click(screen.getByRole('button', { name: '新增物料明细' }));
  fireEvent.change(screen.getByLabelText('物料编码 2'), { target: { value: 'NEW' } });
  expect(onIncompleteChange).toHaveBeenLastCalledWith(false);
  expect(onChange).toHaveBeenLastCalledWith({ defect: { materials: [{ materialCode: 'NEW', id: undefined }] } });
});

it('offers material master matches as the user types a name', async () => {
  const { row } = editor();
  const input = row.getByLabelText('物料编码 1');
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: '相似' } });
  const match = await screen.findByText('相似-OTHER · 相似物料', { selector: '.ant-select-item-option-content' });
  fireEvent.click(match);
  expect(input).toHaveValue('相似-OTHER');
  expect(row.getByLabelText('物料名称 1')).toHaveValue('相似物料');
});

it('submits a fresh confirmation when replacing a previously confirmed PCBA before saving', async () => {
  const { onChange, materialId } = legacyBoard(true, 'PCBA', 'A');
  const input = screen.getByLabelText('PCBA 编号 1');
  expect(input).toHaveValue('A');
  fireEvent.change(input, { target: { value: 'B' } });
  expect(onChange).toHaveBeenLastCalledWith({ defect: { materials: [{ id: materialId, pcbaNumber: 'B', pcbaConfirmed: false }] } });
  fireEvent.click(screen.getByRole('button', { name: '核对 PCBA 编号 1' }));
  fireEvent.click(await screen.findByRole('button', { name: '核对无误' }));
  expect(onChange).toHaveBeenLastCalledWith({ defect: { materials: [{ id: materialId, pcbaNumber: 'B', pcbaConfirmed: true }] } });
});

it.each(['PCBA', '装配'])('prefills and verifies each new PCBA number independently for %s', async sector => {
  const { onChange } = legacyBoard(false, sector);
  fireEvent.click(screen.getByRole('button', { name: '新增物料明细' }));
  fireEvent.change(screen.getByLabelText('物料编码 2'), { target: { value: 'NEW' } });
  expect(screen.getByLabelText('失效数量 2')).toHaveValue(1);
  const pcba = screen.getByLabelText('PCBA 编号 2');
  expect(pcba).toHaveValue('T-1');
  if (sector === 'PCBA') fireEvent.change(pcba, { target: { value: 'T-2' } });
  fireEvent.click(screen.getByRole('button', { name: '核对 PCBA 编号 2' }));
  fireEvent.click(await screen.findByRole('button', { name: '核对无误' }));
  expect(onChange).toHaveBeenLastCalledWith({ defect: { materials: [expect.objectContaining({ pcbaConfirmed: true })] } });
  fireEvent.change(pcba, { target: { value: sector === 'PCBA' ? 'T-1' : 'T-2' } });
  expect(screen.queryByRole('button', { name: '核对 PCBA 编号 2' })).not.toBeInTheDocument();
});
