import { Alert, Button, Drawer, Dropdown } from 'antd';
import { QmsLoadingMark } from '../components/QmsLoading';
import { RouteContent } from '../components/RouteContent';
import { ChevronDown, Menu, PanelLeftClose, PanelLeftOpen, ShieldCheck } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ApiError } from '../api/client';
import { useLanguage } from '../i18n/Language';
import { TopbarLanguageSwitcher } from '../i18n/TopbarLanguageSwitcher';
import { UnsavedChangesProvider, useNavigationGuard } from '../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../work-tabs/workTabsStore';
import { getConsoleContext } from './console-api';
import { consoleGroups, consoleNavigation, consoleRoute, type ConsoleContext as Context, type ConsoleNavigationItem } from './console-navigation';
import { ConsoleTheme, useConsoleAppearance } from './ConsoleTheme';
import { SessionVerificationGate } from '../features/auth/SessionVerificationGate';
import { subscribeSessionSignals, subscribeWindowResume } from '../features/auth/session-invalidation';
import { LedgerScopeProvider } from '../ui/ledger';
import { useSidebarState } from '../layouts/sidebarState';
import { FeedbackButton } from '../features/feedback/FeedbackButton';

const Context = createContext<{ context: Context; refresh: () => void; invalidate: () => void } | null>(null);
export function useConsoleContext() {
  const value = useContext(Context);
  if (!value) throw new Error('Console context is not verified');
  return value;
}

export function ConsoleLayout({ children }: { children?: ReactNode }) {
  return <ConsoleTheme><UnsavedChangesProvider><ConsoleShell>{children}</ConsoleShell></UnsavedChangesProvider></ConsoleTheme>;
}

function ConsoleShell({ children }: { children?: ReactNode }) {
  const { locale } = useLanguage();
  const text = (zh: string, en: string) => locale === 'en-US' ? en : zh;
  const location = useLocation();
  const navigate = useNavigate();
  const requestLeave = useNavigationGuard();
  const sessionScope = useWorkTabsStore(state => state.sessionScope);
  const query = new URLSearchParams(location.search);
  const organizationId = query.get('organizationId')?.toLowerCase() ?? undefined;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: symbol; context?: Context; error?: 'denied' | 'network' }>();
  const [preserved, setPreserved] = useState<{ scope: symbol; context: Context }>();
  const [resumeError, setResumeError] = useState<symbol>();
  const verified = useRef<{ scope: symbol; context: Context }>(undefined);
  const sidebar = useSidebarState('console');
  const navigationElement = useRef<HTMLElement>(null);
  const navigationId = useId();
  const [collapsed, setCollapsed] = useState(sidebar.value.collapsed);
  const [expandedGroups, setExpandedGroups] = useState(sidebar.value.expandedDomains);
  const [mobileOpen, setMobileOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const activeRequest = useRef<{ key: symbol; controller: AbortController; pending: boolean } | null>(null);
  const { mode, setMode } = useConsoleAppearance();
  // Returning to the same URL is a new verification, never a reusable authorization cache key.
  const scope = useMemo(() => Symbol('console-scope'), [sessionScope, organizationId, location.pathname]);
  const key = useMemo(() => Symbol('console-verification'), [scope, revision]);
  const currentKey = useRef(key); currentKey.current = key;
  const restart = useCallback((keepDraft = false) => {
    activeRequest.current?.controller.abort(); activeRequest.current = null;
    setResumeError(undefined);
    setPreserved(keepDraft ? verified.current : undefined);
    if (!keepDraft) verified.current = undefined;
    setResult(undefined); setRevision(value => value + 1);
  }, []);
  const refresh = useCallback(() => { if (activeRequest.current?.key === key) restart(!!preserved); }, [key, preserved, restart]);
  const discardPreserved = useCallback(() => { verified.current = undefined; setPreserved(undefined); }, []);
  const invalidate = useCallback(() => {
    if (activeRequest.current?.key !== key) return;
    activeRequest.current.controller.abort(); discardPreserved(); setResult({ key, error: 'denied' });
  }, [key, discardPreserved]);

  useEffect(() => subscribeSessionSignals(signal => restart(signal === 'revalidate')), [restart]);
  useEffect(() => useWorkTabsStore.subscribe((next, previous) => {
    // Abort synchronously, including a batched A -> B -> A identity transition.
    if (next.sessionScope !== previous.sessionScope) restart();
  }), [restart]);
  const verify = useCallback((background = false) => {
    if (!sessionScope) return;
    if (background && activeRequest.current?.pending) return;
    const controller = new AbortController();
    const request = { key, controller, pending: true };
    activeRequest.current = request;
    setResumeError(undefined);
    void getConsoleContext(organizationId, controller.signal).then(context => {
      if (controller.signal.aborted || currentKey.current !== key || activeRequest.current !== request || useWorkTabsStore.getState().sessionScope !== sessionScope) return;
      const matchesSession = sessionScope === `INTERNAL:${context.actor.homeOrganization.id}:${context.actor.id}`;
      if (matchesSession && (organizationId === undefined || context.targetOrganization.id === organizationId)) {
        // Preserve equal context references so child reads and menu restoration do not restart on resume.
        if (background && verified.current?.scope === scope && JSON.stringify(verified.current.context) === JSON.stringify(context)) context = verified.current.context;
        verified.current = { scope, context }; setPreserved(undefined); setResult({ key, context });
      } else { discardPreserved(); setResult({ key, error: 'denied' }); }
    }).catch(error => {
      if (!controller.signal.aborted && currentKey.current === key && activeRequest.current === request && useWorkTabsStore.getState().sessionScope === sessionScope) {
        const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
        if (denied) discardPreserved();
        if (background && !denied) setResumeError(scope);
        else setResult({ key, error: denied ? 'denied' : 'network' });
      }
    }).finally(() => { if (activeRequest.current === request) request.pending = false; });
  }, [sessionScope, organizationId, key, scope, discardPreserved]);
  useEffect(() => {
    verify();
    return () => activeRequest.current?.controller.abort();
  }, [verify]);
  useEffect(() => subscribeWindowResume(() => {
    if (result?.key === key && result.context) verify(true);
  }), [result, key, verify]);
  useEffect(() => { setMobileOpen(false); }, [location.pathname, location.search]);

  const value = result?.key === key ? result : undefined;
  const context = value?.context ?? (preserved?.scope === scope ? preserved.context : undefined);
  const blocked = !!context && !value?.context;
  const route = context ? consoleRoute(location.pathname, context) : undefined;
  const activeItem = route?.status === 'allowed' ? route.item : undefined;
  const activeGroup = value?.context && activeItem?.group !== 'workspace' ? activeItem?.group : undefined;
  useLayoutEffect(() => {
    const expanded = sidebar.value.expandedDomains;
    const next = activeGroup && !expanded.includes(activeGroup) ? [...expanded, activeGroup] : expanded;
    sidebar.update({ expandedDomains: next });
    setExpandedGroups(next);
    setCollapsed(sidebar.value.collapsed);
  }, [sidebar, location, activeGroup]);
  useLayoutEffect(() => {
    if (value?.context && !blocked && navigationElement.current) navigationElement.current.scrollTop = sidebar.value.scrollTop;
  }, [sidebar, value?.context, blocked, collapsed, expandedGroups]);
  const capabilityKey = context ? JSON.stringify([context.actor.id, context.actor.homeOrganization.id, context.targetOrganization.id, context.modules]) : undefined;
  useEffect(() => { if (capabilityKey) heading.current?.focus(); }, [scope, capabilityKey, location.search]);
  const module = route?.module;
  const fixedHome = module?.scope === 'SESSION_HOME';
  const resourceOrganization = fixedHome ? context?.actor.homeOrganization : context?.targetOrganization;
  const entries = context ? consoleNavigation(context) : [];
  const label = (item: ConsoleNavigationItem) => text(item.label, item.english);
  const home = entries.find(item => item.group === 'workspace');
  const href = (path: string) => organizationId === undefined ? path : `${path}?${new URLSearchParams({ organizationId })}`;
  const brand = <Link className="qms-console-brand" to={href('/console')} aria-label={text('QMS Console · 管理首页', 'QMS Console · Management home')} title={text('返回管理首页', 'Return to management home')}><ShieldCheck size={24} aria-hidden="true" /><span className="qms-console-nav-label"><strong>QMS Console</strong><small>{text('管理工作空间', 'Management workspace')}</small></span></Link>;
  const navigationLink = (item: ConsoleNavigationItem) => <Link key={item.path} to={href(item.path)} aria-label={label(item)} title={label(item)} aria-current={activeItem?.path === item.path ? 'page' : undefined}><item.icon size={18} aria-hidden="true" /><span className="qms-console-nav-label">{label(item)}</span></Link>;
  const toggleGroup = (group: string, rail: boolean) => {
    let next = expandedGroups;
    if (!next.includes(group)) next = [...next, group];
    else if (!rail) next = next.filter(key => key !== group);
    sidebar.update({ expandedDomains: next });
    setExpandedGroups(next);
    if (rail) { sidebar.update({ collapsed: false }); setCollapsed(false); }
  };
  const navigation = (mobile = false) => <nav ref={mobile ? undefined : navigationElement} className="qms-console-menu" aria-label={text('管理导航', 'Management navigation')} onScroll={mobile ? undefined : event => {
      if (value?.context && !blocked) sidebar.update({ scrollTop: event.currentTarget.scrollTop });
    }}>
      {home && navigationLink(home)}
      {consoleGroups.map(group => {
        const items = entries.filter(item => item.group === group.key);
        if (!items.length) return null;
        const rail = !mobile && collapsed;
        const expanded = !rail && expandedGroups.includes(group.key);
        const current = items.some(item => item.path === activeItem?.path);
        const title = text(group.label, group.english);
        const entriesId = `${navigationId}-${mobile ? 'mobile' : 'desktop'}-${group.key}`;
        return <div key={group.key} className="qms-console-menu-group">
          <button type="button" className="qms-console-menu-toggle" aria-label={title} title={title} aria-expanded={expanded} aria-controls={entriesId} aria-current={current && !expanded ? 'true' : undefined} data-current={current || undefined} onClick={() => toggleGroup(group.key, rail)}>
            <group.icon size={18} aria-hidden="true" /><span className="qms-console-nav-label">{title}</span>{!rail && <ChevronDown size={15} className="qms-console-menu-chevron" aria-hidden="true" />}
          </button>
          <div id={entriesId} className="qms-console-menu-entries" hidden={!expanded}>{items.map(navigationLink)}</div>
        </div>;
      })}
    </nav>;

  const verification = value?.error ? <div className="qms-console-state"><Alert type="error" showIcon title={value.error === 'denied' ? text('管理访问已失效或无权限', 'Management access expired or denied') : text('无法验证管理权限，请重试', 'Unable to verify management access. Retry.')} /><Button aria-label={text('重试', 'Retry')} onClick={refresh}>{text('重试', 'Retry')}</Button></div>
    : <div className="qms-console-state" role="status" aria-label={text('验证管理权限中', 'Verifying management access')}><QmsLoadingMark /></div>;
  return <>
    <SessionVerificationGate open={blocked} onUnavailable={discardPreserved}>{verification}</SessionVerificationGate>
    <div className={`qms-console-layout${collapsed ? ' qms-console-collapsed' : ''}`}>
    <a className="qms-console-skip" href="#qms-console-content">{text('跳到管理内容', 'Skip to management content')}</a>
    <aside className="qms-console-sidebar">{brand}{navigation()}</aside>
    <div className="qms-console-body">
      <header className="qms-console-topbar">
        <div className="qms-console-topbar-leading">
          <Button className="qms-console-desktop-toggle" type="text" aria-label={text(collapsed ? '展开导航' : '折叠导航', collapsed ? 'Expand navigation' : 'Collapse navigation')} aria-expanded={!collapsed} onClick={() => {
            sidebar.update({ collapsed: !collapsed }); setCollapsed(!collapsed);
          }} icon={collapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />} />
          <Button className="qms-console-mobile-toggle" type="text" aria-label={text('打开管理导航', 'Open management navigation')} aria-expanded={mobileOpen} aria-controls="qms-console-mobile-navigation" onClick={() => setMobileOpen(true)} icon={<Menu size={20} />} />
          {location.pathname !== '/console' && location.pathname !== '/console/' && <nav className="qms-console-breadcrumb" aria-label={text('面包屑', 'Breadcrumb')}><Link to={href('/console')}>{text('管理控制台', 'Console')}</Link><span aria-hidden="true">/</span><strong>{route?.item ? label(route.item) : text('访问验证', 'Access verification')}</strong></nav>}
          {context && !fixedHome && <label className="qms-console-topbar-target">{text('管理目标组织', 'Target organization')}<select aria-label={text('管理目标组织', 'Management target organization')} value={context.targetOrganization.id} onChange={event => {
            const next = event.target.value;
            requestLeave(() => { const search = new URLSearchParams(location.search); search.set('organizationId', next); navigate({ pathname: location.pathname, search: search.toString(), hash: location.hash }); });
          }}>{context.organizations.map(organization => <option key={organization.id} value={organization.id}>{organization.name} ({organization.code})</option>)}</select></label>}
        </div>
        <div className="qms-console-topbar-actions"><TopbarLanguageSwitcher /><Dropdown trigger={['click']} menu={{ selectable: true, selectedKeys: [mode], items: [{ key: 'light', label: text('浅色', 'Light') }, { key: 'dark', label: text('深色', 'Dark') }, { key: 'system', label: text('跟随系统', 'System') }], onClick: ({ key: next }) => { if (next === 'light' || next === 'dark' || next === 'system') setMode(next); } }}>
          <Button aria-label={text('管理外观', 'Console appearance')}>{text('外观', 'Appearance')}<ChevronDown size={14} aria-hidden="true" /></Button>
        </Dropdown></div>
      </header>
      <main id="qms-console-content" className="qms-console-content" tabIndex={-1}>
        {!sessionScope || value?.error && !context ? <div className="qms-console-state"><Alert type="error" showIcon title={!sessionScope || value?.error === 'denied' ? text('管理访问已失效或无权限', 'Management access expired or denied') : text('无法验证管理权限，请重试', 'Unable to verify management access. Retry.')} /><Button aria-label={text('重试', 'Retry')} onClick={refresh}>{text('重试', 'Retry')}</Button></div>
          : !context ? <div className="qms-console-state" role="status" aria-label={text('验证管理权限中', 'Verifying management access')}><QmsLoadingMark /></div>
            : <>
              {resumeError === scope && <Alert className="qms-session-resume-error qms-console-resume-error" role="alert" type="warning" showIcon title={text('无法验证管理权限，请重试', 'Unable to verify management access. Retry.')} action={<Button aria-label={text('重试', 'Retry')} onClick={() => verify(true)}>{text('重试', 'Retry')}</Button>} />}
              <h1 ref={heading} className="sr-only" tabIndex={-1}>{route?.item ? label(route.item) : text('管理页面', 'Management page')}</h1>
              {route?.status === 'allowed' ? <Context.Provider key={capabilityKey} value={{ context, refresh, invalidate }}><LedgerScopeProvider organizationId={resourceOrganization?.id} portal="console"><RouteContent key={location.pathname}>{children ?? <Outlet />}</RouteContent></LedgerScopeProvider></Context.Provider>
                : <Alert type="warning" showIcon title={route?.status === 'not-found' ? text('管理页面不存在', 'Management page not found') : text('无权访问此管理模块', 'You cannot access this management module')} />}
            </>}
      </main>
    </div>
    <Drawer title={text('管理导航', 'Management navigation')} open={mobileOpen} onClose={() => setMobileOpen(false)} placement="left" size={288} className="qms-console-mobile-drawer"><div id="qms-console-mobile-navigation">{brand}{navigation(true)}</div></Drawer>
    <FeedbackButton />
  </div></>;
}
