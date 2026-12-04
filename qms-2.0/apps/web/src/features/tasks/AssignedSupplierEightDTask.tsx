import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { components } from '@qms/contracts';
import { Spin } from 'antd';
import { useLanguage } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { SupplierEightDWorkspace } from '../supplier-eight-d/SupplierEightDWorkspace';
import { InboxError, useInboxRead, useInboxScope } from './inbox-read';

type AssignedTask = Pick<components['schemas']['SupplierEightDTaskDto'], 'supplierProblemId' | 'kind' | 'requestId'>;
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
  const { data, loading, error } = useInboxRead<AssignedTask>(path, revision);
  if (error) return <InboxError cause={error} />;
  if (loading) return <Spin aria-label={t('正在加载待办')} />;
  if (!data || data.supplierProblemId !== supplierProblemId) return <InboxError cause={new Error('TASK_SCOPE_MISMATCH')} />;
  const matches = data.kind === 'HANDLING' && data.requestId === null && taskKey === `SUPPLIER_EIGHT_D:handling:${supplierProblemId}`
    || data.kind === 'EXTENSION' && typeof data.requestId === 'string' && !!data.requestId && taskKey === `SUPPLIER_EIGHT_D:extension:${data.requestId}`;
  if (!matches) return <InboxError cause={new Error('TASK_SCOPE_MISMATCH')} />;
  return <SupplierEightDWorkspace supplierProblemId={supplierProblemId} portal={false} assignedTask={{ requestId: data.requestId, revalidate: () => setRevision(value => value + 1) }} />;
}
