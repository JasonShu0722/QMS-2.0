import { Alert, Button, ConfigProvider, Form, Input, Select, Space, Spin } from 'antd';
import type { components } from '@qms/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, apiRequest } from '../../api/client';
import { useLanguage } from '../../i18n/Language';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { createCustomerAnalysisWrite, customerAnalysisBase as base, customerAnalysisDenied, type CustomerAnalysisCandidate, type CustomerFaeDraft } from '../customer-quality/customer-analysis';
import { InboxError, useInboxRead, useInboxScope } from './inbox-read';

type Task = components['schemas']['AssignedCustomerFaeTaskDto'];

function useFaeText() {
  const { locale } = useLanguage();
  return (chinese: string, english: string) => locale === 'en-US' ? english : chinese;
}

export function AssignedFaeTask({ taskId }: { taskId: string }) {
  const { t } = useLanguage();
  const text = useFaeText();
  const scope = useInboxScope();
  const session = useWorkTabsStore(state => state.sessionScope);
  return <Space orientation="vertical" style={{ width: '100%' }}>
    <Link to="/app/my-tasks">{t('返回我的待办')}</Link>
    {scope && session && (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(taskId)
      ? <TaskContent key={`${session}:${scope}:${taskId}`} taskId={taskId} session={session} />
      : <Alert type="warning" showIcon title={text('待办链接无效', 'Invalid task link')} />)}
  </Space>;
}

function TaskContent({ taskId, session }: { taskId: string; session: string }) {
  const { t } = useLanguage();
  const text = useFaeText();
  const [revision, setRevision] = useState(0);
  const [outcome, setOutcome] = useState<'completed' | 'transferred'>();
  const [denied, setDenied] = useState<unknown>();
  const editorElement = useRef<HTMLDivElement>(null);
  const popupContainer = useCallback(() => editorElement.current ?? document.body, []);
  const { data, previousData, loading, error, retry } = useInboxRead<Task>(`${base}/fae-tasks/${encodeURIComponent(taskId)}`, revision, { preserveDuringRevalidation: true });
  const editorData = data ?? previousData;
  if (outcome) return <Alert type="success" showIcon title={outcome === 'completed'
    ? text('解析已保存，待办已完成。', 'Analysis saved and task completed.') : text('FAE 待办已转派。', 'FAE task transferred.')} />;
  if (denied) return <InboxError cause={denied} />;
  if (editorData && editorData.analysis.id !== taskId.toLowerCase()) return <Alert type="error" showIcon title={text('待办链接无效', 'Invalid task link')} />;
  return <>
    {error ? <><InboxError cause={error} /><Button onClick={retry}>{t('重试')}</Button></>
      : (loading || !editorData) && <Spin aria-label={t('正在加载待办')} />}
    {editorData && <div ref={editorElement} hidden={!data} inert={!data}>
      <ConfigProvider getPopupContainer={popupContainer}>
        <TaskEditor key={editorData.analysis.version} data={editorData} session={session} onDenied={setDenied} onOutcome={setOutcome} reload={() => setRevision(value => value + 1)} />
      </ConfigProvider>
    </div>}
  </>;
}

function TaskEditor({ data, session, onDenied, onOutcome, reload }: {
  data: Task; session: string; onDenied: (cause: unknown) => void; onOutcome: (outcome: 'completed' | 'transferred') => void; reload: () => void;
}) {
  const { t } = useLanguage();
  const text = useFaeText();
  const { id, complaintId, version, ...fields } = data.analysis;
  const [, organizationId, userId] = session.split(':');
  const [draft, setDraft] = useState<CustomerFaeDraft>(() => ({ ...fields, expectedVersion: version }));
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState<unknown>();
  const [targets, setTargets] = useState<CustomerAnalysisCandidate[]>();
  const [transferOpen, setTransferOpen] = useState(false);
  const [targetIndex, setTargetIndex] = useState<number>();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const attempt = useRef<'save' | 'transfer' | undefined>(undefined);
  const life = useRef<AbortController>(undefined);
  const requestLeave = useNavigationGuard();
  useEffect(() => { const controller = new AbortController(); life.current = controller; return () => controller.abort(); }, []);
  const [writer] = useState(() => createCustomerAnalysisWrite({ accountType: 'INTERNAL', landingPath: '/app/workbench', organizationId: organizationId!, userId: userId! },
    () => useWorkTabsStore.getState().sessionScope === session));
  const locked = busy || uncertain || pending;
  const conflict = error instanceof ApiError && error.status === 409;
  useUnsavedChanges(dirty || uncertain);
  useNavigationBusy(busy || pending);

  function change(update: Partial<CustomerFaeDraft>) {
    setDraft(current => ({ ...current, ...update })); setDirty(true);
  }

  async function submit(action: 'save' | 'transfer') {
    if (attempt.current || pending || conflict || !life.current || life.current.signal.aborted) return;
    const target = targetIndex === undefined ? undefined : targets?.[targetIndex];
    if (action === 'transfer' && !target) return;
    const { signal } = life.current;
    attempt.current = action; setBusy(true); setError(undefined);
    try {
      const result = target && action === 'transfer'
        ? await writer.run(`${base}/${id}/transfer`, 'POST', { expectedVersion: version, assigneeUserId: target.userId, assigneeAssignmentId: target.assignmentId }, signal)
        : await writer.run(`${base}/${id}/fae`, 'PUT', draft, signal);
      if (result.id !== id || result.complaintId !== complaintId || result.organizationId !== organizationId || result.section !== 'FAE') {
        onDenied(new ApiError({ code: 'ORGANIZATION_SCOPE_DENIED', message: '' }, 403)); return;
      }
      if (action === 'transfer' || result.faeStatus === 'ANALYSED') onOutcome(action === 'transfer' ? 'transferred' : 'completed');
      else { setDirty(false); reload(); }
    } catch (cause) {
      if (!signal.aborted && useWorkTabsStore.getState().sessionScope === session) {
        if (customerAnalysisDenied(cause) || cause instanceof ApiError && cause.status === 404) onDenied(cause);
        else setError(cause);
      }
    } finally {
      attempt.current = undefined;
      if (!signal.aborted) { setBusy(false); setUncertain(writer.uncertain); }
    }
  }

  useEffect(() => {
    if (!transferOpen) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ limit: '21', offset: String(offset), ...(search.trim() ? { search: search.trim() } : {}) });
    void apiRequest<CustomerAnalysisCandidate[]>(`${base}/complaints/${complaintId}/candidates/FAE?${query}`, { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (!controller.signal.aborted && useWorkTabsStore.getState().sessionScope === session) setTargets(result);
    }).catch((cause: unknown) => {
      if (controller.signal.aborted || useWorkTabsStore.getState().sessionScope !== session) return;
      if (customerAnalysisDenied(cause) || cause instanceof ApiError && cause.status === 404) onDenied(cause);
      else setError(cause);
    });
    return () => controller.abort();
  }, [complaintId, offset, onDenied, search, session, transferOpen]);

  function setPage(next: number) { setTargetIndex(undefined); setTargets(undefined); setOffset(next); }

  return <section aria-label={text('客诉FAE解析', 'Customer complaint FAE analysis')}>
    <h2>{data.complaintNumber}</h2>
    {data.defectDescription && <p>{data.defectDescription}</p>}
    {error !== undefined && <InboxError cause={error} />}
    {conflict && <Button onClick={() => requestLeave(reload)}>{text('重新加载待办', 'Reload task')}</Button>}
    {uncertain && <Alert type="warning" showIcon title={text('写入结果未知，请重试原请求。', 'The result is unknown. Retry the original request.')} />}
    <Form layout="vertical" disabled={locked || conflict || transferOpen}>
      <Form.Item label={text('失效分析', 'Failure analysis')} htmlFor={`${id}-text`}><Input.TextArea id={`${id}-text`} value={draft.text ?? ''} rows={4} maxLength={10000} onChange={event => change({ text: event.target.value })} /></Form.Item>
      <Form.Item label={t('解析完成日期')} htmlFor={`${id}-date`}><Input id={`${id}-date`} type="date" value={draft.completedOn ?? ''} onChange={event => change({ completedOn: event.target.value || null })} /></Form.Item>
      <Form.Item label={t('失效零件')} htmlFor={`${id}-part`}><Input id={`${id}-part`} value={draft.failedPart ?? ''} maxLength={200} onChange={event => change({ failedPart: event.target.value })} /></Form.Item>
      <Form.Item label={t('失效物料编码')} htmlFor={`${id}-material`}><Input id={`${id}-material`} value={draft.failedMaterialCode ?? ''} maxLength={200} onChange={event => change({ failedMaterialCode: event.target.value })} /></Form.Item>
      <Form.Item label={t('是否需要供应商分析')} htmlFor={`${id}-supplier`}><Select id={`${id}-supplier`} value={draft.supplierAnalysisRequired == null ? undefined : String(draft.supplierAnalysisRequired)} allowClear placeholder={t('未填写')} options={[{ value: 'true', label: t('是') }, { value: 'false', label: t('否') }]} onChange={value => change({ supplierAnalysisRequired: value === undefined ? null : value === 'true' })} /></Form.Item>
    </Form>
    <AttachmentPanel resource={{ resourceType: 'customer-complaint-analysis', resourceId: id }} fileIds={draft.fileIds ?? []} preserveAvailableFile
      readOnly={busy || uncertain || conflict || transferOpen || (draft.fileIds?.length ?? 0) >= 20} onPendingChange={setPending}
      onReady={file => { if ((draft.fileIds?.length ?? 0) >= 20) return false; change({ fileIds: [...new Set([...(draft.fileIds ?? []), file.id])] }); }}
      onRemoved={fileId => change({ fileIds: (draft.fileIds ?? []).filter(current => current !== fileId) })}
      onDetach={fileId => change({ fileIds: (draft.fileIds ?? []).filter(current => current !== fileId) })} onAccessDenied={onDenied} />
    {transferOpen ? <Space wrap aria-label={t('同部门转派 FAE')}>
      <Input aria-label={text('搜索候选人', 'Search candidates')} maxLength={100} value={search} disabled={busy || uncertain} onChange={event => { setSearch(event.target.value); setPage(0); }} />
      <select aria-label={text('选择候选人', 'Select a candidate')} value={targetIndex ?? ''} disabled={!targets || busy || uncertain} onChange={event => setTargetIndex(event.target.value === '' ? undefined : Number(event.target.value))}>
        <option value="">{text('选择候选人', 'Select a candidate')}</option>
        {targets?.slice(0, 20).map((target, index) => target.userId !== userId && <option key={target.assignmentId} value={index}>{target.fullName ?? target.username} · {target.positionName ?? target.departmentName ?? target.username}</option>)}
      </select>
      <Button disabled={!offset || busy || uncertain} onClick={() => setPage(offset - 20)}>{t('上一页')}</Button>
      <Button disabled={(targets?.length ?? 0) < 21 || busy || uncertain} onClick={() => setPage(offset + 20)}>{t('下一页')}</Button>
      <Button disabled={busy || uncertain} onClick={() => { setTransferOpen(false); setSearch(''); setPage(0); }}>{t('取消')}</Button>
      <Button type="primary" loading={busy} disabled={targetIndex === undefined || conflict} onClick={() => void submit('transfer')}>{uncertain ? t('重试原请求') : text('确认转派', 'Confirm transfer')}</Button>
    </Space> : <Space wrap>
      <Button type="primary" loading={busy} disabled={pending || conflict || !dirty && !uncertain} onClick={() => void submit('save')}>{uncertain ? t('重试原请求') : text('保存解析', 'Save analysis')}</Button>
      <Button disabled={locked || conflict || dirty} onClick={() => { setError(undefined); setTransferOpen(true); }}>{t('同部门转派 FAE')}</Button>
    </Space>}
  </section>;
}
