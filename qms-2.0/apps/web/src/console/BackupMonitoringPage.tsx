import { Alert, Button, Tag } from 'antd';
import { Copy, RefreshCw } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { components } from '@qms/contracts';
import { ApiError, apiRequest } from '../api/client';
import { QmsLoading } from '../components/QmsLoading';
import { subscribeSessionSignals } from '../features/auth/session-invalidation';
import { useLanguage } from '../i18n/Language';
import { useWorkTabsStore } from '../work-tabs/workTabsStore';
import { useConsoleContext } from './ConsoleLayout';
import type { ConsoleContext } from './console-navigation';
import './backup-monitoring.css';

type Page = components['schemas']['BackupMonitoringPageDto'];
type Action = Page['actions'][number];
type Retention = NonNullable<Page['retention']>;
type Version = Retention['versions'][number];
type Label = [string, string];
type StatusLabel = [string, string, string?];
type Translate = (zh: string, en: string) => string;
type View = { status: 'loading' | 'verifying' | 'denied' | 'error' } | { status: 'ready'; data: Page; current: () => boolean };

const minute = 60_000;
const receiptLifetime = 35 * minute;
const maxViewLifetime = 15 * minute;
const successTagStyle = {
  color: 'color-mix(in srgb, var(--qms-success) 75%, var(--qms-text))',
  backgroundColor: 'var(--qms-success-soft)',
};

function StatusTag({ color, children }: { color?: string; children: ReactNode }) {
  return <Tag color={color} style={color === 'success' ? successTagStyle : undefined}>{children}</Tag>;
}

function remainingLifetime(data: Page) {
  const asOf = Date.parse(data.asOf);
  const nextRound = Date.parse(`${data.planDate}T03:00:00+08:00`) + 24 * 60 * minute;
  const deadline = Date.parse(`${data.planDate}T05:15:00+08:00`);
  if (!Number.isFinite(asOf) || !Number.isFinite(nextRound) || !Number.isFinite(deadline)) return 0;
  const limits = [asOf + maxViewLifetime, nextRound];
  if (data.configured && !data.complete && !data.deadlinePassed) limits.push(deadline);
  const receipts = [
    data.primaryStatus !== 'UNKNOWN' ? data.primarySampledAt : undefined,
    data.standbyStatus !== 'UNKNOWN' ? data.standbySampledAt : undefined,
    data.standbyStatus === 'SYNCED' || data.standbyStatus === 'BEHIND' ? data.standbyCheckedAt : undefined,
  ];
  for (const receipt of receipts) {
    if (receipt && Number.isFinite(Date.parse(receipt))) limits.push(Date.parse(receipt) + receiptLifetime);
  }
  return Math.min(...limits) - asOf;
}

const statusLabels: Record<Page['primaryStatus'] | Page['standbyStatus'] | Retention['days'][number]['status'], StatusLabel> = {
  UNKNOWN: ['未知', 'Unknown'], WAITING: ['等待中', 'Waiting'], OVERDUE: ['逾期', 'Overdue', 'error'],
  RUNNING: ['运行中', 'Running', 'processing'], FAILED: ['失败', 'Failed', 'error'], PUBLISHED: ['已发布', 'Published', 'success'],
  BEHIND: ['版本落后', 'Behind', 'warning'], SYNCED: ['已同步', 'In sync', 'success'],
  COVERED: ['已覆盖', 'Covered', 'success'], MISSING: ['缺失', 'Missing', 'error'],
};
const sourceLabels = {
  AVAILABLE: ['已读取回执', 'Receipt read'], MISSING: ['尚无回执', 'No receipt'],
  DENIED: ['无权读取回执', 'Receipt access denied'], UNAVAILABLE: ['来源不可用', 'Source unavailable'],
  INVALID: ['回执无效', 'Invalid receipt'], STALE: ['回执已过期', 'Receipt is stale'], DISABLED: ['未接入', 'Not configured'],
} satisfies Record<Page['primarySource'], Label> & Record<string, Label>;
const hostLabels: Record<Action['host'], Label> = { PRIMARY: ['主站', 'Primary'], STANDBY: ['备站', 'Standby'] };
const actionLabels: Record<Action['code'], Label> = {
  INSPECT_PRIMARY: ['检查备份状态', 'Inspect backup status'], VERIFY_PENDING: ['补验原版本', 'Verify the existing version'],
  PUBLISH: ['发布已验证版本', 'Publish the verified version'], PULL: ['拉取已发布版本', 'Pull the published version'],
};
const versionLabels: Record<Version['status'], StatusLabel> = {
  AWAITING_LIFECYCLE: ['到期等待', 'Expired, awaiting removal', 'warning'], OVERDUE: ['超期仍在', 'Overdue', 'error'],
  UNKNOWN: ['未知', 'Unknown'], CONFIRMED_ABSENT: ['已确认版本缺失', 'Confirmed version absent'],
};
const retentionReasons: Record<string, Label> = {
  RECOVERY_POINT_AT_RISK: ['隔离恢复点可能受影响', 'The isolated recovery point may be affected'],
  PUBLICATIONS_UNAVAILABLE: ['发布历史不可用', 'Publication history unavailable'],
  INVALID_PLAN_DATE: ['盘点计划日无效', 'Invalid inventory plan date'],
  INVENTORY_DENIED: ['版本盘点权限不足', 'Inventory access denied'], INVENTORY_UNAVAILABLE: ['版本盘点不可用', 'Inventory unavailable'],
  INVENTORY_INCOMPLETE: ['版本盘点不完整', 'Inventory incomplete'], INVENTORY_LIMIT: ['版本盘点达到上限', 'Inventory limit reached'],
  LIFECYCLE_UNVERIFIED: ['生命周期规则未核验', 'Lifecycle rules unverified'], NONCURRENT_AGE_UNVERIFIED: ['部分历史版本的到期时间待核实', 'Some historical expiry dates are unconfirmed'],
};

export function BackupMonitoringPage() {
  const { context, refresh, invalidate } = useConsoleContext();
  const session = useWorkTabsStore(state => state.sessionScope);
  const { locale } = useLanguage();
  const text: Translate = (zh, en) => locale === 'en-US' ? en : zh;
  const home = context.actor.homeOrganization;
  const expectedSession = `INTERNAL:${home.id}:${context.actor.id}`;
  const internalHome = context.actor.accountType === 'INTERNAL' && home.type === 'INTERNAL' && home.status === 'ACTIVE' && !home.configurationRequired;
  const canRead = internalHome && session === expectedSession && context.hasPlatformAdministrator && context.modules.some(module =>
    module.key === 'backup-monitoring' && module.scope === 'SESSION_HOME' && module.coverage === 'PLATFORM'
    && module.organizationId === home.id && module.permissions.includes('platform:admin'));
  const [view, setView] = useState<View>({ status: 'loading' });
  const callbacks = useRef({ refresh, invalidate });
  const scope = useRef<{ context: ConsoleContext; session: typeof session; read: () => void; reverify: () => void }>(undefined);
  useLayoutEffect(() => { callbacks.current = { refresh, invalidate }; }, [refresh, invalidate]);

  useLayoutEffect(() => {
    let request: AbortController | undefined;
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    let expired = () => false;
    let lateResponse = false;
    let retired = false;
    const sessionMatches = () => session === expectedSession && useWorkTabsStore.getState().sessionScope === session;
    const purge = () => {
      request?.abort();
      clearTimeout(expiryTimer);
      expired = () => false;
      lateResponse = false;
    };
    const clear = (status: 'denied' | 'verifying') => {
      retired = true;
      purge();
      setView({ status });
    };
    const deny = () => { clear('denied'); callbacks.current.invalidate(); };
    const read = (retryLateResponse = true) => {
      if (retired || !canRead || !sessionMatches()) return;
      purge();
      const controller = new AbortController();
      request = controller;
      const startedAt = Date.now();
      const startedMonotonic = performance.now();
      const elapsed = () => Math.max(Date.now() - startedAt, performance.now() - startedMonotonic);
      const current = () => !controller.signal.aborted && sessionMatches();
      setView({ status: 'loading' });
      void apiRequest<Page>('/api/v1/admin/console/backup-monitoring', { signal: controller.signal }, { handleForbiddenLocally: true, handleUnauthorizedLocally: true })
        .then(data => {
          if (!current()) return;
          if (!data || !Array.isArray(data.actions)) throw new Error('Invalid backup monitoring response');
          const lifetime = remainingLifetime(data);
          const delay = lifetime - elapsed();
          if (delay <= 0) {
            if (lifetime > 0 && retryLateResponse) {
              expired = () => true;
              lateResponse = true;
              checkExpiry();
              return;
            }
            throw new Error('Backup monitoring response is no longer current');
          }
          expired = () => elapsed() >= lifetime;
          expiryTimer = setTimeout(() => { expired = () => true; checkExpiry(); }, delay);
          setView({ status: 'ready', data, current: () => current() && !expired() });
        }).catch(cause => {
          if (!current()) return;
          if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) deny();
          else setView({ status: 'error' });
        });
    };
    const checkExpiry = () => {
      if (!expired()) return;
      expired = () => true;
      if (document.visibilityState === 'hidden') setView({ status: 'loading' });
      else read(!lateResponse);
    };
    const owner = { context, session, read, reverify: () => { if (scope.current === owner && internalHome && sessionMatches()) callbacks.current.refresh(); } };
    scope.current = owner;
    const detachSession = useWorkTabsStore.subscribe((next, previous) => {
      if (next.sessionScope !== previous.sessionScope) clear('denied');
    });
    const detachSignals = subscribeSessionSignals(signal => {
      if (!canRead) return;
      if (signal === 'invalidate') {
        if (!retired) deny();
        else clear('denied');
      } else if (!retired) {
        clear('verifying');
      }
    });
    window.addEventListener('focus', checkExpiry);
    window.addEventListener('pageshow', checkExpiry);
    document.addEventListener('visibilitychange', checkExpiry);
    if (canRead) read();
    else setView({ status: 'denied' });
    return () => {
      retired = true;
      purge();
      scope.current = undefined;
      detachSession();
      detachSignals();
      window.removeEventListener('focus', checkExpiry);
      window.removeEventListener('pageshow', checkExpiry);
      document.removeEventListener('visibilitychange', checkExpiry);
    };
  }, [context, session, expectedSession, internalHome, canRead]);

  const invoke = (action: 'read' | 'reverify') => {
    if (scope.current?.context === context && scope.current.session === session) scope.current[action]();
  };
  if (!canRead || view.status === 'denied') return <div className="qms-console-state">
    <Alert role="alert" type="error" showIcon title={text('备份监控访问已失效或无权限。', 'Backup monitoring access expired or was denied.')} />
    {internalHome && session === expectedSession && <Button onClick={() => invoke('reverify')}>{text('重新核验权限', 'Verify authorization again')}</Button>}
  </div>;
  if (view.status === 'loading' || view.status === 'verifying') return <QmsLoading label={view.status === 'verifying'
    ? text('正在核验备份监控权限', 'Verifying backup monitoring access') : text('读取备份监控中', 'Reading backup monitoring')} size="region" />;
  const primaryStale = view.status === 'ready' && view.data.configured && view.data.primarySource === 'STALE';
  return <div className="qms-backup-monitoring">
    <div className="qms-backup-toolbar">
      {view.status === 'ready' && <div className="qms-backup-round">
        <strong>{text('计划日', 'Plan date')} <time dateTime={view.data.planDate}>{view.data.planDate}</time></strong>
        {primaryStale ? <StatusTag color="warning">{text('本轮暂无法判断', 'Round status unknown')}</StatusTag>
          : view.data.configured && <StatusTag color={view.data.complete ? 'success' : view.data.deadlinePassed ? 'error' : 'processing'}>{view.data.complete
            ? text('本轮已完成', 'Round complete') : view.data.deadlinePassed ? text('已过截止时间', 'Deadline passed') : text('本轮未完成', 'Round incomplete')}</StatusTag>}
      </div>}
      <Button icon={<RefreshCw size={16} aria-hidden="true" />} aria-label={view.status === 'error' ? text('重试读取', 'Retry reading') : text('刷新备份监控', 'Refresh backup monitoring')} onClick={() => invoke('read')}>
        {view.status === 'error' ? text('重试读取', 'Retry reading') : text('刷新', 'Refresh')}
      </Button>
    </div>
    {primaryStale && <Alert role="alert" type="warning" showIcon title={text('主站采集已过期', 'Primary monitoring data is stale')}
      description={text('缺少最新的主站发布记录，暂无法比对备站版本或确认五天留存覆盖情况。',
        'Without an up-to-date primary publication record, we cannot compare the standby version or confirm five-day retention coverage.')} />}
    {view.status === 'error' && <Alert role="alert" type="error" showIcon title={text('备份监控读取失败，请重试。', 'Backup monitoring could not be read. Retry.')} />}
    {view.status === 'ready' && <BackupEvidence data={view.data} current={view.current} locale={locale} text={text} />}
  </div>;
}

function EvidenceList({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="qms-backup-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? '—'}</dd></div>)}</dl>;
}

function BackupEvidence({ data, current, locale, text }: { data: Page; current: () => boolean; locale: string; text: Translate }) {
  const formatter = new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23' });
  const time = (value?: string) => value && Number.isFinite(Date.parse(value)) ? <time dateTime={value}>{formatter.format(new Date(value))}</time> : undefined;
  const tag = ([zh, en, color]: StatusLabel) => <StatusTag color={color}>{text(zh, en)}</StatusTag>;
  const state = (key: keyof typeof statusLabels) => tag(statusLabels[key] ?? statusLabels.UNKNOWN);
  const source = (key: Page['primarySource']) => sourceLabels[key] ? text(...sourceLabels[key]) : undefined;
  const retention = data.retention;
  const reason = retention?.status === 'UNKNOWN' ? retention.unknownReason : undefined;
  const reasonLabel = reason && Object.hasOwn(retentionReasons, reason) ? retentionReasons[reason] : undefined;
  const coverageKnown = retention?.days.some(day => day.status === 'COVERED' || day.status === 'MISSING');
  const recoveryAtRisk = retention?.recoveryPoint === 'POTENTIALLY_AFFECTED' || reason === 'RECOVERY_POINT_AT_RISK';
  const retentionStatus: StatusLabel = !retention ? ['留存盘点未接入', 'Retention inventory not configured']
    : retention.status === 'VERIFIED' ? ['已核验', 'Verified', 'success']
      : coverageKnown ? ['部分已核验', 'Partially verified'] : ['无法核验', 'Unable to verify'];
  const primary = text(...hostLabels.PRIMARY);
  const standby = text(...hostLabels.STANDBY);
  const retentionTitle = text('COS 五天留存', 'COS five-day retention');
  const recovery = text('人工接续', 'Manual recovery');
  const attemptFailed = data.attemptState === 'FAILED';
  const attemptResolved = attemptFailed && data.primaryStatus === 'PUBLISHED';
  return <>
    <p className="qms-backup-as-of">{text('查询时间（北京时间 UTC+8）', 'As of (Beijing time, UTC+8)')}: {time(data.asOf)}</p>
    {!data.configured ? <Alert type="info" showIcon title={text('备份监控未接入', 'Backup monitoring is not configured')} /> : <div className="qms-backup-sites">
      <section className="qms-backup-panel qms-display-card" aria-label={primary}>
        <header><h2>{primary}</h2>{state(data.primaryStatus)}</header>
        <EvidenceList rows={[
          [text('采集来源', 'Receipt source'), source(data.primarySource)], [text('采样时间', 'Sampled at'), time(data.primarySampledAt)],
          [text('最近发布快照', 'Latest published snapshot'), data.primarySnapshot], [text('主站版本号', 'Primary version ID'), data.primaryVersionId], [text('最近发布时间', 'Last published at'), time(data.primaryPublishedAt)],
          ...(data.attemptState ? [[text('自动备份记录', 'Automatic backup record'), attemptResolved
            ? <Tag>{text('异常已处理', 'Issue resolved')}</Tag> : state(data.attemptState)] as [string, ReactNode]] : []),
          ...(data.stage ? [[attemptResolved ? text('原异常阶段', 'Original failure stage') : attemptFailed
            ? text('异常阶段', 'Failure stage') : text('运行阶段', 'Attempt stage'), data.stage === 'verifier_fixed_get'
            ? text('COS 指定版本读回校验', 'COS fixed-version readback verification') : <code>{data.stage}</code>] as [string, ReactNode]] : []),
        ]} />
      </section>
      <section className="qms-backup-panel qms-display-card" aria-label={standby}>
        <header><h2>{standby}</h2>{state(data.standbyStatus)}</header>
        <EvidenceList rows={[
          [text('采集来源', 'Receipt source'), source(data.standbySource)], [text('采样时间', 'Sampled at'), time(data.standbySampledAt)],
          [text('最近核验快照', 'Last checked snapshot'), data.standbySnapshot], [text('备站版本号', 'Standby version ID'), data.standbyVersionId], [text('最近核验时间', 'Last checked at'), time(data.standbyCheckedAt)],
        ]} />
      </section>
    </div>}
    {(data.configured || retention) && <section className="qms-backup-panel qms-display-card" aria-label={retentionTitle}>
      <header><h2>{retentionTitle}</h2>{tag(retentionStatus)}</header>
      {retention?.sampledAt && <p className="qms-backup-as-of">{text('盘点时间', 'Inventory sampled at')}: {time(retention.sampledAt)}</p>}
      {!!retention?.days.length && <>
        <h3>{text('最近五个已到期的计划日', 'Last five plan dates past deadline')}</h3>
        <EvidenceList rows={retention.days.map(day => [day.planDate, state(day.status)])} />
      </>}
      {reason && <div className="qms-backup-retention-note">
        <h3>{reason === 'RECOVERY_POINT_AT_RISK' ? text('日备到期处置未核验', 'Daily backup expiry is unverified')
          : reasonLabel ? text(...reasonLabel) : text('留存核验存在未知原因', 'Retention has an unknown reason')}</h3>
        {reason === 'LIFECYCLE_UNVERIFIED' && <p>{text('暂不能判断到期版本是否按五天规则清理。', 'It is not yet known whether expired versions are removed under the five-day rule.')}</p>}
      </div>}
      {(recoveryAtRisk || retention?.recoveryPoint === 'UNVERIFIED') && <div className="qms-backup-retention-note">
        <h3 className={recoveryAtRisk ? 'qms-backup-warning' : undefined}>{recoveryAtRisk
          ? text(...retentionReasons.RECOVERY_POINT_AT_RISK!) : text('隔离恢复点待验收', 'Isolated recovery point needs verification')}</h3>
        <p>{recoveryAtRisk ? text('启用清理前，先检查生命周期规则的适用范围。', 'Review the lifecycle rule scope before enabling cleanup.')
          : text('验证固定版本可隔离恢复，并确认它不受日备清理规则影响。', 'Restore a pinned version in isolation and confirm that the daily cleanup rules exclude it.')}</p>
      </div>}
      {retention?.status === 'VERIFIED' && <>
        <h3>{text('版本到期处置', 'Version expiry')}</h3>
        <EvidenceList rows={[
          [text('超期仍在', 'Overdue'), retention.overdueVersions.toLocaleString(locale)],
          [text('到期等待', 'Expired, awaiting removal'), retention.awaitingVersions.toLocaleString(locale)],
          [text('已确认版本缺失', 'Confirmed version absent'), retention.clearedVersions.toLocaleString(locale)],
        ]} />
      </>}
      {!!retention?.versions?.length && <details className="qms-backup-version-details">
        <summary><span>{text('版本明细', 'Version details')}</span>{retention.versionsTruncated && <> · <span>{text('仅显示部分版本明细', 'Partial version details shown')}</span></>}</summary>
        {retention.versions.some(version => version.estimatedEligibleAt) && <p>{text(
          'COS 从备份转为历史版本时起算五天。预计时间按同一文件的下一条可见版本或删除标记推算，实际清理进度以后续盘点为准。',
          'The five-day period starts when a version becomes historical. Estimates use the next visible version or delete marker. Later inventories confirm removal.',
        )}</p>}
        <ul className="qms-backup-version-list" aria-label={text('版本明细', 'Version details')}>{retention.versions.map(version => <li key={`${version.snapshot}:${version.versionId}`}>
          <header><code>{version.snapshot}</code>{version.isLatest === false && version.status === 'UNKNOWN'
            ? tag(['历史版本仍在', 'Historical version present']) : tag(versionLabels[version.status] ?? versionLabels.UNKNOWN)}</header>
          <EvidenceList rows={[
            [text('版本号', 'Version ID'), <code>{version.versionId}</code>],
            [text('最后修改时间', 'Last modified'), time(version.lastModified)],
            version.estimatedEligibleAt
              ? [text('预计符合清理条件的时间', 'Estimated eligibility for removal'), time(version.estimatedEligibleAt)]
              : [text('符合清理条件的时间', 'Eligible for removal at'), time(version.eligibleAt)],
          ]} />
        </li>)}</ul>
      </details>}
    </section>}
    {data.configured && data.actions.length > 0 && <section className="qms-backup-panel qms-display-card" aria-label={recovery}>
      <h2>{recovery}</h2>
      <ul className="qms-backup-actions">{data.actions.map(action => <CopyAction key={`${action.host}:${action.code}`} action={action} current={current} text={text} />)}</ul>
    </section>}
  </>;
}

function CopyAction({ action, current, text }: { action: Action; current: () => boolean; text: Translate }) {
  const [feedback, setFeedback] = useState<'copied' | 'error'>();
  const title = text(...actionLabels[action.code]);
  async function copy() {
    if (!current()) return;
    setFeedback(undefined);
    try {
      await navigator.clipboard.writeText(action.command);
      if (current()) setFeedback('copied');
    } catch {
      if (current()) setFeedback('error');
    }
  }
  return <li>
    <header><h3>{title}</h3><Tag>{text(...hostLabels[action.host])}</Tag></header>
    <code className="qms-backup-command">{action.command}</code>
    {action.expected && <p className="qms-backup-expected">{text('成功标记', 'Expected success')}: <code>{action.expected}</code></p>}
    <div className="qms-backup-toolbar">
      <Button icon={<Copy size={16} aria-hidden="true" />} aria-label={text(`复制命令：${title}`, `Copy command: ${title}`)} onClick={() => void copy()}>{text('复制命令', 'Copy command')}</Button>
      {feedback === 'copied' && <span role="status">{text('已复制命令', 'Command copied')}</span>}
      {feedback === 'error' && <span role="alert">{text('复制失败，请选中命令后手动复制。', 'Copy failed. Select the command and copy it manually.')}</span>}
    </div>
  </li>;
}
