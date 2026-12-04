import { useEffect, useRef, useState } from 'react';
import { Button, Card, Empty, Pagination, Space, Spin, Tag, Typography } from 'antd';
import type { components } from '@qms/contracts';
import { Link } from 'react-router-dom';
import { useLanguage } from '../../i18n/Language';
import { useLedgerPageSize } from '../../ui/ledger';
import { ListToolbar } from '../../ui/list/ListToolbar';
import { RecordList } from '../../ui/list/RecordList';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { subscribeSessionSignals } from '../auth/session-invalidation';
import { InboxError, useInboxRead, useInboxScope } from './inbox-read';
import { mutateInbox, type NotificationPage } from './task-inbox';
import './tasks.css';

const sources = {
  general: ['通用流程', 'Workflow', '/api/v1/notifications'],
  closure: ['关闭审核', 'Closure review', '/api/v1/notifications/closure'],
  'process-quality': ['过程8D', 'Process 8D', '/api/v1/process-quality/eight-d/notifications'],
  'customer-quality': ['客户8D', 'Customer 8D', '/api/v1/customer-quality/eight-d/notifications'],
  'new-product-quality': ['新品8D', 'New product 8D', '/api/v1/new-product-quality/eight-d/notifications'],
  'supplier-quality': ['供应商8D', 'Supplier 8D', '/api/v1/supplier-quality/eight-d/notifications'],
} as const;
type Source = keyof typeof sources;
type OffsetSource = Exclude<Source, 'supplier-quality'>;
type NoticePage = NotificationPage | components['schemas']['ClosureNotificationPageDto'] | components['schemas']['ProcessEightDNotificationPageDto'];
type SupplierPage = components['schemas']['SupplierEightDNotificationPageDto'];
const closureDuties = { PROFESSIONAL: ['专业审核', 'Professional review'], SECTION_MANAGER: ['科室经理', 'Section manager'], MINISTER: ['部长', 'Department head'] } as const;

export function MyNotificationsPage() {
  const { t } = useLanguage();
  const scope = useInboxScope();
  return <section className="task-inbox" aria-label={t('我的通知')}>
    <h1 className="sr-only">{t('我的通知')}</h1>
    {scope && <NoticeSources key={scope} />}
  </section>;
}

function NoticeSources() {
  const { locale } = useLanguage();
  const english = locale === 'en-US';
  const [source, setSource] = useState<Source>('general');
  const [busy, setBusy] = useState(false);
  const label = english ? 'Notification source' : '通知来源';
  return <>
    <Space className="task-inbox__filters"><label>{label} <select value={source} disabled={busy} onChange={event => setSource(event.target.value as Source)}>
      {Object.entries(sources).map(([value, labels]) => <option key={value} value={value}>{labels[english ? 1 : 0]}</option>)}
    </select></label></Space>
    {source === 'supplier-quality' ? <SupplierNotices /> : <PagedNotices key={source} source={source} onBusy={setBusy} />}
  </>;
}

function PagedNotices({ source, onBusy }: { source: OffsetSource; onBusy: (busy: boolean) => void }) {
  const { t, locale } = useLanguage();
  const [pageSize, setPageSize] = useLedgerPageSize(source === 'general' ? 'my-notifications' : `${source}-assigned-notifications`);
  const [offset, setOffset] = useState(0);
  const [status, setStatus] = useState('');
  const [revision, setRevision] = useState(0);
  const [writeError, setWriteError] = useState<unknown>();
  const [pendingId, setPendingId] = useState<string>();
  const write = useRef<AbortController | undefined>(undefined);
  const query = new URLSearchParams({ pageSize: String(pageSize), offset: String(offset) });
  if (status) query.set('status', status);
  const base = sources[source][2];
  const { data, loading, error } = useInboxRead<NoticePage>(`${base}?${query}`, revision);
  const lastOffset = data && Math.max(0, Math.ceil(data.total / pageSize) - 1) * pageSize;
  if (lastOffset !== undefined && offset > lastOffset) setOffset(lastOffset);
  const refresh = () => setRevision(value => value + 1);
  useEffect(() => {
    const abort = () => write.current?.abort();
    const stopSession = subscribeSessionSignals(signal => { if (signal === 'invalidate') abort(); });
    const stopIdentity = useWorkTabsStore.subscribe((next, previous) => { if (next.sessionScope !== previous.sessionScope) abort(); });
    return () => { abort(); stopSession(); stopIdentity(); };
  }, []);

  async function markRead(notice: NotificationPage['items'][number]) {
    if (write.current) return;
    const controller = new AbortController();
    write.current = controller;
    onBusy(true);
    setPendingId(notice.id);
    setWriteError(undefined);
    try { await mutateInbox(`${base}/${encodeURIComponent(notice.id)}/read`, notice.version, controller.signal); }
    catch (cause) { if (!controller.signal.aborted) setWriteError(cause); }
    finally {
      if (!controller.signal.aborted) { write.current = undefined; onBusy(false); setPendingId(undefined); refresh(); }
    }
  }

  return <div>
    {!!writeError && <InboxError cause={writeError} />}
    {!!error && <InboxError cause={error} />}
    <ListToolbar>
      <Space wrap className="task-inbox__filters">
        {source === 'general' && <label>{t('阅读状态')} <select value={status} disabled={!!pendingId} onChange={event => { setStatus(event.target.value); setOffset(0); }}>
          <option value="">{t('全部通知')}</option><option value="UNREAD">{t('仅未读')}</option><option value="READ">{t('仅已读')}</option>
        </select></label>}
        <Button onClick={refresh} disabled={loading || !!pendingId}>{t('刷新')}</Button>
      </Space>
      {data && <Pagination current={offset / pageSize + 1} pageSize={pageSize} total={Math.min(data.total, 10000 + pageSize)} disabled={!!pendingId} showSizeChanger pageSizeOptions={[10, 20, 50, 100]}
        onChange={(page, size) => { setOffset(size === pageSize ? (page - 1) * size : 0); setPageSize(size); }} showTotal={() => `${t('总数')}：${data.total}`} />}
    </ListToolbar>
    {loading && <Spin aria-label={t('正在加载通知')} />}
    {data && <RecordList<NoticePage['items'][number]> items={data.items} itemKey={notice => notice.id} empty={<Empty description={t('暂无通知')} />} renderItem={notice => {
      const workspace = `/app/problem-workspace/${encodeURIComponent(notice.problemId)}`;
      if (!('readAt' in notice)) return <NoticeCard subject={notice.subject} body={notice.body} date={notice.deliveredAt} href={workspace}
        linkLabel={'reportNumber' in notice ? notice.reportNumber : undefined}
        detail={'duties' in notice ? notice.duties.map(duty => closureDuties[duty][locale === 'en-US' ? 1 : 0]).join(' / ') : undefined} />;
      const href = `${workspace}?${new URLSearchParams({ organizationId: notice.organizationId, instanceId: notice.instanceId })}`;
      const subject = notice.subject ?? t(notice.kind === 'TASK_ESCALATED' ? '超时升级' : notice.kind === 'TASK_REMINDER' ? '时限提醒' : '任务分配');
      return <NoticeCard subject={subject} body={notice.body} date={notice.createdAt} href={href} linkLabel={t('查看关联实例')} detail={notice.nodeName} extra={<Tag>{t(notice.readAt ? '已读' : '未读')}</Tag>}>
        {!notice.readAt && <Button loading={pendingId === notice.id} disabled={!!pendingId} onClick={() => void markRead(notice)}>{t('标为已读')}</Button>}
      </NoticeCard>;
    }} />}
  </div>;
}

function SupplierNotices() {
  const { t, locale } = useLanguage();
  const english = locale === 'en-US';
  const [pageSize, setPageSize] = useLedgerPageSize('supplier-eight-d-notifications');
  const [cursors, setCursors] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const query = new URLSearchParams({ pageSize: String(pageSize) });
  const cursor = cursors.at(-1);
  if (cursor) query.set('cursor', cursor);
  const { data, loading, error } = useInboxRead<SupplierPage>(`${sources['supplier-quality'][2]}?${query}`, revision);
  const reset = () => { setCursors([]); setRevision(value => value + 1); };
  return <div>
    {!!error && <InboxError cause={error} />}
    <ListToolbar><Space wrap className="task-inbox__filters">
      <label>{english ? 'Notification load batch size' : '通知加载批次条数'} <select value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); reset(); }}>
        {[10, 20, 50, 100].map(size => <option key={size}>{size}</option>)}
      </select></label><Button onClick={reset} disabled={loading}>{t('刷新')}</Button>
      {cursor && <Button onClick={() => setCursors(values => values.slice(0, -1))} disabled={loading}>{t('上一页')}</Button>}
      {data?.nextCursor && <Button onClick={() => setCursors(values => [...values, data.nextCursor!])}>{t('下一页')}</Button>}
    </Space></ListToolbar>
    {loading && <Spin aria-label={t('正在加载通知')} />}
    {data && <RecordList items={data.items.filter(notice => notice.channel === 'IN_APP' && notice.status === 'DELIVERED')} itemKey={notice => notice.id} empty={<Empty description={t('暂无通知')} />} renderItem={notice =>
      <NoticeCard subject={notice.subject} body={notice.body} date={notice.deliveredAt} href={`/app/supplier-quality/eight-d/${encodeURIComponent(notice.supplierProblemId)}`} extra={<Tag>{t('已送达')}</Tag>} />} />}
  </div>;
}

function NoticeCard({ subject, body, date, href, linkLabel, detail, extra, children }: {
  subject: string; body: string; date: string; href: string; linkLabel?: string; detail?: string; extra?: React.ReactNode; children?: React.ReactNode;
}) {
  const { t, locale } = useLanguage();
  return <Card className="qms-display-card" style={{ width: '100%' }} title={subject} extra={extra}>
    <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{body}</Typography.Paragraph>
    <Space wrap className="task-inbox__filters">{detail && <span>{detail}</span>}
      <time dateTime={date}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(date))}</time>
      <Link to={href}>{linkLabel ?? t('查看关联8D')}</Link>{children}
    </Space>
  </Card>;
}
