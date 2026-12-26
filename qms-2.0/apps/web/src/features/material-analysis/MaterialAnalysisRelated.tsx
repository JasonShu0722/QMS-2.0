import type { components, operations } from '@qms/contracts';
import { Alert, Button, Space, Spin, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, apiRequest } from '../../api/client';
import { useLanguage } from '../../i18n/Language';
import { useNavigationGuard } from '../../layouts/UnsavedChanges';
import { subscribeSessionSignals } from '../auth/session-invalidation';
import { incomingUrl } from '../supplier-incoming/incomingRoutes';
import { useIncomingGrants, useIncomingRead, uuid } from '../supplier-incoming/incomingUi';
import { supplierEightDPath } from '../supplier-eight-d/supplier-eight-d';

type Schemas = components['schemas'];
type Row = Schemas['MaterialAnalysisItemDto'];
type SourceDomain = NonNullable<operations['MaterialAnalysisController_list']['parameters']['query']>['sourceDomain'];
export type RelatedSource = Pick<Schemas['ProcessEightDReportSourceDto'], 'sourceDomain' | 'sourceType' | 'sourceId'> & {
  sourceSnapshot?: Schemas['ProcessEightDReportSourceDto']['sourceSnapshot'];
};
type Source = { sourceDomain: NonNullable<SourceDomain>; sourceId: string };
const permission = 'material-analysis:requests:read';
const statusNames = {
  PENDING: ['待解析', 'Awaiting analysis'], IN_ANALYSIS: ['解析中', 'In analysis'], COMPLETED: ['已完成', 'Completed'],
  REJECTED: ['已拒绝', 'Rejected'], WITHDRAWN: ['已撤回', 'Withdrawn'], TERMINATED: ['已终止', 'Terminated'],
} as const;

function sourceIdentity(source: RelatedSource): Source | undefined {
  const type = source.sourceDomain + ':' + source.sourceType;
  const sourceId = type === 'new-product-quality:new-product-defect-selection' ? source.sourceSnapshot?.id : source.sourceId;
  if (typeof sourceId !== 'string' || !uuid.test(sourceId)) return;
  const id = sourceId.toLowerCase();
  switch (type) {
    case 'new-product-quality:new-product-defect-selection':
    case 'process-quality:process-defect': return { sourceId: id, sourceDomain: 'PROCESS' };
    case 'customer-quality:customer-complaint': return { sourceId: id, sourceDomain: 'CUSTOMER' };
    case 'supplier-incoming:supplier-incoming-defect': return { sourceId: id, sourceDomain: 'INCOMING' };
    default: return undefined;
  }
}

function uniqueSources(sources: readonly RelatedSource[]) {
  const identities = new Map<string, Source>();
  for (const source of sources) {
    const id = sourceIdentity(source);
    if (id) identities.set(id.sourceDomain + ':' + id.sourceId, id);
  }
  return [...identities.values()];
}

async function readRelated(organizationId: string, sources: Source[], signal: AbortSignal) {
  const rows = new Map<string, Row>();
  let incomplete = false;
  for (const source of sources) {
    const size = 100;
    try {
      const matching: Row[] = [];
      for (let page = 1; ; page++) {
        signal.throwIfAborted();
        const parameters = new URLSearchParams({ ...source, page: String(page), pageSize: String(size) });
        const result = await apiRequest<Schemas['MaterialAnalysisPageDto']>(incomingUrl('/api/v1/material-analysis', organizationId, parameters),
          { signal }, { handleForbiddenLocally: true });
        matching.push(...result.items.filter(row => row.organizationId === organizationId
          && row.sourceId === source.sourceId && row.sourceDomain === source.sourceDomain));
        if (page * size >= result.total || result.items.length === 0) break;
      }
      for (const row of matching) rows.set(row.id, row);
    } catch (cause) {
      signal.throwIfAborted();
      if (cause instanceof ApiError && cause.status === 401) return { rows: [], incomplete: false };
      if (!(cause instanceof ApiError) || (cause.status !== 403 && cause.status !== 404)) incomplete = true;
    }
  }
  return { rows: [...rows.values()], incomplete };
}

export function MaterialAnalysisRelated({ organizationId, sources }: { organizationId: string; sources: readonly RelatedSource[] }) {
  const concrete = uniqueSources(sources);
  if (!uuid.test(organizationId) || concrete.length === 0) return null;
  return <RelatedPanel key={JSON.stringify([organizationId, concrete])} organizationId={organizationId} sources={concrete} />;
}

function RelatedPanel({ organizationId, sources }: { organizationId: string; sources: Source[] }) {
  const grants = useIncomingGrants(organizationId, true, true);
  const [invalid, setInvalid] = useState(false);
  const reloadGrants = grants.reload;
  useEffect(() => subscribeSessionSignals(signal => {
    setInvalid(signal === 'invalidate');
    reloadGrants();
  }), [reloadGrants]);
  const sourceKey = JSON.stringify(sources);
  if (invalid || !grants.has(permission)) return null;
  return <AuthorizedRelated organizationId={organizationId} sourceKey={sourceKey} />;
}

function AuthorizedRelated({ organizationId, sourceKey }: { organizationId: string; sourceKey: string }) {
  const { locale } = useLanguage();
  const english = locale === 'en-US';
  const navigate = useNavigate();
  const requestLeave = useNavigationGuard();
  const [opened, setOpened] = useState(false);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof readRelated>>>();
  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    void readRelated(organizationId, JSON.parse(sourceKey) as Source[], controller.signal).then(value => {
      if (!controller.signal.aborted) setResult(value);
    }).catch(() => { if (!controller.signal.aborted) setResult({ rows: [], incomplete: true }); });
    return () => controller.abort();
  }, [opened, organizationId, sourceKey, revision]);
  const title = english ? 'Related material analyses' : '关联物料解析';
  if (!opened) return <Button onClick={() => setOpened(true)}>{english ? 'View related analyses' : '查看关联解析'}</Button>;
  return <section aria-label={title}>
    <h4>{title}</h4>
    {!result ? <Spin size="small" aria-label={english ? 'Loading related analyses' : '加载关联解析'} /> : <>
      {result.rows.length ? <Space wrap>{result.rows.map(row => {
        const path = incomingUrl('/app/material-analysis', organizationId, new URLSearchParams({ id: row.id }));
        return <Space key={row.id}><Link to={path} onClick={event => {
          if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
            event.preventDefault();
            requestLeave(() => navigate(path));
          }
        }}>{row.number}</Link><Tag>{Object.hasOwn(statusNames, row.status) ? statusNames[row.status][english ? 1 : 0] : english ? 'Unknown progress' : '未知进度'}</Tag></Space>;
      })}</Space> : !result.incomplete ? <p>{english ? 'No related analyses' : '暂无关联解析'}</p> : null}
      {result.incomplete && <Alert type="warning" title={english ? 'Some related analyses could not be loaded' : '部分关联解析读取失败'}
        action={<Button onClick={() => { setResult(undefined); setRevision(value => value + 1); }}>{english ? 'Retry' : '重试'}</Button>} />}
    </>}
  </section>;
}

export function IncomingEightDMaterialAnalysisRelated({ organizationId, supplierProblemId }: { organizationId: string; supplierProblemId: string }) {
  const grants = useIncomingGrants(organizationId, uuid.test(organizationId) && uuid.test(supplierProblemId), true);
  const report = useIncomingRead<Schemas['SupplierEightDReportDto']>(grants.has(permission)
    ? incomingUrl(supplierEightDPath(supplierProblemId, false), organizationId) : undefined, true);
  if (!report.data || report.data.organizationId !== organizationId || report.data.supplierProblemId !== supplierProblemId) return null;
  return <MaterialAnalysisRelated organizationId={organizationId} sources={[...(report.data.incomingSources ?? []), ...(report.data.analysisSources ?? [])]} />;
}
