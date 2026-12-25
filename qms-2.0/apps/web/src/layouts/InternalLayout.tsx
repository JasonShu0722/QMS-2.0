import { Alert, Button, ConfigProvider, Drawer, Typography } from 'antd';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { activeInternalDomain, internalDomains } from '../features/navigation/navigation';
import { InternalAccessProvider, useInternalAccess, useScopedProblemAccess } from '../features/navigation/InternalAccess';
import { internalEntryAccess, internalRoute, scopedProblemDestination, scopedProcessLedgerOrganization, type EntryAccess, type InternalRoute, type ScopedProblemDestination } from '../features/navigation/internal-route-access';
import { FeedbackButton } from '../features/feedback/FeedbackButton';
import { useWorkTabsStore } from '../work-tabs/workTabsStore';
import { lazyRoute as lazy, RouteContent } from '../components/RouteContent';
import { QmsLoading } from '../components/QmsLoading';
import { AccountCenterPage } from '../features/account/AccountCenterPage';
import { useLanguage } from '../i18n/Language';
import { ShellHeader } from './ShellHeader';
import { UnsavedChangesProvider } from './UnsavedChanges';
import { InternalNavigation, InternalNavigationHeading } from './InternalNavigation';
import { useSidebarState } from './sidebarState';
import './shell.css';

const Workbench = lazy(() => import('../workbench/Workbench').then(module => ({ default: module.Workbench })));
const ProblemCenterPage = lazy(() => import('../features/problem-center/ProblemCenterPage').then(module => ({ default: module.ProblemCenterPage })));
const MyTasksPage = lazy(() => import('../features/tasks/MyTasksPage').then(module => ({ default: module.MyTasksPage })));
const MyNotificationsPage = lazy(() => import('../features/tasks/MyNotificationsPage').then(module => ({ default: module.MyNotificationsPage })));
const ProblemWorkspacePage = lazy(() => import('../features/problem-workspace/ProblemWorkspacePage').then(module => ({ default: module.ProblemWorkspacePage })));
const SupplierQualityPage = lazy(() => import('../features/supplier-quality/SupplierQualityPage').then(module => ({ default: module.SupplierQualityPage })));
const CustomerQualityPage = lazy(() => import('../features/customer-quality/CustomerQualityPage').then(module => ({ default: module.CustomerQualityPage })));
const AuditManagementPage = lazy(() => import('../features/audit-management/AuditManagementPage').then(module => ({ default: module.AuditManagementPage })));
const NewProductQualityPage = lazy(() => import('../features/new-product-quality/NewProductQualityPage').then(module => ({ default: module.NewProductQualityPage })));
const ProcessDefectLedgerPage = lazy(() => import('../features/process-quality/ProcessDefectLedgerPage').then(module => ({ default: module.ProcessDefectLedgerPage })));
const ProcessShipmentReportPage = lazy(() => import('../features/process-quality/ProcessShipmentReportPage').then(module => ({ default: module.ProcessShipmentReportPage })));
const QualityDataPage = lazy(() => import('../features/quality-data/QualityDataPage').then(module => ({ default: module.QualityDataPage })));
const SupplierIncomingPage = lazy(() => import('../features/supplier-incoming/SupplierIncomingPage').then(module => ({ default: module.SupplierIncomingPage })));
const IncomingDefectLedgerPage = lazy(() => import('../features/supplier-incoming/IncomingDefectLedgerPage').then(module => ({ default: module.IncomingDefectLedgerPage })));
const KeyMaterialInspectionPage = lazy(() => import('../features/supplier-incoming/KeyMaterialInspectionPage').then(module => ({ default: module.KeyMaterialInspectionPage })));
const IncomingProblemFollowupPage = lazy(() => import('../features/supplier-incoming/IncomingProblemFollowupPage').then(module => ({ default: module.IncomingProblemFollowupPage })));
const MaterialDefectsPage = lazy(() => import('../features/material-defects/MaterialDefectsPage').then(module => ({ default: module.MaterialDefectsPage })));
const MaterialAnalysisPage = lazy(() => import('../features/material-analysis/MaterialAnalysisPage').then(module => ({ default: module.MaterialAnalysisPage })));
const TaskStatisticsPage = lazy(() => import('../features/tasks/TaskStatisticsPage').then(module => ({ default: module.TaskStatisticsPage })));
const CoordinateInspectionPage = lazy(() => import('../features/coordinate-inspection/CoordinateInspectionPage').then(module => ({ default: module.CoordinateInspectionPage })));
const SupplierPerformancePage = lazy(() => import('../features/supplier-performance/SupplierPerformancePage').then(module => ({ default: module.SupplierPerformancePage })));
const SupplierConcessionPage = lazy(() => import('../features/supplier-concession/SupplierConcessionPage').then(module => ({ default: module.SupplierConcessionPage })));
const AnnouncementsPage = lazy(() => import('../features/announcements/AnnouncementsPage').then(module => ({ default: module.AnnouncementsPage })));
const AuditStandardsPage = lazy(() => import('../features/audit-standards/AuditStandardsPage').then(module => ({ default: module.AuditStandardsPage })));
const SupplierAdmissionPage = lazy(() => import('../features/supplier-admission/SupplierAdmissionPage').then(module => ({ default: module.SupplierAdmissionPage })));
const SupplierPcnPage = lazy(() => import('../features/supplier-pcn/SupplierPcnPage').then(module => ({ default: module.SupplierPcnPage })));
const SiteScanningPage = lazy(() => import('../features/site-scanning/SiteScanningPage').then(module => ({ default: module.SiteScanningPage })));
const SupplierAuditPage = lazy(() => import('../features/supplier-audit/SupplierAuditPage').then(module => ({ default: module.SupplierAuditPage })));
const SupplierQualityTargetsPage = lazy(() => import('../features/supplier-quality-targets/SupplierQualityTargetsPage').then(module => ({ default: module.SupplierQualityTargetsPage })));
const SupplierPpapPage = lazy(() => import('../features/supplier-ppap/SupplierPpapPage').then(module => ({ default: module.SupplierPpapPage })));
const SupplierAsnPage = lazy(() => import('../features/supplier-asn/SupplierAsnPage').then(module => ({ default: module.SupplierAsnPage })));

function EmptyDomain({ title }: { title: string }) {
  const { t } = useLanguage();
  return <section className="empty-domain"><h1 className="sr-only">{title}</h1><Typography.Paragraph type="secondary">{t('待接入')}</Typography.Paragraph></section>;
}

const pages = {
  '/app/workbench': <Workbench />,
  '/app/problem-center': <ProblemCenterPage />,
  '/app/my-tasks': <MyTasksPage />,
  '/app/my-notifications': <MyNotificationsPage />,
  '/app/account': <AccountCenterPage />,
  '/app/supplier-quality/problems': <SupplierQualityPage />,
  '/app/supplier-quality/eight-d': <SupplierQualityPage />,
  '/app/supplier-incoming': <SupplierIncomingPage />,
  '/app/supplier-incoming/defects': <IncomingDefectLedgerPage />,
  '/app/supplier-incoming/key-materials': <KeyMaterialInspectionPage />,
  '/app/supplier-incoming/problems': <IncomingProblemFollowupPage />,
  '/app/material-defects': <MaterialDefectsPage />,
  '/app/material-analysis': <MaterialAnalysisPage />,
  '/app/supplier-concession': <SupplierConcessionPage />,
  '/app/supplier-admission': <SupplierAdmissionPage />,
  '/app/supplier-pcn': <SupplierPcnPage />,
  '/app/supplier-performance': <SupplierPerformancePage />,
  '/app/supplier-audit': <SupplierAuditPage />,
  '/app/supplier-quality-targets': <SupplierQualityTargetsPage />,
  '/app/supplier-ppap': <SupplierPpapPage />,
  '/app/supplier-asn': <SupplierAsnPage />,
  '/app/process-quality': <ProcessDefectLedgerPage />,
  '/app/process-quality/problems': <ProblemCenterPage processQuality />,
  '/app/process-quality/shipment-reports': <ProcessShipmentReportPage />,
  '/app/customer-quality': <CustomerQualityPage />,
  '/app/customer-quality/analyses': <CustomerQualityPage analysis />,
  '/app/customer-quality/problems': <ProblemCenterPage eightDDomain="customer-quality" />,
  '/app/audits': <AuditManagementPage />,
  '/app/audit-standards': <AuditStandardsPage />,
  '/app/new-product-quality': <NewProductQualityPage />,
  '/app/new-product-quality/problems': <ProblemCenterPage eightDDomain="new-product-quality" />,
  '/app/task-statistics': <TaskStatisticsPage />,
  '/app/risk-dashboard': <EmptyDomain title="风险看板" />,
  '/app/announcements': <AnnouncementsPage />,
  '/app/coordinate-inspection': <CoordinateInspectionPage />,
  '/app/site-scanning': <SiteScanningPage />,
} satisfies Record<Exclude<InternalRoute, '/app/problem-workspace' | '/app/quality-data'>, ReactNode>;

function RouteAccessFeedback({ access, retry }: { access: EntryAccess; retry: () => void }) {
  const { t } = useLanguage();
  if (access === 'loading') return <QmsLoading size="region" label={t('正在核验页面权限')} />;
  if (access === 'unavailable') return <Alert showIcon type="error" title={t('无法核验页面权限')} action={<Button onClick={retry}>{t('重试')}</Button>} />;
  return <Alert showIcon type="warning" title={t(access === 'unknown' ? '页面不存在' : '无权访问此页面')} />;
}

function ScopedProblemRoute({ destination }: { destination: ScopedProblemDestination }) {
  const { access, retry } = useScopedProblemAccess(destination);
  if (access !== 'allowed') return <RouteAccessFeedback access={access} retry={retry} />;
  return <ProblemCenterPage processQuality={destination.endpoint === '/api/v1/problem-index/process-followup'} />;
}

export function InternalLayout() {
  const sessionScope = useWorkTabsStore((state) => state.sessionScope);
  return <UnsavedChangesProvider><InternalAccessProvider key={sessionScope} sessionScope={sessionScope}><InternalShell sessionScope={sessionScope} /></InternalAccessProvider></UnsavedChangesProvider>;
}
function InternalShell({ sessionScope }: { sessionScope?: string }) {
  const { t } = useLanguage();
  const { snapshot, retry, permissionEpoch } = useInternalAccess();
  const location = useLocation();
  const openTab = useWorkTabsStore((state) => state.openTab);
  const route = internalRoute(location.pathname);
  const destination = scopedProblemDestination(location.pathname, location.search, sessionScope);
  const scopedDefects = scopedProcessLedgerOrganization(location.pathname, location.search, sessionScope);
  const access = destination ? 'denied' : internalEntryAccess(location.pathname, snapshot, 'route');
  const authorizedLocation = useRef<string | undefined>(undefined);
  const preservingPage = access === 'loading' && authorizedLocation.current === location.key;
  const pageElement = useRef<HTMLDivElement>(null);
  const pagePopupContainer = useCallback(() => pageElement.current ?? document.body, []);
  useLayoutEffect(() => {
    if (access !== 'loading') authorizedLocation.current = access === 'allowed' ? location.key : undefined;
  }, [access, location.key]);
  const isWorkbench = route === '/app/workbench';
  const routeEntry = activeInternalDomain(location.pathname.replace(/\/$/, ''));
  const active = access === 'allowed' ? routeEntry : undefined;
  const sidebar = useSidebarState('business');
  const navigationElement = useRef<HTMLDivElement>(null);
  const [menuCollapsed, setMenuCollapsed] = useState(sidebar.value.collapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const activeDomain = active && (route === '/app/supplier-quality/problems' || route === '/app/supplier-quality/eight-d')
    ? internalDomains.find(domain => domain.path === '/app/supplier-quality')
    : internalEntryAccess(active?.path ?? '', snapshot) === 'allowed'
      ? internalDomains.find(domain => domain.children.some(entry => entry.path === active?.path)) : undefined;
  const [expandedDomains, setExpandedDomains] = useState<string[]>(sidebar.value.expandedDomains);
  const problemId = /^\/app\/problem-workspace\/([0-9a-f-]{36})\/?$/i.exec(location.pathname)?.[1];
  const supplierReportId = /^\/app\/supplier-quality\/eight-d\/([0-9a-f-]{36})$/i.exec(location.pathname)?.[1];
  const problemTabId = problemId ? `problem:${problemId}` : supplierReportId ? `problem:incoming:${supplierReportId}` : undefined;
  useLayoutEffect(() => {
    const expanded = sidebar.value.expandedDomains;
    const next = activeDomain && !expanded.includes(activeDomain.path) ? [...expanded, activeDomain.path] : expanded;
    sidebar.update({ expandedDomains: next });
    setExpandedDomains(next); setMenuCollapsed(sidebar.value.collapsed);
  }, [sidebar, location, activeDomain]);
  useLayoutEffect(() => {
    if (snapshot.status === 'ready' && navigationElement.current) navigationElement.current.scrollTop = sidebar.value.scrollTop;
  }, [sidebar, snapshot.status, expandedDomains, menuCollapsed]);
  useEffect(() => { setMobileOpen(false); }, [location.pathname, location.search]);
  useLayoutEffect(() => {
    const store = useWorkTabsStore.getState();
    for (const tab of store.tabs) {
      const [pathAndSearch = ''] = tab.path.split('#', 1);
      const searchIndex = pathAndSearch.indexOf('?');
      const pathname = searchIndex < 0 ? pathAndSearch : pathAndSearch.slice(0, searchIndex);
      if (searchIndex >= 0 && scopedProblemDestination(pathname, pathAndSearch.slice(searchIndex), sessionScope)) { store.closeTab(tab.id); continue; }
      if (snapshot.status !== 'ready') continue;
      if (internalEntryAccess(pathname, snapshot, 'route') !== 'allowed') store.closeTab(tab.id);
      else if (internalRoute(pathname) === '/app/quality-data') store.renameTab({ ...tab, title: '质量数据统计' }, store.authorizationGeneration);
    }
  }, [sessionScope, snapshot]);
  useLayoutEffect(() => {
    const store = useWorkTabsStore.getState();
    if (isWorkbench || !active) { store.deactivate(); return; }
    const path = `${location.pathname}${location.search}`;
    const id = problemTabId ?? location.pathname;
    const title = problemTabId ? '问题处理' : active.label;
    openTab({ id, path, title });
  }, [location.pathname, location.search, isWorkbench, active, openTab, problemTabId]);
  const sidebarActivePath = active?.path ?? (snapshot.status === 'loading' && snapshot.previousSidebar ? routeEntry?.path : undefined);
  const navigation = (mobile = false) => <InternalNavigation activePath={sidebarActivePath} isWorkbench={isWorkbench} collapsed={!mobile && menuCollapsed} expandedDomains={expandedDomains} onToggleDomain={path => {
    setExpandedDomains(current => {
      if (!current.includes(path)) { const next = [...current, path]; sidebar.update({ expandedDomains: next }); return next; }
      if (!mobile && menuCollapsed) return current;
      const next = current.filter(entry => entry !== path); sidebar.update({ expandedDomains: next }); return next;
    });
    if (!mobile) { sidebar.update({ collapsed: false }); setMenuCollapsed(false); }
  }} />;
  return <div className={`qms-shell internal-shell${menuCollapsed ? ' menu-collapsed' : ''}`}>
    <a className="skip-link" href="#main-content">{t('跳到正文')}</a>
    <aside className="qms-navigation">
      <InternalNavigationHeading collapsed={menuCollapsed} onToggleCollapsed={() => {
        sidebar.update({ collapsed: !menuCollapsed }); setMenuCollapsed(!menuCollapsed);
      }} />
      <div ref={navigationElement} className="qms-primary-navigation" onScroll={event => {
        if (snapshot.status === 'ready') sidebar.update({ scrollTop: event.currentTarget.scrollTop });
      }} onClickCapture={event => {
        if (snapshot.status === 'ready' && event.target instanceof Element && event.target.closest('a[href]')) {
          sidebar.update({ scrollTop: event.currentTarget.scrollTop });
        }
      }}>{navigation()}</div>
    </aside>
    <div className="qms-main">
      <ShellHeader onOpenNavigation={() => setMobileOpen(true)} />
      <main className="qms-content" id="main-content" tabIndex={-1}>
        <RouteContent key={location.pathname}>
          {destination && destination !== 'invalid' ? <ScopedProblemRoute key={destination.organizationId} destination={destination} /> : scopedDefects ? <ProcessDefectLedgerPage key={scopedDefects} /> : <>
            {(access === 'allowed' || preservingPage) && route && <div key={permissionEpoch} ref={pageElement} hidden={preservingPage} inert={preservingPage}><ConfigProvider getPopupContainer={pagePopupContainer}>
              {route === '/app/problem-workspace' ? <ProblemWorkspacePage key={problemId} problemId={problemId} />
                : route === '/app/quality-data' ? <QualityDataPage access={internalEntryAccess(route, snapshot, 'data')} retry={retry} />
                : pages[route]}
            </ConfigProvider></div>}
            {access !== 'allowed' && <RouteAccessFeedback access={access} retry={retry} />}
          </>}
        </RouteContent>
      </main>
    </div>
    <Drawer title={t('业务导航')} open={mobileOpen} placement="left" size={280} className="qms-business-mobile-drawer" onClose={() => setMobileOpen(false)}><div className="qms-mobile-navigation"><InternalNavigationHeading />{navigation(true)}</div></Drawer>
    <FeedbackButton />
  </div>;
}
