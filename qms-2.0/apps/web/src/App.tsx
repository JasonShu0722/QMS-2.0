import { Suspense, useEffect, useLayoutEffect, useState } from 'react';
import { Result } from 'antd';
import { createBrowserRouter, Navigate, Route, RouterProvider, Routes, useLocation } from 'react-router-dom';
import { ThemeProvider } from './theme/ThemeProvider';
import { QmsLoading } from './components/QmsLoading';
import { lazyRoute as lazy } from './components/RouteContent';
import { LoginPage } from './features/auth/LoginPage';
import { AuthenticatedRoute } from './features/auth/AuthenticatedRoute';
import { InternalLayout } from './layouts/InternalLayout';
import { SupplierLayout } from './layouts/SupplierLayout';
import { ResetPasswordPage } from './features/auth/ResetPasswordPage';
import { LanguageProvider, useLanguage } from './i18n/Language';
import { SecurityPage } from './features/auth/SecurityPage';
import { ReauthenticationProvider } from './features/auth/ReauthenticationProvider';
import { PasswordRecoveryPage } from './features/auth/PasswordRecoveryPage';
import { AuthToolbar } from './features/auth/AuthToolbar';
import { RequiredPasswordChangePage } from './features/auth/RequiredPasswordChangePage';
import { ConsoleLayout } from './console/ConsoleLayout';
import { LegacyConsoleRedirect } from './features/navigation/LegacyConsoleRedirect';

const ConsoleManagementPage = lazy(() => import('./console/ConsoleManagementPage').then(module => ({ default: module.ConsoleManagementPage })));
const ConsoleEightDBindingsRedirect = lazy(() => import('./console/ConsoleWorkflowPage').then(module => ({ default: module.ConsoleEightDBindingsRedirect })));
const ConsoleWorkflowPage = lazy(() => import('./console/ConsoleWorkflowPage').then(module => ({ default: module.ConsoleWorkflowPage })));
const ConsoleHome = lazy(() => import('./console/ConsoleHome').then(module => ({ default: module.ConsoleHome })));
const ApiMonitoringPage = lazy(() => import('./console/ApiMonitoringPage').then(module => ({ default: module.ApiMonitoringPage })));
const DataExchangePage = lazy(() => import('./console/DataExchangePage').then(module => ({ default: module.DataExchangePage })));
const ServiceOperationsPage = lazy(() => import('./console/ServiceOperationsPage').then(module => ({ default: module.ServiceOperationsPage })));
const BackupMonitoringPage = lazy(() => import('./console/BackupMonitoringPage').then(module => ({ default: module.BackupMonitoringPage })));
const ApiIntegrationsPage = lazy(() => import('./console/api-integrations/ApiIntegrationsPage').then(module => ({ default: module.ApiIntegrationsPage })));
const ApiIngestionPage = lazy(() => import('./console/api-ingestion/ApiIngestionPage').then(module => ({ default: module.ApiIngestionPage })));
const UserGuideRoute = lazy(() => import('./features/user-guide/UserGuideRoute').then(module => ({ default: module.UserGuideRoute })));

export function App() {
  const [router, setRouter] = useState<ReturnType<typeof createBrowserRouter>>();
  useEffect(() => {
    const next = createBrowserRouter([{ path: '*', element: <ReauthenticationProvider><AppRoutes /></ReauthenticationProvider> }]);
    setRouter(next);
    return () => next.dispose();
  }, []);
  return <LanguageProvider><ThemeProvider>{router ? <RouterProvider router={router} /> : <AppLoading />}</ThemeProvider></LanguageProvider>;
}

function AppLoading() {
  const { t } = useLanguage();
  return <main><QmsLoading size="page" label={t('加载中')} /></main>;
}

function AppRoutes() {
  const { locale } = useLanguage();
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    const consolePage = /^\/console(?:\/|$)/.test(pathname);
    const businessPage = /^\/app(?:\/|$)/.test(pathname) && !/^\/app\/admin(?:\/|$)/.test(pathname);
    document.title = consolePage ? 'QMS 2.0-管理后台' : businessPage ? '智新控制-QMS 2.0' : 'QMS 2.0';
    document.querySelector('link[data-qms-business-icon]')?.remove();
    if (businessPage) {
      const icon = document.createElement('link');
      icon.rel = 'icon'; icon.type = 'image/svg+xml'; icon.href = '/qms-icon.svg'; icon.dataset.qmsBusinessIcon = '';
      document.head.append(icon);
    }
  }, [pathname]);
  return (
    <>
      <AuthToolbar />
      <Suspense fallback={<AppLoading />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/mfa" element={<SecurityPage />} />
        <Route path="/change-password" element={<RequiredPasswordChangePage />} />
        <Route path="/password-recovery" element={<PasswordRecoveryPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/help/:slug?" element={<AuthenticatedRoute accountType="INTERNAL"><UserGuideRoute /></AuthenticatedRoute>} />
        <Route path="/app/admin/*" element={<AuthenticatedRoute accountType="INTERNAL"><LegacyConsoleRedirect /></AuthenticatedRoute>} />
        <Route path="/app/workflow-designer/*" element={<main><Result status="404" title={locale === 'en-US' ? 'Management page not found' : '管理页面不存在'} /></main>} />
        <Route path="/console/*" element={<AuthenticatedRoute accountType="INTERNAL"><ConsoleLayout /></AuthenticatedRoute>}>
          <Route index element={<ConsoleHome />} />
          <Route path="api-monitoring" element={<ApiMonitoringPage />} />
          <Route path="data-exchanges" element={<DataExchangePage />} />
          <Route path="services" element={<ServiceOperationsPage />} />
          <Route path="backup-monitoring" element={<BackupMonitoringPage />} />
          <Route path="api-integrations" element={<ApiIntegrationsPage />} />
          <Route path="api-ingestion" element={<ApiIngestionPage />} />
          {['users', 'organizations', 'master-data/suppliers', 'master-data/customers', 'master-data/materials', 'master-data/component-projects', 'master-data/projects', 'master-data/operations', 'configuration', 'ai-connections', 'ai-applications', 'audit-log', 'outbox', 'reconfiguration', 'problem-reconfiguration', 'supplier-accounts'].map(path => <Route key={path} path={path} element={<ConsoleManagementPage />} />)}
          <Route path="workflows" element={<ConsoleWorkflowPage />} />
          <Route path="eight-d-bindings" element={<ConsoleEightDBindingsRedirect />} />
        </Route>
        <Route
          path="/app/*"
          element={
            <AuthenticatedRoute accountType="INTERNAL">
              <InternalLayout />
            </AuthenticatedRoute>
          }
        />
        <Route
          path="/supplier/*"
          element={
            <AuthenticatedRoute accountType="SUPPLIER">
              <SupplierLayout />
            </AuthenticatedRoute>
          }
        />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
      </Suspense>
    </>
  );
}
