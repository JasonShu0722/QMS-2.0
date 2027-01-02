import type { components } from '@qms/contracts';
import { Alert, Button, DatePicker, Input, Modal, Select, Switch } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { BusinessPersonSelect } from '../../ui/BusinessPersonSelect';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { ProcessTraceScanner } from '../process-quality/ProcessTraceScanner';
import { useAttachmentStaging } from '../attachments/useAttachmentStaging';
import { ledgerFields, ledgerRegions, rawText, type LedgerFields } from './customer-ledger-import';
import { CustomerEngineerSelect } from './CustomerEngineerSelect';
import { CustomerLedgerMasterSelect } from './customer-ledger-master-select';
import { LedgerConflicts, LedgerError, ledgerBase, ledgerChanges, ledgerConflicts, ledgerMappedProject, ledgerSeverityOptions, scopedLedger, stageLabel, type LedgerConflict, type LedgerDetail, type LedgerItem, type LedgerSeverity } from './customer-ledger-ui';
import { ledgerDenied, useCustomerLedgerWrite } from './customer-ledger-write';

const choices: Partial<Record<keyof LedgerFields, readonly (readonly [string, string])[]>> = {
  complaintType: [['ZERO_KM', '零公里'], ['AFTER_SALES', '售后']],
  serviceMode: ['远程指导', '现场现调', '未接到通知'].map(value => [value, value]),
  interceptionStatus: ['是，已发备件', '否，索赔件', '否，不索赔'].map(value => [value, value]),
  occurredAtRegion: ledgerRegions.map(value => [value, value]),
};
const supplemental = new Set<keyof LedgerFields>(['purchaseOn', 'vehicleDeliveryOn', 'vehicleOfflineOn']);
const zeroOnly = new Set<keyof LedgerFields>(['onlineOn', 'barcode', 'batch']);
const retiredRegistrationFields = new Set<keyof LedgerFields>(['onlineOn', 'batch']);
const afterSalesOnly = new Set<keyof LedgerFields>(['vin', 'mileage', ...supplemental]);
const registrationRequirements = {
  customerName: '请选择有效客户', componentCode: '请选择或登记待配置组件', defectDescription: '请填写详细故障描述',
  quantity: '请输入正整数件数', occurredOn: '请选择发生日期',
} satisfies Partial<Record<keyof LedgerFields, string>>;
type RequiredField = keyof typeof registrationRequirements;
type EngineerCandidates = components['schemas']['CustomerLedgerCandidatesDto'];
const dateFormat = 'YYYY-MM-DD';

function ledgerDate(value: string) {
  if (!value) return null;
  const date = dayjs(value);
  return date.isValid() && date.format(dateFormat) === value ? date : null;
}

function complaintType(value: unknown) {
  const text = rawText(value).trim();
  return text === '售后' ? 'AFTER_SALES' : text === '零公里' ? 'ZERO_KM' : text;
}

export function isRegistrationFieldVisible(key: keyof LedgerFields, type: string | null) {
  return (type !== 'ZERO_KM' || !afterSalesOnly.has(key)) && (type !== 'AFTER_SALES' || !zeroOnly.has(key));
}

function editorFields(record: LedgerDetail | undefined): LedgerFields {
  if (!record) return { complaintType: 'ZERO_KM' };
  const { barcodes, ...fields } = record.raw;
  return barcodes === undefined ? fields : { ...fields, barcode: barcodes };
}

export function CustomerLedgerEditor({ record, organizationId, customers = [], customerPickerFeedback, canInvestigate = false, canToggleAnalysis = false, sourcePending = false, canDispatch, onDenied, onSaved, onClose, refreshDetail }: {
  record?: LedgerDetail; organizationId?: string; canInvestigate?: boolean; canToggleAnalysis?: boolean;
  sourcePending?: boolean; canDispatch?: () => boolean;
  customers?: components['schemas']['CustomerMasterDto'][];
  customerPickerFeedback?: ReactNode;
  onDenied: (cause: unknown) => void; onSaved: (record: LedgerItem) => void; onClose: () => void;
  refreshDetail: () => Promise<LedgerDetail | undefined>;
}) {
  const [fields, setFields] = useState<LedgerFields>(() => editorFields(record));
  const [baseline, setBaseline] = useState(record);
  const [faOpen, setFaOpen] = useState(false);
  const [analysisUserId, setAnalyst] = useState<string | null>(null);
  const [analysisDueOn, setDue] = useState('');
  const [returnRequired, setReturn] = useState(true);
  const [courierNumber, setCourier] = useState('');
  const [followerUserId, setFollower] = useState<string | null>(null);
  const faMissing = faOpen && (!analysisUserId || !ledgerDate(analysisDueOn));
  const [severity, setSeverity] = useState<LedgerSeverity | null>(record?.severity ?? null);
  const [component, setComponent] = useState<components['schemas']['CustomerLedgerMasterOptionDto'] | null>();
  const [registerPendingComponent, setRegisterPendingComponent] = useState(false);
  const [customerId, setCustomerId] = useState<string | null | undefined>();
  const [version, setVersion] = useState(record?.version);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>();
  const [conflict, setConflict] = useState(false);
  const [conflicts, setConflicts] = useState<LedgerConflict[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [created, setCreated] = useState<LedgerItem>();
  const [attachmentOpen, setAttachmentOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [invalidScan, setInvalidScan] = useState(false);
  const [uploading, setUploading] = useState(false);
  const uploadActive = useRef(false);
  const attachments = useAttachmentStaging('CustomerComplaint');
  const [submitted, setSubmitted] = useState(false);
  const writer = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  useNavigationBusy(writer.busy || refreshing || uploading);
  useUnsavedChanges(dirty || writer.uncertain || attachments.hasFiles);
  const conflictPending = !!conflicts.length && !confirmed;
  const saving = writer.busy || uploading;
  const locked = saving || writer.uncertain || refreshing || !!created;
  const type = complaintType(fields.complaintType);
  const selectedCustomer = customerId === undefined ? baseline?.customerId ?? undefined : customerId ?? undefined;
  const originalProject = ledgerMappedProject(baseline?.mapping ?? null);
  const mappedCode = component === undefined ? originalProject?.code : component?.projectCode;
  const mappedStage = component === undefined ? originalProject?.stage : component?.stage;
  const [selectedProject, setSelectedProject] = useState<components['schemas']['CustomerLedgerMasterOptionDto']>();
  const projectStage = mappedStage ?? (selectedProject?.code === fields.projectCode ? selectedProject?.stage : null)
    ?? (component === undefined && baseline?.normalized.projectCode === rawText(fields.projectCode).trim() ? baseline?.stage : null);
  const availableCustomers = customers.filter(customer => customer.active);
  const customerOptions = availableCustomers.map(customer => ({ value: customer.id, label: customer.name, search: `${customer.name} ${customer.code}` }));
  if (selectedCustomer && !availableCustomers.some(customer => customer.id === selectedCustomer)) {
    const label = baseline?.normalized.customerName ?? '原客户档案';
    customerOptions.push({ value: selectedCustomer, label, search: label });
  }
  const visible = (key: keyof LedgerFields) => !retiredRegistrationFields.has(key) && (key === 'barcode' || isRegistrationFieldVisible(key, type));
  const requirementErrors = new Set<RequiredField>();
  if (!record) {
    if (!availableCustomers.some(customer => customer.id === selectedCustomer)) requirementErrors.add('customerName');
    if (!component?.code) requirementErrors.add('componentCode');
    if (!rawText(fields.defectDescription).trim()) requirementErrors.add('defectDescription');
    const quantity = rawText(fields.quantity).trim();
    if (!/^\d+$/.test(quantity) || Number(quantity) <= 0 || Number(quantity) > 2147483647) requirementErrors.add('quantity');
    if (!ledgerDate(rawText(fields.occurredOn))) requirementErrors.add('occurredOn');
  }

  const [engineerOpen, setEngineerOpen] = useState(false);
  const [engineerOverride, setEngineerOverride] = useState<string>();
  const [engineerAttempt, setEngineerAttempt] = useState(0);
  const [engineerResponse, setEngineerResponse] = useState<{ path: string; scope?: string; data?: EngineerCandidates }>();
  const scope = useWorkTabsStore(state => state.sessionScope);
  const denied = useRef(onDenied);
  denied.current = onDenied;
  const engineerQuery = new URLSearchParams();
  if (component?.code && !registerPendingComponent) engineerQuery.set('componentCode', component.code);
  if (projectStage) engineerQuery.set('stage', projectStage);
  const engineerPath = scopedLedger(`${ledgerBase}/candidates${engineerQuery.size ? `?${engineerQuery}` : ''}`, organizationId);
  const engineerResult = engineerResponse?.path === engineerPath && engineerResponse.scope === scope ? engineerResponse : undefined;
  const readEngineers = !record && (engineerOpen || engineerQuery.has('componentCode'));
  useEffect(() => {
    if (!readEngineers) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && useWorkTabsStore.getState().sessionScope === scope;
    void apiRequest<EngineerCandidates>(engineerPath, { signal: controller.signal }).then(data => {
      if (current()) setEngineerResponse({ path: engineerPath, scope, data });
    }).catch(cause => {
      if (!current()) return;
      setEngineerResponse({ path: engineerPath, scope });
      if (ledgerDenied(cause)) denied.current(cause);
    });
    return () => controller.abort();
  }, [engineerPath, readEngineers, scope, engineerAttempt]);
  const engineerChoices = engineerResult?.data?.items ?? [];
  const engineerMapping = engineerResult?.data?.mapping;
  const mappedEngineer = engineerMapping?.outcome === 'matched'
    ? (engineerMapping.project?.stage === 'NEW_PRODUCT' ? engineerMapping.projectEngineer : engineerMapping.customerEngineer).userId
    : undefined;
  const defaultEngineer = engineerChoices.find(candidate => candidate.userId === mappedEngineer)?.userId;
  function values(detail?: LedgerDetail) { return { ...(detail ? editorFields(detail) : {}), customerId: detail?.customerId ?? null, severity: detail?.severity ?? null }; }
  function draftValues() { return { ...fields, customerId: customerId === undefined ? baseline?.customerId ?? null : customerId, severity }; }
  const changed = record ? ledgerChanges(values(baseline), draftValues()) : draftValues();
  const hiddenDrafts = record ? ledgerFields.filter(([key]) => key in changed && !visible(key)) : [];
  const incompatibleProject = !!mappedCode && changed.projectCode !== undefined && rawText(changed.projectCode).trim() !== mappedCode;
  const saveDisabled = attachments.preparing || !created && (refreshing || conflictPending || sourcePending || incompatibleProject || !!hiddenDrafts.length || !!record && version === undefined || !record && faOpen && !canToggleAnalysis);
  function markDirty() { setConfirmed(false); setDirty(true); }
  const barcodes = Array.isArray(fields.barcode) ? fields.barcode.filter((code): code is string => typeof code === 'string')
    : rawText(fields.barcode) ? [rawText(fields.barcode)] : [];
  function updateBarcodes(codes: string[]) {
    setInvalidScan(false);
    changeField('barcode', [...new Set(codes.map(code => code.trim()).filter(Boolean))]);
  }
  function changeField(key: keyof LedgerFields, value: LedgerFields[keyof LedgerFields]) {
    setFields(current => ({ ...current, [key]: value }));
    markDirty();
  }
  function close() {
    if (!saving && !refreshing) requestLeave(created ? () => onSaved(created) : onClose, true);
  }
  async function refreshVersion() {
    setRefreshing(true);
    try {
      const latest = await refreshDetail();
      if (latest && !writer.signal().aborted) {
        const before = values(baseline);
        const local = draftValues();
        const fresh = values(latest);
        const changes = ledgerChanges(before, local);
        const customerName = (id: unknown) => customers.find(customer => customer.id === id)?.name;
        const fieldConflicts = ledgerConflicts(before, local, fresh).map(conflict => conflict.field === 'customerId' ? { ...conflict, labels: {
          before: customerName(conflict.before) ?? baseline?.normalized.customerName ?? undefined,
          latest: customerName(conflict.latest) ?? latest.normalized.customerName ?? undefined,
          local: customerName(conflict.local),
        } } : conflict);
        if (!('complaintType' in changes) && (type === 'ZERO_KM' || type === 'AFTER_SALES') && type !== complaintType(fresh.complaintType)
          && complaintType(fresh.complaintType) === 'ZERO_KM' && ledgerFields.some(([key]) => key in changes && visible(key) && afterSalesOnly.has(key))) {
          changes.complaintType = local.complaintType;
          fieldConflicts.push({ field: 'complaintType', before: before.complaintType, latest: fresh.complaintType, local: local.complaintType });
        }
        const { customerId: nextCustomer, severity: nextSeverity, ...nextFields } = { ...fresh, ...changes };
        const localComponentCode = rawText(changes.componentCode).trim();
        const keepLocalComponent = 'componentCode' in changes && localComponentCode !== rawText(fresh.componentCode).trim();
        let nextComponent = keepLocalComponent ? component : undefined;
        if (keepLocalComponent && localComponentCode) {
          const query = new URLSearchParams({ search: localComponentCode });
          const result = await apiRequest<components['schemas']['CustomerLedgerMasterOptionsDto']>(scopedLedger(`${ledgerBase}/component-options?${query}`, organizationId), { signal: writer.signal() });
          if (writer.signal().aborted) return;
          nextComponent = result.items.find(item => item.code === localComponentCode) ?? null;
        }
        setConflicts(fieldConflicts); setConfirmed(false);
        setFields(nextFields); setCustomerId('customerId' in changes ? nextCustomer : undefined); setSeverity(nextSeverity);
        setComponent(nextComponent);
        if (!keepLocalComponent || nextComponent) setRegisterPendingComponent(false);
        setBaseline(latest); setVersion(latest.version); setConflict(true);
      }
    } catch (cause) {
      if (!writer.signal().aborted) { if (ledgerDenied(cause)) onDenied(cause); else setError(cause); }
    } finally {
      if (!writer.signal().aborted) setRefreshing(false);
    }
  }
  async function uploadSelected(value: LedgerItem) {
    if (uploadActive.current) return;
    uploadActive.current = true;
    setUploading(true);
    const signal = writer.signal();
    try {
      await attachments.upload({ resourceType: 'CustomerComplaint', resourceId: value.id }, signal);
      if (!signal.aborted) onSaved(value);
    } catch (cause) {
      if (signal.aborted) return;
      setAttachmentOpen(true);
      setError(cause);
      if (cause instanceof ApiError && cause.status === 401) onDenied(cause);
      if (cause instanceof ApiError && cause.status === 403) {
        try {
          await apiRequest(scopedLedger(`${ledgerBase}/${value.id}/attachments`, organizationId), { signal }, { replayAfterReauthentication: false });
        } catch (readCause) {
          if (!signal.aborted && ledgerDenied(readCause)) onDenied(readCause);
        }
      }
    } finally {
      uploadActive.current = false;
      if (!signal.aborted) setUploading(false);
    }
  }
  async function save() {
    if (saving || saveDisabled) return;
    setSubmitted(true);
    if (!writer.uncertain && (requirementErrors.size || faMissing)) return;
    setError(undefined);
    if (created) {
      await uploadSelected(created);
      return;
    }
    const editable: LedgerFields = Object.fromEntries(ledgerFields.filter(([key]) => key in changed && visible(key)).map(([key]) => [key, changed[key]]));
    if (Array.isArray(editable.barcode)) {
      editable.barcodes = editable.barcode.filter((code): code is string => typeof code === 'string');
      delete editable.barcode;
    }
    if (record && canInvestigate && 'investigation' in changed) editable.investigation = changed.investigation;
    const nextCustomer = record ? ('customerId' in changed ? changed.customerId : undefined) : customerId;
    const body: components['schemas']['CustomerLedgerCreateDto'] = { organizationId, fields: editable,
      ...(registerPendingComponent ? { registerPendingComponent: true } : {}), ...(nextCustomer !== undefined ? { customerId: nextCustomer } : {}),
      ...(!record && canToggleAnalysis && faOpen ? { faOpen, analysisUserId, analysisDueOn } : {}),
      ...(!record ? { returnRequired, ...(returnRequired && courierNumber.trim() ? { courierNumber: courierNumber.trim() } : {}), ...(followerUserId ? { followerUserId } : {}) } : {}),
      ...(record ? 'severity' in changed ? { severity } : {} : severity ? { severity } : {}),
      ...(engineerOverride ? { qualityEngineerId: engineerOverride } : {}) };
    try {
      const value = record
        ? await writer.write<LedgerItem>(`${ledgerBase}/${record.id}`, { ...body, expectedVersion: version! }, 'PUT', canDispatch)
        : await writer.write<LedgerItem>(ledgerBase, body, 'POST', canDispatch);
      setDirty(false);
      if (!record && attachments.hasFiles) {
        setCreated(value);
        await uploadSelected(value);
      } else onSaved(value);
    } catch (cause) {
      if (!writer.signal().aborted) {
        setError(cause);
        if (record && cause instanceof ApiError && ['CONCURRENCY_CONFLICT', 'CUSTOMER_LEDGER_PROJECT_MISMATCH'].includes(cause.code)) {
          setVersion(undefined);
          await refreshVersion();
        }
      }
    }
  }
  function field(key: keyof LedgerFields | 'engineer' | 'faOpen' | 'severity' | 'analysisUserId' | 'analysisDueOn' | 'returnRequired' | 'courierNumber' | 'followerUserId', label: string, control: ReactNode, options?: { wide?: boolean; hint?: ReactNode }) {
    const required = !record && (Object.hasOwn(registrationRequirements, key) || key === 'analysisUserId' || key === 'analysisDueOn');
    const message = submitted && requirementErrors.has(key as RequiredField) ? registrationRequirements[key as RequiredField] : undefined;
    return <div key={key} data-field={key} className={`customer-ledger-editor-field${options?.wide ? ' customer-ledger-form-wide' : ''}`}>
      <span>{label}{required ? <span aria-hidden="true"> *</span> : null}</span>
      {control}{message ? <span role="alert" className="customer-ledger-editor-error">{message}</span> : null}{options?.hint}
    </div>;
  }
  function renderField([key, label]: typeof ledgerFields[number]) {
    const options = choices[key];
    const value = key === 'complaintType' ? type : rawText(fields[key]);
    const required = !record && Object.hasOwn(registrationRequirements, key);
    const invalid = submitted && requirementErrors.has(key as RequiredField);
    const attributes = { 'aria-label': label, 'aria-required': required || undefined, 'aria-invalid': invalid || undefined };
    const dateField = key.endsWith('On');
    const date = dateField ? ledgerDate(value) : null;
    const control = options ? <select {...attributes} value={value} onChange={event => changeField(key, event.target.value)}>
        {key !== 'complaintType' || !value ? <option value="">请选择 / 留空</option> : null}
        {value && !options.some(([option]) => option === value) ? <option value={value}>{value}（原填写）</option> : null}
        {options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
      </select> : key === 'defectDescription' ? <Input.TextArea {...attributes} rows={2} value={value} onChange={event => changeField(key, event.target.value)} />
      : dateField ? <DatePicker {...attributes} disabled={locked} format={dateFormat} value={date} onChange={next => changeField(key, next?.format(dateFormat) ?? null)} />
      : key === 'barcode' ? <div className="customer-ledger-barcodes">
        <Select {...attributes} mode="tags" allowClear maxCount={100} disabled={locked} value={barcodes}
          placeholder="输入后按 Enter 添加" onChange={updateBarcodes} />
        {!record && <Button disabled={locked || barcodes.length >= 100} onClick={() => { setInvalidScan(false); setScanning(true); }}>手机扫码</Button>}
      </div>
      : <Input {...attributes} value={value} inputMode={key === 'mileage' || key === 'quantity' ? 'numeric' : undefined} onChange={event => changeField(key, event.target.value)} />;
    const hint = key === 'barcode' && invalidScan ? <span role="alert" className="customer-ledger-editor-error">追溯码无效，请重新扫码或手动输入 1 至 200 个字符。</span>
      : dateField && !date && value ? <span>原填写：{value}</span> : undefined;
    return field(key, label, control, { wide: key === 'defectDescription' || key === 'barcode', hint });
  }
  const mainFields = ledgerFields.filter(([key]) => !['complaintType', 'customerName', 'componentCode', 'projectCode', 'productModel', 'terminalCustomerName'].includes(key) && !supplemental.has(key) && visible(key));
  const saveLabel = created ? attachments.hasFiles ? '重试附件上传' : '完成' : record ? '保存台账' : '登记';
  return <Modal open title={record ? '编辑台账' : '人工登记客诉'} width={820} onCancel={close} keyboard={!saving} mask={{ closable: !saving }} closable={!saving} footer={<div className="qms-dialog-actions">
    <Button onClick={close} disabled={saving || refreshing}>{created ? '关闭' : '取消'}</Button>
    <Button aria-label={saveLabel} type="primary" loading={saving} disabled={saveDisabled} onClick={() => void save()}>{writer.uncertain ? '核对并重试原请求' : saveLabel}</Button>
  </div>}>
    <LedgerError cause={error} />
    {created && !uploading ? <Alert showIcon type="info" title="客诉已登记" /> : null}
    {conflict ? <Alert type="warning" showIcon title="已刷新服务器版本，草稿保留；请核对变更后再次保存。" /> : null}
    <LedgerConflicts conflicts={conflicts} confirmed={confirmed} onConfirm={setConfirmed} disabled={locked} />
    {incompatibleProject ? <Alert type="warning" title={`本地项目号 ${rawText(changed.projectCode) || '（留空）'} 与组件映射 ${mappedCode} 不一致`}
      action={<Button disabled={locked} onClick={() => {
        setSelectedProject(undefined);
        setConflicts(current => current.filter(item => item.field !== 'projectCode'));
        changeField('projectCode', baseline?.raw.projectCode);
      }}>采用组件映射项目</Button>} /> : null}
    {hiddenDrafts.length ? <Alert type="warning" title={`当前类型下有隐藏的修改：${hiddenDrafts.map(([, label]) => label).join('、')}`}
      description="切回适用的客诉类型继续编辑，或放弃这些修改后保存。" action={<Button disabled={locked} onClick={() => {
        setFields(current => ({ ...current, ...Object.fromEntries(hiddenDrafts.map(([key]) => [key, baseline?.raw[key]])) })); markDirty();
      }}>放弃隐藏字段的修改</Button>} /> : null}
    {record && version === undefined ? <Button onClick={() => void refreshVersion()} loading={refreshing}>重试读取最新版本</Button> : null}
    {writer.uncertain ? <Alert type="warning" showIcon title="上次保存结果未知，原请求已锁定；重试会使用同一幂等键及原文，不会另建一条。" /> : null}
    <fieldset disabled={locked} className="customer-ledger-form customer-ledger-editor-grid">
      {renderField(['complaintType', '客诉类型'])}
      {field('customerName', '客户', <Select aria-label="客户" aria-required={!record || undefined} aria-invalid={submitted && requirementErrors.has('customerName') || undefined}
        allowClear disabled={locked} placeholder="搜索客户名称或编码" value={selectedCustomer}
        options={customerOptions} showSearch={{ optionFilterProp: 'search' }} virtual={false}
        onChange={(id?: string) => {
          setCustomerId(id ?? null);
          if (record) markDirty();
          else changeField('customerName', availableCustomers.find(customer => customer.id === id)?.name ?? null);
        }} />, { hint: customerPickerFeedback })}
      {renderField(['terminalCustomerName', '终端客户'])}
      {field('severity', '严重度', <Select aria-label="严重度" allowClear disabled={locked} placeholder="请选择 / 留空"
        value={severity ?? undefined} options={[...ledgerSeverityOptions]} virtual={false} onChange={(value?: LedgerSeverity) => { setSeverity(value ?? null); markDirty(); }} />)}
      {field('componentCode', '组件号', <CustomerLedgerMasterSelect kind="component" label="组件号" value={rawText(fields.componentCode)} disabled={locked} organizationId={organizationId} onDenied={onDenied}
        onChange={(item, register) => {
          setComponent(item ?? null); setRegisterPendingComponent(!!register);
          setEngineerOverride(undefined);
          if (item?.projectCode && selectedProject) {
            setSelectedProject(undefined);
            setFields(current => ({ ...current, componentCode: item.code, projectCode: baseline?.raw.projectCode }));
            markDirty();
          } else changeField('componentCode', item?.code ?? null);
        }} />, { hint: registerPendingComponent ? <span>待配置组件将在登记时保存</span> : undefined })}
      {field('projectCode', '项目号', mappedCode ? <Input aria-label="项目号" value={mappedCode} readOnly />
        : <CustomerLedgerMasterSelect kind="project" label="项目号" value={rawText(fields.projectCode)} disabled={locked} organizationId={organizationId} onDenied={onDenied}
          onChange={item => { setSelectedProject(item); setEngineerOverride(undefined); changeField('projectCode', item?.code ?? null); }} />,
        { hint: projectStage ? <span>{stageLabel(projectStage)}</span> : undefined })}
      {!record ? field('engineer', '客诉责任工程师', <CustomerEngineerSelect label="客诉责任工程师" disabled={locked}
        value={engineerOverride ?? defaultEngineer ?? ''} candidates={engineerChoices} organizationId={organizationId}
        componentCode={engineerQuery.get('componentCode') ?? undefined} stage={projectStage} onDenied={onDenied}
        loading={!engineerResult} failed={!!engineerResult && !engineerResult.data} onOpenChange={open => {
          setEngineerOpen(open);
          if (open && engineerResult && !engineerResult.data) { setEngineerResponse(undefined); setEngineerAttempt(attempt => attempt + 1); }
        }}
        onChange={(assignment?: string) => { setEngineerOverride(assignment || undefined); markDirty(); }} />) : null}
      {mainFields.filter(([key]) => key === 'quantity' || key === 'occurredOn').map(renderField)}
      {!record && <>
        {field('faOpen', '是否启动客诉解析', <div className="customer-ledger-editor-toggle"><Switch aria-label="是否启动客诉解析" checked={faOpen} disabled={locked || !canToggleAnalysis}
          onChange={enabled => { setFaOpen(enabled); markDirty(); }} /></div>)}
        {faOpen && <>
          {field('analysisUserId', 'FAE 解析人员', <BusinessPersonSelect role="FAE" label="FAE 解析人员" organizationId={organizationId} disabled={locked} value={analysisUserId} onChange={id => { setAnalyst(id); markDirty(); }} />)}
          {field('analysisDueOn', '要求完成日期', <DatePicker aria-label="要求完成日期" disabled={locked} value={ledgerDate(analysisDueOn)} onChange={date => { setDue(date?.format(dateFormat) ?? ''); markDirty(); }} />)}
          {submitted && faMissing && <span role="alert" className="customer-ledger-form-wide customer-ledger-editor-error">请选择 FAE 解析人员并填写要求完成日期</span>}
        </>}
        {field('returnRequired', '是否涉及退件', <div className="customer-ledger-editor-toggle"><Switch aria-label="是否涉及退件" checked={returnRequired} disabled={locked}
          onChange={enabled => { setReturn(enabled); markDirty(); }} /></div>)}
        {returnRequired && field('courierNumber', '快递单号', <Input aria-label="快递单号" maxLength={200} value={courierNumber} onChange={event => { setCourier(event.target.value); markDirty(); }} />)}
        {field('followerUserId', '当前跟进人', <BusinessPersonSelect role="FOLLOWER" label="当前跟进人" organizationId={organizationId} disabled={locked} value={followerUserId} onChange={id => { setFollower(id); markDirty(); }} />)}
      </>}
      {mainFields.filter(([key]) => key !== 'quantity' && key !== 'occurredOn').map(renderField)}
      {type === 'AFTER_SALES' ? <details className="customer-ledger-form-wide"><summary>补充信息</summary>
        <div className="customer-ledger-form customer-ledger-editor-grid">{ledgerFields.filter(([key]) => supplemental.has(key)).map(renderField)}</div></details> : null}
      {record && canInvestigate ? field('investigation', '调查情况', <Input.TextArea aria-label="调查情况" rows={3} value={rawText(fields.investigation)} onChange={event => changeField('investigation', event.target.value)} />, { wide: true }) : null}
    </fieldset>
    {scanning && !locked && !record && <ProcessTraceScanner onClose={() => setScanning(false)} onScan={value => {
      const code = value.trim();
      if (!code || code.length > 200 || code.includes('\0')) setInvalidScan(true);
      else if (barcodes.length < 100 && !barcodes.includes(code)) updateBarcodes([...barcodes, code]);
    }} />}
    {!record ? <details open={attachmentOpen} onToggle={event => setAttachmentOpen(event.currentTarget.open)}>
      <summary>客诉来源附件</summary>
      <AttachmentPanel heading={null} staging={attachments} readOnly={saving || writer.uncertain} />
    </details> : null}
  </Modal>;
}
