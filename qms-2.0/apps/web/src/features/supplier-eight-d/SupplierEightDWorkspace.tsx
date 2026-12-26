import { useLocation } from 'react-router-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEightDReceipt } from '../process-eight-d/useEightDReceipt';
import { Alert, Button, Modal, Space, Spin, Tabs } from 'antd';
import type { components } from '@qms/contracts';
import { ApiError, apiRequest, csrfToken } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { EightDDocumentEditor, EightDField } from '../process-eight-d/EightDDocumentEditor';
import { EightDEvidenceScopeContext } from '../process-eight-d/EightDEvidenceScope';
import { EightDProblemInput } from '../process-eight-d/EightDProblemInput';
import { EightDTeamPicker } from '../process-eight-d/EightDTeamPicker';
import { EightDWorkflowActions } from '../internal-eight-d/EightDWorkflowActions';
import { EightDWorkspaceHeader } from '../internal-eight-d/EightDWorkspaceHeader';
import { EightDWorkspaceLoading } from '../internal-eight-d/EightDWorkspaceLoading';
import { EightDOperationReceipt } from '../internal-eight-d/EightDOperationReceipt';
import { EightDChapterViewport } from '../internal-eight-d/EightDChapterViewport';
import { aborted, eightDFieldLocation, isFeaturePermissionDenied, roundPath, useEightDStyle, useEightDText, type EightDRead } from '../process-eight-d/eight-d';
import { ClosureTaskInbox } from '../tasks/ClosureTaskInbox';
import { useCustomerLedgerWrite } from '../customer-quality/customer-ledger-write';
import { isSupplierRecordAccessDenied, supplierEightDPath, type SupplierCommand, type SupplierReport, type SupplierWriteBody } from './supplier-eight-d';
import { MaterialAnalysisRelated } from '../material-analysis/MaterialAnalysisRelated';
import { SupplierDisclosure } from './SupplierDisclosure';
import { SupplierDeadlines } from './SupplierDeadlines';
import { IncomingSourceFacts, SupplierControlledReport } from './SupplierControlledReport';
import { SupplierDisclosedAttachments } from './SupplierDisclosedAttachments';
import { SupplierWorkflowLog } from './SupplierWorkflowLog';
import styles from './supplier-eight-d.module.css';

type View = 'workspace' | 'report';
type Deadline = components['schemas']['SupplierEightDDeadlineResultDto'];
const scopedReadSuffixes = new Set(['', '/approval-history', '/revisions', '/report', '/report/pdf', '/deadline-extensions']);

function SupplierCollaborators({ report, base, blocked, read, command, onDirty }: {
  report: SupplierReport; base: string; blocked: boolean; read: EightDRead; command: SupplierCommand; onDirty: (dirty: boolean) => void;
}) {
  const text = useEightDText();
  const [people, setPeople] = useState(() => (report.collaboratorUserIds ?? []).map(id => ({ id, name: id })));
  const [pickerOpen, setPickerOpen] = useState(false);
  const update = (next: typeof people) => {
    setPeople(next);
    const previous = report.collaboratorUserIds ?? [];
    onDirty(next.length !== previous.length || next.some(person => !previous.includes(person.id)));
  };
  return <Space orientation="vertical" align="start">
    {people.length > 0 && <ul aria-label={text('协作者', 'Collaborators')}>{people.map(person => <li key={person.id}>
      {person.name} <Button size="small" disabled={blocked} onClick={() => update(people.filter(item => item.id !== person.id))}>
        {text('移除', 'Remove')} {person.name}
      </Button>
    </li>)}</ul>}
    <Space wrap>
      <Button disabled={blocked || people.length >= 100} onClick={() => setPickerOpen(true)}>{text('添加协作者', 'Add collaborator')}</Button>
      <Button type="primary" disabled={blocked} onClick={() => void command(`${base}/collaborators`, 'PUT', {
        expectedRowVersion: report.rowVersion, expectedInstanceVersion: report.instanceVersion, userIds: people.map(person => person.id),
      })}>{text('保存协作者', 'Save collaborators')}</Button>
    </Space>
    {pickerOpen && <EightDTeamPicker path={`${base}/team-options`} read={read}
      unavailable={[report.sqeUserId, ...(report.professionalUserId ? [report.professionalUserId] : []), ...people.map(person => person.id)]}
      onClose={() => setPickerOpen(false)} onSelect={person => {
        update([...people, { id: person.userId, name: person.name }]);
        setPickerOpen(false);
      }} />}
  </Space>;
}

export type SupplierEightDWorkspaceProps = { supplierProblemId: string; portal: boolean; organizationId?: string; onDenied?: (cause: unknown) => void; refreshingDetail?: boolean; refreshRevision?: number; assignedTask?: { requestId: string | null; revalidate: () => void } };
export function SupplierEightDWorkspace(props: SupplierEightDWorkspaceProps) {
  const session = useWorkTabsStore(state => state.sessionScope);
  return <AccessScope key={JSON.stringify([props.supplierProblemId, props.portal, props.organizationId, props.assignedTask?.requestId, !!props.assignedTask, session])} {...props} session={session} />;
}

function AccessScope(props: SupplierEightDWorkspaceProps & { session?: string }) {
  const [denied, setDenied] = useState(false);
  const text = useEightDText();
  if (denied) return <Alert role="alert" type="error" title={text('当前会话失效或无权访问，敏感内容已清除。', 'Session expired or access denied. Sensitive content cleared.')} />;
  // Unmounting also aborts and clears the shared writer's private pending request.
  return <Workspace {...props} onDenied={cause => { setDenied(true); props.onDenied?.(cause); }} />;
}

function Workspace({ supplierProblemId, portal, organizationId: targetOrganizationId, onDenied, session, refreshingDetail, refreshRevision, assignedTask }: SupplierEightDWorkspaceProps & { session?: string }) {
  const text = useEightDText();
  const css = useEightDStyle();
  const leave = useNavigationGuard();
  const base = supplierEightDPath(supplierProblemId, portal);
  const { pathname, search } = useLocation();
  const directTabPath = !portal && pathname === `/app/supplier-quality/eight-d/${supplierProblemId}` ? `${pathname}${search}` : undefined;
  const updateTabTitle = useCallback((title: string, generation: number) => {
    if (directTabPath) useWorkTabsStore.getState().renameTab({ id: `problem:incoming:${supplierProblemId}`, path: directTabPath, title }, generation);
  }, [directTabPath, supplierProblemId]);
  const organizationId = !portal ? targetOrganizationId : undefined;
  const scopedReadOnly = !!organizationId && session?.split(':')[1]?.toLowerCase() !== organizationId.toLowerCase();
  const detailPath = organizationId ? `${base}?organizationId=${encodeURIComponent(organizationId)}` : base;
  const assigned = !!assignedTask;
  const assignedRequest = assignedTask?.requestId;
  const [report, setReport] = useState<SupplierReport>();
  const [draft, setDraft] = useState<SupplierReport['document']>();
  const [dirty, setDirty] = useState(false);
  const [formDirty, setFormDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [receipt, setReceipt] = useEightDReceipt();
  const [action, setAction] = useState<string | undefined>(() => assignedRequest ? 'extensions' : undefined);
  const [date, setDate] = useState('');
  const [closureDate, setClosureDate] = useState('');
  const [inbox, setInbox] = useState(false);
  const [flowLogOpen, setFlowLogOpen] = useState(false);
  const [plansOpen, setPlansOpen] = useState(false);
  const [tab, setTab] = useState<View>('workspace');
  const [fieldTarget, setFieldTarget] = useState<ReturnType<typeof eightDFieldLocation>>();
  const [refreshedChecks, setRefreshedChecks] = useState<{ report: SupplierReport; draft: NonNullable<typeof draft>; issues?: SupplierReport['submissionIssues']; failed?: boolean }>();
  const [evidencePending, setEvidencePending] = useState(0);
  const panels = useRef(new Set<string>());
  const lifetime = useRef(new AbortController());
  const alive = useRef(true);
  const revoked = useRef(false);
  const writing = useRef(false);
  const clearWrite = useRef(() => {});
  const frozen = useRef<{ path: string; method: 'POST' | 'PUT'; body: SupplierWriteBody }>(undefined);
  const identity = useRef<{ problemId: string; organizationId: string }>(undefined);
  const completion = useRef<Parameters<SupplierCommand>[3]>(undefined);
  const sequence = useRef(0);
  const [startedRefreshRevision, setStartedRefreshRevision] = useState(refreshRevision);
  const refreshing = loading || refreshingDetail || startedRefreshRevision !== refreshRevision;
  const checkRequest = useRef<AbortController>(undefined);
  const actionForm = useRef<HTMLElement>(null);
  const actionTrigger = useRef<HTMLElement | null>(null);
  const deniedCallback = useRef(onDenied); deniedCallback.current = onDenied;
  const current = useCallback(() => alive.current && !revoked.current && !lifetime.current.signal.aborted && session === useWorkTabsStore.getState().sessionScope, [session]);
  const revoke = useCallback((cause: unknown) => {
    if (!current() || !isSupplierRecordAccessDenied(cause)) return;
    revoked.current = true; lifetime.current.abort(); sequence.current++;
    updateTabTitle('问题处理', useWorkTabsStore.getState().authorizationGeneration);
    clearWrite.current(); frozen.current = undefined; completion.current = undefined; identity.current = undefined;
    setReport(undefined); setDraft(undefined); setDirty(false); setFormDirty(false); setAction(undefined); setInbox(false);
    setTab('workspace'); setFlowLogOpen(false); setRefreshedChecks(undefined);
    setDate(''); setClosureDate(''); setFields({}); setError(''); setReceipt(false); setBusy(false); setLoading(false);
    panels.current.clear(); setEvidencePending(0); deniedCallback.current?.(cause);
  }, [current, updateTabTitle]);
  const read: EightDRead = useCallback(async <T,>(path: string, init: RequestInit = {}) => {
    if (!current()) throw new DOMException('Stale scope', 'AbortError');
    const signal = init.signal ? AbortSignal.any([lifetime.current.signal, init.signal]) : lifetime.current.signal;
    try {
      const headers = new Headers(init.headers);
      if (init.body) headers.set('x-csrf-token', await csrfToken(signal));
      signal.throwIfAborted();
      if (!current()) throw new DOMException('Stale scope', 'AbortError');
      if (init.body && panels.current.size && (path === base || path === `${base}/submit` || path === `${base}/analysis-complete` || path === `${base}/release`)) throw new ApiError({ code: 'EVIDENCE_PENDING', message: 'Evidence pending' }, 400);
      const method = init.method?.toUpperCase() ?? 'GET';
      const endpoint = path.split('?', 1)[0];
      const readPath = organizationId && endpoint.startsWith(base) && (
        method === 'GET' && scopedReadSuffixes.has(endpoint.slice(base.length)) || endpoint === `${base}/report/source-files` || endpoint.startsWith(`${base}/report/source-files/`))
        ? `${path}${path.includes('?') ? '&' : '?'}organizationId=${encodeURIComponent(organizationId)}` : path;
      if (headers.get('Accept') === 'application/pdf') {
        const response = await fetch(readPath, { ...init, credentials: 'include', headers, signal, cache: 'no-store' });
        if (!response.ok) {
          const payload = response.status === 404 ? await response.json().catch(() => undefined) : undefined;
          throw new ApiError({ code: payload?.code ?? `HTTP_${response.status}`, message: 'PDF download refused' }, response.status);
        }
        if (!response.headers.get('content-type')?.includes('application/pdf')) throw new Error('INVALID_PDF_RESPONSE');
        const bytes = await response.arrayBuffer();
        signal.throwIfAborted();
        if (!current()) throw new DOMException('Stale scope', 'AbortError');
        if (String.fromCharCode(...new Uint8Array(bytes).subarray(0, 5)) !== '%PDF-') throw new Error('INVALID_PDF_BYTES');
        return bytes as T;
      }
      const value = await apiRequest<T>(readPath, { ...init, ...(assigned || scopedReadOnly ? { cache: 'no-store' } : {}), headers: Object.fromEntries(headers), signal }, { replayAfterReauthentication: false });
      signal.throwIfAborted();
      if (!current()) throw new DOMException('Stale scope', 'AbortError');
      if (assignedRequest && path === `${base}/deadline-extensions`) {
        return (value as Deadline[]).filter(item => item.id === assignedRequest).map(item => ({
          ...item, allowedActions: (item.allowedActions ?? []).filter(action => action.startsWith('approve-') || action.startsWith('return-')),
        })) as T;
      }
      return value;
    } catch (cause) {
      const activeReport = identity.current;
      const refusedCheck = path === `${base}/closure-check` && cause instanceof ApiError && cause.status === 403;
      const refusedHistory = !portal && !scopedReadOnly && activeReport && (path === roundPath(activeReport.problemId) || path === `${base}/approval-history`) && isFeaturePermissionDenied(cause);
      if (!signal.aborted && activeReport && (refusedCheck || refusedHistory)) {
        try {
          const saved = await apiRequest<SupplierReport>(detailPath, { signal }, { replayAfterReauthentication: false });
          if (!signal.aborted && (saved.supplierProblemId !== supplierProblemId || saved.problemId !== activeReport.problemId || saved.organizationId !== activeReport.organizationId)) {
            revoke(new ApiError({ code: 'SCOPE_MISMATCH', message: 'Scope mismatch' }, 403));
          }
        } catch (checkError) { if (!signal.aborted) revoke(checkError); }
      } else if (!signal.aborted) revoke(cause);
      throw cause;
    }
  }, [assigned, assignedRequest, base, current, detailPath, organizationId, portal, revoke, scopedReadOnly, supplierProblemId]);
  const writer = useCustomerLedgerWrite(revoke, portal ? 'SUPPLIER' : 'INTERNAL');
  const pending = writer.uncertain;
  clearWrite.current = writer.discard;
  const valid = useCallback((value: SupplierReport) => {
    if (value.supplierProblemId !== supplierProblemId || organizationId && value.organizationId.toLowerCase() !== organizationId.toLowerCase()
      || identity.current && (value.problemId !== identity.current.problemId || value.organizationId !== identity.current.organizationId)) { revoke(new ApiError({ code: 'SCOPE_MISMATCH', message: 'Scope mismatch' }, 403)); return false; }
    identity.current = { problemId: value.problemId, organizationId: value.organizationId };
    return true;
  }, [supplierProblemId, organizationId, revoke]);
  const load = useCallback(async (preserve = false) => {
    const generation = useWorkTabsStore.getState().authorizationGeneration;
    const n = ++sequence.current; setLoading(true); setError('');
    try {
      const value = await read<SupplierReport>(base);
      if (!current() || n !== sequence.current || !valid(value)) return;
      updateTabTitle(value.title.trim() || value.reportNumber, generation);
      setReport(value); if (!preserve) { setDraft(value.document); setDirty(false); }
      if (!value.allowedActions.includes('report')) setTab('workspace');
      setConflict(false); setFields({});
    } catch (cause) { if (current() && n === sequence.current && !aborted(cause)) setError(text('工作区加载失败，请重试。', 'Workspace could not be loaded. Retry.')); }
    finally { if (current() && n === sequence.current) setLoading(false); }
  }, [base, read, current, valid, updateTabTitle]);
  useEffect(() => {
    alive.current = true; lifetime.current = new AbortController();
    const unsubscribe = useWorkTabsStore.subscribe(() => { if (session !== useWorkTabsStore.getState().sessionScope) { lifetime.current.abort(); clearWrite.current(); frozen.current = undefined; } });
    void load();
    return () => { alive.current = false; lifetime.current.abort(); clearWrite.current(); frozen.current = undefined; unsubscribe(); };
  }, [load, session]);
  useEffect(() => {
    if (startedRefreshRevision === refreshRevision) return;
    setStartedRefreshRevision(refreshRevision);
    setAction(undefined); setFormDirty(false); void load();
  }, [load, refreshRevision, startedRefreshRevision]);
  const onPendingChange = useCallback((id: string, value: boolean) => {
    if (!current()) return;
    if (value) panels.current.add(id); else panels.current.delete(id);
    setEvidencePending(panels.current.size);
  }, [current]);
  const evidenceScope = useMemo(() => ({ onAccessDenied: revoke, onPendingChange }), [revoke, onPendingChange]);
  useUnsavedChanges(dirty || formDirty || pending || evidencePending > 0);
  useNavigationBusy(busy || pending || evidencePending > 0);

  async function run(path?: string, method?: 'POST' | 'PUT', body?: SupplierWriteBody, options?: Parameters<SupplierCommand>[3]) {
    if (!current() || scopedReadOnly || writing.current || conflict || refreshing || panels.current.size) return false;
    if (path && method && body) { if (pending) return false; completion.current = options; frozen.current = { path, method, body: structuredClone(body) }; }
    const attempt = frozen.current; if (!attempt) return false;
    writing.current = true; setBusy(true); setError(''); setReceipt(false); sequence.current++;
    try {
      const result = await writer.write<unknown>(attempt.path, attempt.body, attempt.method, () => current() && panels.current.size === 0);
      if (!current()) return false;
      const completed = completion.current; completion.current = undefined;
      frozen.current = undefined; setConflict(false); setFields({}); setReceipt(true);
      if (!completed?.keepOpen) { setAction(undefined); setFormDirty(false); }
      completed?.receive?.(result);
      if (result && typeof result === 'object' && 'supplierProblemId' in result && 'document' in result && 'allowedActions' in result) {
        const value = result as SupplierReport;
        if (!valid(value)) return false;
        setReport(value); setDraft(value.document); setDirty(false);
        if (!value.allowedActions.includes('report')) setTab('workspace');
      } else if (completed?.refresh !== false) await load();
      return true;
    } catch (cause) {
      if (!current() || aborted(cause)) { writer.discard(); frozen.current = undefined; return false; }
      if (cause instanceof ApiError) { setFields(cause.fields); if (cause.status === 409) setConflict(true); }
      setError(cause instanceof ApiError && cause.status === 409 ? text('版本冲突：草稿与表单已保留，请刷新基线后核对。', 'Version conflict. Draft and form retained; refresh the baseline.') : text('操作未通过，请核对字段、阶段与当前资格。', 'Operation rejected. Check fields, stage and eligibility.'));
      return false;
    } finally { writing.current = false; if (current()) setBusy(false); }
  }
  const can = (name: string) => report?.allowedActions.includes(name) === true && (!scopedReadOnly || ['report', 'deadline-extensions'].includes(name)) && (!assigned || (assignedRequest
    ? name === 'deadline-extensions'
    : ['save', 'team-options', 'analysis-complete', 'submit', 'report', 'collaborators'].includes(name)));
  const locked = busy || pending || conflict || refreshing;
  const inReview = report?.status === 'IN_REVIEW' || report?.closure?.status === 'PENDING';
  const editable = report && !inReview && (!report.closedAt && can('save') || !portal && !!report.closedAt && can('supplement'));
  const versions = report && { expectedRowVersion: report.rowVersion, expectedInstanceVersion: report.instanceVersion };
  const open = (name: string) => { if (!locked && !dirty && !evidencePending) { actionTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setAction(name); setDate(''); setClosureDate(''); setFormDirty(false); setReceipt(false); } };
  const switchTab = (next: string) => {
    if (next !== 'workspace' && next !== 'report' || next === tab || !report || locked || action || writing.current || panels.current.size || !current()) return;
    if (next === 'report' && !can('report')) return;
    if (dirty || formDirty) {
      leave(() => {
        if (!current() || writing.current || panels.current.size) return;
        setDraft(report.document);
        setDirty(false);
        setFormDirty(false);
        setTab(next);
      });
    } else setTab(next);
  };
  const refreshChecks = async () => {
    if (!report || !draft || locked || !editable || report.closedAt) return;
    checkRequest.current?.abort();
    const request = new AbortController();
    checkRequest.current = request;
    setRefreshedChecks({ report, draft });
    try {
      const issues = await read<NonNullable<SupplierReport['submissionIssues']>>(`${base}/closure-check`, {
        method: 'POST', signal: request.signal, body: JSON.stringify({ document: draft }),
      });
      if (request === checkRequest.current) setRefreshedChecks({ report, draft, issues });
    } catch (cause) {
      if (!aborted(cause) && request === checkRequest.current) setRefreshedChecks({ report, draft, failed: true });
    }
  };
  const activeChecks = refreshedChecks?.report === report && refreshedChecks?.draft === draft ? refreshedChecks : undefined;
  useEffect(() => {
    if (action) actionForm.current?.querySelector<HTMLElement>('input:not(:disabled),textarea:not(:disabled),select:not(:disabled),button:not(:disabled)')?.focus();
    else actionTrigger.current?.focus();
  }, [action]);
  useEffect(() => {
    if (!fieldTarget || tab !== 'workspace') return;
    const section = document.getElementById(`eight-d-${supplierProblemId}-${fieldTarget.section}`);
    const row = Array.from(section?.querySelectorAll<HTMLElement>('[data-eight-d-path]') ?? []).find(item => item.dataset.eightDPath === fieldTarget.row);
    const target = row ?? section;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [fieldTarget, supplierProblemId, tab]);
  const blockedAction = !!(locked || dirty || action || evidencePending > 0);
  const toolbarAction = (key: string, label: string) => ({ key, label, disabled: blockedAction, onClick: () => open(key) });
  const stageActions = !report?.closedAt && !inReview ? [
    toolbarAction('analysis-complete', text('确认分析完成', 'Confirm analysis complete')),
    toolbarAction('submit', text('完整提交', 'Submit complete report')),
  ].filter(item => can(item.key)) : [];
  const primary = stageActions.find(item => item.key === (report?.analysisCompletedAt ? 'submit' : 'analysis-complete')) ?? stageActions[0];
  const secondary = stageActions.filter(item => item !== primary);
  const moreActions = [
    ...secondary,
    ...(can('collaborators') ? [toolbarAction('collaborators', text('维护协作者', 'Manage collaborators'))] : []),
    ...(can('deadlines') && !report?.closedAt && !inReview ? [toolbarAction('deadlines', text('设置期限', 'Set deadlines'))] : []),
    ...(can('disclosure-preview') ? [toolbarAction('disclosure', text('披露预览与释放', 'Preview and release disclosure'))] : []),
    ...(can('deadline-extensions') || can('request-extension') ? [toolbarAction('extensions', text('期限与延期', 'Deadlines and extensions'))] : []),
  ];
  const cancelAction = () => { if (!locked && !evidencePending) leave(() => { setAction(undefined); setFormDirty(false); }, true); };
  const actionFormContent = report && versions && action && (action !== 'extensions' || !assigned || can('deadline-extensions')) ? <section ref={actionForm} className={styles.section} role="region" aria-label={text('操作表单', 'Action form')}>
        {action === 'collaborators' ? <SupplierCollaborators report={report} base={base} blocked={locked || !can('collaborators')} read={read} command={run} onDirty={setFormDirty} />
        : action === 'disclosure' ? <SupplierDisclosure report={report} base={base} blocked={locked} command={run} onDirty={setFormDirty} /> : action === 'extensions' ? <SupplierDeadlines report={report} base={base} portal={portal} read={read} blocked={locked} readOnly={scopedReadOnly} canRequest={!assignedRequest && can('request-extension')} command={run} onDirty={setFormDirty} /> : <>
        {action !== 'submit' && <EightDField label={action === 'analysis-complete' ? text('正式提交期限', 'Final submission deadline') : text('分析计划', 'Analysis plan')}><input type="datetime-local" disabled={locked} value={date} onChange={event => { setDate(event.target.value); setFormDirty(true); }} /></EightDField>}
        {action === 'analysis-complete' && <p>{text('这是整份 8D 报告的提交期限。正式提交前须完成对策实施及验证。', 'This deadline applies to the full 8D report. Implement and verify corrective actions before final submission.')}</p>}
        {action === 'deadlines' && <EightDField label={text('计划关闭日期', 'Closure plan')}><input type="datetime-local" disabled={locked} value={closureDate} onChange={event => { setClosureDate(event.target.value); setFormDirty(true); }} /></EightDField>}
        {action === 'submit' && <p>{text('确认完整提交服务端已保存版本。提交后锁版，退回后重新提交将启动整轮审核。', 'Confirm submission of the server-saved version. It locks for review; resubmission after a return starts a whole new round.')}</p>}
        <Space wrap><Button type="primary" disabled={locked || action === 'analysis-complete' && !date || action === 'deadlines' && !date && !closureDate} onClick={() => {
          if (action === 'analysis-complete') void run(`${base}/${action}`, 'POST', { ...versions, submissionDueAt: new Date(date).toISOString() });
          else if (action === 'deadlines') void run(`${base}/deadlines`, 'PUT', { ...versions, ...(date ? { analysisDueAt: new Date(date).toISOString() } : {}), ...(closureDate ? { closureDueAt: new Date(closureDate).toISOString() } : {}) });
          else void run(`${base}/submit`, 'POST', versions);
        }}>{text('确认提交', 'Confirm submission')}</Button></Space></>}
        <Button disabled={busy || pending || evidencePending > 0} onClick={cancelAction}>{text('取消操作', 'Cancel action')}</Button>
      </section> : null;
  const showActionModal = !portal && tab === 'workspace' && !!actionFormContent;
  const recovery = <>
    {(error || pending) && <Alert role="alert" type="error" title={pending ? text('写入结果未知：原内容与幂等键已冻结，仅可重试原请求。', 'Write outcome unknown. Retry only the frozen original request.') : error} description={<ul>{Object.entries(fields).map(([path, messages]) => <li key={path}>{eightDFieldLocation(path) ? <button type="button" disabled={locked} onClick={() => setFieldTarget(eightDFieldLocation(path))}>{path}</button> : <code>{path}</code>} · {messages.join(' / ')}</li>)}</ul>} />}
    {conflict && <Button disabled={busy || refreshing} onClick={() => void load(true)}>{text('刷新基线并保留草稿', 'Refresh baseline and keep draft')}</Button>}
    {pending && <Button loading={busy} disabled={busy || evidencePending > 0} onClick={() => void run()}>{text('重试原请求', 'Retry original request')}</Button>}
  </>;
  if (loading && !report) return <EightDWorkspaceLoading />;
  return <EightDEvidenceScopeContext.Provider value={evidenceScope}><section data-eight-d-workspace className={styles.workspace} style={css} aria-label={text('供应商8D工作区', 'Supplier 8D workspace')}>
    <EightDWorkspaceHeader
      title={report?.title.trim() || report?.reportNumber || text('供应商8D', 'Supplier 8D')}
      report={report} plansOpen={plansOpen} onPlansOpenChange={setPlansOpen}
      plans={report && {
        details: [
          ['SQE', report.sqeUserId],
          [text('责任科室', 'Responsible section'), report.responsibleSectionDepartmentId],
        ],
        dates: [
          [text('分析', 'Analysis'), report.analysisDueAt, report.analysisCompletedAt],
          [text('完整提交', 'Complete submission'), report.submissionDueAt, report.submittedAt],
          [text('关闭', 'Closure'), report.closureDueAt, report.closedAt],
        ],
      }}
      actions={<>
        {tab === 'workspace' && report && draft && versions && (portal ? <>
          {editable && <Button type="primary" loading={busy} disabled={locked || !!action || evidencePending > 0} onClick={() => void run(base, 'PUT', { ...versions, document: draft })}>{report.closedAt ? text('保存内部补充', 'Save internal supplement') : text('保存草稿', 'Save draft')}</Button>}
          {['analysis-complete', 'submit', 'deadlines'].filter(name => can(name) && !report.closedAt && !inReview && (!portal || name !== 'deadlines')).map(name => <Button key={name} disabled={locked || dirty || !!action || evidencePending > 0} onClick={() => open(name)}>{name === 'analysis-complete' ? text('确认分析完成', 'Confirm analysis complete') : name === 'submit' ? text('完整提交', 'Submit complete report') : text('设置期限', 'Set deadlines')}</Button>)}
          {!portal && can('collaborators') && <Button disabled={locked || dirty || !!action || evidencePending > 0} onClick={() => open('collaborators')}>{text('维护协作者', 'Manage collaborators')}</Button>}
          {!portal && can('disclosure-preview') && <Button disabled={locked || dirty || !!action || evidencePending > 0} onClick={() => open('disclosure')}>{text('披露预览与释放', 'Preview and release disclosure')}</Button>}
          {(can('deadline-extensions') || can('request-extension')) && <Button disabled={locked || dirty || !!action || evidencePending > 0} onClick={() => open('extensions')}>{text('期限与延期', 'Deadlines and extensions')}</Button>}
        </> : <EightDWorkflowActions primary={primary} more={moreActions} save={editable &&
          <Button type={primary ? 'default' : 'primary'} loading={busy} disabled={locked || !!action || evidencePending > 0} onClick={() => void run(base, 'PUT', { ...versions, document: draft })}>
            {report.closedAt ? text('保存内部补充', 'Save internal supplement') : text('保存草稿', 'Save draft')}
          </Button>} />)}
        <Button disabled={busy || pending || refreshing || evidencePending > 0} onClick={() => leave(() => {
          if (assignedTask) assignedTask.revalidate();
          else { setAction(undefined); setFormDirty(false); void load(); }
        })}>{text('刷新工作区', 'Refresh workspace')}</Button>
        {report && !assigned && <Button onClick={() => setFlowLogOpen(true)}>{text('流程日志', 'Workflow log')}</Button>}
      </>} />
    {!showActionModal && recovery}
    {receipt && <EightDOperationReceipt text={text('服务端已确认保存 / 操作成功。', 'Server confirmed the save / operation.')} />}
    {loading && <Spin aria-label={text('正在加载工作区', 'Loading workspace')} />}
    {report && draft && versions && <>
      {scopedReadOnly && <Alert type="info" title={text('当前组织仅可查看。', 'The current organization has read-only access.')} />}
      {tab === 'workspace' && <>
      {dirty && <p role="status">{text('有未保存草稿，请先保存，再执行其他操作。', 'Unsaved draft. Save before other actions.')}</p>}
      {report.status === 'IN_REVIEW' && <Alert type="info" title={portal ? text('在审锁版：SQE先审，管理侧随后处理；任一退回均须整轮重审。', 'Review locked: SQE first, then management. Any return restarts the whole round.') : text('在审锁版', 'Review locked')} />}
      {report.closedAt && <Alert type="info" title={portal ? text('已关闭，仅显示获准版本。', 'Closed. Only authorized versions are shown.') : text('已关闭：内部补充不改变原批准依据、审批结果或实际关闭时间，不向供应商公开。', 'Closed: internal supplements do not change the approved basis, decisions or actual closure date and are not shared with the supplier.')} />}
      {actionFormContent && (portal ? actionFormContent : <Modal open title={text('操作表单', 'Action form')} footer={null} onCancel={cancelAction}
        closable={!locked && !evidencePending} keyboard={!locked && !evidencePending} mask={{ closable: !locked && !evidencePending }}>{recovery}{actionFormContent}</Modal>)}
      {portal && report.releasedToSupplierAt !== null && <SupplierDisclosedAttachments report={report} base={base} read={read} />}
      </>}
      <Tabs className={styles.viewTabs} activeKey={tab} onChange={switchTab} destroyOnHidden items={[
        { key: 'workspace', label: text('工作区', 'Workspace'), disabled: tab !== 'workspace' && (locked || evidencePending > 0), children: tab === 'workspace' ? (
          <EightDChapterViewport><EightDDocumentEditor problemId={supplierProblemId} portal={portal} document={draft} mode="workspace" chapterTarget={fieldTarget}
            overview={riskDetails => <>
              <EightDProblemInput sources={[]} severity={report.severity} observation={report.title} riskDetails={riskDetails}
                sourceDetails={!portal && report.incomingSources?.length ? report.incomingSources.map(source => <IncomingSourceFacts key={`${source.sourceType}:${source.sourceId}`} source={source} />) : undefined} />
              {!portal && directTabPath && <MaterialAnalysisRelated organizationId={report.organizationId} sources={[...(report.incomingSources ?? []), ...(report.analysisSources ?? [])]} />}
            </>}
            problemFacts={report.title.trim() ? [[text('初始现象', 'Initial observation'), report.title]] : []}
            teamOptionsPath={can('team-options') ? `${base}/team-options` : undefined} submissionChecks={activeChecks ? activeChecks.issues : dirty ? undefined : report.submissionIssues}
            checking={!!activeChecks && !activeChecks.issues && !activeChecks.failed} checkFailed={activeChecks?.failed}
            onRefreshChecks={editable && can('submit') && !report.closedAt ? () => void refreshChecks() : undefined}
            onLocateStageCheck={() => {
              if (can('analysis-complete') && !inReview && !report.closedAt && !dirty && !locked && !action && !panels.current.size) open('analysis-complete');
              else if (!portal && can('deadlines') && !inReview && !report.closedAt && !dirty && !locked && !action && !panels.current.size) open('deadlines');
              else setPlansOpen(true);
            }}
            resource={{ resourceType: report.closedAt && !portal ? 'supplier-eight-d-supplement' : 'supplier-quality', resourceId: supplierProblemId }}
            disabled={!editable || locked || !!action} removalBlocked={evidencePending > 0} read={read}
            onChange={change => { if (editable && !locked && !action) { checkRequest.current?.abort(); setDraft(value => value && change(value)); setDirty(true); setReceipt(false); } }} /></EightDChapterViewport>
        ) : null },
        ...(can('report') ? [{ key: 'report', label: portal ? text('报告预览', 'Report preview') : text('报告', 'Report'), disabled: tab !== 'report' && (locked || !!action || evidencePending > 0), children: tab === 'report' ? <div className={styles.reportPanel} tabIndex={0} role="region" aria-label={text('报告正文与版本', 'Report content and versions')}><SupplierControlledReport report={report} base={base} portal={portal} read={read} /></div> : null }] : []),
      ]} />
      {flowLogOpen && <Modal open title={text('流程日志', 'Workflow log')} width={860} footer={null} onCancel={() => leave(() => { setFlowLogOpen(false); setInbox(false); }, inbox)}>
      <SupplierWorkflowLog key={`${report.rowVersion}:${report.instanceVersion}`} report={report} base={base} portal={portal} scoped={!!organizationId} read={read} />
      {!portal && !scopedReadOnly && <Button disabled={locked || dirty || !!action || evidencePending > 0} onClick={() => setInbox(true)}>{text('打开关闭职责待办', 'Open closure duty inbox')}</Button>}
      {!portal && inbox && <section className={styles.section}><Button onClick={() => leave(() => { setInbox(false); void load(); }, true)}>{text('关闭职责待办并刷新', 'Close duty inbox and refresh')}</Button><ClosureTaskInbox onDenied={revoke} /></section>}
      </Modal>}
    </>}
  </section></EightDEvidenceScopeContext.Provider>;
}
