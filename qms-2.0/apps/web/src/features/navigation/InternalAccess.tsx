import type { components } from '@qms/contracts';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { subscribeSessionSignals } from '../auth/session-invalidation';
import type { EntryAccess, PermissionSnapshot, ScopedProblemDestination } from './internal-route-access';
import { readOrganizationPermissions } from './organization-permissions';

const loading: PermissionSnapshot = { status: 'loading' };
const unavailable: PermissionSnapshot = { status: 'unavailable' };
type InternalAccessValue = { snapshot: PermissionSnapshot; retry: () => void; provided?: boolean; permissionEpoch?: number };
const InternalAccessContext = createContext<InternalAccessValue>({ snapshot: loading, retry: () => {}, provided: false, permissionEpoch: 0 });

export function useInternalAccess() { return useContext(InternalAccessContext); }

export function useScopedProblemAccess({ endpoint, organizationId }: ScopedProblemDestination) {
  const [access, setAccess] = useState<EntryAccess>('loading');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const sessionScope = useWorkTabsStore.getState().sessionScope;
    let request: AbortController | undefined;
    let invalidated = false;
    function read() {
      if (invalidated) return;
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
      if (signal === 'revalidate') { read(); return; }
      invalidated = true;
      request?.abort();
      setAccess('denied');
    });
    read();
    return () => { request?.abort(); stopSession(); };
  }, [endpoint, organizationId, revision]);
  return { access, retry: () => setRevision(value => value + 1) };
}

export function InternalAccessProvider({ sessionScope, children }: { sessionScope?: string; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<PermissionSnapshot>(loading);
  const [revision, setRevision] = useState(0);
  const [permissionEpoch, setPermissionEpoch] = useState(0);
  const confirmed = useRef<Extract<PermissionSnapshot, { status: 'ready' }>>(undefined);
  useEffect(() => {
    const organizationId = /^INTERNAL:([^:]+):[^:]+$/.exec(sessionScope ?? '')?.[1];
    if (!organizationId) return;
    let request: AbortController | undefined;
    let invalidated = false;
    function read() {
      if (invalidated) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setSnapshot(loading);
      const isCurrent = () => !controller.signal.aborted && useWorkTabsStore.getState().sessionScope === sessionScope;
      void readOrganizationPermissions(undefined, { force: true }).then(result => {
        if (!isCurrent()) return;
        const grants = new Set(result.permissions);
        if (confirmed.current && [...confirmed.current.grants].some(permission => !grants.has(permission))) setPermissionEpoch(value => value + 1);
        confirmed.current = { status: 'ready', grants };
        setSnapshot(confirmed.current);
      }).catch(() => { if (isCurrent()) setSnapshot(unavailable); }).finally(() => { if (request === controller) request = undefined; });
    }
    const stopSession = subscribeSessionSignals(signal => {
      if (signal === 'revalidate') { read(); return; }
      invalidated = true;
      request?.abort();
      confirmed.current = undefined;
      setSnapshot(unavailable);
    });
    const stopIdentity = useWorkTabsStore.subscribe((next, previous) => {
      if (next.sessionScope === previous.sessionScope) return;
      request?.abort();
      if (next.sessionScope === sessionScope) read();
      else { confirmed.current = undefined; setSnapshot(unavailable); }
    });
    read();
    return () => { request?.abort(); stopSession(); stopIdentity(); };
  }, [sessionScope, revision]);
  return <InternalAccessContext.Provider value={{ snapshot: sessionScope?.startsWith('INTERNAL:') ? snapshot : unavailable, retry: () => setRevision(value => value + 1), provided: true, permissionEpoch }}>{children}</InternalAccessContext.Provider>;
}
