import { Component, lazy, Suspense, type ReactNode } from 'react';
import { useLanguage } from '../i18n/Language';
import { QmsLoading } from './QmsLoading';

class RouteImportError extends Error {}

export const lazyRoute: typeof lazy = load => lazy(async () => {
  try { return await load(); }
  catch (cause) { throw new RouteImportError('Route import failed', { cause }); }
});

class RouteImportBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(error: unknown) {
    if (!(error instanceof RouteImportError)) throw error;
    return { failed: true };
  }

  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

export function RouteContent({ children }: { children: ReactNode }) {
  const { locale, t } = useLanguage();
  const english = locale === 'en-US';
  return <RouteImportBoundary fallback={<div className="qms-loading-region">
    <p role="alert">{english ? 'Could not load the page resources. Check your connection and reload.' : '页面资源加载失败，请检查网络后刷新页面。'}</p>
    <button type="button" onClick={() => window.location.reload()}>{english ? 'Reload page' : '刷新页面'}</button>
  </div>}>
    <Suspense fallback={<QmsLoading size="region" label={t('加载中')} />}>{children}</Suspense>
  </RouteImportBoundary>;
}
