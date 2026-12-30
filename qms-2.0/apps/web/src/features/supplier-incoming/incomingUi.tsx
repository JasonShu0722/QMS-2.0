import type { components } from '@qms/contracts';
import { Alert, Button, Empty, Spin } from 'antd';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError, apiRequest, csrfToken } from '../../api/client';
import { useCompletedSessionNavigation, useNavigationBusy, useNavigationGuard } from '../../layouts/UnsavedChanges';
import { LedgerTable, useLedgerPageSize, type LedgerTableProps } from '../../ui/ledger';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { supplierError } from '../supplier-quality/supplierQuality';
import { incomingUrl } from './incomingRoutes';
import './supplier-incoming.css';

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function useIncomingScope() {
  const [query, setQuery] = useSearchParams();
  const session = useWorkTabsStore(state => state.sessionScope);
  const organizationId = query.get('organizationId') ?? undefined;
  const organization = organizationId ?? session?.split(':')[1];
  const userId = session?.split(':')[2];
  const invalid = query.getAll('organizationId').length > 1 || (organizationId !== undefined && !uuid.test(organizationId));
  return { query, setQuery, organizationId, organization, userId, invalid, key: JSON.stringify([session, organizationId]) };
}

export function useIncomingRead<Result>(path?: string, handleForbiddenLocally = false) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ path: string; revision: number; data?: Result; error?: unknown }>();
  useEffect(() => {
    if (!path) { setState(undefined); return; }
    const controller = new AbortController();
    const pending = handleForbiddenLocally
      ? apiRequest<Result>(path, { signal: controller.signal }, { handleForbiddenLocally })
      : apiRequest<Result>(path, { signal: controller.signal });
    void pending.then(data => {
      if (!controller.signal.aborted) setState({ path, revision, data });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setState({ path, revision, error });
    });
    return () => controller.abort();
  }, [path, revision, handleForbiddenLocally]);
  const current = state?.path === path && state?.revision === revision ? state : undefined;
  return { data: current?.data, error: current?.error, loading: !!path && !current, reload: () => setRevision(value => value + 1) };
}

export function useIncomingGrants(organizationId?: string, enabled = true, handleForbiddenLocally = false) {
  const sessionOrganization = useWorkTabsStore(state => state.sessionScope)?.split(':')[1];
  const organization = organizationId ?? sessionOrganization;
  const scoped = !!sessionOrganization && !!organizationId && organizationId !== sessionOrganization;
  const response = useIncomingRead<components['schemas']['PermissionsResponseDto']>(!enabled ? undefined : scoped ? incomingUrl('/api/v1/system/permissions', organizationId) : '/api/v1/system/my-permissions', handleForbiddenLocally);
  return { ...response, has: (permission: string) => !!response.data && (!response.data.organizationId || !organization || response.data.organizationId === organization) && response.data.permissions.includes(permission) };
}

export function isIncomingDenied(error: unknown) {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

export function IncomingError({ error, retry, fallback }: { error: unknown; retry?: () => void; fallback?: string }) {
  if (!error) return null;
  const denied = isIncomingDenied(error);
  const code = error instanceof ApiError ? error.code : '';
  const messages: Record<string, string> = {
    SUPPLIER_INCOMING_DEFECT_INCOMPLETE: '提交前请填写物料编码和不良描述',
    SUPPLIER_INCOMING_MATERIAL_NOT_FOUND: '物料主数据已不可用，请重新选择物料编码',
    SUPPLIER_INCOMING_PROBLEM_REQUIRES_NG: '来源当前不符合不合格记录条件，请回查检验结论',
    SUPPLIER_INCOMING_SOURCE_VERSION_STALE: '来源版本已变更，请重新核对最新版本',
    SUPPLIER_INCOMING_ISSUE_SOURCE_CHANGED: '检验来源已变更，请检查新版本',
    SUPPLIER_INCOMING_SOURCE_REFRESH_NOT_ALLOWED: '当前记录无法采用新来源版本，请重新打开详情核对状态',
    SUPPLIER_INCOMING_ISSUE_SOURCE_LINKED: '来源已关联供应商问题，请重新打开详情核对',
    SUPPLIER_INCOMING_FACT_NOT_FOUND: '记录不存在或已移出当前组织范围',
    SUPPLIER_INCOMING_SQE_INVALID: '请选择具备有效任职及办理资格的责任 SQE',
    SUPPLIER_INCOMING_REVIEWER_INVALID: '请选择具备核对权限的责任 SQE',
  };
  return <Alert type={denied ? 'warning' : 'error'} showIcon title={denied ? '当前账号无权执行此操作' : (messages[code] ?? (error instanceof ApiError ? undefined : fallback) ?? supplierError(error))}
    description={error instanceof ApiError ? error.traceId : undefined} action={retry && !denied ? <Button onClick={retry}>重试</Button> : undefined} />;
}

export function useIncomingMutation(onDenied?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const lock = useRef(false);
  const attempt = useRef<{ signature: string; key: string } | undefined>(undefined);
  const [completion, setCompletion] = useState<(() => void) | undefined>();
  const finishNavigation = useCompletedSessionNavigation();
  useNavigationBusy(busy);
  useEffect(() => {
    if (busy || !completion) return;
    setCompletion(undefined);
    finishNavigation(completion);
  }, [busy, completion, finishNavigation]);
  async function run<Result>(path: string, method: 'POST' | 'PUT' | 'PATCH', input: object, done: (result: Result) => void, failed?: (cause: unknown) => void) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    const body = JSON.stringify(input);
    const signature = JSON.stringify([path, method, body]);
    if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
    try {
      const token = await csrfToken();
      const value = await apiRequest<Result>(path, { method, headers: { 'x-csrf-token': token, 'Idempotency-Key': attempt.current.key }, body });
      attempt.current = undefined;
      setCompletion(() => () => done(value));
    } catch (cause) {
      setError(cause);
      if (isIncomingDenied(cause)) onDenied?.();
      failed?.(cause);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run, clearError: () => setError(undefined) };
}

export function useIncomingLedger<RecordType>(id: string, path: string, organizationId: string | undefined, filters: URLSearchParams, handleForbiddenLocally = false) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useLedgerPageSize(id, organizationId);
  const requestLeave = useNavigationGuard();
  const parameters = new URLSearchParams(filters);
  parameters.set('page', String(page));
  parameters.set('pageSize', String(pageSize));
  const read = useIncomingRead<{ items: RecordType[]; total: number }>(incomingUrl(path, organizationId, parameters), handleForbiddenLocally);
  const pagination = { current: page, pageSize, total: read.data?.total ?? 0, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100],
    onChange: (next: number, size: number) => requestLeave(() => { setPage(size === pageSize ? next : 1); setPageSize(size); }) };
  const refreshAfterDelete = (count: number) => {
    if (page > 1 && read.data && (page - 1) * pageSize >= read.data.total - count) setPage(1);
    read.reload();
  };
  return { ...read, pagination, resetPage: () => setPage(1), refreshAfterDelete };
}

export function IncomingTable<RecordType extends { id: string }>({ read, empty, columns, loadError, ...props }: Omit<LedgerTableProps<RecordType>, 'rowKey'> & {
  read: Pick<ReturnType<typeof useIncomingLedger<RecordType>>, 'data' | 'loading' | 'error' | 'pagination' | 'reload'>;
  empty: string;
  loadError?: string;
}) {
  const fallback: ReactNode = read.loading ? <div className="supplier-incoming-loading"><Spin /></div> : read.error ? <IncomingError error={read.error} retry={read.reload} fallback={loadError} /> : undefined;
  return <LedgerTable<RecordType> compactLayout compactHeaders fillWidth pinnedHorizontalScroll className="process-quality-ledger" rowKey="id" dataSource={read.data?.items ?? []} bodyFallback={fallback}
    columns={columns?.map(column => ({ align: 'center', ...column }))}
    pagination={read.pagination} locale={{ emptyText: <Empty description={empty} /> }} {...props} />;
}

export function incomingCalendarLabel(value: string) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' }).format(new Date(value));
}
