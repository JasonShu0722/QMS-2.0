export const qualityDataRead = 'quality-data:metrics:read';

const rules = {
  '/app/workbench': 'default',
  '/app/account': 'default',
  '/app/my-tasks': 'default',
  '/app/my-notifications': 'notification:read',
  '/app/quality-data': 'default',
  '/app/problem-center': 'problem-index:read',
  '/app/problem-workspace': 'resource',
  '/app/task-statistics': 'task:read',
  '/app/risk-dashboard': qualityDataRead,
  '/app/announcements': 'announcement:read',
  '/app/supplier-quality/problems': 'supplier-quality:problems:read',
  '/app/supplier-quality/eight-d': 'supplier-quality:issues:read',
  '/app/supplier-incoming': 'supplier-incoming:inspections:read',
  '/app/supplier-incoming/key-materials': 'supplier-incoming:key-materials:read',
  '/app/supplier-incoming/defects': 'supplier-incoming:defects:read',
  '/app/supplier-incoming/problems': { all: ['supplier-incoming:defects:read', 'supplier-quality:issues:read'] },
  '/app/material-defects': 'material-defects:ledger:read',
  '/app/material-analysis': 'material-analysis:requests:read',
  '/app/supplier-concession': 'supplier-concession:requests:read',
  '/app/supplier-admission': 'supplier-admission:documents:read',
  '/app/supplier-pcn': 'supplier-pcn:requests:read',
  '/app/supplier-performance': { any: ['supplier-performance:cards:read', 'supplier-performance:appeals:read'] },
  '/app/supplier-audit': { any: ['supplier-audit:plans:read', 'supplier-audit:records:read', 'supplier-audit:plans:write', 'supplier-audit:records:write'] },
  '/app/supplier-quality-targets': 'supplier-quality:targets:read',
  '/app/supplier-ppap': 'supplier-ppap:read',
  '/app/supplier-asn': 'supplier-asn:read',
  '/app/site-scanning': { all: ['supplier-barcode:read', 'supplier-barcode:scan'] },
  '/app/process-quality': 'process-quality:defects:read',
  '/app/process-quality/problems': 'problem-index:read',
  '/app/process-quality/shipment-reports': 'process-quality:defects:read',
  '/app/customer-quality': 'customer-quality:complaints:read',
  '/app/customer-quality/analyses': 'customer-quality:complaints:read',
  '/app/customer-quality/problems': 'problem-index:read',
  '/app/new-product-quality': 'new-product-quality:projects:read',
  '/app/new-product-quality/problems': 'problem-index:read',
  '/app/audits': 'audit-management:read',
  '/app/audit-standards': 'audit-management:read',
  '/app/coordinate-inspection': 'coordinate-inspection:read',
} as const;

export type InternalRoute = keyof typeof rules;
type ConfirmedPermissions = { status: 'ready'; grants: ReadonlySet<string> };
export type PermissionSnapshot = { status: 'loading'; previousSidebar?: ConfirmedPermissions } | { status: 'unavailable' } | ConfirmedPermissions;
export type EntryAccess = 'allowed' | 'denied' | 'loading' | 'unavailable' | 'unknown';

export type ScopedProblemDestination = {
  endpoint: '/api/v1/problem-index' | '/api/v1/problem-index/process-followup';
  organizationId: string;
};

export function scopedProblemDestination(pathname: string, search: string, sessionScope?: string): ScopedProblemDestination | 'invalid' | undefined {
  const route = internalRoute(pathname);
  if (route !== '/app/problem-center' && route !== '/app/process-quality/problems') return undefined;
  const parameters = new URLSearchParams(search);
  const organizations = parameters.getAll('organizationId');
  const organizationId = organizations[0]?.trim();
  if (organizations.length > 1) return 'invalid';
  if (!organizationId) return undefined;
  const home = /^INTERNAL:([^:]+):[^:]+$/.exec(sessionScope ?? '')?.[1];
  if (!home || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(organizationId)) return 'invalid';
  if (organizationId.toLowerCase() === home.toLowerCase()) return undefined;
  if (parameters.size !== 1) return 'invalid';
  return { endpoint: route === '/app/problem-center' ? '/api/v1/problem-index' : '/api/v1/problem-index/process-followup', organizationId };
}

export function scopedProcessLedgerOrganization(pathname: string, search: string, sessionScope?: string) {
  if (internalRoute(pathname) !== '/app/process-quality') return undefined;
  const organizations = new URLSearchParams(search).getAll('organizationId');
  const organizationId = organizations[0];
  const home = /^INTERNAL:([^:]+):[^:]+$/.exec(sessionScope ?? '')?.[1];
  return home && organizations.length === 1 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(organizationId)
    && home.toLowerCase() !== organizationId.toLowerCase() ? organizationId.toLowerCase() : undefined;
}

export function internalRoute(pathname: string): InternalRoute | undefined {
  const path = pathname.replace(/\/$/, '');
  if (path === '/app') return '/app/workbench';
  if (path === '/app/supplier-quality/problems') return undefined;
  if (Object.hasOwn(rules, path)) return path as InternalRoute;
  if (/^\/app\/problem-workspace\/[^/]+$/.test(path)) return '/app/problem-workspace';
  if (/^\/app\/supplier-quality\/problems\/[0-9a-f-]{36}$/i.test(path)) return '/app/supplier-quality/problems';
  if (/^\/app\/supplier-quality\/eight-d\/[^/]+$/.test(path)) return '/app/supplier-quality/eight-d';
  return undefined;
}

export function internalEntryAccess(pathname: string, snapshot: PermissionSnapshot, surface: 'route' | 'link' | 'graph' | 'data' = 'link'): EntryAccess {
  const route = internalRoute(pathname);
  if (!route || (surface === 'graph' && route === '/app/risk-dashboard')) return 'unknown';
  const rule = (surface === 'graph' || surface === 'data') && route === '/app/quality-data' ? qualityDataRead
    : (surface === 'graph' || surface === 'data') && route === '/app/task-statistics' ? 'task:read' : rules[route];
  if (rule === 'default') return 'allowed';
  if (rule === 'resource') return surface === 'route' ? 'allowed' : 'unknown';
  if (snapshot.status !== 'ready') return snapshot.status;
  const has = (permission: string) => snapshot.grants.has(permission);
  const allowed = typeof rule === 'string' ? has(rule) : 'any' in rule ? rule.any.some(has) : rule.all.every(has);
  return allowed ? 'allowed' : 'denied';
}
