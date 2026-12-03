import { Drawer, Typography } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { activeInternalDomain, internalDomains } from '../features/navigation/navigation';
import { FeedbackButton } from '../features/feedback/FeedbackButton';
import { useWorkTabsStore } from '../work-tabs/workTabsStore';
import { lazyRoute as lazy, RouteContent } from '../components/RouteContent';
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
const ProblemWorkspacePage = lazy(() => import('../features/problem-workspace/ProblemWorkspacePage').then(module => ({ default: module.ProblemWorkspacePage })));
const SupplierQualityPage = lazy(() => import('../features/supplier-quality/SupplierQualityPage').then(module => ({ default: module.SupplierQualityPage })));
const CustomerQualityPage = lazy(() => import('../features/customer-quality/CustomerQualityPage').then(module => ({ default: module.CustomerQualityPage })));
const AuditManagementPage = lazy(() => import('../features/audit-management/AuditManagementPage').then(module => ({ default: module.AuditManagementPage })));
const NewProductQualityPage = lazy(() => import('../features/new-product-quality/NewProductQualityPage').then(module => ({ default: module.NewProductQualityPage })));
const ProcessDefectLedgerPage = lazy(() => import('../features/process-quality/ProcessDefectLedgerPage').then(module => ({ default: module.ProcessDefectLedgerPage })));
const ProcessShipmentReportPage = lazy(() => import('../features/process-quality/ProcessShipmentReportPage').then(module => ({ default: module.ProcessShipmentReportPage })));
const QualityDataPage = lazy(() => import('../features/quality-data/QualityDataPage').then(module => ({ default: module.QualityDataPage })));
const SupplierIncomingPage = lazy(() => import('../features/supplier-incoming/SupplierIncomingPage').then(module => ({ default: module.SupplierIncomingPage })));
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
export function InternalLayout() {
  const sessionScope = useWorkTabsStore((state) => state.sessionScope);
  return <UnsavedChangesProvider><InternalShell key={sessionScope} /></UnsavedChangesProvider>;
}
function InternalShell() {
  const { t } = useLanguage();
  const location = useLocation();
  const openTab = useWorkTabsStore((state) => state.openTab);
  const isWorkbench = location.pathname === '/app/workbench' || location.pathname === '/app';
  const active = activeInternalDomain(location.pathname);
  const sidebar = useSidebarState('business');
  const navigationElement = useRef<HTMLDivElement>(null);
  const [menuCollapsed, setMenuCollapsed] = useState(sidebar.value.collapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const activeDomain = internalDomains.find((domain) => domain.children.some((entry) => entry.path === active?.path));
  const [expandedDomains, setExpandedDomains] = useState<string[]>(sidebar.value.expandedDomains);
  const problemId = /^\/app\/problem-workspace\/([0-9a-f-]{36})$/i.exec(location.pathname)?.[1];
  const processPath = location.pathname.replace(/\/$/, '');
  const implemented = ['/app/problem-center', '/app/my-tasks', '/app/problem-workspace', '/app/account', '/app/supplier-quality', '/app/supplier-incoming', '/app/supplier-concession', '/app/supplier-admission', '/app/supplier-pcn', '/app/supplier-performance', '/app/supplier-audit', '/app/supplier-quality-targets', '/app/supplier-ppap', '/app/supplier-asn', '/app/process-quality', '/app/customer-quality', '/app/audits', '/app/audit-standards', '/app/new-product-quality', '/app/quality-data', '/app/task-statistics', '/app/announcements', '/app/coordinate-inspection', '/app/site-scanning'].some((path) => location.pathname.startsWith(path));
  useLayoutEffect(() => {
    const expanded = sidebar.value.expandedDomains;
    const next = activeDomain && !expanded.includes(activeDomain.path) ? [...expanded, activeDomain.path] : expanded;
    sidebar.update({ expandedDomains: next });
    setExpandedDomains(next); setMenuCollapsed(sidebar.value.collapsed);
  }, [sidebar, location, activeDomain]);
  useLayoutEffect(() => {
    if (navigationElement.current) navigationElement.current.scrollTop = sidebar.value.scrollTop;
  }, [sidebar, expandedDomains, menuCollapsed]);
  useEffect(() => { setMobileOpen(false); }, [location.pathname, location.search]);
  useLayoutEffect(() => {
    const store = useWorkTabsStore.getState();
    if (isWorkbench) { store.deactivate(); return; }
    if (!active) return;
    const path = `${location.pathname}${location.search}`;
    const id = problemId ? `problem:${problemId}` : location.pathname;
    const title = problemId ? '问题处理' : active.label;
    openTab({ id, path, title });
  }, [location.pathname, location.search, isWorkbench, active, openTab, problemId]);
  const navigation = (mobile = false) => <InternalNavigation activePath={active?.path} isWorkbench={isWorkbench} collapsed={!mobile && menuCollapsed} expandedDomains={expandedDomains} onToggleDomain={path => {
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
      <div ref={navigationElement} className="qms-primary-navigation" onScroll={event => sidebar.update({ scrollTop: event.currentTarget.scrollTop })}>{navigation()}</div>
    </aside>
    <div className="qms-main">
      <ShellHeader onOpenNavigation={() => setMobileOpen(true)} />
      <main className="qms-content" id="main-content" tabIndex={-1}>
        <RouteContent key={location.pathname}>
        {isWorkbench ? <Workbench /> : null}
        {!isWorkbench && active && !implemented ? <EmptyDomain title={t(active.label)} /> : null}
        {location.pathname.startsWith('/app/problem-center') ? <ProblemCenterPage /> : null}
        {location.pathname.startsWith('/app/my-tasks') ? <MyTasksPage /> : null}
        {location.pathname.startsWith('/app/problem-workspace') ? <ProblemWorkspacePage key={problemId} problemId={problemId} /> : null}
        {location.pathname.startsWith('/app/account') ? <AccountCenterPage /> : null}
        {location.pathname === '/app/supplier-quality' || location.pathname.startsWith('/app/supplier-quality/') ? <SupplierQualityPage /> : null}
        {location.pathname.startsWith('/app/supplier-incoming') ? <SupplierIncomingPage /> : null}
        {location.pathname.startsWith('/app/supplier-concession') ? <SupplierConcessionPage /> : null}
        {location.pathname.startsWith('/app/supplier-admission') ? <SupplierAdmissionPage /> : null}
        {location.pathname.startsWith('/app/supplier-pcn') ? <SupplierPcnPage /> : null}
        {location.pathname.startsWith('/app/supplier-performance') ? <SupplierPerformancePage /> : null}
        {location.pathname.startsWith('/app/supplier-audit') ? <SupplierAuditPage /> : null}
        {location.pathname.startsWith('/app/supplier-quality-targets') ? <SupplierQualityTargetsPage /> : null}
        {location.pathname.startsWith('/app/supplier-ppap') ? <SupplierPpapPage /> : null}
        {location.pathname.startsWith('/app/supplier-asn') ? <SupplierAsnPage /> : null}
        {processPath === '/app/process-quality' ? <ProcessDefectLedgerPage /> : null}
        {processPath === '/app/process-quality/problems' ? <ProblemCenterPage processQuality /> : null}
        {processPath === '/app/process-quality/shipment-reports' ? <ProcessShipmentReportPage /> : null}
        {processPath === '/app/customer-quality' ? <CustomerQualityPage /> : null}
        {processPath === '/app/customer-quality/problems' ? <ProblemCenterPage eightDDomain="customer-quality" /> : null}
        {location.pathname.startsWith('/app/audits') ? <AuditManagementPage /> : null}
        {location.pathname.startsWith('/app/audit-standards') ? <AuditStandardsPage /> : null}
        {processPath === '/app/new-product-quality' ? <NewProductQualityPage /> : null}
        {processPath === '/app/new-product-quality/problems' ? <ProblemCenterPage eightDDomain="new-product-quality" /> : null}
        {location.pathname.startsWith('/app/quality-data') ? <QualityDataPage /> : null}
        {location.pathname.startsWith('/app/task-statistics') ? <TaskStatisticsPage /> : null}
        {location.pathname.startsWith('/app/announcements') ? <AnnouncementsPage /> : null}
        {location.pathname.startsWith('/app/coordinate-inspection') ? <CoordinateInspectionPage /> : null}
        {location.pathname.startsWith('/app/site-scanning') ? <SiteScanningPage /> : null}
        </RouteContent>
      </main>
    </div>
    <Drawer title={t('业务导航')} open={mobileOpen} placement="left" size={280} className="qms-business-mobile-drawer" onClose={() => setMobileOpen(false)}><div className="qms-mobile-navigation"><InternalNavigationHeading />{navigation(true)}</div></Drawer>
    <FeedbackButton />
  </div>;
}
