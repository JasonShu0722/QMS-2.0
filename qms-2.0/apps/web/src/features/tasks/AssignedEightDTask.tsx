import { useState } from 'react';
import { Button, Spin } from 'antd';
import { Link } from 'react-router-dom';
import type { components } from '@qms/contracts';
import { useLanguage } from '../../i18n/Language';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { InternalEightDSourcePicker } from '../internal-eight-d/InternalEightDSourcePicker';
import { ProcessEightDWorkspace } from '../process-eight-d/ProcessEightDWorkspace';
import { ProcessEightDTaskInbox } from './ProcessEightDTaskInbox';
import { AssignedEditorBoundary, InboxError, useInboxRead, useInboxScope } from './inbox-read';

type Task = components['schemas']['MyAssignedEightDTaskDto'];
type Domain = 'process' | 'customer' | 'new-product';
type Props = { taskKey: string; problemId: string; domain: Domain };

export function assignedEightDDomain(key: string): Domain | undefined {
  const kind = key.split(':', 1)[0];
  return kind === 'PROCESS_EIGHT_D' ? 'process' : kind === 'CUSTOMER_EIGHT_D' ? 'customer' : kind === 'NEW_PRODUCT_EIGHT_D' ? 'new-product' : undefined;
}

export function AssignedEightDTask(props: Props) {
  const { t } = useLanguage();
  const scope = useInboxScope();
  const session = useWorkTabsStore(state => state.sessionScope);
  return <><Link to="/app/my-tasks">{t('返回我的待办')}</Link>
    {scope && <AssignmentGate key={JSON.stringify([session, scope, props.taskKey, props.problemId, props.domain])} {...props} />}
  </>;
}

function AssignmentGate({ taskKey, problemId, domain }: Props) {
  const { t } = useLanguage();
  const [denied, setDenied] = useState<unknown>();
  const path = `/api/v1/my-inbox/tasks/eight-d/${encodeURIComponent(taskKey)}?${new URLSearchParams({ problemId })}`;
  const { data, previousData, loading, error, retry } = useInboxRead<Task>(path, 0, { preserveDuringRevalidation: true });
  const assigned = data ?? previousData;
  if (denied) return <InboxError cause={denied} />;
  if (assigned && assigned.problemId !== problemId) return <InboxError cause={new Error('TASK_SCOPE_MISMATCH')} />;
  return <>
    {error ? <><InboxError cause={error} /><Button onClick={retry}>{t('重试')}</Button></> : loading && <Spin aria-label={t('正在加载待办')} />}
    {assigned && <AssignedEditorBoundary verifying={!data}>
      {assigned.kind === 'EXTENSION' ? <ProcessEightDTaskInbox key={JSON.stringify([assigned.id, assigned.userId, assigned.extensionRequestId, assigned.extensionRequestVersion])}
        domain={`${domain}-quality`} assignedReview={{ path, task: assigned }} onDenied={setDenied} />
        : <ProcessEightDWorkspace key={JSON.stringify([assigned.id, assigned.userId, assigned.workflowVersionId, assigned.rowVersion, assigned.contentVersion, assigned.instanceVersion])} problemId={assigned.problemId} domain={domain} title={assigned.reportNumber} fromAssignedTask
          renderSourcePicker={props => <InternalEightDSourcePicker {...props} />} onAccessDenied={setDenied} />}
    </AssignedEditorBoundary>}
  </>;
}
