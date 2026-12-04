import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Space, Spin } from 'antd';
import type { components } from '@qms/contracts';
import { Link } from 'react-router-dom';
import { ApiError, createAdminMutation } from '../../api/client';
import { useLanguage } from '../../i18n/Language';
import { useNavigationBusy, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { InboxError, useInboxRead } from './inbox-read';

type Task = components['schemas']['AssignedWorkflowTaskDto'];
type Action = components['schemas']['AssignedWorkflowActionDto'];
const actionLabels = { SUBMIT: ['提交', 'Submit'], APPROVE: ['通过', 'Approve'], VERIFY: ['验证', 'Verify'],
  REJECT: ['驳回', 'Reject'], RETURN: ['退回', 'Return'], CLOSE: ['关闭事项', 'Close task'] } as const;

export function AssignedWorkflowTask({ taskId }: { taskId: string }) {
  const { t, locale } = useLanguage();
  const english = locale === 'en-US';
  const [revision, setRevision] = useState(0);
  const [completed, setCompleted] = useState(false);
  const [working, setWorking] = useState(false);
  const [pending, setPending] = useState<Action>();
  const [failure, setFailure] = useState<unknown>();
  const writing = useRef<AbortController | undefined>(undefined);
  const mutate = useRef(createAdminMutation({ replayAfterReauthentication: false }));
  const path = `/api/v1/my-inbox/tasks/workflow/${encodeURIComponent(taskId)}`;
  const { data, loading, error, retry } = useInboxRead<Task>(path, revision);
  const permissionRefused = error instanceof ApiError && (error.status === 401 || error.status === 403);
  const replayAvailable = data?.id === taskId || error instanceof ApiError && error.status === 404;
  useEffect(() => () => writing.current?.abort(), []);
  useEffect(() => {
    if (!permissionRefused) return;
    writing.current?.abort(); writing.current = undefined;
    setWorking(false); setPending(undefined); setFailure(undefined);
  }, [permissionRefused]);
  useNavigationBusy(working);
  useUnsavedChanges(!!pending);
  async function submit(action: Action) {
    if (writing.current) return;
    const request = new AbortController();
    writing.current = request;
    setWorking(true); setFailure(undefined);
    try {
      await mutate.current(`${path}/action`, 'POST', action, request.signal);
      if (!request.signal.aborted) { setCompleted(true); setPending(undefined); }
    } catch (cause) {
      if (request.signal.aborted) return;
      setFailure(cause);
      if (!(cause instanceof ApiError) || !cause.status || cause.status >= 500 || [408, 425].includes(cause.status) || cause.code === 'CLIENT_REAUTHENTICATION_COMPLETED') setPending(action);
      else if ([401, 403, 404, 409].includes(cause.status)) {
        setPending(undefined); setRevision(value => value + 1);
      }
    } finally {
      if (!request.signal.aborted) { writing.current = undefined; setWorking(false); }
    }
  }
  return <Space orientation="vertical" align="start">
    <Link to="/app/my-tasks">{t('返回我的待办')}</Link>
    {completed ? <Alert type="success" showIcon title={english ? 'Task action confirmed' : '办理操作已确认'} />
      : <>{(error ?? failure) !== undefined && <InboxError cause={error ?? failure} />}
        {loading ? <Spin aria-label={t('正在加载待办')} />
          : pending && replayAvailable ? <Button loading={working} onClick={() => void submit(pending)}>{t('重试原请求')}</Button>
          : pending && error && !permissionRefused ? <Button onClick={retry}>{t('重试')}</Button>
          : data && data.id === taskId && <><h2>{data.reportNumber}</h2><p>{data.nodeName}</p>
            {data.actions.length > 0 ? <Space wrap>{data.actions.map(action => <Button key={action} disabled={working} onClick={() => void submit({ action,
              expectedTaskVersion: data.expectedTaskVersion, expectedProblemVersion: data.expectedProblemVersion })}>{actionLabels[action][english ? 1 : 0]}</Button>)}</Space>
              : <Alert type="info" title={english ? 'No action is available here for this task.' : '此待办当前没有可在此页执行的操作。'} />}</>}</>}
  </Space>;
}
