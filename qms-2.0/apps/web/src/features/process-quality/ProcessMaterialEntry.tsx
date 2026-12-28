import type { components } from '@qms/contracts';
import { Alert, AutoComplete, Button, Form, Input, Select, Spin } from 'antd';
import { ScanBarcode } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { apiRequest, ApiError } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { ProcessTraceScanner } from './ProcessTraceScanner';
import { parseMaterialBatchLabel } from './materialBatchLabel';
import './process-material-entry.css';

type Material = components['schemas']['ProcessDefectMaterialInputDto'];
type MaterialMasterPage = components['schemas']['MaterialMasterPageDto'];
type Supplier = components['schemas']['SupplierProfileDto'];
type SupplierPage = components['schemas']['SupplierProfilePageDto'];
type EntryFields = Pick<Material, 'materialCode' | 'materialName' | 'materialBatch' | 'supplierProfileId' | 'supplierOrganizationId' | 'manufacturer'>;
type SupplierPicker = { search: string; items: Supplier[]; nextPage?: number; loading?: boolean; error?: string };

async function findMaterial(code: string, organizationId: string | undefined, signal: AbortSignal) {
  const query = new URLSearchParams({ search: code, pageSize: '100' });
  if (organizationId) query.set('organizationId', organizationId);
  let seen = 0;
  for (let page = 1; !signal.aborted; page += 1) {
    query.set('page', String(page));
    const result = await apiRequest<MaterialMasterPage>(`/api/v1/material-masters?${query}`, { signal });
    const match = result.items.find(item => item.materialCode === code);
    if (match) return match;
    seen += result.items.length;
    if (seen >= result.total) return;
    if (!result.items.length) throw new Error('物料主数据分页不完整');
  }
}

function supplierFields(supplier: Supplier | undefined): EntryFields {
  return { supplierProfileId: supplier?.id ?? null, supplierOrganizationId: supplier?.supplierOrganizationId ?? null };
}

function supplierLabel(supplier: Supplier) {
  return `${supplier.displayName}（${supplier.businessCode}）`;
}

function supplierPage(search: string, page: number, organizationId: string | undefined, signal: AbortSignal) {
  const query = new URLSearchParams({ search, page: String(page), pageSize: '50' });
  if (organizationId) query.set('organizationId', organizationId);
  return apiRequest<SupplierPage>(`/api/v1/supplier-quality/profiles?${query}`, { signal });
}

async function findSupplier(code: string, organizationId: string | undefined, signal: AbortSignal) {
  let seen = 0;
  for (let page = 1; !signal.aborted; page += 1) {
    const result = await supplierPage(code, page, organizationId, signal);
    const match = result.items.find(item => item.businessCode === code);
    if (match) return match;
    seen += result.items.length;
    if (seen >= result.total) return;
    if (!result.items.length) throw new Error('供应商档案分页不完整');
  }
}

const supplierReadDenied = (cause: unknown) => cause instanceof ApiError && (cause.status === 403 || cause.status === 401);

export function ProcessMaterialEntry({ number, value, suppliers, canReadSuppliers, organizationId, disabled, onChange, onLookupPendingChange, onSupplierResolved }: {
  number: number;
  value?: EntryFields;
  suppliers: readonly Supplier[];
  canReadSuppliers: boolean;
  organizationId?: string;
  disabled?: boolean;
  onChange: (patch: EntryFields) => void;
  onLookupPendingChange?: (pending: boolean) => void;
  onSupplierResolved?: (supplier: Supplier) => void;
}) {
  const fieldId = useId();
  const authorization = useWorkTabsStore(state => state.authorizationGeneration);
  const [scanning, setScanning] = useState(false);
  const [pending, setPending] = useState<'manual' | 'scan'>();
  const [materialWarning, setMaterialWarning] = useState('');
  const [materialSearch, setMaterialSearch] = useState<string>();
  const [materialMatches, setMaterialMatches] = useState<MaterialMasterPage['items']>([]);
  const [supplierWarning, setSupplierWarning] = useState('');
  const [scanWarning, setScanWarning] = useState('');
  const [picker, setPicker] = useState<SupplierPicker>();
  const [resolvedSupplier, setResolvedSupplier] = useState<Supplier>();
  const [supplierDenied, setSupplierDenied] = useState(false);
  const lookup = useRef<AbortController>(undefined);
  const pickerRequest = useRef<AbortController>(undefined);
  const callbacks = useRef({ onChange, onLookupPendingChange, onSupplierResolved, suppliers });
  callbacks.current = { onChange, onLookupPendingChange, onSupplierResolved, suppliers };

  const currentAuthorization = () => authorization === useWorkTabsStore.getState().authorizationGeneration;

  useLayoutEffect(() => {
    setResolvedSupplier(undefined);
    setSupplierDenied(false);
    setSupplierWarning('');
    setScanWarning('');
  }, [organizationId, authorization, canReadSuppliers]);

  useLayoutEffect(() => {
    setPending(undefined);
    setScanning(false);
    setPicker(undefined);
    setMaterialSearch(undefined);
    setMaterialMatches([]);
    return () => {
      pickerRequest.current?.abort();
      pickerRequest.current = undefined;
      if (!lookup.current) return;
      lookup.current.abort();
      lookup.current = undefined;
      callbacks.current.onLookupPendingChange?.(false);
    };
  }, [disabled, organizationId, authorization, canReadSuppliers]);

  useEffect(() => {
    const search = materialSearch?.trim();
    if (!search || disabled) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ search, page: '1', pageSize: '20' });
    if (organizationId) query.set('organizationId', organizationId);
    const timer = window.setTimeout(() => {
      void apiRequest<MaterialMasterPage>(`/api/v1/material-masters?${query}`, { signal: controller.signal }).then(result => {
        if (!controller.signal.aborted && authorization === useWorkTabsStore.getState().authorizationGeneration) setMaterialMatches(result.items);
      }).catch(() => {
        if (!controller.signal.aborted && authorization === useWorkTabsStore.getState().authorizationGeneration) setMaterialWarning('物料查询失败，可继续输入或按 Enter 重试。');
      });
    }, 180);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [materialSearch, organizationId, authorization, disabled]);

  function cancelLookup() {
    if (!lookup.current) return;
    lookup.current.abort();
    lookup.current = undefined;
    setPending(undefined);
    callbacks.current.onLookupPendingChange?.(false);
  }

  function rememberSupplier(supplier: Supplier) {
    setResolvedSupplier(supplier);
    if (!callbacks.current.suppliers.some(item => item.id === supplier.id)) callbacks.current.onSupplierResolved?.(supplier);
  }

  function closePicker() {
    pickerRequest.current?.abort();
    pickerRequest.current = undefined;
    setPicker(undefined);
  }

  function loadSuppliers(search: string, previous?: SupplierPicker) {
    if (!canReadSuppliers || disabled || pending === 'scan' || !currentAuthorization()) return;
    pickerRequest.current?.abort();
    const controller = new AbortController();
    pickerRequest.current = controller;
    const current = () => !controller.signal.aborted && currentAuthorization();
    const page = previous?.nextPage ?? 1;
    const priorItems = previous?.items ?? [];
    setPicker({ search, items: priorItems, loading: true });
    async function load() {
      try {
        const result = await supplierPage(search.trim().slice(0, 100), page, organizationId, controller.signal);
        if (!current()) return;
        const items = [...new Map([...priorItems, ...result.items].map(supplier => [supplier.id, supplier])).values()];
        setSupplierDenied(false);
        setPicker({ search, items, nextPage: result.items.length && priorItems.length + result.items.length < result.total ? page + 1 : undefined });
      } catch (cause) {
        if (!current()) return;
        const denied = supplierReadDenied(cause);
        if (denied) {
          setSupplierDenied(true);
          setResolvedSupplier(undefined);
        }
        setPicker({ search, items: [], error: denied ? '无供应商档案读取权限。' : '供应商查询失败，请重新打开或修改搜索词后重试。' });
      } finally {
        if (pickerRequest.current === controller) pickerRequest.current = undefined;
      }
    }
    if (search && !previous) {
      const timer = window.setTimeout(() => void load(), 200);
      controller.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    } else void load();
  }

  async function resolveMaterial(code: string, scanned?: { materialBatch: string; supplierCode: string }) {
    if (disabled || !code || lookup.current || !currentAuthorization()) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && currentAuthorization();
    lookup.current = controller;
    setMaterialWarning('');
    setPending(scanned ? 'scan' : 'manual');
    callbacks.current.onLookupPendingChange?.(true);
    let lookingUpSupplier = !!scanned;
    try {
      let supplier: Supplier | undefined;
      if (scanned) {
        supplier = await findSupplier(scanned.supplierCode, organizationId, controller.signal);
        if (!current()) return;
        if (!supplier) {
          setSupplierWarning(`供应商「${scanned.supplierCode}」未匹配，原值已保留。请核对编码后重新扫描。`);
          return;
        }
        setSupplierDenied(false);
        lookingUpSupplier = false;
      }
      const material = await findMaterial(code, organizationId, controller.signal);
      if (!current()) return;
      const materialName = material?.materialName ?? null;
      if (scanned && supplier) {
        rememberSupplier(supplier);
        callbacks.current.onChange({ materialCode: code, materialName, materialBatch: scanned.materialBatch, ...supplierFields(supplier) });
        setSupplierWarning('');
      } else {
        callbacks.current.onChange({ materialName });
      }
      if (!material) setMaterialWarning(`物料「${code}」未匹配主数据，可按原编码保存。`);
    } catch (cause) {
      if (!current()) return;
      if (lookingUpSupplier) {
        const denied = supplierReadDenied(cause);
        if (denied) {
          setSupplierDenied(true);
          setResolvedSupplier(undefined);
        }
        setSupplierWarning(denied ? '无供应商档案读取权限，原值已保留。' : '供应商查询失败，原值已保留，请重新扫描。');
        return;
      }
      const denied = cause instanceof ApiError && cause.status === 403;
      const warning = denied ? '无物料主数据读取权限。' : scanned ? '物料查询失败，原值已保留，请重新扫描。' : '物料查询失败，请按 Enter 重试。';
      if (scanned) setScanWarning(warning);
      else setMaterialWarning(warning);
    } finally {
      if (lookup.current === controller) cancelLookup();
    }
  }

  function scan(raw: string) {
    if (disabled || !canReadSuppliers || !currentAuthorization()) return;
    const label = parseMaterialBatchLabel(raw);
    if (!label) { setScanWarning('批次标签格式无效或缺少编码、批次，请重新扫描。'); return; }
    setScanWarning('');
    setSupplierWarning('');
    closePicker();
    cancelLookup();
    void resolveMaterial(label.materialCode, label);
  }

  const selectedId = value?.supplierProfileId;
  const selectedSupplier = canReadSuppliers && !supplierDenied && selectedId
    ? suppliers.find(supplier => supplier.id === selectedId) ?? (resolvedSupplier?.id === selectedId ? resolvedSupplier : undefined)
    : undefined;
  const supplierOptions = (picker?.items ?? []).map(supplier => ({ value: supplier.id, label: supplierLabel(supplier) }));
  const scanPending = pending === 'scan';
  const missingMaterial = !value?.materialCode?.trim();
  return <>
    <div className="process-material-entry-tools">
      <Button type="primary" icon={<ScanBarcode size={16} />} disabled={disabled || !!pending || !canReadSuppliers} onClick={() => setScanning(true)}>扫描批次标签</Button>
    </div>
    {scanWarning ? <Alert type="warning" showIcon title={scanWarning} /> : null}
    <div className="process-material-entry-grid">
    <Form.Item label={`物料编码 ${number}`} htmlFor={`${fieldId}-material`} required
      validateStatus={missingMaterial ? 'error' : materialWarning ? 'warning' : undefined} help={missingMaterial ? '请输入物料编码。' : materialWarning || undefined}>
      <AutoComplete id={`${fieldId}-material`} value={value?.materialCode ?? ''} disabled={disabled || scanPending}
        options={materialMatches.map(item => ({ value: item.materialCode, label: `${item.materialCode} · ${item.materialName}` }))}
        onSelect={code => {
          const material = materialMatches.find(item => item.materialCode === code);
          if (material && currentAuthorization()) {
            cancelLookup();
            setMaterialSearch(undefined);
            setMaterialMatches([]);
            setMaterialWarning('');
            onChange({ materialCode: code, materialName: material.materialName });
          }
        }}
        onChange={raw => {
        const code = raw.slice(0, 100);
        cancelLookup();
        setMaterialSearch(code);
        setMaterialMatches([]);
        setMaterialWarning('');
        setScanWarning('');
        onChange(code.trim() === value?.materialCode?.trim() ? { materialCode: code } : { materialCode: code, materialName: null });
      }} onBlur={() => { setMaterialSearch(undefined); setMaterialMatches([]); if (!value?.materialName) void resolveMaterial(value?.materialCode?.trim() ?? ''); }}>
        <Input maxLength={100} onPressEnter={event => {
        event.preventDefault();
        if (!materialMatches.length) void resolveMaterial(event.currentTarget.value.trim());
      }} /></AutoComplete>
    </Form.Item>
    <Form.Item label={`物料名称 ${number}`} htmlFor={`${fieldId}-name`}>
      <Input id={`${fieldId}-name`} value={value?.materialName ?? ''} placeholder={missingMaterial || pending ? undefined : '未匹配'} readOnly disabled={disabled} suffix={pending ? <Spin size="small" aria-label="查询物料" /> : <span />} />
    </Form.Item>
    <Form.Item label={`供应商名称 ${number}`} htmlFor={`${fieldId}-supplier`}
      validateStatus={supplierWarning ? 'warning' : undefined} help={supplierWarning || undefined}>
      <Select id={`${fieldId}-supplier`} value={selectedId ?? undefined} allowClear={!supplierDenied} disabled={disabled || scanPending || !canReadSuppliers}
        open={!!picker && canReadSuppliers && !disabled && !scanPending} loading={picker?.loading}
        showSearch={{ filterOption: false, searchValue: picker?.search ?? '', onSearch: search => loadSuppliers(search) }} options={supplierOptions}
        labelRender={() => selectedSupplier ? supplierLabel(selectedSupplier) : '原供应商（资料不可用）'}
        notFoundContent={picker?.error ?? (picker?.loading ? '正在查询供应商…' : '没有匹配的供应商')}
        onOpenChange={open => { if (!open) closePicker(); else if (!picker && !pickerRequest.current) loadSuppliers(''); }}
        onPopupScroll={event => {
          const list = event.currentTarget;
          if (picker?.nextPage && !pickerRequest.current && list.scrollHeight - list.scrollTop - list.clientHeight < 32) loadSuppliers(picker.search, picker);
        }}
        onChange={id => {
          if (disabled || scanPending || !canReadSuppliers || supplierDenied || !currentAuthorization()) return;
          const supplier = picker?.items.find(item => item.id === id);
          if (id != null && !supplier) return;
          if (supplier) rememberSupplier(supplier);
          else setResolvedSupplier(undefined);
          setSupplierWarning('');
          onChange(supplierFields(supplier));
        }} />
    </Form.Item>
    <Form.Item label={`物料批次 ${number}`} htmlFor={`${fieldId}-batch`}>
      <Input id={`${fieldId}-batch`} value={value?.materialBatch ?? ''} maxLength={100} disabled={disabled || scanPending} onChange={event => { setScanWarning(''); onChange({ materialBatch: event.target.value }); }} />
    </Form.Item>
    <Form.Item label={`原厂 ${number}`} htmlFor={`${fieldId}-manufacturer`}>
      <Input id={`${fieldId}-manufacturer`} value={value?.manufacturer ?? ''} maxLength={240} disabled={disabled || scanPending}
        onChange={event => onChange({ manufacturer: event.target.value || null })} />
    </Form.Item>
    </div>
    {scanning && !disabled && canReadSuppliers ? <ProcessTraceScanner purpose="material-batch" onScan={scan} onClose={() => setScanning(false)} /> : null}
  </>;
}
