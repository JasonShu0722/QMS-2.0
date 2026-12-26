import type { components } from '@qms/contracts';
import { Alert, Button, Input, Modal, Popconfirm, Space, Spin } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest, csrfToken, safeAccountError } from '../../api/client';
import { useLanguage } from '../../i18n/Language';
import { useNavigationBusy } from '../../layouts/UnsavedChanges';
import { sessionSignalVersion } from '../auth/session-invalidation';
import { ledgerSelectionColumn } from '../../ui/ledger/SelectionColumn';

type Capability = components['schemas']['FollowupDeletionCapabilityDto'];
type Selection = components['schemas']['FollowupDeletionSelectionDto'];
type Item = Selection['items'][number];
type Preview = components['schemas']['FollowupDeletionPreviewDto'];
type Command = components['schemas']['FollowupDeletionCommandDto'];
type Result = components['schemas']['FollowupDeletionResultDto'];
type Attempt = { body: string; key: string };

const endpoint = '/api/v1/problem-index/followup-deletions';
const reasonLimit = 300;
const blockerLabels: Record<string, string> = {
  NOT_AVAILABLE: '记录不可用', VERSION_CHANGED: '版本已变化', PENDING_APPROVAL: '存在待处理审批',
};

function matchesBatch(ids: string[], items: Item[]) {
  const expected = new Set(items.map(item => item.id));
  return ids.length === items.length && ids.every(id => expected.delete(id));
}

function denied(cause: unknown) {
  return cause instanceof ApiError && [401, 403].includes(cause.status ?? 0) && !['AUTH_REAUTHENTICATION_REQUIRED', 'CSRF_INVALID'].includes(cause.code);
}

async function post<ResultType>(path: string, body: string, signal: AbortSignal, key?: string, onSend?: () => void) {
  const sessionVersion = sessionSignalVersion();
  const token = await csrfToken(signal);
  signal.throwIfAborted();
  if (sessionVersion !== sessionSignalVersion()) throw new DOMException('Session changed', 'AbortError');
  onSend?.();
  return apiRequest<ResultType>(path, {
    method: 'POST', signal, body,
    headers: { 'x-csrf-token': token, ...(key ? { 'Idempotency-Key': key } : {}) },
  }, { handleForbiddenLocally: true, replayAfterReauthentication: false });
}

export function useFollowupDeletion<Row extends { id: string; reportNumber: string; status?: string; stage?: string | null }>({
  organizationId, pageScope, rows, disabled, itemFor, refreshList, onDeleted,
}: {
  organizationId?: string; pageScope: string; rows: Row[]; disabled: boolean;
  itemFor: (row: Row) => Item | undefined;
  refreshList: () => void;
  onDeleted: (count: number) => void;
}) {
  const { t } = useLanguage();
  const [capability, setCapability] = useState<Capability>();
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ scope: string; selected: Map<string, Item>; dialog?: Selection; feedback?: { type: 'success' | 'warning'; message: string; count?: number } }>(
    () => ({ scope: pageScope, selected: new Map() }),
  );
  if (state.scope !== pageScope) setState({ scope: pageScope, selected: new Map(), feedback: state.feedback?.type === 'success' ? state.feedback : undefined });
  const allowed = !!organizationId && capability?.organizationId === organizationId && capability.allowed === true;
  useEffect(() => {
    if (!organizationId) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ organizationId });
    async function read() {
      try {
        const value = await apiRequest<Capability>(`/api/v1/problem-index/followup-deletion-capability?${params}`, { signal: controller.signal }, {
          handleForbiddenLocally: true, handleUnauthorizedLocally: true,
        });
        if (!controller.signal.aborted) setCapability(value);
      } catch {
        if (!controller.signal.aborted) setCapability(undefined);
      }
    }
    void read();
    return () => controller.abort();
  }, [organizationId, revision]);

  const visible = new Map<string, Item>();
  if (allowed) for (const row of rows) {
    if (row.status === 'ARCHIVED' || row.stage === 'ARCHIVED' || row.stage === 'CANCELLED') continue;
    const item = itemFor(row);
    if (item?.id && Number.isInteger(item.expectedVersion) && item.expectedVersion >= 1 && item.expectedVersion < 2147483647) {
      visible.set(row.id, item);
    }
  }
  const dialog = state.scope === pageScope ? state.dialog : undefined;
  const selected = state.scope === pageScope ? [...state.selected].filter(([id]) => dialog || visible.has(id)) : [];
  const count = selected.length;
  const locked = disabled || !!dialog;
  const selectedIds = new Set(selected.map(([id]) => id));
  const selectionColumn = allowed ? ledgerSelectionColumn<Row>({
    label: t('选择'),
    all: {
      label: t('选择当前页'), checked: visible.size > 0 && count === visible.size,
      indeterminate: count > 0 && count < visible.size, disabled: locked || !visible.size,
      onChange: checked => { if (!locked) setState(current => ({ ...current, scope: pageScope, selected: checked ? new Map([...visible].map(([id, item]) => [id, current.selected.get(id) ?? item])) : new Map() })); },
    },
    row: record => ({
      label: `${t('选择')} ${record.reportNumber}`, checked: selectedIds.has(record.id), disabled: locked || !visible.has(record.id),
      onChange: checked => {
        const item = visible.get(record.id);
        if (locked || !item) return;
        setState(current => {
          const next = new Map([...current.selected].filter(([id]) => visible.has(id)));
          if (checked) next.set(record.id, next.get(record.id) ?? item);
          else next.delete(record.id);
          return { ...current, scope: pageScope, selected: next };
        });
      },
    }),
  }) : undefined;
  function clearForRefresh() {
    setState({ scope: pageScope, selected: new Map() });
    setCapability(undefined);
    setRevision(value => value + 1);
  }
  return {
    selectionColumn,
    locked: !!dialog,
    prepareRefresh: () => {
      if (organizationId && !dialog) clearForRefresh();
    },
    actions: allowed && count > 0 ? <Space wrap>
      <span aria-live="polite">{t('已选 {count} 条').replace('{count}', String(count))}</span>
      <Button disabled={locked} onClick={() => setState({ scope: pageScope, selected: new Map() })}>{t('取消选择')}</Button>
      <Button danger disabled={locked} onClick={() => setState({ ...state, feedback: undefined, dialog: { organizationId, items: selected.map(([, item]) => item) } })}>{t('删除所选')}</Button>
    </Space> : null,
    feedback: <>
      {state.scope === pageScope && state.feedback && <Alert showIcon type={state.feedback.type} title={t(state.feedback.message).replace('{count}', String(state.feedback.count ?? ''))} />}
      {allowed && dialog && <FollowupDeletionDialog selection={dialog}
        onClose={() => setState(current => ({ ...current, dialog: undefined }))}
        onAbandon={() => { clearForRefresh(); refreshList(); }}
        onDenied={() => {
          setCapability(undefined);
          setState({ scope: pageScope, selected: new Map(), feedback: { type: 'warning', message: '当前账号无权删除此组织的 8D 问题。' } });
        }}
        onBlocked={() => setState(current => ({ ...current, dialog: undefined, feedback: { type: 'warning', message: '所选问题已变化，请刷新列表后重新选择。' } }))}
        onDeleted={result => {
          setState({ scope: pageScope, selected: new Map(), feedback: { type: 'success', message: '已删除 {count} 条 8D 问题', count: result.deletedIds.length } });
          onDeleted(result.deletedIds.length);
        }} />}
    </>,
  };
}

function FollowupDeletionDialog({ selection, onClose, onAbandon, onDenied, onBlocked, onDeleted }: {
  selection: Selection; onClose: () => void; onAbandon: () => void; onDenied: () => void; onBlocked: () => void; onDeleted: (result: Result) => void;
}) {
  const { t } = useLanguage();
  const [preview, setPreview] = useState<Preview>();
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<unknown>();
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [unknown, setUnknown] = useState<Attempt>();
  const lifecycle = useRef<AbortController>(undefined);
  const inFlight = useRef(false);
  const locked = submitting || !!unknown;
  useNavigationBusy(locked);
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(undefined);
    void post<Preview>(`${endpoint}/preview`, JSON.stringify(selection), signal).then(value => {
      if (signal.aborted) return;
      if (typeof value?.allowed !== 'boolean' || !Array.isArray(value.items) ||
        value.items.some(item => !item || item.reportNumber !== undefined && typeof item.reportNumber !== 'string') ||
        !matchesBatch(value.items.map(item => item.id), selection.items)) {
        throw new Error('Invalid deletion preview');
      }
      setPreview(value);
    }).catch(cause => {
      if (signal.aborted) return;
      if (denied(cause)) onDenied();
      else setError(cause);
    }).finally(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [selection, revision]);

  const blocked = !!preview && (!preview.allowed || preview.items.some(item => item.blocker));
  const validReason = !!reason.trim() && [...reason.trim()].length <= reasonLimit;
  const ready = !!preview && !loading && !blocked && validReason;

  async function submit() {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted || inFlight.current || (!unknown && !ready)) return;
    const command: Command = { ...selection, reason: reason.trim() };
    const attempt = unknown ?? { body: JSON.stringify(command), key: crypto.randomUUID() };
    let sent = false;
    inFlight.current = true;
    setSubmitting(true);
    setError(undefined);
    try {
      const result = await post<Result>(endpoint, attempt.body, signal, attempt.key, () => { sent = true; });
      if (signal.aborted) return;
      if (!Array.isArray(result?.deletedIds) || !matchesBatch(result.deletedIds, selection.items)) throw new Error('Invalid deletion result');
      onDeleted(result);
    } catch (cause) {
      if (signal.aborted) return;
      const rejected = cause instanceof ApiError && (cause.code === 'CLIENT_REAUTHENTICATION_COMPLETED' ||
        (cause.status !== undefined && cause.status >= 400 && cause.status < 500 && ![408, 425].includes(cause.status)));
      if (denied(cause)) onDenied();
      else if (cause instanceof ApiError && (cause.code === 'FOLLOWUP_DELETION_BLOCKED' || !unknown && cause.code === 'CONCURRENCY_CONFLICT')) onBlocked();
      else {
        if (unknown || sent && !rejected) setUnknown(attempt);
        setError(cause);
      }
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setSubmitting(false);
    }
  }

  const action = t(unknown ? '重试原请求' : '确认删除');
  const apiError = error instanceof ApiError ? t(error.code === 'CLIENT_REAUTHENTICATION_COMPLETED' ? '身份验证已完成，请重试原请求。' : safeAccountError(error)) : undefined;
  return <Modal title={t('删除所选 8D 问题')} open onCancel={() => { if (!locked) onClose(); }}
    closable={!locked} keyboard={!locked} mask={{ closable: !locked }}
    cancelText={t('取消')} cancelButtonProps={{ disabled: locked }}
    okText={action} okButtonProps={{ danger: true, 'aria-label': action, disabled: !unknown && !ready }}
    confirmLoading={submitting} onOk={() => void submit()}
    footer={unknown ? (_, { OkBtn }) => <Space wrap>
      <Popconfirm title={t('放弃未确认的请求？')} description={t('原请求结果尚未确认，放弃后无法继续重试原请求。')}
        okText={t('确认放弃')} cancelText={t('取消')} disabled={submitting} onConfirm={() => { if (!inFlight.current) onAbandon(); }}>
        <Button disabled={submitting}>{t('放弃确认结果')}</Button>
      </Popconfirm>
      <OkBtn />
    </Space> : undefined}>
    <Space orientation="vertical" size="middle">
      <div>{t('将归档 {count} 条 8D 问题并取消未完成的流程任务。来源记录、报告和审计记录将保留。待处理审批会阻止整批删除。').replace('{count}', String(selection.items.length))}</div>
      {loading ? <Spin aria-label={t('正在预览删除')} /> : null}
      {preview && <ul>{preview.items.map((item, index) => <li key={item.id}>
        {item.reportNumber || t('所选问题 {number}').replace('{number}', String(index + 1))}
        {item.blocker ? ` · ${t(blockerLabels[item.blocker] ?? '当前无法删除')}` : ''}
      </li>)}</ul>}
      {blocked && <Alert type="warning" showIcon title={t('所选问题无法整批删除。')} />}
      {unknown ? <Alert type="warning" showIcon title={t('删除结果未知，请重试原请求。')} description={apiError} /> : error ?
        <Alert type="error" showIcon title={apiError ?? t(preview ? '无法提交删除，请重试。' : '无法预览删除，请重试。')}
          action={!preview ? <Button onClick={() => setRevision(value => value + 1)}>{t('重新预览')}</Button> : undefined} /> : null}
      <label>{t('删除原因')}<Input.TextArea required aria-label={t('删除原因')} rows={3} maxLength={reasonLimit} value={reason}
        disabled={locked} onChange={event => setReason(event.target.value)} /></label>
    </Space>
  </Modal>;
}
