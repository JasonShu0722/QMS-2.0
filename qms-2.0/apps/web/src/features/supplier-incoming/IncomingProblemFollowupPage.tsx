import type { components, operations } from '@qms/contracts';
import { Alert, Button, Input, Space, Tag } from 'antd';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useFollowupDeletion } from '../problem-center/FollowupDeletion';
import { IncomingFilters, type IncomingFilter } from './IncomingFilters';
import { incomingApi, incomingUrl } from './incomingRoutes';
import { IncomingTable, incomingCalendarLabel, useIncomingLedger, useIncomingScope } from './incomingUi';

type Query = NonNullable<operations['IncomingDefectIssueController_followup']['parameters']['query']>;
type Problem = components['schemas']['IncomingFollowupItemDto'];
const stageLabels = {
  ANALYSIS: '分析与对策制定', SUBMISSION: '报告提交', CLOSURE: '待关闭', CLOSURE_REVIEW: '关闭审核',
  CLOSED: '已关闭', ARCHIVED: '已归档', CANCELLED: '已取消', SUSPENDED: '已挂起', FAILED: '异常', COMPLETED: '已完成',
};
const statusLabels = { OPEN: '待处理', IN_PROGRESS: '处理中', PENDING: '等待处理', RESOLVED: '已解决', CLOSED: '已关闭', ARCHIVED: '已归档' };
const fields: IncomingFilter<Query>[] = [
  { key: 'stage', label: '当前环节', options: stageLabels },
  { key: 'status', label: '问题状态', options: statusLabels },
  { key: 'responsibleSqeId', label: '责任 SQE', reference: 'sqes' },
  { key: 'dueFrom', label: '有效期限起', date: true }, { key: 'dueTo', label: '有效期限止', date: true },
];

export function IncomingProblemFollowupPage() {
  const scope = useIncomingScope();
  if (scope.invalid) return <Alert type="error" showIcon title="来料问题跟进链接参数无效" />;
  return <FollowupLedger key={scope.key} organizationId={scope.organizationId} />;
}

function FollowupLedger({ organizationId }: { organizationId?: string }) {
  const { query, setQuery, organization } = useIncomingScope();
  const [search, setSearch] = useState(query.get('search') ?? '');
  const applied = new URLSearchParams();
  for (const key of ['search', ...fields.map(field => field.key)]) {
    const value = query.get(key);
    if (value) applied.set(key, value);
  }
  const filters = new URLSearchParams(applied);
  for (const key of ['dueFrom', 'dueTo']) {
    const value = filters.get(key);
    if (value) filters.set(key, `${value}T${key === 'dueFrom' ? '00:00:00.000' : '23:59:59.999'}+08:00`);
  }
  const read = useIncomingLedger<Problem>('incoming-problems', `${incomingApi}/problems`, organizationId, filters);
  const deletion = useFollowupDeletion<Problem>({
    organizationId: organization,
    pageScope: JSON.stringify([organization, filters.toString(), read.pagination.current, read.pagination.pageSize]),
    rows: read.data?.items ?? [], disabled: read.loading || !!read.error,
    itemFor: row => ({ id: row.problemIndexId, expectedVersion: row.version }),
    refreshList: read.reload,
    onDeleted: count => {
      const { current, pageSize, total } = read.pagination;
      if (current > 1 && (current - 1) * pageSize >= total - count) read.resetPage();
      read.reload();
    },
  });
  function apply(next: URLSearchParams) {
    if (deletion.locked) return;
    if (organizationId) next.set('organizationId', organizationId);
    setQuery(next, { replace: true });
    read.resetPage();
  }
  const reportPath = (id: string) => incomingUrl(`/app/supplier-quality/eight-d/${id}`, organizationId);
  return <main className="supplier-incoming-page process-quality-compact-ledger">
    <h1 className="sr-only">来料问题跟进</h1>
    {deletion.feedback}
    {deletion.actions ? <div className="process-quality-selection-bar" role="toolbar" aria-label="台账批量操作">{deletion.actions}</div> : null}
    <IncomingFilters fields={fields} applied={applied} organizationId={organizationId} onApply={apply} disabled={deletion.locked}>
      {({ control, header }) => <IncomingTable read={read} selectionColumn={deletion.selectionColumn} pagination={{ ...read.pagination, disabled: deletion.locked }} empty="暂无符合条件的来料正式问题" ledgerId="incoming-problems" organizationId={organizationId}
        requiredColumnKeys={['reportNumber']} actionBar={<Space wrap>
          <Input.Search aria-label="搜索来料问题" placeholder="编号、供应商、物料或办理人" allowClear maxLength={160} value={search} onChange={event => setSearch(event.target.value)}
            onSearch={value => { if (value.trim()) applied.set('search', value.trim()); else applied.delete('search'); apply(applied); }} />
          {control}<Button disabled={deletion.locked} onClick={() => { deletion.prepareRefresh(); read.reload(); }}>刷新</Button>
        </Space>} columns={[
          { key: 'reportNumber', title: '报告编号', width: 185, render: (_, row) => <Link to={reportPath(row.id)}>{row.reportNumber}</Link> },
          { key: 'title', title: '问题标题', dataIndex: 'title', align: 'left', width: 240, ellipsis: true,
            render: (value: string, row) => <Link to={reportPath(row.id)} title={value}>{value || '查看报告'}</Link> },
          { key: 'supplierName', title: '供应商', dataIndex: 'supplierName', width: 170 },
          { key: 'materialCode', title: '物料编码', dataIndex: 'materialCode', width: 150 },
          { key: 'stage', title: header('stage'), width: 175, render: (_, row) => <Tag>{row.phase || stageLabels[row.stage]}</Tag> },
          { key: 'ownerName', title: header('responsibleSqeId'), dataIndex: 'ownerName', width: 120, render: value => value || '—' },
          { key: 'effectiveDueAt', title: '有效办理期限', width: 160, render: (_, row) => row.effectiveDueAt ? incomingCalendarLabel(row.effectiveDueAt) : '—' },
          { key: 'analysisCompletedAt', title: '分析完成日期', width: 145, render: (_, row) => row.analysisCompletedAt ? incomingCalendarLabel(row.analysisCompletedAt) : '—' },
        ]} />}
    </IncomingFilters>
  </main>;
}
