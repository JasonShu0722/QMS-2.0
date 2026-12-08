import type { components } from '@qms/contracts';
import { Alert, Button, Input, Modal, Select } from 'antd';
import { useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { ledgerFields, ledgerRegions, rawText, type LedgerFields } from './customer-ledger-import';
import { CustomerLedgerMasterSelect } from './customer-ledger-master-select';
import { LedgerConflicts, LedgerError, ledgerBase, ledgerChanges, ledgerConflicts, ledgerMappedProject, scopedLedger, stageLabel, type LedgerConflict, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';
import { ledgerDenied, useCustomerLedgerWrite } from './customer-ledger-write';

const choices: Partial<Record<keyof LedgerFields, readonly (readonly [string, string])[]>> = {
  complaintType: [['ZERO_KM', '零公里'], ['AFTER_SALES', '售后']],
  serviceMode: ['远程指导', '现场现调', '未接到通知'].map(value => [value, value]),
  interceptionStatus: ['是，已发备件', '否，索赔件', '否，不索赔'].map(value => [value, value]),
  occurredAtRegion: ledgerRegions.map(value => [value, value]),
};
const supplemental = new Set<keyof LedgerFields>(['purchaseOn', 'vehicleDeliveryOn', 'vehicleOfflineOn']);
const zeroOnly = new Set<keyof LedgerFields>(['onlineOn', 'barcode', 'batch']);
const afterSalesOnly = new Set<keyof LedgerFields>(['vin', 'mileage', ...supplemental]);

function complaintType(value: unknown) {
  const text = rawText(value).trim();
  return text === '售后' ? 'AFTER_SALES' : text === '零公里' ? 'ZERO_KM' : text;
}

export function isRegistrationFieldVisible(key: keyof LedgerFields, type: string | null) {
  return (type !== 'ZERO_KM' || !afterSalesOnly.has(key)) && (type !== 'AFTER_SALES' || !zeroOnly.has(key));
}

export function CustomerLedgerEditor({ record, organizationId, customers = [], canInvestigate = false, sourcePending = false, canDispatch, onDenied, onSaved, onClose, refreshDetail }: {
  record?: LedgerDetail; organizationId?: string; canInvestigate?: boolean;
  sourcePending?: boolean; canDispatch?: () => boolean;
  customers?: components['schemas']['CustomerMasterDto'][];
  onDenied: (cause: unknown) => void; onSaved: (record: LedgerItem) => void; onClose: () => void;
  refreshDetail: () => Promise<LedgerDetail | undefined>;
}) {
  const [fields, setFields] = useState<LedgerFields>(record ? { ...record.raw } : { complaintType: 'ZERO_KM' });
  const [baseline, setBaseline] = useState(record);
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
  const [continueToAttachments, setContinueToAttachments] = useState(false);
  const [created, setCreated] = useState<LedgerItem>();
  const [attachmentPending, setAttachmentPending] = useState(false);
  const writer = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  useNavigationBusy(writer.busy || refreshing);
  useUnsavedChanges(dirty || writer.uncertain || attachmentPending);
  const conflictPending = !!conflicts.length && !confirmed;
  const locked = writer.busy || writer.uncertain || refreshing;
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
  const visible = (key: keyof LedgerFields) => isRegistrationFieldVisible(key, type);
  function values(detail?: LedgerDetail) { return { ...detail?.raw, customerId: detail?.customerId ?? null }; }
  function draftValues() { return { ...fields, customerId: customerId === undefined ? baseline?.customerId ?? null : customerId }; }
  const changed = record ? ledgerChanges(values(baseline), draftValues()) : draftValues();
  const hiddenDrafts = record ? ledgerFields.filter(([key]) => key in changed && !visible(key)) : [];
  const incompatibleProject = !!mappedCode && changed.projectCode !== undefined && rawText(changed.projectCode).trim() !== mappedCode;
  const saveDisabled = refreshing || conflictPending || sourcePending || incompatibleProject || !!hiddenDrafts.length || !!record && version === undefined;
  function markDirty() { setConfirmed(false); setDirty(true); }
  function changeField(key: keyof LedgerFields, value: LedgerFields[keyof LedgerFields]) {
    setFields(current => ({ ...current, [key]: value }));
    markDirty();
  }
  function close() {
    if (!writer.busy && !refreshing) requestLeave(created ? () => onSaved(created) : onClose, true);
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
        const fieldConflicts = ledgerConflicts(before, local, fresh);
        if (!('complaintType' in changes) && (type === 'ZERO_KM' || type === 'AFTER_SALES') && type !== complaintType(fresh.complaintType)
          && ledgerFields.some(([key]) => key in changes && visible(key) && !isRegistrationFieldVisible(key, complaintType(fresh.complaintType)))) {
          changes.complaintType = local.complaintType;
          fieldConflicts.push({ field: 'complaintType', before: before.complaintType, latest: fresh.complaintType, local: local.complaintType });
        }
        const { customerId: nextCustomer, ...nextFields } = { ...fresh, ...changes };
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
        setFields(nextFields); setCustomerId('customerId' in changes ? nextCustomer : undefined);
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
  async function save(withAttachments = false) {
    if (created || writer.busy || saveDisabled) return;
    const openAttachments = writer.uncertain ? continueToAttachments : withAttachments;
    setContinueToAttachments(openAttachments);
    setError(undefined);
    const editable: LedgerFields = Object.fromEntries(ledgerFields.filter(([key]) => key in changed && visible(key)).map(([key]) => [key, changed[key]]));
    if (record && canInvestigate && 'investigation' in changed) editable.investigation = changed.investigation;
    const nextCustomer = record ? ('customerId' in changed ? changed.customerId : undefined) : customerId;
    const body: components['schemas']['CustomerLedgerCreateDto'] = { organizationId, fields: editable,
      ...(registerPendingComponent ? { registerPendingComponent: true } : {}), ...(nextCustomer !== undefined ? { customerId: nextCustomer } : {}) };
    try {
      const value = record
        ? await writer.write<LedgerItem>(`${ledgerBase}/${record.id}`, { ...body, expectedVersion: version! }, 'PUT', canDispatch)
        : await writer.write<LedgerItem>(ledgerBase, body, 'POST', canDispatch);
      setDirty(false);
      if (openAttachments) setCreated(value);
      else onSaved(value);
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
  async function recheckAttachmentRead() {
    if (!created) return;
    const signal = writer.signal();
    try {
      await apiRequest(scopedLedger(`${ledgerBase}/${created.id}/attachments`, organizationId), { signal }, { replayAfterReauthentication: false });
    } catch (cause) {
      if (!signal.aborted && ledgerDenied(cause)) onDenied(cause);
    }
  }
  function renderField([key, label]: typeof ledgerFields[number]) {
    const options = choices[key];
    const value = key === 'complaintType' ? type : rawText(fields[key]);
    return <label key={key} className={key === 'defectDescription' ? 'customer-ledger-form-wide' : undefined}><span>{label}</span>
      {options ? <select aria-label={label} value={value} onChange={event => changeField(key, event.target.value)}>
        {key !== 'complaintType' || !value ? <option value="">请选择 / 留空</option> : null}
        {value && !options.some(([option]) => option === value) ? <option value={value}>{value}（原填写）</option> : null}
        {options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
      </select> : key === 'defectDescription' ? <Input.TextArea aria-label={label} rows={4} value={value} onChange={event => changeField(key, event.target.value)} />
        : <Input aria-label={label} value={value} inputMode={key === 'mileage' || key === 'quantity' ? 'numeric' : undefined} placeholder={key.endsWith('On') ? 'YYYY-MM-DD' : undefined} onChange={event => changeField(key, event.target.value)} />}
    </label>;
  }
  const mainFields = ledgerFields.filter(([key]) => !['complaintType', 'customerName', 'componentCode', 'projectCode', 'productModel'].includes(key) && !supplemental.has(key) && visible(key));
  if (created) return <Modal open title="人工登记客诉" width={820} onCancel={close} footer={<Button aria-label="完成" type="primary" onClick={close}>完成</Button>}>
    <AttachmentPanel heading="客诉来源附件" resource={{ resourceType: 'CustomerComplaint', resourceId: created.id }} fileIds={[]}
      beforeUpload={<Alert type="success" showIcon title="客诉已登记" />}
      onLocalPendingChange={setAttachmentPending} onAccessDenied={onDenied} onWriteAccessDenied={() => void recheckAttachmentRead()} />
  </Modal>;
  return <Modal open title={record ? '编辑台账' : '人工登记客诉'} width={820} onCancel={close} keyboard={!writer.busy} mask={{ closable: !writer.busy }} closable={!writer.busy} footer={<div className="qms-dialog-actions">
    <Button onClick={close} disabled={writer.busy || refreshing}>取消</Button>
    {!record && !writer.uncertain ? <Button onClick={() => void save(true)} disabled={writer.busy || saveDisabled}>登记并添加附件</Button> : null}
    <Button aria-label={record ? '保存台账' : '登记'} type="primary" loading={writer.busy} disabled={saveDisabled} onClick={() => void save()}>{writer.uncertain ? '核对并重试原请求' : record ? '保存台账' : '登记'}</Button>
  </div>}>
    <LedgerError cause={error} />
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
    <fieldset disabled={locked} className="customer-ledger-form">
      {renderField(['complaintType', '客诉类型'])}
      <label><span>客户</span><Select aria-label="客户" allowClear disabled={locked} placeholder="搜索客户名称或编码" value={selectedCustomer}
        options={customerOptions} showSearch={{ optionFilterProp: 'search' }} virtual={false}
        onChange={(id?: string) => {
          setCustomerId(id ?? null);
          if (record) markDirty();
          else changeField('customerName', availableCustomers.find(customer => customer.id === id)?.name ?? null);
        }} /></label>
      <label><span>组件号</span><CustomerLedgerMasterSelect kind="component" label="组件号" value={rawText(fields.componentCode)} disabled={locked} organizationId={organizationId} onDenied={onDenied}
        onChange={(item, register) => {
          setComponent(item ?? null); setRegisterPendingComponent(!!register);
          if (item?.projectCode && selectedProject) {
            setSelectedProject(undefined);
            setFields(current => ({ ...current, componentCode: item.code, projectCode: baseline?.raw.projectCode }));
            markDirty();
          } else changeField('componentCode', item?.code ?? null);
        }} />{registerPendingComponent ? <span>待配置组件将在登记时保存</span> : null}</label>
      <label><span>项目号</span>{mappedCode ? <Input aria-label="项目号" value={mappedCode} readOnly />
        : <CustomerLedgerMasterSelect kind="project" label="项目号" value={rawText(fields.projectCode)} disabled={locked} organizationId={organizationId} onDenied={onDenied}
          onChange={item => { setSelectedProject(item); changeField('projectCode', item?.code ?? null); }} />}
        {projectStage ? <span>{stageLabel(projectStage)}</span> : null}</label>
      {mainFields.map(renderField)}
      {type === 'AFTER_SALES' ? <details className="customer-ledger-form-wide"><summary>补充信息</summary>
        <div className="customer-ledger-form">{ledgerFields.filter(([key]) => supplemental.has(key)).map(renderField)}</div></details> : null}
      {record && canInvestigate ? <label className="customer-ledger-form-wide"><span>调查情况</span><Input.TextArea aria-label="调查情况" rows={4} value={rawText(fields.investigation)} onChange={event => changeField('investigation', event.target.value)} /></label> : null}
    </fieldset>
  </Modal>;
}
