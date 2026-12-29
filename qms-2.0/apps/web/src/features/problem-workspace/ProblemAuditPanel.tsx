import { useEffect, useState } from 'react';
import { Alert, Button, Spin } from 'antd';
import { useLanguage } from '../../i18n/Language';
import { readProblemAudit, type ProblemAuditPage } from './problem-workspace-api';
import { ProblemError } from './problem-read';
import { DetailUpdateHistoryTable } from '../../ui/DetailUpdateHistory';
import { businessName } from '../internal-eight-d/EightDFlowHistory';

const actions: Readonly<Record<string, string>> = {
  PROBLEM_INDEX_UPDATED: '更新问题资料', PROBLEM_INDEX_ARCHIVED: '归档问题', WORKFLOW_STARTED: '发起 8D',
  WORKFLOW_ACTION_COMPLETED: '办理流程节点', WORKFLOW_UPGRADED: '升级流程', TASK_CLAIMED: '认领任务',
  TASK_RELEASED: '释放任务', TASK_RECLAIMED: '重新认领任务', TASK_RETRIED: '重试任务',
  ATTACHMENT_UPLOAD_COMPLETED: '上传附件', ATTACHMENT_DELETED: '删除附件',
  PROCESS_EIGHT_D_CLOSED: '关闭制程 8D', CUSTOMER_EIGHT_D_CLOSED: '关闭客诉 8D',
  NEW_PRODUCT_EIGHT_D_CLOSED: '关闭新品 8D', SUPPLIER_EIGHT_D_CLOSED: '关闭供应商 8D',
  SUPPLIER_RESPONSE_SUBMITTED: '提交供应商回复',
};

export function ProblemAuditPanel({ problemId, organizationId, eightD }: { problemId: string; organizationId: string; eightD?: boolean }) {
  const { t, locale } = useLanguage();
  const [page, setPage] = useState<ProblemAuditPage>();
  const [cursor, setCursor] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(undefined);
    readProblemAudit(problemId, organizationId, cursor, controller.signal).then((result) => {
      if (!controller.signal.aborted) setPage((previous) => ({ ...result, items: cursor ? [...(previous?.items ?? []), ...result.items.filter((item) => !previous?.items.some((entry) => entry.id === item.id))] : result.items }));
    }).catch((cause: unknown) => { if (!controller.signal.aborted) { setError(cause); setPage(undefined); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [problemId, organizationId, cursor, revision]);
  if (eightD) return <section aria-label={t('流程日志')}>
    {error ? <Alert type="error" title={t('流程记录加载失败')} action={<Button onClick={() => { setCursor(undefined); setRevision(value => value + 1); }}>{t('重试')}</Button>} /> : null}
    {page && <DetailUpdateHistoryTable entries={page.items.flatMap(event => {
      const label = Object.hasOwn(actions, event.action) && actions[event.action];
      return event.outcome === 'SUCCESS' && label ? [{ id: event.id, occurredAt: event.createdAt, content: t(label),
        actorName: event.actorUserId ? businessName(event.actorName) : t('系统') }] : [];
    })} labels={{ table: t('流程记录'), date: t('时间'), content: t('更新内容'), actor: t('更新人'), missing: t('未记录'), empty: t('暂无更新记录') }} />}
    {loading ? <Spin aria-label={t('正在加载')} /> : null}
    {page?.nextCursor ? <Button disabled={loading} onClick={() => setCursor(page.nextCursor!)}>{t('加载更多')}</Button> : null}
  </section>;
  return <section aria-label={t('追溯')}><h2>{t('问题追溯')}</h2><ProblemError cause={error} />
    <Button disabled={loading} onClick={() => { setPage(undefined); setCursor(undefined); setRevision((value) => value + 1); }}>{t('刷新追溯')}</Button>
    {page && !page.domainRevisionTrailAvailable ? <Alert type="info" title={t('领域修订追溯不可用')} /> : null}
    {page ? <ol className="problem-audit">{page.items.map((event) => <li key={event.id}><strong>{event.action}</strong> · {event.outcome}<p>{new Date(event.createdAt).toLocaleString(locale)} · {event.actorName ?? t('系统')}</p><p>{event.resourceType} · <code>{event.resourceId}</code>{event.resourceVersion === null ? null : <> · v{event.resourceVersion}</>}{event.reasonCode ? <> · {event.reasonCode}</> : null}</p></li>)}</ol> : null}
    {page && !page.items.length ? <p>{t('暂无追溯记录')}</p> : null}
    {loading ? <Spin aria-label={t('正在加载')} /> : null}
    {page?.nextCursor ? <Button disabled={loading} onClick={() => setCursor(page.nextCursor!)}>{t('加载更多')}</Button> : null}
  </section>;
}
