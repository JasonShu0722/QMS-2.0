import type { components } from '@qms/contracts';
import { ApiError, apiRequest } from '../../api/client';
import { subscribeSessionSignals } from '../auth/session-invalidation';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';

type PermissionsResponse = components['schemas']['PermissionsResponseDto'];

const path = '/api/v1/system/my-permissions';
function validate(result: PermissionsResponse, organizationId: string) {
  if (result?.organizationId !== organizationId || !Array.isArray(result.permissions) || !result.permissions.every(permission => typeof permission === 'string')) {
    throw new ApiError({ code: 'CLIENT_INVALID_RESPONSE', message: '权限响应无效' });
  }
  return result;
}

let cached: PermissionsResponse | undefined;
let pending: Promise<PermissionsResponse> | undefined;
let generation = 0;

function clear() {
  generation++;
  cached = undefined;
  pending = undefined;
}

subscribeSessionSignals(clear);
useWorkTabsStore.subscribe((next, previous) => {
  if (next.sessionScope !== previous.sessionScope) clear();
});

function forCaller(request: Promise<PermissionsResponse>, signal?: AbortSignal) {
  if (!signal) return request;
  return new Promise<PermissionsResponse>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void request.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function readOrganizationPermissions(organizationId?: string, options: { force?: boolean; signal?: AbortSignal; readDomainGrants?: (organizationId: string, signal?: AbortSignal) => Promise<string[]> } = {}) {
  if (options.signal?.aborted) return Promise.reject(options.signal.reason);
  const started = generation;
  const verifyGeneration = () => {
    if (started !== generation) throw new DOMException('Authorization changed', 'AbortError');
  };
  const home = /^INTERNAL:([^:]+):[^:]+$/.exec(useWorkTabsStore.getState().sessionScope ?? '')?.[1];
  if (!home || (organizationId && organizationId !== home)) {
    const scopedPath = organizationId
      ? `${home ? '/api/v1/system/permissions' : path}?organizationId=${encodeURIComponent(organizationId)}`
      : path;
    return apiRequest<PermissionsResponse>(scopedPath, { signal: options.signal, cache: 'no-store' }, { handleForbiddenLocally: true }).catch(async cause => {
      verifyGeneration();
      options.signal?.throwIfAborted();
      if (!(home && organizationId && options.readDomainGrants && cause instanceof ApiError && cause.status === 403 && cause.code === 'FEATURE_PERMISSION_DENIED')) throw cause;
      return { organizationId, permissions: await options.readDomainGrants(organizationId, options.signal) };
    }).then(result => {
      verifyGeneration();
      options.signal?.throwIfAborted();
      return home && organizationId ? validate(result, organizationId) : result;
    });
  }
  if (options.force) cached = undefined;
  if (pending) return forCaller(pending, options.signal);
  if (cached) {
    const snapshot = cached;
    return forCaller(Promise.resolve().then(() => { verifyGeneration(); return snapshot; }), options.signal);
  }
  const request = apiRequest<PermissionsResponse>(path, { cache: 'no-store' }, { handleForbiddenLocally: true })
    .then(result => {
      verifyGeneration();
      cached = validate(result, home);
      return cached;
    })
    .finally(() => {
      if (pending === request) pending = undefined;
    });
  pending = request;
  return forCaller(request, options.signal);
}
