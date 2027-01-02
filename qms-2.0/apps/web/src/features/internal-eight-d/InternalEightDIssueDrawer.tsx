import type { components, operations } from '@qms/contracts';
import { Alert, Button, Drawer, Form, Input, Pagination, Radio, Select, Space, Spin, Typography } from 'antd';
import { EightDIssueEmpty } from './EightDIssueEmpty';
import { useEffect, useRef, useState } from 'react';
import { personLabel } from '../../ui/personLabel';
import { Link } from 'react-router-dom';
import { ApiError, apiRequest, csrfToken, getSession } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { denied, ProcessError } from '../process-quality/process-ledger';
import { useCustomerLedgerWrite } from '../customer-quality/customer-ledger-write';
import { EightDRecurrenceFields, type EightDRecurrence } from './EightDRecurrenceFields';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { useEightDStatus } from './eight-d-status';

type Body = components['schemas']['IssueCustomerEightDDto'] | components['schemas']['IssueNewProductEightDDto'];
type Preview = components['schemas']['CustomerEightDSourcePreviewDto'];
type Options = components['schemas']['ProcessEightDAssignmentOptionsDto'];
type Query = Pick<NonNullable<operations['ProcessEightDController_assignmentOptions']['parameters']['query']>, 'action' | 'sectionDepartmentId' | 'search'>;
type Result = components['schemas']['ProcessIssueResultDto'];
type CustomerLedgerItem = components['schemas']['CustomerLedgerItemDto'];
export type EightDIssueSource = Pick<CustomerLedgerItem, 'id' | 'version' | 'organizationId'> & { description: string; projectId?: components['schemas']['NewProductDefectSelectionDto']['project_id'] };
export type InternalEightDDomain = 'customer-quality' | 'new-product-quality';

export function customerIssueSource(record: CustomerLedgerItem): EightDIssueSource {
  return { id: record.id, organizationId: record.organizationId, version: record.version,
    description: record.normalized.defectDescription?.trim() ?? '' };
}

function defaultIssueTitle(sources: readonly EightDIssueSource[]) {
  const description = sources[0]?.description.trim();
  return description && sources.every(source => source.description.trim() === description) ? Array.from(description).slice(0, 200).join('') : '';
}

function numberingClassification(source?: Preview) {
  return source?.numberClassification;
}

export function InternalEightDIssueDrawer({ domain, organizationId, sources, onClose, onIssued, onDenied }: { domain: InternalEightDDomain; organizationId?: string; sources: EightDIssueSource[]; onClose: () => void; onIssued: (result: Result) => void; onDenied: (cause: unknown) => void }) {
  const base = `/api/v1/${domain}/eight-d`;
  const [form] = Form.useForm<Body>();
  const statusOf = useEightDStatus();
  const scope = useWorkTabsStore(state => state.sessionScope);
  const [previews, setPreviews] = useState<Preview[]>();
  const [confirmations, setConfirmations] = useState<Record<string, 'RECURRENCE' | 'NOT_RECURRENCE'>>({});
  const [recurrence, setRecurrence] = useState<EightDRecurrence>();
  const [recurrenceReason, setRecurrenceReason] = useState('');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>();
  const [previewLoading, setPreviewLoading] = useState(true);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState<unknown>();
  const [departments, setDepartments] = useState<Options['departments']>([]);
  const [users, setUsers] = useState<Options['users']>([]);
  const [selectedOwner, setSelectedOwner] = useState<Options['users'][number]>();
  const [identityInvalidated, setIdentityInvalidated] = useState(false);
  const [departmentTotal, setDepartmentTotal] = useState(0);
  const [userTotal, setUserTotal] = useState(0);
  const [emptyReason, setEmptyReason] = useState<Options['emptyReason']>();
  const [departmentPage, setDepartmentPage] = useState(1);
  const [userPage, setUserPage] = useState(1);
  const [departmentSearch, setDepartmentSearch] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [optionRevision, setOptionRevision] = useState(0);
  const [section, setSection] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const [changedRelations, setChangedRelations] = useState(false);
  const [baseline, setBaseline] = useState(sources);
  const [primarySourceId, setPrimarySourceId] = useState<string>();
  const [proposal, setProposal] = useState<{ sources: EightDIssueSource[]; context: string }>();
  const [sourceLoading, setSourceLoading] = useState(false);
  const [sourceConflict, setSourceConflict] = useState(false);
  const writer = useCustomerLedgerWrite(cause => { if (isCurrent()) onDenied(cause); });
  const requestLeave = useNavigationGuard();
  const alive = useRef(true);
  const submitting = useRef(false);
  const sourcePending = useRef(false);
  const initialScope = useRef(scope);
  const selection = JSON.stringify([domain, organizationId, sources.map(({ id, organizationId: org, projectId }) => [id, org, projectId])]);
  const context = JSON.stringify([scope, selection]);
  const liveContext = useRef(context); liveContext.current = context;
  const initialSelection = useRef(selection);
  const invalidatedRef = useRef(false);
  invalidatedRef.current ||= scope !== initialScope.current || selection !== initialSelection.current;
  const invalidated = identityInvalidated || invalidatedRef.current;
  const ownerChoices = selectedOwner && !users.some(user => user.id === selectedOwner.id) ? [selectedOwner, ...users] : users;
  const sourceRefs = baseline.map(record => ({ sourceId: record.id, expectedVersion: record.version }));
  const customer = domain === 'customer-quality';
  const classes = customer && previews ? baseline.map(source => numberingClassification(previews.find(item => item.sourceId === source.id))) : [];
  const incompleteClassification = customer && classes.includes(undefined);
  const mixedClassification = customer && !incompleteClassification && new Set(classes).size > 1;
  const selectedClass = mixedClassification ? classes[baseline.findIndex(source => source.id === primarySourceId)] : classes[0];
  const classificationBlocked = customer && (incompleteClassification || !selectedClass);
  const busy = writer.busy || previewLoading || sourceLoading;
  useUnsavedChanges(dirty || writer.uncertain);
  useNavigationBusy(writer.busy || sourceLoading || (previewLoading && dirty));
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => useWorkTabsStore.subscribe(state => {
    if (state.sessionScope === initialScope.current) return;
    invalidatedRef.current = true; setIdentityInvalidated(true); setSelectedOwner(undefined); setUsers([]); setDepartments([]); setPreviews(undefined); form.setFieldValue('ownerUserId', undefined);
  }), [form]);

  function isCurrent(expectedContext = context) {
    return alive.current && !invalidatedRef.current && liveContext.current === expectedContext && useWorkTabsStore.getState().sessionScope === scope;
  }
  async function guardRead<T>(request: Promise<T>, signal: AbortSignal, expectedContext = context) {
    try { return await request; }
    catch (cause) {
      // A sibling may already have rejected Promise.all before this read loses access.
      if (!signal.aborted && isCurrent(expectedContext) && denied(cause)) { setPreviews(undefined); onDenied(cause); }
      throw cause;
    }
  }
  function guard(signal: AbortSignal, expectedContext: string) {
    signal.throwIfAborted();
    if (!alive.current || invalidatedRef.current) throw new DOMException('Drawer closed or invalidated', 'AbortError');
    if (useWorkTabsStore.getState().sessionScope !== initialScope.current || scope !== initialScope.current) throw new ApiError({ code: 'AUTH_SESSION_REQUIRED', message: '' }, 401);
    if (liveContext.current !== expectedContext || selection !== initialSelection.current) throw new Error('来源选择已变化，请重新打开抽屉；当前草稿未提交。');
  }
  async function sourceSession(signal: AbortSignal, expectedContext: string) {
    if (!sources.length || sources.length > 100 || sources.some(record => !record.id?.trim() || !Number.isSafeInteger(record.version) || record.version < 1) || new Set(sources.map(record => record.id)).size !== sources.length) throw new Error('来源标识或版本不完整，请重新选择真实来源。');
    const session = await getSession();
    guard(signal, expectedContext);
    if (session.accountType !== 'INTERNAL' || useWorkTabsStore.getState().sessionScope !== scope || (scope && scope !== `${session.accountType}:${session.organizationId}:${session.userId}`) || sources.some(record => record.organizationId !== (organizationId ?? session.organizationId))) {
      throw new ApiError({ code: 'AUTH_SESSION_REQUIRED', message: '' }, 401);
    }
    return session;
  }
  async function readPreviews(signal: AbortSignal, records = baseline) {
    const expectedContext = context;
    await sourceSession(signal, expectedContext);
    const token = await csrfToken(signal);
    guard(signal, expectedContext);
    const body: components['schemas']['CustomerEightDSourcePreviewInputDto'] = { organizationId, sources: records.map(record => ({ sourceId: record.id, expectedVersion: record.version })) };
    const result = await apiRequest<Preview[]>(`${base}/sources/preview`, { method: 'POST', signal, headers: { 'x-csrf-token': token }, body: JSON.stringify(body) });
    guard(signal, expectedContext);
    if (result.length !== records.length || records.some(source => !result.some(item => item.sourceId === source.id))) throw new Error('来源预览不完整，请重试。');
    return result;
  }
  async function loadPreviews(records = baseline) {
    if (invalidated) return;
    setPreviewLoading(true); setError(undefined);
    try { const next = await readPreviews(writer.signal(), records); if (isCurrent()) { setPreviews(next); setConfirmations({}); setRecurrence(undefined); setRecurrenceReason(''); setSourceConflict(false); } }
    catch (cause) { if (isCurrent()) { setPreviews(undefined); setError(cause); if (cause instanceof ApiError && cause.status === 409) setSourceConflict(true); if (denied(cause)) onDenied(cause); } }
    finally { if (isCurrent()) setPreviewLoading(false); }
  }
  useEffect(() => { void loadPreviews(); }, []);
  useEffect(() => {
    setProposal(undefined);
    if (!invalidated) return;
    setPreviews(undefined); setConfirmations({}); setRecurrence(undefined); setRecurrenceReason(''); setReasons({}); setDepartments([]); setUsers([]);
    form.resetFields(); setSection(undefined); setDirty(false); setPreviewLoading(false); setSourceLoading(false); setOptionsLoading(false); setOptionsError(undefined);
    setError(new Error('来源选择或会话已变化，请重新打开抽屉。'));
  }, [context, invalidated]);

  async function refreshSources() {
    if (invalidated || submitting.current || sourcePending.current || busy || writer.uncertain) return;
    sourcePending.current = true; setSourceLoading(true); setProposal(undefined); setError(undefined);
    const signal = writer.signal(); const expectedContext = context;
    try {
      if (domain === 'new-product-quality' && baseline.some(record => !record.projectId)) throw new Error('缺少新品项目标识，无法读取来源版本；请联系维护人员补齐入口。');
      const session = await guardRead(sourceSession(signal, expectedContext), signal, expectedContext);
      const params = new URLSearchParams({ organizationId: organizationId ?? session.organizationId });
      const selections = new Map<string, Promise<components['schemas']['NewProductDefectSelectionDto'][]>>();
      const next = await Promise.all(baseline.map(async record => {
        let value: EightDIssueSource;
        if (domain === 'customer-quality') {
          const detail = await guardRead(apiRequest<components['schemas']['CustomerLedgerDetailDto']>(`/api/v1/customer-quality/ledger/${encodeURIComponent(record.id)}?${params}`, { signal }), signal, expectedContext);
          guard(signal, expectedContext);
          value = customerIssueSource(detail);
        } else {
          const projectId = record.projectId!;
          if (!selections.has(projectId)) selections.set(projectId, guardRead(apiRequest<components['schemas']['NewProductDefectSelectionDto'][]>(`/api/v1/new-product-quality/projects/${encodeURIComponent(projectId)}/defect-selections?${params}`, { signal }), signal, expectedContext));
          const rows = await selections.get(projectId)!;
          guard(signal, expectedContext);
          const selected = rows.find(row => row.id === record.id);
          if (!selected) throw new Error('来源选择已不存在，无法恢复；当前草稿已保留。');
          if (selected.project_id !== projectId) throw new Error('来源项目不一致，无法恢复；当前草稿已保留。');
          value = { id: selected.id, organizationId: selected.organization_id, projectId, version: selected.source_version, description: String(selected.source_snapshot.description ?? selected.id) };
        }
        if (value.id !== record.id || value.organizationId !== record.organizationId || !Number.isSafeInteger(value.version) || value.version < 1) throw new Error('来源读取不完整或不一致，无法恢复；当前草稿已保留。');
        return value;
      }));
      guard(signal, expectedContext); setProposal({ sources: next, context: expectedContext });
    } catch (cause) { if (isCurrent(expectedContext)) setError(cause); }
    finally { sourcePending.current = false; if (isCurrent(expectedContext)) setSourceLoading(false); }
  }
  async function adoptSources() {
    if (!proposal || submitting.current || sourcePending.current || busy || writer.uncertain) return;
    try { guard(writer.signal(), proposal.context); }
    catch (cause) { setProposal(undefined); setError(cause); if (denied(cause)) onDenied(cause); return; }
    // Only explicit adoption can discard a known failed attempt; unknown writes stay exact-retry only.
    if (customer && !form.isFieldTouched('issueTitle')) form.setFieldValue('issueTitle', defaultIssueTitle(proposal.sources));
    writer.discard(); setBaseline(proposal.sources); setPrimarySourceId(undefined); setProposal(undefined); setPreviews(undefined); setConfirmations({}); setRecurrence(undefined); setRecurrenceReason(''); setReasons({}); setDirty(true);
    setChangedRelations(false); sourcePending.current = true;
    try { await loadPreviews(proposal.sources); }
    finally { sourcePending.current = false; }
  }

  useEffect(() => {
    if (invalidated) return;
    const controller = new AbortController();
    let active = true;
    setOptionsLoading(true); setOptionsError(undefined); setEmptyReason(undefined);
    // Department and department-scoped owner searches have separate pagination.
    const departmentQuery: Query = { action: 'ISSUE', search: departmentSearch };
    const ownerQuery: Query = { action: 'ISSUE', search: userSearch, sectionDepartmentId: section };
    const read = (query: Query, page: number) => {
      const params = new URLSearchParams({ page: String(page), pageSize: '100' });
      if (organizationId) params.set('organizationId', organizationId);
      Object.entries(query).forEach(([key, value]) => { if (value !== undefined) params.set(key, value); });
      return guardRead(apiRequest<Options>(`${base}/assignment-options?${params}`, { signal: controller.signal }), controller.signal);
    };
    void Promise.all([read(departmentQuery, departmentPage), section ? read(ownerQuery, userPage) : Promise.resolve(undefined)]).then(([departmentOptions, ownerOptions]) => {
      if (!active || !isCurrent()) return;
      setDepartments(departmentOptions.departments); setDepartmentTotal(departmentOptions.departmentTotal);
      setUsers(ownerOptions?.users ?? []); setUserTotal(ownerOptions?.userTotal ?? 0); setEmptyReason(ownerOptions?.emptyReason);
      setSelectedOwner(previous => ownerOptions?.users.find(user => user.id === previous?.id) ?? previous);
    }).catch(cause => { if (active && isCurrent()) { setOptionsError(cause); setUsers([]); setDepartments([]); } }).finally(() => { if (active && isCurrent()) setOptionsLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [section, departmentPage, departmentSearch, userPage, userSearch, optionRevision, context, invalidated]);

  async function submit(values: Body) {
    if (invalidated || submitting.current || sourcePending.current || busy || proposal || sourceConflict || !previews || classificationBlocked || !sources.length || sources.length > 100) return;
    const required = customer ? previews : previews.filter(item => item.relatedProblems.length || item.hasHiddenRelations);
    if (customer && !recurrence) { setError(new Error('请选择本次发单是否复发。')); return; }
    if (!customer && required.some(item => !confirmations[item.sourceId] || confirmations[item.sourceId] === 'NOT_RECURRENCE' && (item.relatedProblems.length > 0 || item.hasHiddenRelations) && !reasons[item.sourceId]?.trim())) { setError(new Error('请逐来源明确选择复发或非复发；已有关联的非复发须填写说明。')); return; }
    submitting.current = true; setError(undefined);
    try {
      if (!writer.uncertain) {
        setPreviewLoading(true);
        const fresh = await readPreviews(writer.signal());
        const fingerprint = (items: Preview[]) => JSON.stringify(items.map(item => [item.sourceId, item.relatedSetToken, item.hasHiddenRelations, item.relatedProblems, numberingClassification(item)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
        if (fingerprint(fresh) !== fingerprint(previews)) {
          if (customer && fresh.some(item => numberingClassification(item) !== numberingClassification(previews.find(previous => previous.sourceId === item.sourceId)))) setPrimarySourceId(undefined);
          setPreviews(fresh); setConfirmations({}); setRecurrence(undefined); setRecurrenceReason(''); setChangedRelations(true); return;
        }
        if (!ownerChoices.some(user => user.id === values.ownerUserId) || values.responsibleSectionDepartmentId !== section) throw new Error('请重新选择当前科室有效负责人。');
      }
      const sourceConfirmations: Body['sourceConfirmations'] = required.map(item => {
        const reason = (customer ? recurrenceReason : reasons[item.sourceId])?.trim();
        return { sourceId: item.sourceId, relatedProblemIds: item.relatedProblems.map(problem => problem.problemId),
          relatedSetToken: item.relatedSetToken, recurrence: recurrence ?? confirmations[item.sourceId], ...(reason ? { reason } : {}) };
      });
      const customerNumbering: Pick<components['schemas']['IssueCustomerEightDDto'], 'primarySourceId'> = mixedClassification ? { primarySourceId } : {};
      const body: Body = { organizationId, sources: sourceRefs, ...customerNumbering, ...(customer ? { issueTitle: values.issueTitle?.trim() } : {}), severity: values.severity, responsibleSectionDepartmentId: values.responsibleSectionDepartmentId, ownerUserId: values.ownerUserId,
        ...(values.analysisDueAt ? { analysisDueAt: new Date(`${values.analysisDueAt}T23:59:59`).toISOString() } : {}),
        ...(values.closureDueAt ? { closureDueAt: new Date(`${values.closureDueAt}T23:59:59`).toISOString() } : {}), sourceConfirmations };
      const result = await writer.write<Result>(base, body, 'POST', () => { guard(writer.signal(), context); return !sourcePending.current; });
      if (isCurrent()) { setDirty(false); onIssued(result); }
    } catch (cause) { if (isCurrent()) { setError(cause); if (cause instanceof ApiError && cause.status === 409) { setSourceConflict(true); setPreviews(undefined); } if (denied(cause)) onDenied(cause); } }
    finally { submitting.current = false; if (isCurrent()) setPreviewLoading(false); }
  }
  const reviewSources = previews?.filter(item => item.relatedProblems.length || item.hasHiddenRelations || (customer && !numberingClassification(item))) ?? [];
  return <Drawer open title={customer ? '发起客诉 8D' : '发起正式内部8D'} size="min(760px, 100vw)" onClose={() => { if (!busy) requestLeave(onClose, true); }} closable={!busy} keyboard={!busy} mask={{ closable: !busy }}
    classNames={{ header: 'process-quality-drawer-header' }}
    extra={<Button size="small" disabled={invalidated || busy || writer.uncertain} loading={sourceLoading} onClick={() => void refreshSources()}>重新读取来源版本</Button>}
    footer={<Space><Button onClick={() => requestLeave(onClose, true)} disabled={busy}>取消</Button><Button type="primary" htmlType="submit" form="internal-eight-d-issue" loading={writer.busy || previewLoading} disabled={invalidated || !previews || busy || !!proposal || sourceConflict || classificationBlocked || (customer && !recurrence) || !!optionsError || optionsLoading}>{writer.uncertain ? '同请求重试发起8D' : '确认发起8D'}</Button></Space>}>
    <Typography.Paragraph>已选择 {sources.length} 条来源</Typography.Paragraph>
    <ProcessError cause={error} fallback={error instanceof Error ? error.message : '发单失败，请重试。'} />
    {writer.uncertain ? <Alert type="warning" title="发单结果未知；请勿更改请求，重试将使用原请求及同一幂等键。" /> : null}
    {proposal ? <section aria-label="来源版本变化" className="process-quality-source-preview">
      <Typography.Paragraph>仅重新读取了来源，尚未采用；确认采用后重新预览，风险、责任人和期限草稿保留。</Typography.Paragraph>
      {proposal.sources.map(record => <section key={record.id} className="process-quality-card"><Typography.Text strong>{record.id}</Typography.Text><Typography.Paragraph>版本：v{baseline.find(item => item.id === record.id)?.version} → v{record.version}</Typography.Paragraph><Typography.Paragraph>原描述：{baseline.find(item => item.id === record.id)?.description}</Typography.Paragraph><Typography.Paragraph>最新描述：{record.description}</Typography.Paragraph></section>)}
      <Space><Button disabled={busy || writer.uncertain} onClick={() => setProposal(undefined)}>取消恢复</Button><Button type="primary" disabled={busy || writer.uncertain} onClick={() => void adoptSources()}>确认采用并预览</Button></Space>
    </section> : null}
    {changedRelations ? <Alert type="warning" title="关联集合已变化，请按最新预览重新确认复发结论；已保留发单草稿。" /> : null}
    {previews && incompleteClassification ? <Alert type="warning" title="请补齐所选客诉的登记阶段和客诉类型，再重新读取来源版本。" /> : null}
    {previews && mixedClassification ? <fieldset disabled={busy || writer.uncertain || !!proposal}>
      <legend>编号主来源</legend>
      <Radio.Group value={primarySourceId} onChange={event => { setPrimarySourceId(event.target.value); setDirty(true); }}>
        <Space orientation="vertical">{baseline.map((record, index) => <Radio key={record.id} value={record.id}>{record.description || '待补正'} · {classes[index]}</Radio>)}</Space>
      </Radio.Group>
    </fieldset> : null}
    {previews && selectedClass && !incompleteClassification ? <Typography.Paragraph>编号分类 · ZX8D-{selectedClass}</Typography.Paragraph> : null}
    {previewLoading ? <Spin aria-label="加载来源预览" /> : !previews ? <Button disabled={invalidated} onClick={() => void loadPreviews()}>重试来源预览</Button> : reviewSources.length ? <section aria-label="发单来源预览" className="process-quality-source-preview">{reviewSources.map(item => <section key={item.sourceId} className="process-quality-card">
      <Typography.Text strong>{baseline.find(record => record.id === item.sourceId)?.description || '待补正'}</Typography.Text>
      {item.relatedProblems.map(problem => <div key={problem.problemId}><Link to={`/app/problem-workspace/${problem.problemId}`}>{problem.reportNumber}</Link> · <span>{problem.title}</span> <span>{statusOf(problem.status).label}</span></div>)}
      {item.hasHiddenRelations ? <Alert type="warning" title="另有无权查看的关联，请核对复发结论。" /> : null}
      {!customer && (item.relatedProblems.length || item.hasHiddenRelations) ? <>
      <Radio.Group aria-label={`来源复发判定 ${item.sourceId}`} disabled={busy || writer.uncertain || !!proposal} value={confirmations[item.sourceId]} onChange={event => { setDirty(true); setConfirmations(current => ({ ...current, [item.sourceId]: event.target.value })); }}><Radio value="RECURRENCE">复发</Radio><Radio value="NOT_RECURRENCE">非复发</Radio></Radio.Group><Input aria-label={`判定说明 ${item.sourceId}`} placeholder="判定说明（非复发必填）" maxLength={2000} disabled={busy || writer.uncertain || !!proposal} value={reasons[item.sourceId] ?? ''} onChange={event => { setDirty(true); setReasons(current => ({ ...current, [item.sourceId]: event.target.value })); }} />
      </> : customer && !numberingClassification(item) ? <Typography.Text type="secondary">登记阶段或客诉类型待补正</Typography.Text> : null}
    </section>)}</section> : null}
    {customer && previews && <div className="process-quality-card"><EightDRecurrenceFields value={recurrence} reason={recurrenceReason}
      disabled={invalidated || busy || writer.uncertain || !!proposal || sourceConflict}
      onChange={value => { setDirty(true); setRecurrence(value); }}
      onReasonChange={value => { setDirty(true); setRecurrenceReason(value); }} /></div>}
    <ProcessError cause={optionsError} fallback="责任候选加载失败，请重试。" />
    <Form id="internal-eight-d-issue" form={form} layout="vertical" initialValues={customer ? { issueTitle: defaultIssueTitle(sources) } : undefined}
      disabled={invalidated || busy || writer.uncertain} onValuesChange={() => setDirty(true)} onFinish={values => void submit(values)}>
      {customer && <Form.Item name="issueTitle" label="问题标题" rules={[{ required: true, whitespace: true, message: '请输入问题标题' }]}><Input maxLength={200} /></Form.Item>}
      <Form.Item name="severity" label="风险等级" rules={[{ required: true, message: '请选择风险等级' }]}><Select options={[{ value: 'LOW', label: '低' }, { value: 'MEDIUM', label: '中' }, { value: 'HIGH', label: '高' }, { value: 'CRITICAL', label: '重大' }]} /></Form.Item>
      <Form.Item name="responsibleSectionDepartmentId" label="责任科室" rules={[{ required: true, message: '请选择责任科室' }]}><Select loading={optionsLoading} showSearch filterOption={false} onSearch={value => { setDepartmentSearch(value); setDepartmentPage(1); }} options={optionsLoading ? [] : departments.map(department => ({ value: department.id, label: department.name }))} onChange={value => { setSection(value); setUsers([]); setSelectedOwner(undefined); setUserSearch(''); setUserPage(1); form.setFieldValue('ownerUserId', undefined); }} notFoundContent={<EightDIssueEmpty loading={optionsLoading} error={optionsError} search={departmentSearch} />} /></Form.Item>
      {departmentTotal > 100 ? <Pagination aria-label="责任科室候选分页" disabled={busy || writer.uncertain} current={departmentPage} pageSize={100} total={departmentTotal} showSizeChanger={false} onChange={setDepartmentPage} /> : null}
      <Form.Item name="ownerUserId" label="负责人" rules={[{ required: true, message: '请选择该科室有效负责人' }]}><Select disabled={invalidated || !section || busy || writer.uncertain} loading={optionsLoading} showSearch filterOption={false} onSearch={value => { setUserSearch(value); setUserPage(1); }} onChange={id => setSelectedOwner(users.find(user => user.id === id))} labelRender={({ label, value }) => selectedOwner?.id === value && selectedOwner ? personLabel(selectedOwner) : label ?? '请重新选择负责人'}
        options={optionsLoading ? [] : users.map(user => ({ value: user.id, label: personLabel(user) }))} notFoundContent={<EightDIssueEmpty loading={optionsLoading} error={optionsError} search={userSearch} domain={domain} reason={emptyReason} />} /></Form.Item>
      {userTotal > 100 ? <Pagination aria-label="负责人候选分页" disabled={busy || writer.uncertain} current={userPage} pageSize={100} total={userTotal} showSizeChanger={false} onChange={setUserPage} /> : null}
      {optionsError ? <Button onClick={() => setOptionRevision(value => value + 1)}>重试责任候选</Button> : null}
      <div className="process-quality-form-grid"><Form.Item name="analysisDueAt" label="分析/对策期限"><Input type="date" /></Form.Item><Form.Item name="closureDueAt" label="关闭计划"><Input type="date" /></Form.Item></div>

    </Form>
  </Drawer>;
}
