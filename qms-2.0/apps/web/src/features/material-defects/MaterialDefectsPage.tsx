import type { components } from '@qms/contracts';
import { Alert, Button, Descriptions, Drawer, Empty, Input, Space, Table, Tabs, Tag, type TableColumnsType } from 'antd';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { useNavigationGuard } from '../../layouts/UnsavedChanges';
import { LedgerRefreshAction, LedgerTable } from '../../ui/ledger';
import { subscribeSessionSignals } from '../auth/session-invalidation';
import { IncomingError, incomingCalendarLabel, useIncomingLedger, useIncomingScope } from '../supplier-incoming/incomingUi';
import { incomingUrl } from '../supplier-incoming/incomingRoutes';
import { MaterialDefectFilters, ledgerStatuses, problemStatuses, severities, sourceLabels, useMaterialDefectFilters, type MaterialDefectView } from './material-defect-filters';
import { useMaterialDefectBatch } from './MaterialDefectBatch';
import './material-defects.css';

type Source = components['schemas']['MaterialDefectSourceReferenceDto'];
type Material = components['schemas']['MaterialDefectMaterialDto'];
type LedgerRow = components['schemas']['MaterialDefectLedgerItemDto'];
type Problem = components['schemas']['MaterialDefectEightDItemDto'];
type ProblemReference = components['schemas']['MaterialDefectEightDReferenceDto'];
const base = '/api/v1/material-defects';
const LedgerReview = lazy(() => import('./MaterialDefectReview').then(module => ({ default: module.LedgerReview })));
const IncomingReview = lazy(() => import('./MaterialDefectReview').then(module => ({ default: module.IncomingReview })));
const EightDReview = lazy(() => import('./MaterialDefectReview').then(module => ({ default: module.EightDReview })));
const sourceRoutes = { PROCESS: ['/app/process-quality', 'defectId'], CUSTOMER: ['/app/customer-quality', 'complaintId'], INCOMING: ['/app/supplier-incoming/defects', 'defectId'] } as const;
const verificationLabels: Record<string, string> = { UNREVIEWED: '待复核', CONFIRMED_DEFECT: '不良属实', NOT_MATERIAL: '非物料不良', NEGOTIATED: '协商处理', RETURN_ANALYSIS: '返厂解析' };

function sourcePath(source: Source, organizationId?: string) {
  const [path, parameter] = sourceRoutes[source.source];
  return incomingUrl(path, organizationId, new URLSearchParams({ [parameter]: source.id }));
}

function problemPath(problem: ProblemReference, organizationId?: string) {
  const path = problem.domainCode === 'supplier-quality' && problem.sourceType === 'supplier-quality'
    ? '/app/supplier-quality/eight-d/' + problem.sourceId : '/app/problem-workspace/' + problem.id;
  return incomingUrl(path, organizationId);
}

function formatDate(value?: string | null) {
  if (!value) return '—';
  return value.length === 10 ? value : incomingCalendarLabel(value);
}

const materialTitle = (row: Material) => [row.materialCode, row.materialName].filter(Boolean).join(' · ') || '—';
const supplierTitle = (row: Material) => row.supplierName && row.supplierCode ? row.supplierName + '（' + row.supplierCode + '）' : row.supplierName ?? row.supplierCode ?? '—';
const verificationTitle = (row: Material) => row.verification ? verificationLabels[row.verification] ?? row.verification : '未记录';
const selectedValue = (materials: Material[], read: (row: Material) => string) => materials.length === 1 ? read(materials[0]) : '—';

function MaterialRows({ materials }: { materials: Material[] }) {
  const columns: TableColumnsType<Material> = [
    { key: 'material', title: '物料', width: 240, render: (_, row) => materialTitle(row) },
    { key: 'batch', title: '物料批次', dataIndex: 'materialBatch', width: 135, render: value => value ?? '—' },
    { key: 'supplier', title: '供应商', width: 200, render: (_, row) => supplierTitle(row) },
    { key: 'sqe', title: '责任 SQE', dataIndex: 'sqeName', width: 130, render: value => value ?? '未指派' },
    { key: 'verification', title: '复核状态', width: 140, render: (_, row) => verificationTitle(row) },
  ];
  return <Table rowKey={(row, index) => row.id ?? [row.materialCode, row.materialBatch, row.supplierCode, index].join(':')} columns={columns} dataSource={materials}
    size="small" pagination={false} scroll={{ x: 'max-content' }} />;
}

export function MaterialDefectsPage() {
  const scope = useIncomingScope();
  if (scope.invalid) return <Alert type="error" showIcon title="物料不良一元表链接参数无效" />;
  return <MaterialDefectsContent key={scope.key} organizationId={scope.organizationId} />;
}

function MaterialDefectsContent({ organizationId }: { organizationId?: string }) {
  const [view, setView] = useState<MaterialDefectView>('ledger');
  const [revision, setRevision] = useState(0);
  const [invalid, setInvalid] = useState(false);
  const requestLeave = useNavigationGuard();
  useEffect(() => subscribeSessionSignals(signal => {
    setInvalid(signal === 'invalidate');
    setRevision(value => value + 1);
  }), []);
  return <main className="process-quality-page material-defects-page">
    <h1 className="sr-only">物料不良一元表</h1>
    {invalid ? <Alert type="warning" showIcon title="暂无物料不良一元表访问权限" /> : <>
      <Tabs aria-label="物料不良视图" activeKey={view} onChange={key => requestLeave(() => setView(key === 'eight-d' ? 'eight-d' : 'ledger'))}
        items={[{ key: 'ledger', label: '台账' }, { key: 'eight-d', label: '问题清单（8D）' }]} />
      <MaterialDefectTable key={view + ':' + revision} view={view} organizationId={organizationId} />
    </>}
  </main>;
}

function MaterialDefectTable({ view, organizationId }: { view: MaterialDefectView; organizationId?: string }) {
  const { filters, setFilters, serialized } = useMaterialDefectFilters(view, organizationId);
  const [search, setSearch] = useState('');
  const [keyword, setKeyword] = useState('');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  const [selected, setSelected] = useState<LedgerRow | Problem>();
  const requestLeave = useNavigationGuard();
  const parameters = new URLSearchParams({ sortDirection });
  if (keyword) parameters.set('search', keyword);
  if (serialized) parameters.set('filters', serialized);
  const ledgerId = 'material-defects-' + view;
  const read = useIncomingLedger<LedgerRow | Problem>(ledgerId, base + '/' + view, organizationId, parameters, true);
  const denied = read.error instanceof ApiError && (read.error.status === 401 || read.error.status === 403);
  useEffect(() => { if (denied) setSelected(undefined); }, [denied]);
  const open = (row: LedgerRow | Problem) => requestLeave(() => setSelected(row));
  const close = () => requestLeave(() => { setSelected(undefined); read.reload(); }, true);
  const saved = (keep = true) => {
    if (!keep) {
      setSelected(undefined);
      read.refreshAfterDelete(1);
    } else read.reload();
  };
  const deniedDetail = () => { setSelected(undefined); read.reload(); };
  const rows = read.data?.items ?? [];
  const batch = useMaterialDefectBatch({ rows, enabled: view === 'ledger' && !denied, organizationId, refreshing: read.loading,
    scope: JSON.stringify([view, organizationId, parameters.toString(), read.pagination.current, read.pagination.pageSize]), reload: read.reload });
  const rowKey = (row: LedgerRow | Problem) => 'sources' in row ? row.id : row.source + ':' + row.id;
  const material = (row: LedgerRow | Problem) => row.materials.length > 1 ? row.materials.length + ' 项物料' : selectedValue(row.materials, materialTitle);
  const columns = (header: (name: string) => ReactNode): TableColumnsType<LedgerRow | Problem> => {
    if (view === 'ledger') return [
      { key: 'source', title: header('source'), width: 170, render: (_, row) => !('sources' in row) && <Space><Tag>{sourceLabels[row.source]}</Tag><Button type="link" onClick={() => open(row)}>{row.sourceNumber || '查看原单'}</Button></Space> },
      { key: 'problemDate', title: header('problemDate'), width: 130, sorter: true, sortOrder: sortDirection === 'asc' ? 'ascend' : 'descend', render: (_, row) => !('sources' in row) && <span title={row.source === 'INCOMING' ? '来料登记日期' : '问题发生日期'}>{formatDate(row.problemDate)}</span> },
      { key: 'description', title: '不良描述', width: 255, align: 'left', ellipsis: true, render: (_, row) => !('sources' in row) && <button className="process-quality-detail-link" type="button" title={row.description ?? ''} onClick={() => open(row)}>{row.description || '查看不良详情'}</button> },
      { key: 'material', title: header('materialCode'), width: 185, render: (_, row) => material(row) },
      { key: 'quantity', title: header('defectQuantity'), width: 120, render: (_, row) => !('sources' in row) && (row.defectQuantity ?? '—') },
      { key: 'batch', title: header('materialBatch'), width: 150, render: (_, row) => selectedValue(row.materials, value => value.materialBatch ?? '—') },
      { key: 'supplier', title: header('supplierName'), width: 180, render: (_, row) => selectedValue(row.materials, supplierTitle) },
      { key: 'sqe', title: header('sqeName'), width: 135, render: (_, row) => selectedValue(row.materials, value => value.sqeName ?? '未指派') },
      { key: 'verification', title: '复核状态', width: 120, render: (_, row) => selectedValue(row.materials, verificationTitle) },
      { key: 'status', title: header('status'), width: 125, render: (_, row) => !('sources' in row) && <Tag>{ledgerStatuses[row.status]}</Tag> },
      { key: 'eightD', title: '关联 8D', width: 150, render: (_, row) => !('sources' in row) && <Space wrap>{row.eightDs.length ? row.eightDs.map(problem => <Link key={problem.id} to={problemPath(problem, organizationId)}>{problem.reportNumber}</Link>) : '—'}</Space> },
      { key: 'trace', title: '追溯码', width: 150, render: (_, row) => !('sources' in row) && (row.traceCode ?? '—') },
      { key: 'analysisCompletedOn', title: '分析完成日期', width: 150, render: (_, row) => !('sources' in row) && formatDate(row.analysisCompletedOn) },
      { key: 'severity', title: '严重度', width: 110, render: (_, row) => row.severity ? severities[row.severity as keyof typeof severities] ?? row.severity : '—' },
      { key: 'updatedAt', title: '最近更新', width: 125, render: (_, row) => formatDate(row.updatedAt) },
    ];
    return [
      { key: 'reportNumber', title: '8D 编号', width: 170, render: (_, row) => 'sources' in row && <Button type="link" onClick={() => open(row)}>{row.reportNumber}</Button> },
      { key: 'title', title: '问题标题', width: 240, align: 'left', ellipsis: true, render: (_, row) => 'sources' in row && <button type="button" className="process-quality-detail-link" onClick={() => open(row)} title={row.title}>{row.title}</button> },
      { key: 'source', title: header('source'), width: 145, render: (_, row) => 'sources' in row && [...new Set(row.sources.map(source => source.source))].map(source => <Tag key={source}>{sourceLabels[source]}</Tag>) },
      { key: 'material', title: header('materialCode'), width: 185, render: (_, row) => material(row) },
      { key: 'supplier', title: header('supplierName'), width: 170, render: (_, row) => selectedValue(row.materials, supplierTitle) },
      { key: 'severity', title: header('severity'), width: 110, render: (_, row) => row.severity ? severities[row.severity as keyof typeof severities] ?? row.severity : '—' },
      { key: 'status', title: header('eightDStatus'), width: 125, render: (_, row) => 'sources' in row && <Tag>{problemStatuses[row.status as keyof typeof problemStatuses] ?? row.status}</Tag> },
      { key: 'stage', title: header('stage'), width: 155, render: (_, row) => 'sources' in row && (row.stage ?? '—') },
      { key: 'owner', title: header('ownerName'), width: 130, render: (_, row) => 'sources' in row && (row.ownerName ?? '—') },
      { key: 'dueAt', title: header('dueAt'), width: 135, render: (_, row) => 'sources' in row && formatDate(row.dueAt) },
      { key: 'updatedAt', title: '最近更新', width: 125, sorter: true, sortOrder: sortDirection === 'asc' ? 'ascend' : 'descend', render: (_, row) => formatDate(row.updatedAt) },
    ];
  };
  return <>
    {batch.actions}{batch.feedback}{batch.dialog}
    <MaterialDefectFilters view={view} applied={filters} onApply={next => requestLeave(() => { setFilters(next); read.resetPage(); })}>
      {(filter, header) => <LedgerTable<LedgerRow | Problem> compactHeaders compactLayout fillWidth pinnedHorizontalScroll className="process-quality-ledger" ledgerId={ledgerId}
        organizationId={organizationId} requiredColumnKeys={view === 'ledger' ? ['source', 'description'] : ['reportNumber', 'title']}
        defaultVisibleColumnKeys={view === 'ledger' ? ['source', 'problemDate', 'description', 'material', 'quantity', 'supplier', 'sqe', 'verification', 'status', 'eightD'] : undefined}
        rowKey={rowKey} columns={columns(header).map(column => ({ align: 'center', ...column }))} dataSource={rows} selectionColumn={batch.selectionColumn}
        expandable={{ rowExpandable: row => row.materials.length > 0, expandedRowRender: row => <MaterialRows materials={row.materials} /> }}
        actionBar={<Space wrap>
          <Input.Search allowClear aria-label="搜索物料不良" placeholder="原单、物料、供应商或问题" value={search} maxLength={200} onChange={event => setSearch(event.target.value)} onSearch={value => requestLeave(() => { setKeyword(value.trim()); read.resetPage(); })} />
          {filter}<LedgerRefreshAction loading={read.loading} onClick={() => requestLeave(read.reload)} />
        </Space>} loading={read.loading} pagination={{ ...read.pagination, disabled: batch.locked }}
        onChange={(_, _filters, sorter, extra) => {
          if (extra.action !== 'sort' || Array.isArray(sorter)) return;
          requestLeave(() => { setSortDirection(sorter.order === 'ascend' ? 'asc' : 'desc'); read.resetPage(); });
        }}
        bodyFallback={denied ? <Alert type="warning" showIcon title="暂无物料不良一元表访问权限" /> : read.error ? <IncomingError error={read.error} retry={read.reload} fallback="物料不良一元表加载失败" /> : undefined}
        locale={{ emptyText: <Empty description={keyword || serialized ? '未找到符合筛选条件的记录' : view === 'ledger' ? '暂无物料不良台账' : '暂无关联 8D'} /> }} />}
    </MaterialDefectFilters>
    {selected && !denied && !('sources' in selected) && selected.source === 'INCOMING' ? <Suspense fallback={null}>
      <IncomingReview row={selected} organizationId={organizationId} originalPath={sourcePath(selected, organizationId)} onClose={close} onSaved={saved} onDenied={deniedDetail} />
    </Suspense> : selected && !denied ? <Drawer open title={'sources' in selected ? selected.reportNumber : '物料不良详情'} size="min(900px, 100vw)" onClose={close}
      extra={'sources' in selected ? <Link to={problemPath(selected, organizationId)}>打开原 8D</Link> : <Link to={sourcePath(selected, organizationId)}>打开原台账</Link>}>
      {'sources' in selected ? <Descriptions size="small" column={1} items={[
        { key: 'title', label: '问题标题', children: selected.title },
        { key: 'sources', label: '关联台账', children: <Space wrap>{selected.sources.map(source => <Link key={source.source + ':' + source.id} to={sourcePath(source, organizationId)}>{sourceLabels[source.source]} {source.sourceNumber ?? '原单'}</Link>)}</Space> },
      ]} /> : <Descriptions size="small" column={1} items={[
        { key: 'source', label: '来源', children: sourceLabels[selected.source] },
        { key: 'date', label: '问题日期', children: formatDate(selected.problemDate) },
        { key: 'description', label: '不良描述', children: selected.description || '—' },
        { key: 'eightD', label: '关联 8D', children: <Space wrap>{selected.eightDs.map(problem => <Link key={problem.id} to={problemPath(problem, organizationId)}>{problem.reportNumber}</Link>)}</Space> },
      ]} />}
      {selected.materials.length > 0 ? <MaterialRows materials={selected.materials} /> : null}
      <Suspense fallback={null}>
        {'sources' in selected ? <EightDReview row={selected} organizationId={organizationId} onSaved={saved} onDenied={deniedDetail} />
          : <LedgerReview row={selected} organizationId={organizationId} onSaved={saved} onDenied={deniedDetail} />}
      </Suspense>
    </Drawer> : null}
  </>;
}
