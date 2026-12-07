import type { components } from '@qms/contracts';
import { Alert, Button, Input, Modal } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { QmsLoading } from '../../components/QmsLoading';
import { useLanguage } from '../../i18n/Language';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { ledgerFields, rawText, type LedgerFields } from './customer-ledger-import';
import { LedgerConflicts, LedgerError, ledgerBase, ledgerChanges, ledgerConflicts, scopedLedger, stageLabel, type LedgerConflict, type LedgerCandidate, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';
import { ledgerDenied, useCustomerLedgerWrite } from './customer-ledger-write';
import { CustomerEngineerSelect } from './CustomerEngineerSelect';

const choices: Partial<Record<keyof LedgerFields, readonly (readonly [string, string])[]>> = {
  complaintType: [['ZERO_KM', '零公里'], ['AFTER_SALES', '售后']],
  serviceMode: [['远程指导', '远程指导'], ['现场现调', '现场现调'], ['未接到通知', '未接到通知']],
  interceptionStatus: [['是，已发备件', '是，已发备件'], ['否，索赔件', '否，索赔件'], ['否，不索赔', '否，不索赔']],
};

export function CustomerLedgerEditor({ record, organizationId, candidates, customers = [], canInvestigate = false, sourcePending = false, canDispatch, onDenied, onSaved, onClose, refreshDetail }: {
  record?: LedgerDetail; organizationId?: string; candidates: LedgerCandidate[]; canInvestigate?: boolean;
  sourcePending?: boolean; canDispatch?: () => boolean;
  customers?: components['schemas']['CustomerMasterDto'][];
  onDenied: (cause: unknown) => void; onSaved: (record: LedgerItem) => void; onClose: () => void;
  refreshDetail: () => Promise<LedgerDetail | undefined>;
}) {
  const { locale } = useLanguage();
  const [fields, setFields] = useState<LedgerFields>({ ...record?.raw });
  const [baseline, setBaseline] = useState(record);
  const [assignment, setAssignment] = useState<string | undefined>();
  const [customerId, setCustomerId] = useState<string | null | undefined>();
  const [version, setVersion] = useState(record?.version);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<unknown>();
  const [conflict, setConflict] = useState(false);
  const [conflicts, setConflicts] = useState<LedgerConflict[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const writer = useCustomerLedgerWrite(onDenied);
  const [refreshing, setRefreshing] = useState(false);
  const scope = useWorkTabsStore(state => state.sessionScope);
  const rawCode = rawText(fields.componentCode).trim();
  const componentCode = rawCode.length <= 100 ? rawCode : '';
  const candidateStage = baseline?.stage ?? null;
  const scopedCandidatesRequired = !!componentCode && (!baseline || componentCode !== rawText(baseline.raw.componentCode).trim());
  const [candidateRetry, setCandidateRetry] = useState(0);
  const [candidateRead, setCandidateRead] = useState<{ code: string; stage: typeof candidateStage; scope: typeof scope; organizationId?: string; status: 'loading' | 'ready' | 'error'; items: LedgerCandidate[]; mapping?: LedgerItem['mapping']; error?: unknown }>();
  const denied = useRef(onDenied); denied.current = onDenied;
  useEffect(() => {
    if (!scopedCandidatesRequired) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && useWorkTabsStore.getState().sessionScope === scope;
    const context = { code: componentCode, stage: candidateStage, scope, organizationId };
    setCandidateRead({ ...context, status: 'loading', items: [] });
    const query = new URLSearchParams({ componentCode });
    if (candidateStage) query.set('stage', candidateStage);
    void apiRequest<components['schemas']['CustomerLedgerCandidatesDto']>(scopedLedger(`${ledgerBase}/candidates?${query}`, organizationId), { signal: controller.signal }).then(value => {
      if (current()) setCandidateRead({ ...context, status: 'ready', items: value.items, mapping: value.mapping });
    }).catch(cause => {
      if (!current()) return;
      setCandidateRead({ ...context, status: 'error', items: [], error: cause });
      if (ledgerDenied(cause)) denied.current(cause);
    });
    return () => controller.abort();
  }, [componentCode, candidateStage, scopedCandidatesRequired, organizationId, scope, candidateRetry]);
  const currentCandidates = candidateRead?.code === componentCode && candidateRead.stage === candidateStage && candidateRead.scope === scope && candidateRead.organizationId === organizationId ? candidateRead : undefined;
  const availableCandidates = scopedCandidatesRequired ? currentCandidates?.items ?? [] : candidateStage === 'NEW_PRODUCT' ? candidates.filter(candidate => candidate.projectQualified !== false) : candidates;
  const mapping = scopedCandidatesRequired ? currentCandidates?.mapping : rawCode === rawText(baseline?.raw.componentCode).trim() ? baseline?.mapping : null;
  const mappedProject = mapping?.outcome === 'matched' ? mapping.project : null;
  const mappedAssignmentId = mappedProject?.stage === 'NEW_PRODUCT' ? mapping?.projectEngineer.assignmentId : mapping?.customerEngineer.assignmentId;
  const mappedEngineer = availableCandidates.find(candidate => candidate.assignmentId === mappedAssignmentId);
  const candidatesPending = scopedCandidatesRequired && currentCandidates?.status !== 'ready';
  const assignmentInvalid = !!assignment && !availableCandidates.some(candidate => candidate.assignmentId === assignment);
  const requestLeave = useNavigationGuard();
  useNavigationBusy(writer.busy || refreshing);
  useUnsavedChanges(dirty || writer.uncertain);
  const title = record ? '编辑台账' : '人工登记客诉';
  const conflictPending = !!conflicts.length && !confirmed;
  const customerSelection = customerId === undefined ? baseline?.customerId ?? '__AUTO__' : customerId ?? '';
  function values(detail?: LedgerDetail) { return { ...detail?.raw, customerId: detail?.customerId ?? null, qualityEngineerAssignmentId: detail?.qualityEngineerAssignmentId ?? null }; }
  function draftValues() { return { ...fields, customerId: customerId === undefined ? baseline?.customerId ?? null : customerId, qualityEngineerAssignmentId: assignment === undefined ? baseline?.qualityEngineerAssignmentId ?? null : assignment || null }; }
  function close() { if (!writer.busy && !refreshing) requestLeave(onClose, true); }
  async function refreshVersion() {
    setRefreshing(true);
    try {
      const latest = await refreshDetail();
      if (latest && !writer.signal().aborted) {
        const before = values(baseline); const local = draftValues(); const fresh = values(latest);
        const changes = ledgerChanges(before, local);
        const { customerId: nextCustomer, qualityEngineerAssignmentId: nextAssignment, ...nextFields } = { ...fresh, ...changes };
        setConflicts(ledgerConflicts(before, local, fresh)); setConfirmed(false);
        setFields(nextFields); setCustomerId('customerId' in changes ? nextCustomer : undefined); setAssignment('qualityEngineerAssignmentId' in changes ? nextAssignment ?? '' : undefined);
        setBaseline(latest); setVersion(latest.version); setConflict(true);
      }
    }
    catch (cause) { if (!writer.signal().aborted) setError(cause); }
    finally { if (!writer.signal().aborted) setRefreshing(false); }
  }
  async function save() {
    if (writer.busy || refreshing || conflictPending || sourcePending || candidatesPending || assignmentInvalid || (record && version === undefined)) return;
    setError(undefined);
    const changed = record ? ledgerChanges(values(baseline), draftValues()) : draftValues();
    const editable: LedgerFields = Object.fromEntries(Object.entries(changed).filter(([key]) => ledgerFields.some(([field]) => field === key)));
    if (record && canInvestigate && 'investigation' in changed) editable.investigation = changed.investigation;
    const body: components['schemas']['CustomerLedgerCreateDto'] = { organizationId, fields: editable,
      ...((record ? 'qualityEngineerAssignmentId' in changed : assignment !== undefined) ? { qualityEngineerAssignmentId: changed.qualityEngineerAssignmentId } : {}),
      ...(customerId !== undefined ? { customerId } : {}) };
    try {
      const value = record
        ? await writer.write<LedgerItem>(`${ledgerBase}/${record.id}`, { ...body, expectedVersion: version! }, 'PUT', canDispatch)
        : await writer.write<LedgerItem>(ledgerBase, body, 'POST', canDispatch);
      setDirty(false); onSaved(value);
    } catch (cause) {
      if (!writer.signal().aborted) {
        setError(cause);
        if (cause instanceof ApiError && cause.status === 409 && record) { setVersion(undefined); await refreshVersion(); }
      }
    }
  }
  return <Modal open title={title} width={820} onCancel={close} keyboard={!writer.busy} mask={{ closable: !writer.busy }} closable={!writer.busy} footer={<div className="qms-dialog-actions"><Button onClick={close} disabled={writer.busy || refreshing}>取消</Button><Button aria-label={record ? '保存台账' : '登记'} type="primary" loading={writer.busy} disabled={refreshing || conflictPending || sourcePending || candidatesPending || assignmentInvalid || !!record && version === undefined} onClick={() => void save()}>{writer.uncertain ? '核对并重试原请求' : record ? '保存台账' : '登记'}</Button></div>}>
    <LedgerError cause={error} />
    {scopedCandidatesRequired && currentCandidates?.status === 'error' ? <><LedgerError cause={currentCandidates.error} /><Button onClick={() => setCandidateRetry(value => value + 1)}>重试组件候选人员</Button></> : candidatesPending ? <QmsLoading label={locale === 'en-US' ? 'Loading component candidates. Your draft is preserved.' : '正在读取组件候选人员，原草稿保留。'} /> : null}
    {assignmentInvalid && !candidatesPending ? <Alert type="warning" showIcon title="草稿选择不在当前候选人员中，请重新选择或保留映射分配；原草稿未清除。" /> : null}
    {conflict ? <Alert type="warning" showIcon title="已刷新服务器版本，草稿保留；请核对变更后再次保存。" /> : null}
    <LedgerConflicts conflicts={conflicts} confirmed={confirmed} onConfirm={setConfirmed} disabled={writer.busy || writer.uncertain || refreshing} />
    {record && version === undefined ? <Button onClick={() => void refreshVersion()} loading={refreshing}>重试读取最新版本</Button> : null}
    {writer.uncertain ? <Alert type="warning" showIcon title="上次保存结果未知，原请求已锁定；重试会使用同一幂等键及原文，不会另建一条。" /> : null}
    <fieldset disabled={writer.busy || writer.uncertain || refreshing} className="customer-ledger-form">
      <label><span>关联客户主数据（可选）</span><select aria-label="关联客户主数据" value={customerSelection} onChange={event => { const selected = event.target.value; setCustomerId(selected === '__AUTO__' || selected === baseline?.customerId ? undefined : selected || null); setConfirmed(false); setDirty(true); }}>
        {!baseline?.customerId ? <option value="__AUTO__">按客户名称或代码匹配</option> : null}<option value="">未关联</option>{baseline?.customerId && !customers.some(customer => customer.id === baseline.customerId && customer.active) ? <option value={baseline.customerId}>保留原关联（当前主数据不可用）</option> : null}{customers.filter(customer => customer.active).map(customer => <option key={customer.id} value={customer.id}>{customer.code} · {customer.name}</option>)}
      </select></label>
      {ledgerFields.map(([key, label]) => {
        const options = choices[key]; const value = rawText(fields[key]);
        return <label key={key} className={key === 'defectDescription' ? 'customer-ledger-form-wide' : undefined}><span>{label}</span>
          {options ? <select aria-label={label} value={value} onChange={event => { setFields(current => ({ ...current, [key]: event.target.value })); setConfirmed(false); setDirty(true); }}>
            <option value="">请选择 / 留空</option>{value && !options.some(([option]) => option === value) ? <option value={value}>原填写：{value}（待补正）</option> : null}{options.map(([option, text]) => <option key={option} value={option}>{text}</option>)}
          </select> : key === 'defectDescription' ? <Input.TextArea aria-label={label} rows={4} value={value} onChange={event => { setFields(current => ({ ...current, [key]: event.target.value })); setConfirmed(false); setDirty(true); }} /> : <Input aria-label={label} value={value} placeholder={key.endsWith('On') ? 'YYYY-MM-DD' : undefined} onChange={event => { setFields(current => ({ ...current, [key]: event.target.value })); setConfirmed(false); setDirty(true); }} />}
        </label>;
      })}
      {record && canInvestigate ? <label className="customer-ledger-form-wide"><span>调查情况</span><Input.TextArea aria-label="调查情况" rows={4} value={rawText(fields.investigation)} onChange={event => { setFields(current => ({ ...current, investigation: event.target.value })); setConfirmed(false); setDirty(true); }} /></label> : null}
      {mapping ? <p role="status" aria-label="组件项目映射" className="customer-ledger-form-wide">
        {mappedProject ? `${mappedProject.code} · ${mappedProject.name} · ${stageLabel(mappedProject.stage)} · ${mappedEngineer ? `建议跟进人 ${mappedEngineer.fullName || mappedEngineer.username}` : '待分配工程师'}` : '组件暂无有效项目映射，保留原组件号'}
      </p> : null}
      <div><span>实际跟进质量工程师</span><CustomerEngineerSelect label="实际跟进质量工程师" organizationId={organizationId} componentCode={componentCode} stage={candidateStage} candidates={availableCandidates} value={assignment ?? '__KEEP__'} disabled={writer.busy || writer.uncertain || refreshing || candidatesPending} onDenied={onDenied} onChange={value => { setAssignment(value === '__KEEP__' ? undefined : value); setConfirmed(false); setDirty(true); }}>
        <option value="__KEEP__">{record ? '保留当前实际跟进人' : '按映射分配（无匹配时待分配）'}</option><option value="" disabled={baseline?.status === 'CLOSED'}>{record ? '清除指定，按映射分配' : '未指定（按映射分配）'}</option>{assignmentInvalid ? <option value={assignment} disabled>草稿选择（不在当前候选，请重新选择）</option> : null}
      </CustomerEngineerSelect></div>
    </fieldset>
  </Modal>;
}
