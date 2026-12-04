import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { components } from '@qms/contracts';
import { Button, Spin } from 'antd';
import { useLanguage } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { SupplierEightDWorkspace } from '../supplier-eight-d/SupplierEightDWorkspace';
import { AssignedEditorBoundary, InboxError, useInboxRead, useInboxScope } from './inbox-read';

type AssignedTask = components['schemas']['AssignedSupplierEightDTaskDto'];
type Props = { taskKey: string; supplierProblemId: string };

export function AssignedSupplierEightDTask(props: Props) {
  const scope = useInboxScope();
  const session = useWorkTabsStore(state => state.sessionScope);
  const { t } = useLanguage();
  return <><Link to="/app/my-tasks">{t('返回我的待办')}</Link>
    {scope && <AssignmentGate key={JSON.stringify([session, scope, props.taskKey, props.supplierProblemId])} {...props} />}
  </>;
}

function AssignmentGate({ taskKey, supplierProblemId }: Props) {
  const { t } = useLanguage();
  const [revision, setRevision] = useState(0);
  const path = `/api/v1/supplier-quality/eight-d/tasks/assigned/${encodeURIComponent(taskKey)}?${new URLSearchParams({ supplierProblemId })}`;
  const { data, previousData, loading, error, retry } = useInboxRead<AssignedTask>(path, revision, { preserveDuringRevalidation: true });
  const assigned = data ?? previousData;
  const matches = assigned?.supplierProblemId === supplierProblemId && (assigned.kind === 'HANDLING' && assigned.requestId === null && taskKey === `SUPPLIER_EIGHT_D:handling:${supplierProblemId}`
    || assigned.kind === 'EXTENSION' && typeof assigned.requestId === 'string' && !!assigned.requestId && taskKey === `SUPPLIER_EIGHT_D:extension:${assigned.requestId}`);
  if (assigned && !matches) return <InboxError cause={new Error('TASK_SCOPE_MISMATCH')} />;
  return <>
    {error ? <><InboxError cause={error} /><Button onClick={retry}>{t('重试')}</Button></> : loading && <Spin aria-label={t('正在加载待办')} />}
    {assigned && <AssignedEditorBoundary verifying={!data}>
      <SupplierEightDWorkspace key={JSON.stringify([assigned.rowVersion, assigned.contentVersion, assigned.instanceVersion, assigned.requestVersion])}
        supplierProblemId={supplierProblemId} portal={false} assignedTask={{ requestId: assigned.requestId, revalidate: () => setRevision(value => value + 1) }} />
    </AssignedEditorBoundary>}
  </>;
}
