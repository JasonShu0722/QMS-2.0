import { useState } from 'react';
import { Spin } from 'antd';
import { Link } from 'react-router-dom';
import type { components } from '@qms/contracts';
import { useLanguage } from '../../i18n/Language';
import { InternalEightDSourcePicker } from '../internal-eight-d/InternalEightDSourcePicker';
import { ProcessEightDWorkspace } from '../process-eight-d/ProcessEightDWorkspace';
import { ProcessEightDTaskInbox } from './ProcessEightDTaskInbox';
import { InboxError, useInboxRead } from './inbox-read';

type Task = components['schemas']['MyAssignedEightDTaskDto'];
type Domain = 'process' | 'customer' | 'new-product';

export function assignedEightDDomain(key: string): Domain | undefined {
  const kind = key.split(':', 1)[0];
  return kind === 'PROCESS_EIGHT_D' ? 'process' : kind === 'CUSTOMER_EIGHT_D' ? 'customer' : kind === 'NEW_PRODUCT_EIGHT_D' ? 'new-product' : undefined;
}

export function AssignedEightDTask({ taskKey, problemId, domain }: { taskKey: string; problemId: string; domain: Domain }) {
  const { t } = useLanguage();
  const [denied, setDenied] = useState<unknown>();
  const path = `/api/v1/my-inbox/tasks/eight-d/${encodeURIComponent(taskKey)}?${new URLSearchParams({ problemId })}`;
  const { data, loading, error } = useInboxRead<Task>(path, 0);
  const back = <Link to="/app/my-tasks">{t('返回我的待办')}</Link>;
  if (denied || error) return <>{back}<InboxError cause={denied ?? error} /></>;
  if (loading || !data) return <>{back}<Spin aria-label={t('正在加载待办')} /></>;
  return <>{back}{data.kind === 'EXTENSION' ? <ProcessEightDTaskInbox domain={`${domain}-quality`} assignedReview={{ path, task: data }} onDenied={setDenied} />
    : <ProcessEightDWorkspace problemId={data.problemId} domain={domain} title={data.reportNumber} fromAssignedTask
      renderSourcePicker={props => <InternalEightDSourcePicker {...props} />} onAccessDenied={setDenied} />}</>;
}
