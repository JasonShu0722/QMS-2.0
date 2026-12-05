import type { components } from '@qms/contracts';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { subscribeSessionSignals, subscribeWindowResume } from '../auth/session-invalidation';
import type { EntryAccess, PermissionSnapshot, ScopedProblemDestination } from './internal-route-access';

const loading: PermissionSnapshot = { status: 'loading' };
const unavailable: PermissionSnapshot = { status: 'unavailable' };
const InternalAccessContext = createContext({ snapshot: loading as PermissionSnapshot, retry: () => {} });

export function useInternalAccess() { return useContext(InternalAccessContext); }

export function useScopedProblemAccess({ endpoint, organizationId }: ScopedProblemDestination) {
  const [access, setAccess] = useState<EntryAccess>('loading');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const sessionScope = useWorkTabsStore.getState().sessionScope;
    let request: AbortController | undefined;
    let invalidated = false;
    function read(restart = false) {
      if (invalidated || (!restart && request)) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const isCurrent = () => !controller.signal.aborted && useWorkTabsStore.getState().sessionScope === sessionScope;
      setAccess('loading');
      const query = new URLSearchParams({ organizationId, pageSize: '1' });
      void apiRequest<components['schemas']['ProblemIndexPageResponseDto']>(`${endpoint}?${query}`, { cache: 'no-store', signal: controller.signal }, { handleForbiddenLocally: true })
        .then(result => { if (isCurrent()) setAccess(Array.isArray(result?.items) ? 'allowed' : 'unavailable'); })
        .catch(error => {
          if (isCurrent()) setAccess(error instanceof ApiError && [400, 401, 403].includes(error.status ?? 0) ? 'denied' : 'unavailable');
        }).finally(() => { if (request === controller) request = undefined; });
    }
    const stopSession = subscribeSessionSignals(signal => {
      if (signal === 'revalidate') { read(true); return; }
      invalidated = true;
      request?.abort();
      setAccess('denied');
    });
    const stopResume = subscribeWindowResume(() => read());
    read();
    return () => { request?.abort(); stopSession(); stopResume(); };
  }, [endpoint, organizationId, revision]);
  return { access, retry: () => setRevision(value => value + 1) };
}

export function InternalAccessProvider({ sessionScope, children }: { sessionScope?: string; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<PermissionSnapshot>(loading);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const organizationId = /^INTERNAL:([^:]+):[^:]+$/.exec(sessionScope ?? '')?.[1];
    if (!organizationId) return;
    let request: AbortController | undefined;
    let invalidated = false;
    function read(restart: boolean) {
      if (invalidated || (!restart && request)) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setSnapshot(current => !restart && current.status === 'ready' ? { status: 'loading', previousSidebar: current } : loading);
      const isCurrent = () => !controller.signal.aborted && useWorkTabsStore.getState().sessionScope === sessionScope;
      void apiRequest<components['schemas']['PermissionsResponseDto']>('/api/v1/system/my-permissions', { signal: controller.signal, cache: 'no-store' }, { handleForbiddenLocally: true }).then(result => {
        if (!isCurrent()) return;
        setSnapshot(result?.organizationId === organizationId && Array.isArray(result.permissions) && result.permissions.every(permission => typeof permission === 'string')
          ? { status: 'ready', grants: new Set(result.permissions) }
          : unavailable);
      }).catch(() => { if (isCurrent()) setSnapshot(unavailable); }).finally(() => { if (request === controller) request = undefined; });
    }
    const stopSession = subscribeSessionSignals(signal => {
      if (signal === 'revalidate') { read(true); return; }
      invalidated = true;
      request?.abort();
      setSnapshot(unavailable);
    });
    const stopResume = subscribeWindowResume(() => read(false));
    const stopIdentity = useWorkTabsStore.subscribe((next, previous) => {
      if (next.sessionScope === previous.sessionScope) return;
      request?.abort();
      if (next.sessionScope === sessionScope) read(true);
      else setSnapshot(unavailable);
    });
    read(true);
    return () => { request?.abort(); stopSession(); stopResume(); stopIdentity(); };
  }, [sessionScope, revision]);
  return <InternalAccessContext.Provider value={{ snapshot: sessionScope?.startsWith('INTERNAL:') ? snapshot : unavailable, retry: () => setRevision(value => value + 1) }}>{children}</InternalAccessContext.Provider>;
}
