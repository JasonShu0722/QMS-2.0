import type { components } from '@qms/contracts';
import { Alert, Button, Input, Modal, Switch, Tag, Typography } from 'antd';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { CustomerComplaintFacts } from './CustomerComplaintFacts';
import { CustomerLedgerEditor } from './customer-ledger-editor';
import { CustomerLedgerSourceAttachments } from './customer-ledger-source-attachments';
import { CustomerLedgerHandoff } from './customer-ledger-handoff';
import { CustomerLedgerMaintenance, maintenanceTitles, responsibilityLabel, type LedgerCapabilities, type MaintenanceStage } from './customer-ledger-maintenance';
import { analysisStatusLabel, customerAnalysisPath, followUpEngineerLabel, LedgerConflicts, LedgerError, ledgerBase, ledgerChanges, ledgerConflicts, scopedLedger, type LedgerConflict, type LedgerCandidate, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';
import { useCustomerLedgerWrite } from './customer-ledger-write';
import './customer-ledger-detail.css';

const historyTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Shanghai' });

function ledgerHistoryContent(entry: LedgerDetail['history'][number]) {
  if (entry.content) return entry.content;
  return entry.note && !['{', '['].includes(entry.note.trim()[0] ?? '') ? entry.note : '更新客诉记录';
}

function DetailSection({ title, extra, children }: { title: string; extra?: ReactNode; children: ReactNode }) {
  return <section className="process-quality-detail-section process-quality-registration" aria-label={title}>
    <header className="process-quality-registration-header"><Typography.Title level={5}>{title}</Typography.Title>{extra}</header>
    {children}
  </section>;
}

export function CustomerLedgerDetail({ record, candidates, customers = [], userId, permissions, stages, organizationId, onDenied, onSaved, refreshDetail, headerActions }: {
  record: LedgerDetail; candidates: LedgerCandidate[]; userId?: string; permissions: string[]; organizationId?: string;
  stages?: LedgerCapabilities['stages'];
  customers?: components['schemas']['CustomerMasterDto'][];
  onDenied: (cause: unknown) => void; onSaved: (record: LedgerItem) => void; refreshDetail: () => Promise<LedgerDetail | undefined>;
  headerActions?: HTMLElement | null;
}) {
  const [editing, setEditing] = useState(false);
  const [maintenanceStage, setMaintenanceStage] = useState<MaintenanceStage>();
  const [action, setAction] = useState<'receiving' | 'close' | 'reopen'>();
  const [courier, setCourier] = useState(''); const [received, setReceived] = useState(''); const [note, setNote] = useState('');
  const [version, setVersion] = useState<number | undefined>(record.version);
  const [receivingBaseline, setReceivingBaseline] = useState({ courierNumber: record.courierNumber ?? '', receivedOn: record.receivedOn ?? '' });
  const [conflicts, setConflicts] = useState<LedgerConflict[]>([]); const [confirmed, setConfirmed] = useState(false);
  const [dirty, setDirty] = useState(false); const [error, setError] = useState<unknown>(); const [conflict, setConflict] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [faError, setFaError] = useState<unknown>();
  const [faAttempt, setFaAttempt] = useState<{ expectedVersion: number; faOpen: boolean }>();
  const [sourcePending, setSourcePending] = useState(false);
  const sourcePendingRef = useRef(false);
  const sourceChanged = useCallback((pending: boolean) => { sourcePendingRef.current = pending; setSourcePending(pending); }, []);
  const writer = useCustomerLedgerWrite(onDenied);
  const faWriter = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  useUnsavedChanges(dirty || writer.uncertain || faWriter.uncertain); useNavigationBusy(writer.busy || faWriter.busy || refreshing);
  const archived = record.archived === true || record.legacyStatus === 'ARCHIVED';
  const featureWrite = permissions.includes('customer-quality:complaints:write');
  const assigned = candidates.find(candidate => candidate.assignmentId === record.qualityEngineerAssignmentId && candidate.userId === record.qualityEngineerId);
  const corresponding = !!userId && record.qualityEngineerId === userId && !!assigned && !record.warnings.some(warning => warning.code === 'ENGINEER_NO_LONGER_ELIGIBLE');
  const candidateOptions = record.stage === 'NEW_PRODUCT' ? candidates.filter(candidate => candidate.projectQualified !== false) : candidates;
  const canEdit = !archived && featureWrite && (stages?.includes('REGISTRATION') ?? true) && (corresponding || (!record.qualityEngineerId && record.registeredByUserId === userId && record.status !== 'CLOSED')) && (record.status !== 'CLOSED' || permissions.includes('customer-quality:complaints:closed-edit'));
  const canReceive = !archived && featureWrite && (stages?.includes('DISPOSITION') ?? true) && !!userId && (corresponding || record.registeredByUserId === userId);
  const canClose = !archived && featureWrite && (stages?.includes('CLOSURE') ?? true) && corresponding && permissions.includes('customer-quality:complaints:close');
  const allowed = (stage: MaintenanceStage) => !archived && !!stages?.includes(stage) && (record.status !== 'CLOSED' || permissions.includes('customer-quality:complaints:closed-edit'));
  const canToggleFa = canEdit && allowed('ANALYSIS') && !editing && !maintenanceStage && !action;
  const maintenance = record.maintenance;
  const faPath = scopedLedger(customerAnalysisPath + '?complaintId=' + record.id, organizationId);
  const actionAllowed = action === 'receiving' ? canReceive : canClose;
  const maintenanceAllowed = !!maintenanceStage && allowed(maintenanceStage);
  const live = useRef({ canEdit, canToggleFa, actionAllowed, maintenanceAllowed });
  live.current = { canEdit, canToggleFa, actionAllowed, maintenanceAllowed };
  const closer = record.closedByUserId && (record.history.find(entry => entry.actorUserId === record.closedByUserId && entry.actorName)?.actorName
    ?? candidates.find(candidate => candidate.userId === record.closedByUserId)?.fullName ?? '姓名不可用');
  const conflictPending = !!conflicts.length && !confirmed;
  function start(next: NonNullable<typeof action>) {
    requestLeave(() => { writer.discard(); setAction(next); setVersion(record.version); setCourier(record.courierNumber ?? ''); setReceived(record.receivedOn ?? ''); setReceivingBaseline({ courierNumber: record.courierNumber ?? '', receivedOn: record.receivedOn ?? '' }); setConflicts([]); setConfirmed(false); setNote(''); setError(undefined); setConflict(false); setDirty(false); });
  }
  function closeAction() { if (!writer.busy && !refreshing) requestLeave(() => { writer.discard(); setAction(undefined); setDirty(false); }, true); }
  async function refreshVersion() {
    setRefreshing(true);
    try {
      const latest = await refreshDetail();
      if (latest && !writer.signal().aborted) {
        if (action === 'receiving') {
          const local = { courierNumber: courier, receivedOn: received };
          const fresh = { courierNumber: latest.courierNumber ?? '', receivedOn: latest.receivedOn ?? '' };
          const rebased = { ...fresh, ...ledgerChanges(receivingBaseline, local) };
          setConflicts(ledgerConflicts(receivingBaseline, local, fresh)); setConfirmed(false);
          setCourier(rebased.courierNumber); setReceived(rebased.receivedOn); setReceivingBaseline(fresh);
        }
        setVersion(latest.version); setConflict(true);
      }
    }
    catch (refreshError) { if (!writer.signal().aborted) setError(refreshError); }
    finally { if (!writer.signal().aborted) setRefreshing(false); }
  }
  async function saveAction() {
    if (!action || !live.current.actionAllowed || writer.busy || refreshing || conflictPending || version === undefined || (action !== 'receiving' && (!note.trim() || sourcePendingRef.current))) return;
    setError(undefined);
    try {
      const changes = ledgerChanges(receivingBaseline, { courierNumber: courier, receivedOn: received });
      const value = action === 'receiving'
        ? await writer.write<LedgerItem>(`${ledgerBase}/${record.id}/receiving`, { organizationId, expectedVersion: version, ...('courierNumber' in changes ? { courierNumber: courier || null } : {}), ...('receivedOn' in changes ? { receivedOn: received || null } : {}) }, 'PUT', () => live.current.actionAllowed)
        : await writer.write<LedgerItem>(`${ledgerBase}/${record.id}/${action}`, { organizationId, expectedVersion: version, note }, 'POST', () => live.current.actionAllowed && !sourcePendingRef.current);
      setDirty(false); setAction(undefined); onSaved(value);
    } catch (cause) {
      if (writer.signal().aborted) return;
      setError(cause);
      if (cause instanceof ApiError && cause.status === 409) {
        setVersion(undefined); await refreshVersion();
      }
    }
  }
  function editStage(stage: MaintenanceStage) {
    return allowed(stage) ? <Button size="small" onClick={() => requestLeave(() => setMaintenanceStage(stage))}>编辑{maintenanceTitles[stage]}</Button> : null;
  }
  async function saveFa(attempt: NonNullable<typeof faAttempt>) {
    if (!live.current.canToggleFa || sourcePendingRef.current || faWriter.busy || refreshing) return;
    setFaError(undefined);
    setFaAttempt(attempt);
    try {
      const value = await faWriter.write<LedgerItem>(`${ledgerBase}/${record.id}`, { organizationId, fields: {}, ...attempt }, 'PUT', () => live.current.canToggleFa && !sourcePendingRef.current);
      setFaAttempt(undefined);
      onSaved(value);
    } catch (cause) {
      if (faWriter.signal().aborted) return;
      setFaError(cause);
      if (cause instanceof ApiError && cause.status === 409) {
        setFaAttempt(undefined);
        setRefreshing(true);
        try {
          const latest = await refreshDetail();
          if (latest && !faWriter.signal().aborted) setFaError(new Error('客诉记录已更新，请核对开关后重试。'));
        } catch (refreshError) { if (!faWriter.signal().aborted) setFaError(refreshError); }
        finally { if (!faWriter.signal().aborted) setRefreshing(false); }
      }
    }
  }
  return <section className="process-quality-detail-sections customer-ledger-detail" aria-label="客诉详情">
    {canEdit && headerActions ? createPortal(
      <Button size="small" aria-label="编辑登记" onClick={() => requestLeave(() => { writer.discard(); setAction(undefined); setDirty(false); setEditing(true); })}>编辑登记</Button>,
      headerActions,
    ) : null}
    <DetailSection title="基本信息">
      <dl className="process-quality-registration-fields">
        <div><dt>客诉单号</dt><dd>{record.complaintNumber}</dd></div>
        <div><dt>是否启动客诉解析</dt><dd><Switch aria-label="是否启动客诉解析" checked={record.faOpen === true}
          loading={faWriter.busy || refreshing && !action} disabled={!canToggleFa || writer.busy || faWriter.uncertain || sourcePending}
          onChange={faOpen => requestLeave(() => { void saveFa({ expectedVersion: record.version, faOpen }); })} /></dd></div>
        <div><dt>跟进工程师</dt><dd>
          {followUpEngineerLabel(record, candidates)}{' '}
          <CustomerLedgerHandoff record={record} candidates={candidateOptions} permissions={permissions} organizationId={organizationId}
            readOnly={faWriter.uncertain} sourcePending={sourcePending} canDispatch={() => !sourcePendingRef.current} onDenied={onDenied} onSaved={onSaved} refreshDetail={refreshDetail} />
        </dd></div>
        <CustomerComplaintFacts record={record} />
      </dl>
      <LedgerError cause={faError} />
      {faWriter.uncertain && faAttempt ? <Alert type="warning" title="开关保存结果未知。请核对并重试原请求。"
        action={<Button disabled={!canToggleFa || sourcePending} loading={faWriter.busy} onClick={() => void saveFa(faAttempt)}>核对并重试开关</Button>} /> : null}
      <CustomerLedgerSourceAttachments recordId={record.id} organizationId={organizationId} readOnly={!canEdit} onDenied={onDenied} onPendingChange={sourceChanged} />
    </DetailSection>
    <DetailSection title="旧件物流跟进" extra={canReceive ? <Button size="small" aria-label="维护收件" onClick={() => start('receiving')}>维护收件</Button> : null}>
      <dl className="process-quality-registration-fields">
        <div><dt>快递单号</dt><dd>{record.courierNumber ?? '未填写'}</dd></div>
        <div><dt>收件日期</dt><dd>{record.receivedOn ?? '未填写'}</dd></div>
      </dl>
    </DetailSection>
    <DetailSection title={maintenanceTitles.ANALYSIS} extra={record.faNumber && <Link to={faPath}>查看客诉解析</Link>}>
      <dl className="process-quality-registration-fields">
        <div><dt>FA 单号</dt><dd>{record.faNumber ?? '—'}</dd></div>
        <div><dt>客诉解析状态</dt><dd>{record.faNumber ? analysisStatusLabel(record.analysisStatus) : '未登记'}</dd></div>
      </dl>
    </DetailSection>
    <DetailSection title={maintenanceTitles.RESPONSIBILITY} extra={editStage('RESPONSIBILITY')}>
      <dl className="process-quality-registration-fields">
        <div><dt>责任类型</dt><dd>{responsibilityLabel(record.responsibilityCategory)}</dd></div>
        <div><dt>责任部门</dt><dd>{maintenance?.responsibleDepartmentName ?? '—'}</dd></div>
        {record.normalized.investigation ? <div className="customer-ledger-detail-wide"><dt>调查情况</dt><dd className="customer-ledger-raw">{record.normalized.investigation}</dd></div> : null}
      </dl>
    </DetailSection>
    <DetailSection title={maintenanceTitles.DISPOSITION} extra={editStage('DISPOSITION')}>
      <dl className="process-quality-registration-fields">
        <div className="customer-ledger-detail-wide"><dt>旧件处置意见</dt><dd className="customer-ledger-raw">{maintenance?.dispositionNote ?? '—'}</dd></div>
        <div className="customer-ledger-detail-wide"><dt>旧件处置方案</dt><dd className="customer-ledger-raw">{maintenance?.dispositionPlan ?? '—'}</dd></div>
        <div><dt>故障件退库日期</dt><dd>{maintenance?.returnedOn ?? '—'}</dd></div>
      </dl>
    </DetailSection>
    <DetailSection title="关闭跟进" extra={canClose ? <Button size="small" aria-label={record.status === 'CLOSED' ? '恢复跟进' : '关闭台账'} onClick={() => start(record.status === 'CLOSED' ? 'reopen' : 'close')}>{record.status === 'CLOSED' ? '恢复跟进' : '关闭台账'}</Button> : null}>
      <dl className="process-quality-registration-fields">
        <div><dt>台账状态</dt><dd><Tag>{record.status === 'CLOSED' ? '已关闭' : '跟进中'}</Tag></dd></div>
        <div><dt>关闭时间</dt><dd>{record.closedAt ?? '未关闭'}</dd></div>
        <div><dt>关闭人</dt><dd>{closer || '—'}</dd></div>
        <div className="customer-ledger-detail-wide"><dt>调查结论 / 关闭结果</dt><dd className="customer-ledger-raw">{record.closureNote ?? '未填写'}</dd></div>
      </dl>
    </DetailSection>
    <section className="process-quality-detail-section" aria-label="客诉更新记录">
      <Typography.Title level={5}>更新记录</Typography.Title>
      <table className="process-quality-update-records" aria-label="更新记录">
        <thead><tr><th scope="col">时间</th><th scope="col">更新内容</th><th scope="col">更新人</th></tr></thead>
        <tbody>{record.history.some(entry => entry.content !== '') ? record.history.filter(entry => entry.content !== '').map(entry => <tr key={entry.id}>
          <td><time dateTime={entry.createdAt}>{Number.isFinite(Date.parse(entry.createdAt)) ? historyTime.format(new Date(entry.createdAt)) : '—'}</time></td>
          <td>{ledgerHistoryContent(entry)}</td><td>{entry.actorName ?? '—'}</td>
        </tr>) : <tr><td colSpan={3}>暂无更新记录</td></tr>}</tbody>
      </table>
    </section>
    {editing && !archived ? <CustomerLedgerEditor record={record} organizationId={organizationId} customers={customers} canInvestigate={corresponding} sourcePending={sourcePending} canDispatch={() => live.current.canEdit && !sourcePendingRef.current} onDenied={onDenied} onSaved={value => { setEditing(false); onSaved(value); }} onClose={() => setEditing(false)} refreshDetail={refreshDetail} /> : null}
    {maintenanceStage ? <CustomerLedgerMaintenance key={maintenanceStage} record={record} stage={maintenanceStage} organizationId={organizationId} allowed={maintenanceAllowed}
      pending={false} canDispatch={() => live.current.maintenanceAllowed}
      onClose={() => setMaintenanceStage(undefined)} onDenied={onDenied} onSaved={value => { setMaintenanceStage(undefined); onSaved(value); }} refreshDetail={refreshDetail} /> : null}
    <Modal open={!!action} title={action === 'receiving' ? '维护收件' : action === 'close' ? '关闭台账' : '恢复跟进'} onCancel={closeAction} closable={!writer.busy} keyboard={!writer.busy} mask={{ closable: !writer.busy }} footer={<div className="qms-dialog-actions"><Button disabled={writer.busy || refreshing} onClick={closeAction}>取消</Button><Button aria-label="保存台账动作" type="primary" loading={writer.busy} disabled={!actionAllowed || refreshing || conflictPending || version === undefined || action !== 'receiving' && (!note.trim() || sourcePending)} onClick={() => void saveAction()}>{writer.uncertain ? '核对并重试原请求' : '保存'}</Button></div>}>
      <LedgerError cause={error} />{conflict ? <Alert type="warning" title="已刷新服务器版本，草稿保留；请核对后重新保存。" /> : null}
      <LedgerConflicts conflicts={conflicts} confirmed={confirmed} onConfirm={setConfirmed} disabled={writer.busy || writer.uncertain || refreshing} />
      {version === undefined ? <Button onClick={() => void refreshVersion()} loading={refreshing}>重试读取最新版本</Button> : null}
      {writer.uncertain ? <Alert type="warning" title="保存结果未知，输入已锁定，重试原请求以核对结果。取消并确认放弃仅清除本地请求，不会撤销服务端已执行的操作；请刷新核对最新记录，后续保存仍受版本校验保护。" /> : null}
      <fieldset className="customer-ledger-form" disabled={!actionAllowed || writer.busy || writer.uncertain || refreshing}>
        {action === 'receiving' ? <><label><span>快递单号</span><Input aria-label="快递单号" value={courier} onChange={event => { setCourier(event.target.value); setConfirmed(false); setDirty(true); }} /></label><label><span>收件日期</span><Input aria-label="收件日期" type="date" value={received} onChange={event => { setReceived(event.target.value); setConfirmed(false); setDirty(true); }} /></label></> : <label className="customer-ledger-form-wide"><span>{action === 'close' ? '调查结论 / 关闭结果' : '恢复原因'}</span><Input.TextArea aria-label={action === 'close' ? '调查结论 / 关闭结果' : '恢复原因'} rows={4} value={note} onChange={event => { setNote(event.target.value); setDirty(true); }} /></label>}
      </fieldset>
    </Modal>
  </section>;
}
