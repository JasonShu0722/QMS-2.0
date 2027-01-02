import type { components, operations } from '@qms/contracts';
import { Alert, Button, Drawer, Form, Input, Pagination, Radio, Select, Space, Spin, Typography } from 'antd';
import { EightDIssueEmpty } from '../internal-eight-d/EightDIssueEmpty';
import { useEffect, useRef, useState } from 'react';
import { personLabel } from '../../ui/personLabel';
import { Link } from 'react-router-dom';
import { apiRequest, csrfToken, getSession } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { denied, ProcessError, useProcessWrite, type Defect } from './process-ledger';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';

type Body = components['schemas']['IssueProcessEightDDto'];
import { EightDRecurrenceFields } from '../internal-eight-d/EightDRecurrenceFields';

type Preview = components['schemas']['ProcessEightDSourcePreviewDto'];
type Options = components['schemas']['ProcessEightDAssignmentOptionsDto'];
type Query = Pick<NonNullable<operations['ProcessEightDController_assignmentOptions']['parameters']['query']>, 'action' | 'sectionDepartmentId' | 'search'>;
type Result = components['schemas']['ProcessIssueResultDto'];
const base = '/api/v1/process-quality/eight-d';

export function ProcessEightDIssueDrawer({ sources, onClose, onIssued, onDenied }: { sources: Defect[]; onClose: () => void; onIssued: (result: Result) => void; onDenied: (cause?: unknown) => void }) {
  const [form] = Form.useForm<Body>();
  const scope = useWorkTabsStore(state => state.sessionScope);
  const [previews, setPreviews] = useState<Preview[]>();
  const [recurrence, setRecurrence] = useState<'RECURRENCE' | 'NOT_RECURRENCE'>();
  const [reason, setReason] = useState('');
  const [board, setBoard] = useState<Body['processBoardCode']>();
  const [error, setError] = useState<unknown>();
  const [previewLoading, setPreviewLoading] = useState(true);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState<unknown>();
  const [departments, setDepartments] = useState<Options['departments']>([]);
  const [users, setUsers] = useState<Options['users']>([]);
  const [selectedOwner, setSelectedOwner] = useState<Options['users'][number]>();
  const [invalidated, setInvalidated] = useState(false);
  const retired = useRef(false);
  const initialScope = useRef(scope);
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
  const writer = useProcessWrite(onDenied);
  const requestLeave = useNavigationGuard();
  const alive = useRef(true);
  const submitting = useRef(false);
  const sourceRefs = sources.map(record => ({ defectId: record.id, expectedVersion: record.version }));
  const relatedSources = previews?.filter(item => item.relatedProblems.length || item.hasHiddenRelations) ?? [];
  const firstSector = sources[0]?.operationSector;
  const inferredBoard = (firstSector === 'PCBA' || firstSector === '装配') && sources.every(source => source.operationSector === firstSector) ? firstSector : undefined;
  const firstDescription = sources[0]?.description?.trim();
  const commonTitle = firstDescription && sources.every(source => source.description?.trim() === firstDescription) ? Array.from(firstDescription).slice(0, 200).join('') : undefined;
  const ownerChoices = selectedOwner && !users.some(user => user.id === selectedOwner.id) ? [selectedOwner, ...users] : users;
  const current = () => alive.current && !retired.current && useWorkTabsStore.getState().sessionScope === initialScope.current;
  useUnsavedChanges(dirty || writer.uncertain);
  useNavigationBusy(writer.busy || (previewLoading && dirty));
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => useWorkTabsStore.subscribe(state => {
    if (state.sessionScope === initialScope.current) return;
    retired.current = true; setInvalidated(true); setUsers([]); setSelectedOwner(undefined); setDepartments([]); setPreviews(undefined); form.setFieldValue('ownerUserId', undefined);
  }), [form]);

  async function readPreviews(signal: AbortSignal) {
    if (!current()) throw new DOMException('Session changed', 'AbortError');
    const session = await getSession();
    signal.throwIfAborted();
    if ((scope && scope !== `${session.accountType}:${session.organizationId}:${session.userId}`) || sources.some(record => record.organizationId !== session.organizationId)) {
      onDenied(); throw new Error('会话或组织已变化，请重新选择来源。');
    }
    const token = await csrfToken(signal);
    signal.throwIfAborted();
    const body: components['schemas']['ProcessEightDSourcePreviewInputDto'] = { sources: sourceRefs };
    const result = await apiRequest<Preview[]>(`${base}/sources/preview`, { method: 'POST', signal, headers: { 'x-csrf-token': token }, body: JSON.stringify(body) });
    signal.throwIfAborted();
    if (!current()) throw new DOMException('Session changed', 'AbortError');
    if (result.length !== sources.length || sources.some(source => !result.some(item => item.defectId === source.id))) throw new Error('来源预览不完整，请重试。');
    return result;
  }
  async function loadPreviews() {
    setPreviewLoading(true); setError(undefined);
    try { const next = await readPreviews(writer.signal()); if (current()) { setPreviews(next); setRecurrence(undefined); } }
    catch (cause) { if (current()) { setPreviews(undefined); setError(cause); if (denied(cause)) onDenied(cause); } }
    finally { if (current()) setPreviewLoading(false); }
  }
  useEffect(() => { void loadPreviews(); }, []);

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
      Object.entries(query).forEach(([key, value]) => { if (value !== undefined) params.set(key, value); });
      return apiRequest<Options>(`${base}/assignment-options?${params}`, { signal: controller.signal });
    };
    void Promise.all([read(departmentQuery, departmentPage), section ? read(ownerQuery, userPage) : Promise.resolve(undefined)]).then(([departmentOptions, ownerOptions]) => {
      if (!active || !current()) return;
      setDepartments(departmentOptions.departments); setDepartmentTotal(departmentOptions.departmentTotal);
      setUsers(ownerOptions?.users ?? []); setUserTotal(ownerOptions?.userTotal ?? 0); setEmptyReason(ownerOptions?.emptyReason);
      setSelectedOwner(previous => ownerOptions?.users.find(user => user.id === previous?.id) ?? previous);
    }).catch(cause => { if (active && current()) { setOptionsError(cause); setUsers([]); setDepartments([]); if (denied(cause)) onDenied(cause); } }).finally(() => { if (active && current()) setOptionsLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [section, departmentPage, departmentSearch, userPage, userSearch, optionRevision, invalidated]);

  async function submit(values: Body) {
    if (submitting.current || !previews || !current()) return;
    const required = previews;
    if (!recurrence) { setError(new Error('请选择本次发单是否复发。')); return; }
    if (!inferredBoard && !board) { setError(new Error('所选来源板块不一致或未确认，请选择本次 8D 的板块。')); return; }
    submitting.current = true; setError(undefined);
    try {
      if (!writer.uncertain) {
        setPreviewLoading(true);
        const fresh = await readPreviews(writer.signal());
        const fingerprint = (items: Preview[]) => JSON.stringify(items.map(item => [item.defectId, item.relatedSetToken, item.hasHiddenRelations, item.relatedProblems]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
        if (fingerprint(fresh) !== fingerprint(previews)) {
          setPreviews(fresh); setRecurrence(undefined); setChangedRelations(true); return;
        }
        if (!ownerChoices.some(user => user.id === values.ownerUserId) || values.responsibleSectionDepartmentId !== section) throw new Error('请重新选择当前科室有效负责人。');
      }
      const sourceConfirmations: Body['sourceConfirmations'] = required.map(item => ({ defectId: item.defectId, relatedProblemIds: item.relatedProblems.map(problem => problem.problemId), relatedSetToken: item.relatedSetToken, recurrence, ...(reason.trim() ? { reason: reason.trim() } : {}) }));
      const body: Body = { sources: sourceRefs, severity: values.severity, responsibleSectionDepartmentId: values.responsibleSectionDepartmentId, ownerUserId: values.ownerUserId,
        ...(!inferredBoard && board ? { processBoardCode: board } : {}),
        ...(values.issueTitle?.trim() !== commonTitle ? { issueTitle: values.issueTitle?.trim() } : {}),
        ...(values.analysisDueAt ? { analysisDueAt: new Date(`${values.analysisDueAt}T23:59:59`).toISOString() } : {}),
        ...(values.closureDueAt ? { closureDueAt: new Date(`${values.closureDueAt}T23:59:59`).toISOString() } : {}), sourceConfirmations };
      const result = await writer.write<Result>(base, body, 'POST');
      if (current()) { setDirty(false); onIssued(result); }
    } catch (cause) { if (current()) { setError(cause); if (denied(cause)) onDenied(cause); } }
    finally { submitting.current = false; if (current()) setPreviewLoading(false); }
  }
  return <Drawer open title="发起正式内部8D" size="min(760px, 100vw)" onClose={() => { if (!writer.busy && !previewLoading) requestLeave(onClose, true); }} closable={!writer.busy} keyboard={!writer.busy} mask={{ closable: !writer.busy }}>
    <Typography.Paragraph>已选择 {sources.length} 条来源。</Typography.Paragraph>
    {invalidated ? <Alert type="warning" title="会话已变化，请重新打开抽屉。" /> : null}
    <ProcessError cause={error} fallback={error instanceof Error ? error.message : '发单失败，请重试。'} />
    {writer.uncertain ? <Alert type="warning" title="发单结果未知；请勿更改请求，重试将使用原请求及同一幂等键。" /> : null}
    {changedRelations ? <Alert type="warning" title="关联集合已变化，请查看最新预览并重新判定是否复发；已保留发单草稿。" /> : null}
    {previewLoading ? <Spin aria-label="加载来源预览" /> : !previews ? <Button onClick={() => void loadPreviews()}>重试来源预览</Button> : relatedSources.length ? <section aria-label="已关联问题" className="process-quality-source-preview">
      <Typography.Text>{relatedSources.length} 条来源已有问题关联</Typography.Text>
      {relatedSources.map(item => <section key={item.defectId} className="process-quality-card">
      <Typography.Text strong>{sources.find(record => record.id === item.defectId)?.description}</Typography.Text>
      {item.relatedProblems.map(problem => <div key={problem.problemId}><Link to={`/app/problem-workspace/${problem.problemId}`}>{problem.reportNumber}</Link> · <span>{problem.title}</span> <span>{problem.status}</span></div>)}
      {item.hasHiddenRelations ? <Alert type="warning" title="部分关联问题无权查看。" /> : null}
    </section>)}</section> : null}
    {previews ? <Space direction="vertical" className="process-quality-card">
      <EightDRecurrenceFields value={recurrence} reason={reason}
        disabled={invalidated || writer.busy || writer.uncertain || previewLoading}
        onChange={value => { setDirty(true); setRecurrence(value); }}
        onReasonChange={value => { setDirty(true); setReason(value); }} />
      {inferredBoard ? <Typography.Text>8D 板块：{inferredBoard}</Typography.Text> : <>
        <Typography.Text>所选来源板块不一致或未确认，请选择本次 8D 的板块。</Typography.Text>
        <Radio.Group aria-label="8D 板块" disabled={invalidated || writer.busy || writer.uncertain || previewLoading} value={board} onChange={event => { setDirty(true); setBoard(event.target.value); }}><Radio value="0">PCBA</Radio><Radio value="1">装配</Radio></Radio.Group>
      </>}
    </Space> : null}
    <ProcessError cause={optionsError} fallback="责任候选加载失败，请重试。" />
    <Form form={form} layout="vertical" initialValues={{ issueTitle: commonTitle }} disabled={invalidated || writer.busy || writer.uncertain || previewLoading} onValuesChange={() => setDirty(true)} onFinish={values => void submit(values)}>
      <Form.Item name="issueTitle" label="问题标题" rules={[{ required: true, whitespace: true, message: '请输入问题标题' }]}><Input maxLength={200} /></Form.Item>
      <Form.Item name="severity" label="风险等级" rules={[{ required: true, message: '请选择风险等级' }]}><Select options={[{ value: 'LOW', label: '低' }, { value: 'MEDIUM', label: '中' }, { value: 'HIGH', label: '高' }, { value: 'CRITICAL', label: '重大' }]} /></Form.Item>
      <Form.Item name="responsibleSectionDepartmentId" label="责任科室" rules={[{ required: true, message: '请选择责任科室' }]}><Select loading={optionsLoading} showSearch filterOption={false} onSearch={value => { setDepartmentSearch(value); setDepartmentPage(1); }} options={optionsLoading ? [] : departments.map(department => ({ value: department.id, label: department.name }))} onChange={value => { setSection(value); setUsers([]); setSelectedOwner(undefined); setUserSearch(''); setUserPage(1); form.setFieldValue('ownerUserId', undefined); }} notFoundContent={<EightDIssueEmpty loading={optionsLoading} error={optionsError} search={departmentSearch} />} /></Form.Item>
      {departmentTotal > 100 ? <Pagination aria-label="责任科室候选分页" disabled={writer.busy || writer.uncertain || previewLoading} current={departmentPage} pageSize={100} total={departmentTotal} showSizeChanger={false} onChange={setDepartmentPage} /> : null}
      <Form.Item name="ownerUserId" label="负责人" rules={[{ required: true, message: '请选择该科室有效负责人' }]}><Select disabled={invalidated || !section || writer.busy || writer.uncertain || previewLoading} loading={optionsLoading} showSearch filterOption={false} onSearch={value => { setUserSearch(value); setUserPage(1); }} onChange={id => setSelectedOwner(users.find(user => user.id === id))} labelRender={({ label, value }) => selectedOwner?.id === value && selectedOwner ? personLabel(selectedOwner) : label ?? '请重新选择负责人'}
        options={optionsLoading ? [] : users.map(user => ({ value: user.id, label: personLabel(user) }))} notFoundContent={<EightDIssueEmpty loading={optionsLoading} error={optionsError} search={userSearch} domain="process-quality" reason={emptyReason} />} /></Form.Item>
      {userTotal > 100 ? <Pagination aria-label="负责人候选分页" disabled={writer.busy || writer.uncertain || previewLoading} current={userPage} pageSize={100} total={userTotal} showSizeChanger={false} onChange={setUserPage} /> : null}
      {optionsError ? <Button onClick={() => setOptionRevision(value => value + 1)}>重试责任候选</Button> : null}
      <div className="process-quality-form-grid"><Form.Item name="analysisDueAt" label="分析/对策期限"><Input type="date" /></Form.Item><Form.Item name="closureDueAt" label="关闭计划"><Input type="date" /></Form.Item></div>
      <Space><Button type="primary" htmlType="submit" loading={writer.busy || previewLoading} disabled={!previews || writer.busy || previewLoading || !!optionsError || optionsLoading}>{writer.uncertain ? '同请求重试发起8D' : '确认发起8D'}</Button></Space>
    </Form>
  </Drawer>;
}
