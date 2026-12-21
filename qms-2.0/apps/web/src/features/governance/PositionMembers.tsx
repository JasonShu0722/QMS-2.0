import type { components } from '@qms/contracts';
import { useEffect, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { useLanguage } from '../../i18n/Language';
import { LedgerTable, useLedgerPageSize } from '../../ui/ledger';
import { GovernanceFeedback } from './GovernanceFeedback';
import { organizationPath } from './governance';

type Members = components['schemas']['PositionMembersDto'];
type Props = {
  organizationId: string;
  departmentId?: string;
  revision: number;
  disabled: boolean;
  onSessionError: (error: ApiError) => void;
};

export function PositionMembers({ organizationId, departmentId, revision, disabled, onSessionError }: Props) {
  const { t, locale } = useLanguage();
  const english = locale === 'en-US';
  const ledgerId = 'structure-position-members';
  const [pageSize, setPageSize] = useLedgerPageSize(ledgerId, organizationId);
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [members, setMembers] = useState<Members>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({ limit: String(pageSize), offset: String((page - 1) * pageSize) });
    if (departmentId) query.set('departmentId', departmentId);
    setError(undefined);
    setMembers(undefined);
    void apiRequest<Members>(organizationPath(organizationId, '/position-members?' + query), { signal }).then(result => {
      if (signal.aborted) return;
      const last = Math.max(1, Math.ceil(result.total / pageSize));
      if (page > last) setPage(last);
      else setMembers(result);
    }).catch(cause => {
      if (signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) onSessionError(cause);
      else setError(cause);
    });
    return () => controller.abort();
  }, [organizationId, departmentId, revision, page, pageSize, retry, onSessionError]);

  if (error) return <GovernanceFeedback error={error} retry={() => setRetry(n => n + 1)} />;
  return <LedgerTable<components['schemas']['PositionMemberDto']> ledgerId={ledgerId} organizationId={organizationId}
    rowKey="userId" requiredColumnKeys={['username', 'positionNames']} scroll={{ x: 540 }} loading={!members}
    dataSource={members?.items ?? []} locale={{ emptyText: english ? 'No current appointments' : '暂无任职人员' }}
    pagination={{ current: page, pageSize, total: members?.total ?? 0, showSizeChanger: true, disabled: disabled || !members,
      pageSizeOptions: [10, 20, 50, 100], onChange: (next, size) => { setPage(size === pageSize ? next : 1); setPageSize(size); } }}
    columns={[
      { key: 'fullName', title: t('姓名'), dataIndex: 'fullName', width: 140, render: value => value || '—' },
      { key: 'username', title: t('用户名'), dataIndex: 'username', width: 160 },
      { key: 'positionNames', title: t('岗位'), dataIndex: 'positionNames', render: (names: string[]) => names.join(english ? ', ' : '、') },
    ]} />;
}
