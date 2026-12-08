import type { components } from '@qms/contracts';
import { Alert, Button, Checkbox, Descriptions, Form, Input, Space, Tag, Typography } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, apiRequest, csrfToken, safeAccountError } from '../../api/client';
import { QmsLoading } from '../../components/QmsLoading';
import { useNavigationBusy, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { scopedLedger } from './customer-ledger-ui';

type History = components['schemas']['CustomerComplaintEightDHistoryDto'];
type Content = components['schemas']['CustomerComplaintEightDContentDto'];
type Action = 'draft' | 'submit' | 'approve';
const fields = [
  ['what', 'What · 发生了什么'], ['why', 'Why · 为什么'], ['where', 'Where · 发生地点'],
  ['when', 'When · 发生时间'], ['who', 'Who · 涉及人员'], ['how', 'How · 如何发生'],
  ['howMuch', 'How much · 影响数量'], ['containment', '围堵措施'], ['rootCause', 'D4 根本原因'],
  ['verification', 'D6 验证结果'], ['preventiveAction', 'D7 预防措施'],
  ['horizontalDeployment', 'D8 水平展开'], ['lessonsLearned', '经验教训'],
] as const satisfies ReadonlyArray<readonly [keyof Content, string]>;
const checklist = ['SOURCE_CONFIRMED', 'CONTAINMENT_VERIFIED', 'ROOT_CAUSE_VERIFIED', 'PREVENTION_DEPLOYED', 'HORIZONTAL_DEPLOYMENT_RECORDED', 'EVIDENCE_COMPLETE'];

function normalizeTextFields(values: Partial<Content>) {
  return Object.fromEntries(fields.map(([key]) => [key, values[key] ?? ''])) as Pick<Content, (typeof fields)[number][0]>;
}

function signature(userId: string | null, at: unknown) {
  const date = typeof at === 'string' ? new Date(at) : undefined;
  return [userId, date && Number.isFinite(date.getTime()) ? date.toLocaleString() : undefined].filter(Boolean).join(' · ') || '—';
}

export function CustomerComplaintEightDPanel({ complaintId, organizationId, title, canWrite = false, refreshComplaint, hideMissing = false, onDenied }: {
  complaintId: string; organizationId?: string; title?: string; canWrite?: boolean; refreshComplaint?: () => Promise<unknown>;
  hideMissing?: boolean; onDenied?: (cause: unknown) => void;
}) {
  const [record, setRecord] = useState<History>();
  const [failure, setFailure] = useState<{ message: string; missing: boolean }>();
  const writePath = `/api/v1/customer-quality/complaints/${encodeURIComponent(complaintId)}/8d`;
  const readPath = scopedLedger(writePath, organizationId);
  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const value = await apiRequest<History>(readPath, { signal }, { replayAfterReauthentication: false });
      if (signal.aborted) return;
      if (value.complaintId !== complaintId) throw new Error('历史客诉 8D 来源不匹配');
      setFailure(undefined);
      setRecord(value);
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) onDenied?.(cause);
      const missing = cause instanceof ApiError && cause.status === 409 && ['CUSTOMER_8D_REQUIRES_FORMAL_ISSUE', 'CUSTOMER_LEDGER_ROUTE_REQUIRED'].includes(cause.code);
      setRecord(undefined);
      setFailure({ missing, message: missing ? '暂无历史客诉 8D 报告' : safeAccountError(cause) });
    }
  }, [complaintId, readPath, onDenied]);
  useEffect(() => {
    const controller = new AbortController();
    setRecord(undefined); setFailure(undefined);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const reportPath = record?.problemId && record.workflowInstanceId
    ? scopedLedger(`/app/problem-workspace/${encodeURIComponent(record.problemId)}?${new URLSearchParams({ instanceId: record.workflowInstanceId, view: 'report' })}`, organizationId)
    : undefined;
  const active = canWrite && record?.legacyWorkflowActive === true && Boolean(record.workflowInstanceId);
  const editDraft = active && record?.status === 'DRAFT' && (record.canSaveDraft === true || record.canSubmit === true);
  const approve = active && record?.status === 'SUBMITTED' && record.canApprove === true;
  if (hideMissing && (!record && !failure || failure?.missing)) return null;
  return <section aria-label="历史客诉 8D">
    <Typography.Title level={4}>{title?.trim() || '历史客诉 8D'}</Typography.Title>
    {failure ? (failure.missing ? <Typography.Text type="secondary" role="status">{failure.message}</Typography.Text> : <Alert type="error" showIcon title={failure.message} />) : record ? <>
      <Space wrap><Tag>{record.status === 'APPROVED' ? '已批准' : record.status === 'SUBMITTED' ? '已提交' : '草稿'}</Tag>{record.approvalLevel && <Tag>审批级别 {record.approvalLevel}</Tag>}</Space>
      <Descriptions size="small" column={{ xs: 1, sm: 2 }} items={[
        { key: 'report', label: '报告编号', children: reportPath ? <Link to={reportPath}>{record.reportNumber}</Link> : record.reportNumber || '—' },
        { key: 'version', label: '历史报告版本', children: record.eightDVersion },
        { key: 'submission', label: '提交', children: signature(record.submittedById, record.submittedAt) },
        { key: 'approval', label: '批准', children: signature(record.approvedById, record.approvedAt) },
        ...(!editDraft ? [
          ...fields.map(([key, label]) => ({ key, label, children: <span className="customer-ledger-raw">{record[key] || '—'}</span> })),
          { key: 'checklist', label: '归档检查表', children: record.archiveChecklist?.join('、') || '—' },
        ] : []),
      ]} />
      {!editDraft && <AttachmentPanel resource={{ resourceType: 'CustomerComplaint', resourceId: complaintId }} fileIds={record.verificationEvidenceFileIds ?? []} readOnly />}
      {(editDraft || approve) && <LegacyEightDControls key={`${readPath}:${record.version}`} record={record} writePath={writePath} organizationId={organizationId} editDraft={editDraft} load={load} refreshComplaint={refreshComplaint} />}
    </> : <QmsLoading label="加载历史客诉 8D" />}
  </section>;
}

function LegacyEightDControls({ record, writePath, organizationId, editDraft, load, refreshComplaint }: {
  record: History; writePath: string; organizationId?: string; editDraft: boolean;
  load: (signal: AbortSignal) => Promise<void>; refreshComplaint?: () => Promise<unknown>;
}) {
  const [form] = Form.useForm<Content>();
  const [evidenceIds, setEvidenceIds] = useState(record.verificationEvidenceFileIds ?? []);
  const [checked, setChecked] = useState(record.archiveChecklist ?? []);
  const [approvalNote, setApprovalNote] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const controller = useRef<AbortController>(undefined);
  const submitting = useRef(false);
  const pending = useRef<{ action: Action; body: string; key: string }>(undefined);
  useUnsavedChanges(dirty || Boolean(approvalNote));
  useNavigationBusy(busy);
  useEffect(() => {
    const scope = new AbortController();
    controller.current = scope;
    return () => scope.abort();
  }, []);

  async function mutate(action: Action) {
    const signal = controller.current?.signal;
    if (!signal || signal.aborted || submitting.current) return;
    if (action === 'submit' && !checklist.every(item => checked.includes(item))) {
      setError('提交前请逐项确认归档检查表');
      return;
    }
    const body = JSON.stringify(action === 'approve'
      ? { organizationId, expectedVersion: record.version, note: approvalNote.trim() } satisfies components['schemas']['ApproveCustomerComplaintEightDDto']
      : { organizationId, expectedVersion: record.version, content: { ...normalizeTextFields(form.getFieldsValue()), verificationEvidenceFileIds: evidenceIds, archiveChecklist: checked } } satisfies components['schemas']['SaveCustomerComplaintEightDDto']);
    if (!pending.current || pending.current.action !== action || pending.current.body !== body) {
      pending.current = { action, body, key: crypto.randomUUID() };
    }
    const { key } = pending.current;
    submitting.current = true;
    setBusy(true); setError(undefined);
    try {
      const token = await csrfToken(signal);
      signal.throwIfAborted();
      await apiRequest(`${writePath}/${action}`, {
        method: action === 'submit' ? 'POST' : 'PUT', signal,
        headers: { 'x-csrf-token': token, 'Idempotency-Key': key }, body,
      });
      if (signal.aborted) return;
      pending.current = undefined;
      setDirty(false); setApprovalNote('');
      await Promise.all([load(signal), refreshComplaint?.()]);
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof ApiError && (cause.code === 'CUSTOMER_8D_HISTORY_READ_ONLY' || cause.code === 'CUSTOMER_8D_REQUIRES_FORMAL_ISSUE' || cause.status === 403)) {
        await load(signal);
      }
      setError(cause instanceof ApiError && cause.code === 'CONCURRENCY_CONFLICT' ? '记录已更新，请刷新后重试，当前输入已保留' : safeAccountError(cause));
    } finally {
      submitting.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  return <>
    {error && <Alert type="error" showIcon title={error} />}
    {editDraft ? <Form form={form} initialValues={record} layout="vertical" onValuesChange={() => setDirty(true)}>
      {fields.map(([key, label]) => <Form.Item key={key} name={key} label={label}><Input.TextArea rows={2} maxLength={10000} showCount disabled={busy} /></Form.Item>)}
      <AttachmentPanel resource={{ resourceType: 'CustomerComplaint', resourceId: record.complaintId }} fileIds={evidenceIds} readOnly={busy}
        onReady={(file) => { setEvidenceIds(current => [...new Set([...current, file.id])]); setDirty(true); }}
        onRemoved={(id) => { setEvidenceIds(current => current.filter(item => item !== id)); setDirty(true); }}
        onFilesChanged={(files) => setEvidenceIds(current => current.filter(id => !files.some(file => file.id === id && (file.status !== 'AVAILABLE' || file.scanStatus !== 'CLEAN'))))} />
      <Typography.Text strong>归档检查表</Typography.Text>
      <Checkbox.Group options={checklist} value={checked} onChange={(values) => { setChecked(values); setDirty(true); }} disabled={busy} />
      <div className="qms-dialog-actions" role="group" aria-label="8D 详细控制">
        {record.canSaveDraft === true && <Button loading={busy} disabled={busy} onClick={() => void mutate('draft')}>保存 8D 草稿</Button>}
        {record.canSubmit === true && <Button type="primary" loading={busy} disabled={busy} onClick={() => void mutate('submit')}>提交分级审批</Button>}
      </div>
    </Form> : <div className="qms-dialog-actions" role="group" aria-label="8D 详细控制">
      <Input aria-label="8D 审批意见" disabled={busy} value={approvalNote} onChange={(event) => setApprovalNote(event.target.value)} maxLength={2000} placeholder="填写审批意见" />
      <Button type="primary" loading={busy} disabled={busy || !approvalNote.trim()} onClick={() => void mutate('approve')}>审批通过</Button>
    </div>}
  </>;
}
