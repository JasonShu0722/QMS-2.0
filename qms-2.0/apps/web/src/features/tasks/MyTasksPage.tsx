import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Button, Space, Spin, Tag } from 'antd';
import type { components } from '@qms/contracts';
import { Link, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../../i18n/Language';
import { useNavigationBusy } from '../../layouts/UnsavedChanges';
import { LedgerTable, useLedgerPageSize } from '../../ui/ledger';
import { InboxError, useInboxRead, useInboxScope } from './inbox-read';
import { mutateInbox } from './task-inbox';
import { AssignedEightDTask, assignedEightDDomain } from './AssignedEightDTask';
import './tasks.css';

const AssignedFaeTask = lazy(() => import('./AssignedFaeTask').then(module => ({ default: module.AssignedFaeTask })));
const AssignedSupplierEightDTask = lazy(() => import('./AssignedSupplierEightDTask').then(module => ({ default: module.AssignedSupplierEightDTask })));
const AssignedWorkflowTask = lazy(() => import('./AssignedWorkflowTask').then(module => ({ default: module.AssignedWorkflowTask })));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type TaskPage = components['schemas']['MyAssignedTaskPageDto'];
type Task = TaskPage['items'][number];

const kinds = {
  CUSTOMER_FAE: ['客诉FAE解析', 'Customer complaint FAE'],
  PROCESS_EIGHT_D: ['过程8D', 'Process 8D'],
  CUSTOMER_EIGHT_D: ['客户8D', 'Customer 8D'],
  NEW_PRODUCT_EIGHT_D: ['新品8D', 'New product 8D'],
  SUPPLIER_EIGHT_D: ['供应商8D', 'Supplier 8D'],
  KEY_MATERIAL_REVIEW: ['重点物料核对', 'Key material review'],
  PROCESS_MATERIAL_REVIEW: ['制程物料复核', 'Process material review'],
  MATERIAL_ANALYSIS: ['物料解析', 'Material analysis'],
  CLOSURE: ['关闭审核', 'Closure review'],
  WORKFLOW: ['通用流程', 'Workflow'],
} satisfies Record<Task['kind'], [string, string]>;

const statuses = { PENDING: '待处理', IN_PROGRESS: '处理中', OVERDUE: '已逾期', FAILED: '失败' } satisfies Record<Task['status'], string>;
const stages: Partial<Record<string, [string, string]>> = {
  KEY_MATERIAL_REVIEW: ['待核对', 'Awaiting review'],
  PROCESS_MATERIAL_REVIEW: ['待复核', 'Awaiting review'],
  MATERIAL_ANALYSIS_PENDING: ['待解析', 'Awaiting analysis'],
  MATERIAL_ANALYSIS_HANDLE: ['解析中', 'In analysis'],
  ANALYSIS: ['分析计划', 'Analysis plan'], SUBMISSION: ['完整提交计划', 'Submission plan'], CLOSURE: ['关闭计划', 'Closure plan'],
  LEADER_PENDING: ['上级待审', 'Awaiting line manager'], QUALITY_PENDING: ['专业待审', 'Awaiting quality review'], MANAGER_PENDING: ['经理待审', 'Awaiting manager'],
  EXTENSION_REQUEST_ANALYSIS: ['申请分析延期', 'Request analysis extension'], EXTENSION_REQUEST_SUBMISSION: ['申请提交延期', 'Request submission extension'], EXTENSION_REQUEST_CLOSURE: ['申请关闭延期', 'Request closure extension'],
  PROFESSIONAL: ['专业审核', 'Professional review'], SECTION_MANAGER: ['科室经理', 'Section manager'], MINISTER: ['部长', 'Department head'],
};

export function MyTasksPage() {
  const { t } = useLanguage();
  const scope = useInboxScope();
  const [query] = useSearchParams();
  const eightD = query.get('eightD');
  const problemId = query.get('problemId');
  const domain = eightD && assignedEightDDomain(eightD);
  const fae = query.get('fae');
  const supplier = query.get('supplier');
  const supplierProblemId = query.get('supplierProblemId');
  const workflow = query.get('workflow');
  return <section className="task-inbox" aria-label={t('我的待办')}>
    <h1 className="sr-only">{t('我的待办')}</h1>
    {scope && <Suspense fallback={<Spin aria-label={t('正在加载待办')} />}>
      {eightD && domain && problemId && uuid.test(problemId)
      ? <AssignedEightDTask key={scope} taskKey={eightD} problemId={problemId} domain={domain} />
      : fae && uuid.test(fae) ? <AssignedFaeTask key={scope} taskId={fae} />
      : supplier && supplierProblemId && uuid.test(supplierProblemId) ? <AssignedSupplierEightDTask key={scope} taskKey={supplier} supplierProblemId={supplierProblemId} />
      : workflow && uuid.test(workflow) ? <AssignedWorkflowTask key={`${scope}:${workflow}`} taskId={workflow} />
      : <AssignedTasks key={scope} />}
    </Suspense>}
  </section>;
}

function AssignedTasks() {
  const { t, locale } = useLanguage();
  const english = locale === 'en-US';
  const statusLabel = (label: string) => label === statuses.FAILED && english ? 'Failed' : t(label);
  const typeLabel = english ? 'Task type' : '任务类型';
  const [pageSize, setPageSize] = useLedgerPageSize('my-tasks');
  const [offset, setOffset] = useState(0);
  const [kind, setKind] = useState('');
  const [status, setStatus] = useState('');
  const [revision, setRevision] = useState(0);
  const [retryError, setRetryError] = useState<unknown>();
  const [retrying, setRetrying] = useState<string>();
  const writing = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => writing.current?.abort(), []);
  useNavigationBusy(!!retrying);
  async function retry(task: Task, taskId: string) {
    if (writing.current || !task.retryVersion) return;
    const request = new AbortController();
    writing.current = request;
    setRetrying(task.id);
    setRetryError(undefined);
    try { await mutateInbox(`/api/v1/tasks/${taskId}/retry`, task.retryVersion, request.signal); }
    catch (cause) { if (!request.signal.aborted) setRetryError(cause); }
    finally {
      if (!request.signal.aborted) { writing.current = undefined; setRetrying(undefined); setRevision(value => value + 1); }
    }
  }
  const query = new URLSearchParams({ pageSize: String(pageSize), offset: String(offset) });
  if (kind) query.set('kind', kind);
  if (status) query.set('status', status);
  const { data, loading, error } = useInboxRead<TaskPage>(`/api/v1/my-inbox/tasks?${query}`, revision);
  const lastOffset = data && Math.max(0, Math.ceil(data.total / pageSize) - 1) * pageSize;
  if (lastOffset !== undefined && offset > lastOffset) setOffset(lastOffset);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  return <LedgerTable<Task> ledgerId="my-tasks" rowKey="id" size="small" requiredColumnKeys={['title']} scroll={{ x: 680 }}
    loading={loading} dataSource={data?.items ?? []}
    locale={{ emptyText: loading || error ? null : kind || status ? (english ? 'No matching tasks' : '没有符合筛选条件的待办') : t('暂无待办') }}
    bodyFallback={error ? <InboxError cause={error} /> : undefined}
    actionBar={<><Space wrap className="task-inbox__filters">
      <label>{typeLabel} <select value={kind} onChange={event => { setKind(event.target.value); setOffset(0); }}>
        <option value="">{english ? 'All types' : '全部类型'}</option>
        {Object.entries(kinds).map(([value, labels]) => <option key={value} value={value}>{labels[english ? 1 : 0]}</option>)}
      </select></label>
      <label>{t('任务状态')} <select value={status} onChange={event => { setStatus(event.target.value); setOffset(0); }}>
        <option value="">{t('全部状态')}</option>
        {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{statusLabel(label)}</option>)}
      </select></label>
      <Button onClick={() => setRevision(value => value + 1)} disabled={loading}>{t('刷新')}</Button>
      {loading && <span className="sr-only" role="status">{t('正在加载待办')}</span>}
    </Space>{retryError !== undefined && <InboxError cause={retryError} />}</>}
    pagination={data && !error ? {
      current: offset / pageSize + 1, total: data.total, pageSize, hideOnSinglePage: true, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100],
      onChange: (page, size) => { setOffset(size === pageSize ? (page - 1) * size : 0); setPageSize(size); },
    } : false}
    columns={[
      { key: 'title', title: english ? 'Task' : '事项', render: (_, item) => item.href && /^\/app\/(?!\/)[^\\\s]+$/.test(item.href) ? <Link to={item.href}>{item.title}</Link> : item.title },
      { key: 'kind', title: typeLabel, render: (_, item) => kinds[item.kind][english ? 1 : 0] },
      { key: 'stage', title: english ? 'Current stage' : '当前环节', render: (_, item) => item.kind !== 'WORKFLOW' && Object.hasOwn(stages, item.stage) ? stages[item.stage]?.[english ? 1 : 0] : item.stage },
      { key: 'status', title: t('状态'), render: (_, item) => {
        const taskId = item.id.slice('WORKFLOW:'.length);
        return <Space wrap><Tag color={item.status === 'OVERDUE' || item.status === 'FAILED' ? 'error' : item.status === 'IN_PROGRESS' ? 'processing' : 'default'}>{statusLabel(statuses[item.status])}</Tag>
          {item.kind === 'WORKFLOW' && item.status === 'FAILED' && item.retryVersion && item.id.startsWith('WORKFLOW:') && uuid.test(taskId)
            ? <Button size="small" loading={retrying === item.id} disabled={!!retrying} onClick={() => void retry(item, taskId)}>{t('失败重试')}</Button> : null}</Space>;
      } },
      { key: 'dueAt', title: t('截止时间'), render: (_, item) => item.dueAt ? <time dateTime={item.dueAt}>{date.format(new Date(item.dueAt))}</time> : english ? 'No deadline' : '未设置期限' },
    ]} />;
}
