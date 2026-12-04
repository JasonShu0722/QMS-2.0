import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, ConfigProvider } from 'antd';
import { useLocation } from 'react-router-dom';
import { ApiError, apiRequest, safeAccountError } from '../../api/client';
import { useLanguage } from '../../i18n/Language';
import { getLedgerSessionEpoch, useLedgerSessionEpoch } from '../../ui/ledger/preferences';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { subscribeSessionSignals } from '../auth/session-invalidation';

export function useInboxScope() {
  const session = useWorkTabsStore(state => state.sessionScope);
  const epoch = useLedgerSessionEpoch();
  const { pathname, search } = useLocation();
  const [invalidatedEpoch, setInvalidatedEpoch] = useState(-1);
  useEffect(() => subscribeSessionSignals(signal => {
    if (signal === 'invalidate') setInvalidatedEpoch(getLedgerSessionEpoch());
  }), []);
  return session?.startsWith('INTERNAL:') && invalidatedEpoch !== epoch
    ? JSON.stringify([epoch, pathname, search]) : undefined;
}

type InboxRequest = { path: string; revision: number };
type InboxResult<Page> = { request: InboxRequest; data: Page } | { request: InboxRequest; error: unknown; retained?: Page };

function retainForRevalidation<Page>(request: InboxRequest, result?: InboxResult<Page>) {
  return result?.request.path === request.path && result.request.revision === request.revision
    ? 'data' in result ? result.data : result.retained : undefined;
}

export function useInboxRead<Page>(path: string, revision: number, { preserveDuringRevalidation = false } = {}) {
  const [verification, setVerification] = useState(0);
  const request = useMemo(() => ({ path, revision }), [path, revision, verification]);
  const [result, setResult] = useState<InboxResult<Page>>();
  useEffect(() => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    let revalidation: ReturnType<typeof setTimeout> | undefined;
    let refusal = false;
    const stopSession = subscribeSessionSignals(signal => {
      if (signal === 'invalidate') { abort(); return; }
      clearTimeout(revalidation);
      revalidation = setTimeout(() => {
        revalidation = undefined;
        if (refusal || controller.signal.aborted) { refusal = false; return; }
        abort();
        setVerification(value => value + 1);
      }, 0);
    });
    const stopIdentity = useWorkTabsStore.subscribe((next, previous) => { if (next.sessionScope !== previous.sessionScope) abort(); });
    void apiRequest<Page>(request.path, { signal: controller.signal, cache: 'no-store' }).then(data => {
      if (!controller.signal.aborted && revalidation === undefined) setResult({ request, data });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      refusal = revalidation !== undefined && error instanceof ApiError && error.status === 403;
      if (refusal || revalidation === undefined) {
        const retryable = !(error instanceof ApiError) || error.status !== undefined && (error.status >= 500 || [408, 425, 429].includes(error.status));
        setResult(previous => ({ request, error, retained: preserveDuringRevalidation && retryable ? retainForRevalidation(request, previous) : undefined }));
      }
    });
    return () => { abort(); clearTimeout(revalidation); stopSession(); stopIdentity(); };
  }, [request, preserveDuringRevalidation]);
  const current = result?.request === request ? result : undefined;
  const previousData = preserveDuringRevalidation && (!current || 'error' in current) ? retainForRevalidation(request, result) : undefined;
  return { data: current && 'data' in current ? current.data : undefined, error: current && 'error' in current ? current.error : undefined, loading: !current,
    previousData, retry: () => setVerification(value => value + 1) };
}

export function InboxError({ cause }: { cause: unknown }) {
  const { t } = useLanguage();
  return <Alert type="error" showIcon title={t(safeAccountError(cause))} description={cause instanceof ApiError && cause.traceId ? <span>{t('追踪标识')}：<code>{cause.traceId}</code></span> : undefined} />;
}

export function AssignedEditorBoundary({ verifying, children }: { verifying: boolean; children: ReactNode }) {
  const editorElement = useRef<HTMLDivElement>(null);
  const popupContainer = useCallback(() => editorElement.current ?? document.body, []);
  useEffect(() => {
    if (!verifying) return;
    const ignoreHiddenDialogEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !editorElement.current?.querySelector('[aria-modal="true"]')) return;
      const visibleDialog = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]'))
        .some(dialog => !dialog.closest('[inert], [hidden], [aria-hidden="true"]') && dialog.getClientRects().length > 0);
      if (!visibleDialog) event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', ignoreHiddenDialogEscape, true);
    return () => window.removeEventListener('keydown', ignoreHiddenDialogEscape, true);
  }, [verifying]);
  return <div ref={editorElement} hidden={verifying} inert={verifying}>
    <ConfigProvider getPopupContainer={popupContainer}>{children}</ConfigProvider>
  </div>;
}
