import type { components } from '@qms/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from 'antd';
import { ApiError, apiRequest, getAdminUser } from '../../api/client';
import { UserAdministration } from '../admin/UserAdministration';
import type { AdminUser, AdminOrganization } from '../admin/admin';
import { useNavigationGuard } from '../../layouts/UnsavedChanges';
import { useLanguage } from '../../i18n/Language';
import { LedgerTable, useLedgerPageSize } from '../../ui/ledger';
import { GovernanceFeedback } from './GovernanceFeedback';
import { organizationPath } from './governance';

type Members = components['schemas']['PositionMembersDto'];
type Props = {
  organization: AdminOrganization;
  organizations: AdminOrganization[];
  departmentId?: string;
  onCounts?: (counts?: Members['counts']) => void;
  onDenied?: (error: ApiError) => void;
  onSessionError: (error: ApiError) => void;
};

export function PositionMembers({ organization, organizations, departmentId, onCounts, onDenied, onSessionError }: Props) {
  const organizationId = organization.id;
  const requestLeave = useNavigationGuard();
  const { t, locale } = useLanguage();
  const english = locale === 'en-US';
  const ledgerId = 'structure-position-members';
  const [pageSize, setPageSize] = useLedgerPageSize(ledgerId, organizationId);
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState(0);
  const [members, setMembers] = useState<Members>();
  const [error, setError] = useState<unknown>();
  const [editing, setEditing] = useState<AdminUser>();
  const [opening, setOpening] = useState<string>();
  const [openError, setOpenError] = useState<unknown>();
  const pending = useRef<AbortController | undefined>(undefined);
  const refresh = useCallback(() => setRetry(n => n + 1), []);
  const canReadEmployeeNumber = organization.permissions.includes('account:users:update');
  const canManage = organization.permissions.some(code => ['organization:positions:assign', 'account:users:update', 'account:users:status', 'account:users:reset', 'account:users:delete', 'account:users:transfer'].includes(code));
  useEffect(() => () => pending.current?.abort(), []);
  function denied(cause: ApiError) {
    setEditing(undefined); setMembers(undefined); onCounts?.(); setError(cause);
    if (cause.status === 401) onSessionError(cause);
    else onDenied?.(cause);
  }
  async function manage(userId: string) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setOpening(userId); setOpenError(undefined);
    try {
      const user = await getAdminUser(organizationId, userId);
      if (controller.signal.aborted) return;
      if (user.organizationId !== organizationId || user.id !== userId || user.accountType !== 'INTERNAL') throw new Error('Unexpected account');
      setEditing(user);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) denied(cause);
      else setOpenError(cause);
    } finally { if (!controller.signal.aborted) setOpening(undefined); }
  }
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({ limit: String(pageSize), offset: String((page - 1) * pageSize) });
    if (departmentId) query.set('departmentId', departmentId);
    setError(undefined);
    setMembers(undefined);
    void apiRequest<Members>(organizationPath(organizationId, '/position-members?' + query), { signal, cache: 'no-store' }).then(result => {
      if (signal.aborted) return;
      onCounts?.(result.counts);
      const last = Math.max(1, Math.ceil(result.total / pageSize));
      if (page > last) setPage(last);
      else setMembers(result);
    }).catch(cause => {
      if (signal.aborted) return;
      onCounts?.();
      if (cause instanceof ApiError && cause.status === 401) onSessionError(cause);
      else if (cause instanceof ApiError && cause.status === 403) { setEditing(undefined); setError(cause); onDenied?.(cause); }
      else setError(cause);
    });
    return () => controller.abort();
  }, [organizationId, departmentId, page, pageSize, retry, canReadEmployeeNumber, onSessionError, onCounts, onDenied]);

  return <>
  {editing && <UserAdministration organization={organization} organizations={organizations} onDenied={denied}
    memberDialog={{ user: editing, onClose: () => setEditing(undefined), onChanged: refresh }} />}
  <GovernanceFeedback error={openError} />
  {error ? <GovernanceFeedback error={error} retry={refresh} /> : <LedgerTable<components['schemas']['PositionMemberDto']> ledgerId={ledgerId} organizationId={organizationId}
    rowKey="userId" requiredColumnKeys={['username', 'positionNames', 'actions']} scroll={{ x: 760 }} loading={!members}
    dataSource={members?.items ?? []} locale={{ emptyText: english ? 'No current appointments' : '暂无任职人员' }}
    pagination={{ current: page, pageSize, total: members?.total ?? 0, showSizeChanger: true, disabled: !!opening || !!editing || !members,
      pageSizeOptions: [10, 20, 50, 100], onChange: (next, size) => { setOpenError(undefined); setPage(size === pageSize ? next : 1); setPageSize(size); } }}
    columns={[
      { key: 'fullName', title: t('姓名'), dataIndex: 'fullName', width: 140, render: value => value || '—' },
      { key: 'username', title: t('工号'), dataIndex: 'username', width: 160, render: value => canReadEmployeeNumber ? value : '******' },
      { key: 'departmentNames', title: english ? 'Department' : '所属部门', width: 170,
        render: (_, member) => [...(member.organizationDirect ? [t('组织直属')] : []), ...member.departmentNames].join(english ? ', ' : '、') },
      { key: 'positionNames', title: t('岗位'), dataIndex: 'positionNames', render: (names: string[]) => names.join(english ? ', ' : '、') },
      { key: 'actions', title: t('操作'), width: 128, fixed: 'right', render: (_, member) =>
        <Button className="admin-user-manage-action" size="small" disabled={!!opening || !!editing} loading={opening === member.userId}
          onClick={() => requestLeave(() => void manage(member.userId))}>{canManage ? t('管理用户') : english ? 'View user' : '查看用户'}</Button> },
    ]} />}
  </>;
}
