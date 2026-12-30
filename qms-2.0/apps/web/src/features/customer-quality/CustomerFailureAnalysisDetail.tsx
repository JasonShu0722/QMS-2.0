import { Button, Tag, Typography } from 'antd';
import { useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useNavigationGuard } from '../../layouts/UnsavedChanges';
import { CustomerFollower, CustomerHistory } from './customer-ledger-detail';
import { CustomerComplaintFacts } from './CustomerComplaintFacts';
import { CustomerFailureMaterials } from './CustomerFailureMaterials';
import { CustomerLedgerMaintenance, type LedgerCapabilities } from './customer-ledger-maintenance';
import { CustomerLedgerSourceAttachments } from './customer-ledger-source-attachments';
import { LedgerSeverityLabel, analysisStatusLabel, scopedLedger, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';

function Section({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return <section className="process-quality-detail-section process-quality-registration" aria-label={title}>
    <header className="process-quality-registration-header"><Typography.Title level={5}>{title}</Typography.Title>{extra}</header>
    {children}
  </section>;
}

export function CustomerFailureAnalysisDetail({ record, permissions, stages, organizationId, onDenied, onSaved, refreshDetail, headerActions }: {
  record: LedgerDetail; permissions: string[]; stages: LedgerCapabilities['stages']; organizationId?: string;
  onDenied: (cause: unknown) => void; onSaved: (record: LedgerItem) => void;
  refreshDetail: () => Promise<LedgerDetail | undefined>; headerActions?: HTMLElement | null;
}) {
  const requestLeave = useNavigationGuard();
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const maintenance = record.maintenance;
  const archived = record.archived === true || record.legacyStatus === 'ARCHIVED';
  const canMaintain = !archived && stages.includes('ANALYSIS') && (record.status !== 'CLOSED' || permissions.includes('customer-quality:complaints:closed-edit'));
  const canEdit = canMaintain && record.faOpen === true;
  const original = scopedLedger('/app/customer-quality?complaintId=' + record.id, organizationId);
  if (!record.faNumber) return <Typography.Paragraph>尚未登记客诉解析。<Link to={original}>打开客诉台账</Link></Typography.Paragraph>;
  return <section className="process-quality-detail-sections customer-ledger-detail" aria-label="客诉解析详情">
    {headerActions && createPortal(<Link to={original}>打开客诉台账</Link>, headerActions)}
    <Section title="原单信息">
      <dl className="process-quality-registration-fields">
        <div><dt>客诉单号</dt><dd><Link to={original}>{record.complaintNumber}</Link></dd></div>
        <div><dt>FA 单号</dt><dd>{record.faNumber}</dd></div>
        <CustomerFollower record={record} organizationId={organizationId} onDenied={onDenied} onSaved={onSaved}
          allowed={!archived && !pending && permissions.includes('customer-quality:complaints:write') && (record.status !== 'CLOSED' || permissions.includes('customer-quality:complaints:closed-edit'))} />
        <CustomerComplaintFacts record={record} analysis />
        <div><dt>快递单号</dt><dd>{record.courierNumber ?? '—'}</dd></div>
        <div><dt>收件日期</dt><dd>{record.receivedOn ?? '—'}</dd></div>
      </dl>
    </Section>
    <Section title="解析信息" extra={canEdit ? <Button size="small" disabled={pending} onClick={() => requestLeave(() => setEditing(true))}>编辑客诉解析</Button> : !record.faOpen ? <Tag>未启动</Tag> : undefined}>
      <dl className="process-quality-registration-fields">
        <div><dt>解析状态</dt><dd><Tag>{analysisStatusLabel(record.analysisStatus)}</Tag></dd></div>
        <div><dt>FAE 解析人员</dt><dd>{maintenance?.analysisUserName ?? '—'}</dd></div>
        <div><dt>严重度</dt><dd><LedgerSeverityLabel value={record.severity} full /></dd></div>
        <div className="customer-ledger-detail-wide"><dt>旧件处置意见</dt><dd>{maintenance?.dispositionNote || '—'}</dd></div>
        <div><dt>要求完成日期</dt><dd>{maintenance?.analysisDueOn ?? '—'}</dd></div>
        <div><dt>解析完成日期</dt><dd>{maintenance?.analysisCompletedOn ?? '—'}</dd></div>
        <div><dt>PCBA 编号</dt><dd>{maintenance?.pcbaNumbers?.join('、') || maintenance?.pcbaNumber || '—'}</dd></div>
        <div className="customer-ledger-detail-wide"><dt>分析内容</dt><dd className="customer-ledger-raw">{maintenance?.analysisNotes ?? '—'}</dd></div>
      </dl>
    </Section>
    <Section title="失效物料"><CustomerFailureMaterials record={record} organizationId={organizationId}
      canEdit={canEdit && !pending} canLaunch={!archived && record.faOpen === true} onDenied={onDenied} onSaved={onSaved} refreshDetail={refreshDetail} /></Section>
    <CustomerLedgerSourceAttachments analysis recordId={record.id} organizationId={organizationId} readOnly={!canEdit || record.status === 'CLOSED'} onDenied={onDenied} onPendingChange={setPending} />
    <CustomerHistory record={record} organizationId={organizationId} />
    {editing && <CustomerLedgerMaintenance record={record} stage="ANALYSIS" analysisRecord organizationId={organizationId} allowed={canEdit}
      pending={pending} canDispatch={() => canEdit && !pending} onDenied={onDenied} onClose={() => setEditing(false)}
      onSaved={value => { setEditing(false); onSaved(value); }} refreshDetail={refreshDetail} />}
  </section>;
}
