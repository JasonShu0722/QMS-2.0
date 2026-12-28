import { useCallback, useState } from 'react';
import { Alert, Button, Tabs, Tag } from 'antd';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useLanguage } from '../../i18n/Language';
import { problemScope, readWorkspace } from './problem-workspace-api';
import { ProblemError, ProblemEvidence, ProblemNodes, ProblemSections, useProblemRead } from './problem-read';
import { ProblemReportPanel } from './ProblemReportPanel';
import { ProblemAuditPanel } from './ProblemAuditPanel';
import { ProblemUpgradePanel } from './ProblemUpgradePanel';
import { useProblemDomainUi } from './problem-ui';
import { useNavigationGuard } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { ProcessEightDWorkspace } from '../process-eight-d/ProcessEightDWorkspace';
import { SupplierEightDWorkspace } from '../supplier-eight-d/SupplierEightDWorkspace';
import { InternalEightDSourcePicker } from '../internal-eight-d/InternalEightDSourcePicker';
import { EightDWorkspaceLoading } from '../internal-eight-d/EightDWorkspaceLoading';
import { IncomingEightDMaterialAnalysisRelated } from '../material-analysis/MaterialAnalysisRelated';
import './problem-workspace.css';

export function ProblemWorkspacePage({ problemId }: { problemId?: string }) {
  const { t } = useLanguage();
  const [params] = useSearchParams();
  const session = useWorkTabsStore(state => state.sessionScope);
  if (!problemId) return <main className="problem-workspace"><h1 className="sr-only">{t('问题处理工作空间')}</h1><p>{t('请从问题中心选择一个问题。')}</p><Link to="/app/problem-center">{t('问题中心')}</Link></main>;
  const organizationId = params.get('organizationId') || undefined;
  const instanceId = params.get('instanceId') || undefined;
  return <Workspace key={`${session}:${problemId}:${organizationId}:${instanceId}`} problemId={problemId} organizationId={organizationId} instanceId={instanceId} />;
}

function Workspace({ problemId, organizationId, instanceId }: { problemId: string; organizationId?: string; instanceId?: string }) {
  const { t, locale } = useLanguage();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const tabPath = `${location.pathname}${location.search}`;
  const updateTabTitle = useCallback((title: string | undefined, authorizationGeneration: number) => {
    useWorkTabsStore.getState().renameTab({ id: `problem:${problemId}`, path: tabPath,
      title: title || '问题处理', titleKind: title ? 'business' : undefined }, authorizationGeneration);
  }, [problemId, tabPath]);
  const read = useCallback(async (signal: AbortSignal) => {
    const { authorizationGeneration } = useWorkTabsStore.getState();
    try {
      const result = await readWorkspace(problemId, organizationId, instanceId, signal);
      if (!signal.aborted) updateTabTitle(result.problem.summary.title?.trim() || result.problem.reportNumber?.trim(), authorizationGeneration);
      return result;
    } catch (cause) {
      if (!signal.aborted) updateTabTitle(undefined, authorizationGeneration);
      throw cause;
    }
  }, [problemId, organizationId, instanceId, updateTabTitle]);
  const state = useProblemRead(read, `${problemId}:${organizationId}:${instanceId}`);
  const [tab, setTab] = useState(params.get('view') === 'report' ? 'report' : 'overview');
  const [focused, setFocused] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [denied, setDenied] = useState(false);
  const requestLeave = useNavigationGuard();
  const workspace = denied ? undefined : state.data;
  const returnScope = location.state?.processFollowupReturnScope;
  const returnToProcessFollowup = workspace?.problem.domainCode === 'process-quality' && (returnScope === 'primary' || returnScope === 'explicit');
  const customerReturnScope = location.state?.customerFollowupReturnScope;
  const returnToCustomerFollowup = workspace?.problem.domainCode === 'customer-quality' && (customerReturnScope === 'primary' || customerReturnScope === 'explicit');
  const followupState = returnToProcessFollowup ? { processFollowupReturnScope: returnScope } : returnToCustomerFollowup ? { customerFollowupReturnScope: customerReturnScope } : undefined;
  const revokeRead = state.revoke;
  const revoke = useCallback(() => {
    updateTabTitle(undefined, useWorkTabsStore.getState().authorizationGeneration);
    revokeRead(); setDenied(true); setUpgrading(false); setFocused(false);
  }, [revokeRead, updateTabTitle]);
  const DomainUi = useProblemDomainUi(workspace?.domain?.summary.domainUiKey);
  const selected = workspace?.selectedInstance;
  const current = !!selected?.current;
  const processEightD = workspace?.problem.domainCode === 'process-quality' && workspace.domain?.summary.domainUiKey === 'process-eight-d';
  const supplierEightD = workspace?.problem.domainCode === 'supplier-quality' && workspace.domain?.summary.domainUiKey === 'supplier-eight-d';
  const eightDDomain = processEightD ? 'process'
    : workspace?.problem.domainCode === 'customer-quality' && workspace.domain?.summary.domainUiKey === 'customer-eight-d' ? 'customer'
    : workspace?.problem.domainCode === 'new-product-quality' && workspace.domain?.summary.domainUiKey === 'new-product-eight-d' ? 'new-product' : undefined;
  const isEightD = !!eightDDomain || supplierEightD;
  const choose = (value?: string) => setParams(problemScope(workspace?.problem.organizationId ?? organizationId, value), { state: followupState });
  const problemTitle = workspace?.problem.summary.title?.trim() || undefined;
  const instanceSelector = workspace && <label>{t('流程实例')} <select aria-label={t('流程实例')} value={selected?.id ?? ''} onChange={(event) => { const id = event.target.value; requestLeave(() => choose(id)); }}>
    {!workspace.instances.length ? <option value={selected?.id ?? ''}>{isEightD ? t('暂无流程实例') : selected?.id ?? t('暂无流程实例')}</option> : workspace.instances.map((instance) => <option key={instance.id} value={instance.id}>{instance.current ? t('当前实例') : t('历史实例')} · {new Date(instance.createdAt).toLocaleString(locale)}{isEightD ? null : <> · {instance.id}</>}</option>)}
  </select></label>;
  const customerReturnLink = workspace && <Link to={{ pathname: '/app/customer-quality/problems', search: customerReturnScope === 'primary' ? '' : problemScope(workspace.problem.organizationId).toString() }}>{locale === 'en-US' ? 'Back to complaint follow-up' : '返回客诉问题跟进'}</Link>;
  if (state.loading && !workspace && !denied) return <main className="problem-workspace"><EightDWorkspaceLoading /></main>;
  if (workspace && processEightD && current) {
    return <main className="problem-workspace"><ProcessEightDWorkspace problemId={problemId} title={problemTitle}
      back={workspace.instances.some(instance => !instance.current) ? instanceSelector : undefined}
      renderSourcePicker={props => <InternalEightDSourcePicker {...props} />} onRefresh={state.refresh} onAccessDenied={revoke} /></main>;
  }
  if (workspace && eightDDomain === 'customer' && current) {
    return <main className="problem-workspace"><ProcessEightDWorkspace key={selected?.id} problemId={problemId} domain="customer" title={problemTitle}
      back={workspace.instances.some(instance => !instance.current) ? instanceSelector : undefined}
      renderSourcePicker={props => <InternalEightDSourcePicker {...props} />} onRefresh={state.refresh} onAccessDenied={revoke} /></main>;
  }
  return <main data-eight-d-loading-shell className={`problem-workspace${focused ? ' is-focused' : ''}`}><h1 className="sr-only">{t('问题处理工作空间')}</h1><div className="problem-workspace__heading"><Button disabled={denied} aria-pressed={focused} onClick={() => setFocused((value) => !value)}>{t(focused ? '退出专注' : '专注处理')}</Button></div><ProblemError cause={state.error} />
    {denied && <Alert role="alert" type="error" title={t('当前会话失效或无权访问，敏感内容已清除，请重新登录或联系授权人员。')} />}
    <Button disabled={denied || state.loading} onClick={() => { requestLeave(() => { setUpgrading(false); state.refresh(); }); }}>{t('刷新工作空间')}</Button>
    {workspace ? <>
      <header className="problem-header"><div><Tag>{workspace.problem.reportNumber}</Tag>{tab === 'overview' ? <h2>{current ? workspace.problem.summary.title : workspace.domain?.summary.title ?? t('历史数据不可用')}</h2> : null}</div>
        {returnToCustomerFollowup ? customerReturnLink : <Link to={returnToProcessFollowup ? { pathname: '/app/process-quality/problems', search: returnScope === 'explicit' ? problemScope(workspace.problem.organizationId).toString() : '' } : `/app/problem-center?${problemScope(workspace.problem.organizationId)}`}>{t(returnToProcessFollowup ? '返回制程问题跟进' : '返回问题中心')}</Link>}</header>
      {instanceSelector}
      {selected && !current ? <Alert type="info" title={t('历史实例只读')} /> : null}
      <Tabs className="problem-tabs" aria-label={t('问题视图')} activeKey={tab} destroyOnHidden onChange={(key) => requestLeave(() => { setTab(key); setUpgrading(false); })} items={[
        { key: 'overview', label: t('问题概览'), children: tab === 'overview' ? <>
        <p>{workspace.domain?.summary.description ?? t('领域数据不可用')}</p>
        {selected && !isEightD ? <p>{t('固定流程版本')}：<code>{selected.workflowVersionId}</code> · {t('实例版本')} {selected.version}</p> : null}
        {workspace.capabilities.projectionPending ? <Alert type="info" title={t('任务正在同步，请稍后刷新。')} /> : null}
        {current && !eightDDomain && !supplierEightD && workspace.actions.some((action) => action.actionKey === 'platform.upgrade') ? <Button disabled={!workspace.actions.some((action) => action.actionKey === 'platform.upgrade' && action.enabled)} onClick={() => setUpgrading(true)}>{t('升级预览')}</Button> : null}
        {upgrading ? <ProblemUpgradePanel problemId={problemId} organizationId={workspace.problem.organizationId} onClose={() => requestLeave(() => setUpgrading(false), true)} onSuccess={() => { setUpgrading(false); choose(); state.refresh(); }} /> : null}
        <div className="problem-workspace__body">
          <aside className="problem-workspace__nodes"><ProblemNodes nodes={workspace.nodes} /></aside>
          <div className="problem-workspace__main">
            {current && supplierEightD ? <SupplierEightDWorkspace supplierProblemId={workspace.problem.sourceId} portal={false} onDenied={revoke} /> : current && eightDDomain ? <ProcessEightDWorkspace problemId={problemId} domain={eightDDomain} renderSourcePicker={props => <InternalEightDSourcePicker {...props} />} onAccessDenied={revoke} /> : <>
              <ProblemSections sections={workspace.domain?.sections ?? []} />
              {current && DomainUi ? <DomainUi workspace={workspace} refresh={state.refresh} /> : current ? <p>{t('当前记录暂无可用处理表单，请联系维护人员。')}</p> : null}
            </>}
          </div>
          <aside className="problem-workspace__context">
            {current && supplierEightD ? <IncomingEightDMaterialAnalysisRelated organizationId={workspace.problem.organizationId} supplierProblemId={workspace.problem.sourceId} /> : null}
            <ProblemEvidence evidence={workspace.evidence} onDenied={revoke} />
            <section className="problem-section"><h3>{t('升级记录')}</h3><ul>{workspace.upgrades.map((entry) => <li key={entry.id}>{entry.reason} · {new Date(entry.createdAt).toLocaleString(locale)} <Link to={`?${problemScope(workspace.problem.organizationId, entry.beforeInstanceId)}`} state={followupState}>{t('查看升级前实例')}</Link> · <Link to={`?${problemScope(workspace.problem.organizationId, entry.afterInstanceId)}`} state={followupState}>{t('查看升级后实例')}</Link></li>)}</ul></section>
          </aside>
        </div>
        </> : null },
        { key: 'report', label: t('报告预览'), children: tab === 'report' ? <ProblemReportPanel problemId={problemId} organizationId={workspace.problem.organizationId} instanceId={selected?.id} onDenied={revoke} eightD={isEightD} /> : null },
        { key: 'audit', label: t(isEightD ? '流程日志' : '追溯'), children: tab === 'audit' ? <ProblemAuditPanel problemId={problemId} organizationId={workspace.problem.organizationId} eightD={isEightD} /> : null },
      ]} />
    </> : null}
  </main>;
}
