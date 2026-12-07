import type { components } from '@qms/contracts';
import { Alert, Descriptions, Space, Tag, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, apiRequest, safeAccountError } from '../../api/client';
import { QmsLoading } from '../../components/QmsLoading';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { scopedLedger } from './customer-ledger-ui';

type History = components['schemas']['CustomerComplaintEightDHistoryDto'];
const fields = [
  ['what', 'What · 发生了什么'], ['why', 'Why · 为什么'], ['where', 'Where · 发生地点'],
  ['when', 'When · 发生时间'], ['who', 'Who · 涉及人员'], ['how', 'How · 如何发生'],
  ['howMuch', 'How much · 影响数量'], ['containment', '围堵措施'], ['rootCause', 'D4 根本原因'],
  ['verification', 'D6 验证结果'], ['preventiveAction', 'D7 预防措施'],
  ['horizontalDeployment', 'D8 水平展开'], ['lessonsLearned', '经验教训'],
] as const satisfies ReadonlyArray<readonly [keyof History, string]>;

function signature(userId: string | null, at: unknown) {
  const date = typeof at === 'string' ? new Date(at) : undefined;
  return [userId, date && Number.isFinite(date.getTime()) ? date.toLocaleString() : undefined].filter(Boolean).join(' · ') || '—';
}

export function CustomerComplaintEightDPanel({ complaintId, organizationId, title }: { complaintId: string; organizationId?: string; title?: string }) {
  const [record, setRecord] = useState<History>();
  const [failure, setFailure] = useState<{ message: string; missing: boolean }>();
  useEffect(() => {
    const controller = new AbortController();
    setRecord(undefined); setFailure(undefined);
    const path = scopedLedger(`/api/v1/customer-quality/complaints/${encodeURIComponent(complaintId)}/8d`, organizationId);
    void apiRequest<History>(path, { signal: controller.signal }).then(value => {
      if (controller.signal.aborted) return;
      if (value.complaintId !== complaintId) throw new Error('历史客诉 8D 来源不匹配');
      setRecord(value);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      const missing = cause instanceof ApiError && cause.status === 409 && cause.code === 'CUSTOMER_8D_REQUIRES_FORMAL_ISSUE';
      setFailure({ missing, message: missing ? '暂无历史客诉 8D 报告' : safeAccountError(cause) });
    });
    return () => controller.abort();
  }, [complaintId, organizationId]);

  const reportPath = record?.problemId && record.workflowInstanceId
    ? scopedLedger(`/app/problem-workspace/${encodeURIComponent(record.problemId)}?${new URLSearchParams({ instanceId: record.workflowInstanceId, view: 'report' })}`, organizationId)
    : undefined;
  return <section aria-label="历史客诉 8D">
    <Typography.Title level={4}>{title?.trim() || '历史客诉 8D'}</Typography.Title>
    {failure ? (failure.missing ? <Typography.Text type="secondary" role="status">{failure.message}</Typography.Text> : <Alert type="error" showIcon title={failure.message} />) : record ? <>
      <Space wrap><Tag>{record.status === 'APPROVED' ? '已批准' : record.status === 'SUBMITTED' ? '已提交' : '草稿'}</Tag>{record.approvalLevel && <Tag>审批级别 {record.approvalLevel}</Tag>}</Space>
      <Descriptions size="small" column={{ xs: 1, sm: 2 }} items={[
        { key: 'report', label: '报告编号', children: reportPath ? <Link to={reportPath}>{record.reportNumber}</Link> : record.reportNumber || '—' },
        { key: 'version', label: '历史报告版本', children: record.eightDVersion },
        { key: 'submission', label: '提交', children: signature(record.submittedById, record.submittedAt) },
        { key: 'approval', label: '批准', children: signature(record.approvedById, record.approvedAt) },
        ...fields.map(([key, label]) => ({ key, label, children: <span className="customer-ledger-raw">{record[key] || '—'}</span> })),
        { key: 'checklist', label: '归档检查表', children: record.archiveChecklist?.join('、') || '—' },
      ]} />
      <AttachmentPanel resource={{ resourceType: 'CustomerComplaint', resourceId: complaintId }} fileIds={record.verificationEvidenceFileIds ?? []} readOnly />
    </> : <QmsLoading label="加载历史客诉 8D" />}
  </section>;
}
