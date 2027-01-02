import type { components } from '@qms/contracts';
import { Alert, Button, Input, Modal, Switch, Tooltip, Tag, Typography } from 'antd';
import { useCallback, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { BusinessPersonSelect } from '../../ui/BusinessPersonSelect';
import { DetailUpdateHistory } from '../../ui/DetailUpdateHistory';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { CustomerComplaintFacts } from './CustomerComplaintFacts';
import { CustomerLedgerEditor } from './customer-ledger-editor';
import { CustomerLedgerSourceAttachments } from './customer-ledger-source-attachments';
import { CustomerLedgerHandoff } from './customer-ledger-handoff';
import { CustomerLedgerMaintenance, maintenanceTitles, responsibilityLabel, type LedgerCapabilities, type MaintenanceStage } from './customer-ledger-maintenance';
import { closureBlock, progressLabel, analysisStatusLabel, customerAnalysisPath, followUpEngineerLabel, LedgerConflicts, LedgerError, ledgerBase, ledgerChanges, ledgerConflicts, LedgerSeverityLabel, scopedLedger, type LedgerConflict, type LedgerCandidate, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';
import { useCustomerLedgerWrite } from './customer-ledger-write';
import './customer-ledger-detail.css';

function fileEvent(note: string) {
  if (!note.startsWith('{')) return undefined;
  try {
    const data = JSON.parse(note);
    return ['FILE_ADDED', 'FILE_REMOVED'].includes(data?.operation) && typeof data.fileId === 'string' && /^[0-9a-f-]{36}$/i.test(data.fileId)
      ? { id: data.fileId as string, removed: data.operation === 'FILE_REMOVED', analysis: data.analysis === true } : undefined;
  } catch { return undefined; }
}

export function CustomerHistory({ record, organizationId }: { record: LedgerDetail; organizationId?: string }) {
  const removed = new Set(record.history.flatMap(entry => {
    const file = fileEvent(entry.note);
    return file?.removed ? [file.id] : [];
  }));
  return <DetailUpdateHistory key={record.id} label="客诉更新记录" entries={record.history.filter(entry => entry.content !== '').map(entry => {
    const content = ledgerHistoryContent(entry);
    const links = record.analysisReferences?.filter(ref => content.includes(ref.number)) ?? [];
    const file = fileEvent(entry.note);
    const showFile = file && !removed.has(file.id);
    return { id: entry.id, occurredAt: entry.createdAt, actorName: entry.actorName,
      ...(links.length || showFile ? { summary: content.split(' · ')[0], content: <>{content.split(' · ').slice(1).join(' · ')}
        {showFile && <AttachmentPanel heading={null} readOnly resource={{ resourceType: file.analysis ? 'CustomerComplaintFailureAnalysis' : 'CustomerComplaint', resourceId: record.id }} fileIds={[file.id]} zoomablePreview />}
        <div>{links.map(ref => <Link key={ref.id} to={scopedLedger('/app/material-analysis?id=' + ref.id, organizationId)}>{ref.number} </Link>)}</div></> } : { content }) };
  })} />;
}

export function CustomerFollower({ record, organizationId, allowed, onDenied, onSaved }: {
  record: LedgerDetail; organizationId?: string; allowed: boolean; onDenied: (cause: unknown) => void; onSaved: (value: LedgerItem) => void;
}) {
  const writer = useCustomerLedgerWrite(onDenied);
  const guard = useNavigationGuard();
  const [draft, setDraft] = useState<{ id: string | null; version: number }>();
  const [error, setError] = useState<unknown>();
  const live = useRef(allowed); live.current = allowed;
  useNavigationBusy(writer.busy);
  useUnsavedChanges(writer.uncertain || !!draft && draft.id !== (record.followerUserId ?? null));
  async function save() {
    if (!draft || !live.current || writer.busy) return;
    try {
      const saved = await writer.write<LedgerItem>(ledgerBase + '/' + record.id + '/maintenance', {
        expectedVersion: draft.version, organizationId, stage: 'FOLLOWER', followerUserId: draft.id,
      }, 'PUT', () => live.current);
      setDraft(undefined); onSaved(saved);
    } catch (cause) { if (!writer.signal().aborted) setError(cause); }
  }
  return <div><dt>当前跟进人</dt><dd>{record.followerUserName || '未分配'}{' '}
    {allowed && <Button size="small" onClick={() => guard(() => { setError(undefined); setDraft({ id: record.followerUserId ?? null, version: record.version }); })}>调整当前跟进人</Button>}
    {draft && <Modal open title="调整当前跟进人" okText={writer.uncertain ? '核对并重试原请求' : '保存'} cancelText="取消" onCancel={() => !writer.busy && guard(() => { writer.discard(); setDraft(undefined); }, true)}
      confirmLoading={writer.busy} okButtonProps={{ disabled: !allowed || draft.id === (record.followerUserId ?? null) }} onOk={() => void save()}>
      <LedgerError cause={error} />
      <BusinessPersonSelect label="当前跟进人" role="FOLLOWER" organizationId={organizationId} disabled={writer.busy || writer.uncertain || !allowed}
        value={draft.id} displayName={record.followerUserName} onChange={id => setDraft({ ...draft, id })} />
    </Modal>}
  </dd></div>;
}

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
  const [returned, setReturned] = useState('');
  const [required, setRequired] = useState(false);
  const [courier, setCourier] = useState(''); const [received, setReceived] = useState(''); const [note, setNote] = useState('');
  const [version, setVersion] = useState<number | undefined>(record.version);
  const [receivingBaseline, setReceivingBaseline] = useState({ courierNumber: record.courierNumber ?? '', receivedOn: record.receivedOn ?? '', returnedOn: record.maintenance?.returnedOn ?? '', returnRequired: record.returnRequired ?? false });
  const [conflicts, setConflicts] = useState<LedgerConflict[]>([]); const [confirmed, setConfirmed] = useState(false);
  const [dirty, setDirty] = useState(false); const [error, setError] = useState<unknown>(); const [conflict, setConflict] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [faError, setFaError] = useState<unknown>();
  const [faDraft, setFaDraft] = useState<{ expectedVersion: number; faOpen: boolean; analysisUserId?: string | null; analysisDueOn?: string | null; confirmStop?: boolean }>();
  const [faAttempt, setFaAttempt] = useState<typeof faDraft>();
  const [sourcePending, setSourcePending] = useState(false);
  const sourcePendingRef = useRef(false);
  const sourceChanged = useCallback((pending: boolean) => { sourcePendingRef.current = pending; setSourcePending(pending); }, []);
  const writer = useCustomerLedgerWrite(onDenied);
  const faWriter = useCustomerLedgerWrite(onDenied);
  const requestLeave = useNavigationGuard();
  useUnsavedChanges(dirty || writer.uncertain || faWriter.uncertain || !!faDraft?.faOpen && (faDraft.analysisUserId !== (record.analysisUserId ?? record.maintenance?.analysisUserId) || faDraft.analysisDueOn !== (record.analysisDueOn ?? record.maintenance?.analysisDueOn))); useNavigationBusy(writer.busy || faWriter.busy || refreshing);
  const archived = record.archived === true || record.legacyStatus === 'ARCHIVED';
  const featureWrite = permissions.includes('customer-quality:complaints:write');
  const assigned = candidates.find(candidate => candidate.userId === record.qualityEngineerId);
  const corresponding = !!userId && record.qualityEngineerId === userId && (!!assigned || !!record.qualityEngineerName) && !record.warnings.some(warning => warning.code === 'ENGINEER_NO_LONGER_ELIGIBLE');
  const candidateOptions = record.stage === 'NEW_PRODUCT' ? candidates.filter(candidate => candidate.projectQualified !== false) : candidates;
  const canEdit = !archived && featureWrite && (stages?.includes('REGISTRATION') ?? true) && (corresponding || (!record.qualityEngineerId && record.registeredByUserId === userId && record.status !== 'CLOSED')) && (record.status !== 'CLOSED' || permissions.includes('customer-quality:complaints:closed-edit'));
  const canReceive = !archived && featureWrite && (stages?.includes('DISPOSITION') ?? true) && !!userId && (corresponding || record.registeredByUserId === userId);
  const blocked = closureBlock(record);
  const canClose = !archived && featureWrite && (stages?.includes('CLOSURE') ?? true) && corresponding && permissions.includes('customer-quality:complaints:close');
  const allowed = (stage: MaintenanceStage) => !archived && !!stages?.includes(stage) && (record.status !== 'CLOSED' || permissions.includes('customer-quality:complaints:closed-edit'));
  const canToggleFa = canEdit && allowed('ANALYSIS') && !editing && !maintenanceStage && !action;
  const maintenance = record.maintenance;
  const faPath = scopedLedger(customerAnalysisPath + '?complaintId=' + record.id, organizationId);
  const canEditReturns = canReceive && (record.status !== 'CLOSED' || permissions.includes('customer-quality:complaints:closed-edit'));
  const returnEdited = returned !== receivingBaseline.returnedOn || required !== receivingBaseline.returnRequired;
  const actionAllowed = action === 'receiving' ? canReceive && (!returnEdited || canEditReturns) : canClose && !blocked;
  const maintenanceAllowed = !!maintenanceStage && allowed(maintenanceStage);
  const live = useRef({ canEdit, canToggleFa, actionAllowed, maintenanceAllowed });
  live.current = { canEdit, canToggleFa, actionAllowed, maintenanceAllowed };
  const closer = record.closedByUserId && (record.closedByName ?? record.history.find(entry => entry.actorUserId === record.closedByUserId && entry.actorName)?.actorName
    ?? candidates.find(candidate => candidate.userId === record.closedByUserId)?.fullName ?? '姓名不可用');
  const conflictPending = !!conflicts.length && !confirmed;
  function start(next: NonNullable<typeof action>) {
    requestLeave(() => { writer.discard(); setAction(next); setReturned(record.maintenance?.returnedOn ?? ''); setRequired(record.returnRequired ?? false); setVersion(record.version); setCourier(record.courierNumber ?? ''); setReceived(record.receivedOn ?? ''); setReceivingBaseline({ courierNumber: record.courierNumber ?? '', receivedOn: record.receivedOn ?? '', returnedOn: record.maintenance?.returnedOn ?? '', returnRequired: record.returnRequired ?? false }); setConflicts([]); setConfirmed(false); setNote(''); setError(undefined); setConflict(false); setDirty(false); });
  }
  function closeAction() { if (!writer.busy && !refreshing) requestLeave(() => { writer.discard(); setAction(undefined); setDirty(false); }, true); }
  async function refreshVersion() {
    setRefreshing(true);
    try {
      const latest = await refreshDetail();
      if (latest && !writer.signal().aborted) {
        if (action === 'receiving') {
          const local = { courierNumber: courier, receivedOn: received, returnedOn: returned, returnRequired: required };
          const fresh = { returnedOn: latest.maintenance?.returnedOn ?? '', returnRequired: latest.returnRequired ?? false, courierNumber: latest.courierNumber ?? '', receivedOn: latest.receivedOn ?? '' };
          const rebased = { ...fresh, ...ledgerChanges(receivingBaseline, local) };
          setConflicts(ledgerConflicts(receivingBaseline, local, fresh)); setConfirmed(false);
          setCourier(rebased.courierNumber); setReceived(rebased.receivedOn); setReturned(rebased.returnedOn); setRequired(rebased.returnRequired); setReceivingBaseline(fresh);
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
      const changes = ledgerChanges(receivingBaseline, { courierNumber: courier, receivedOn: received, returnedOn: returned, returnRequired: required });
      const value = action === 'receiving'
        ? await writer.write<LedgerItem>(`${ledgerBase}/${record.id}/receiving`, { organizationId, expectedVersion: version, ...('courierNumber' in changes ? { courierNumber: courier || null } : {}), ...('returnedOn' in changes ? { returnedOn: returned || null } : {}), ...('returnRequired' in changes ? { returnRequired: required } : {}), ...('receivedOn' in changes ? { receivedOn: received || null } : {}) }, 'PUT', () => live.current.actionAllowed)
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
      setFaAttempt(undefined); setFaDraft(undefined);
      onSaved(value);
    } catch (cause) {
      if (faWriter.signal().aborted) return;
      if (faWriter.isUncertain()) setFaDraft(undefined);
      setFaError(cause);
      if (cause instanceof ApiError && cause.code === 'CONCURRENCY_CONFLICT') {
        setFaAttempt(undefined); setFaDraft(undefined);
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
        <div><dt>严重度</dt><dd><LedgerSeverityLabel value={record.severity} full /></dd></div>
        <div><dt>是否启动客诉解析</dt><dd><Switch aria-label="是否启动客诉解析" checked={record.faOpen === true}
          loading={faWriter.busy || refreshing && !action} disabled={!canToggleFa || writer.busy || faWriter.uncertain || sourcePending}
          onChange={faOpen => requestLeave(() => {
            setFaError(undefined);
            const attempt = { expectedVersion: record.version, faOpen };
            const analysisUserId = record.analysisUserId ?? maintenance?.analysisUserId;
            const analysisDueOn = record.analysisDueOn ?? maintenance?.analysisDueOn;
            if (faOpen && (!analysisUserId || !analysisDueOn)) setFaDraft({ ...attempt, analysisUserId, analysisDueOn });
            else if (!faOpen && record.hasAnalysisContent) setFaDraft({ ...attempt, confirmStop: true });
            else void saveFa(attempt);
          })} /></dd></div>
        <CustomerFollower record={record} organizationId={organizationId} allowed={!archived && featureWrite && !sourcePending && (record.status !== 'CLOSED' || permissions.includes('customer-quality:complaints:closed-edit'))} onDenied={onDenied} onSaved={onSaved} />
        <div><dt>客诉责任工程师</dt><dd>
          {followUpEngineerLabel(record, candidates)}{' '}
          <CustomerLedgerHandoff record={record} candidates={candidateOptions} permissions={permissions} organizationId={organizationId}
            readOnly={faWriter.uncertain} sourcePending={sourcePending} canDispatch={() => !sourcePendingRef.current} onDenied={onDenied} onSaved={onSaved} refreshDetail={refreshDetail} />
        </dd></div>
        <CustomerComplaintFacts record={record} />
      </dl>
      {faDraft && <Modal open title={faDraft.faOpen ? '启动客诉解析' : '确认停用客诉解析'} okText={faDraft.faOpen ? '启动' : '确认停用'} cancelText="取消"
        confirmLoading={faWriter.busy} onCancel={() => !faWriter.busy && requestLeave(() => { setFaDraft(undefined); setFaError(undefined); }, true)} onOk={() => void saveFa(faDraft)} okButtonProps={{ disabled: !canToggleFa || faDraft.faOpen && (!faDraft.analysisUserId || !faDraft.analysisDueOn) }}>
        <LedgerError cause={faError} />
        {faDraft.faOpen ? <div className="customer-ledger-form"><div className="customer-ledger-reference"><span>FAE 解析人员 *</span>
          <BusinessPersonSelect label="FAE 解析人员" role="FAE" organizationId={organizationId} disabled={faWriter.busy} value={faDraft.analysisUserId} displayName={record.analysisUserName} onChange={id => setFaDraft({ ...faDraft, analysisUserId: id })} /></div>
          <label>要求完成日期 *<Input aria-label="要求完成日期" type="date" disabled={faWriter.busy} value={faDraft.analysisDueOn ?? ''} onChange={event => setFaDraft({ ...faDraft, analysisDueOn: event.target.value })} /></label></div>
          : <p>已有分析内容。确认停用 {record.faNumber} 并保留原解析记录？</p>}
      </Modal>}
      {!faDraft && <LedgerError cause={faError} />}
      {faWriter.uncertain && faAttempt ? <Alert type="warning" title="开关保存结果未知。请核对并重试原请求。"
        action={<Button disabled={!canToggleFa || sourcePending} loading={faWriter.busy} onClick={() => void saveFa(faAttempt)}>核对并重试开关</Button>} /> : null}
      <CustomerLedgerSourceAttachments recordId={record.id} organizationId={organizationId} readOnly={!canEdit} onDenied={onDenied} onPendingChange={sourceChanged} />
    </DetailSection>
    <DetailSection title="旧件物流跟进" extra={canReceive ? <Button size="small" aria-label="维护收件" onClick={() => start('receiving')}>维护收件</Button> : null}>
      <dl className="process-quality-registration-fields">
        <div><dt>是否涉及退件</dt><dd>{record.returnRequired ? '是' : '否'}</dd></div>
        <div><dt>故障件退库日期</dt><dd>{maintenance?.returnedOn ?? '—'}</dd></div>
        <div><dt>快递单号</dt><dd>{record.courierNumber ?? '未填写'}</dd></div>
        <div><dt>收件日期</dt><dd>{record.receivedOn ?? '未填写'}</dd></div>
      </dl>
    </DetailSection>
    <DetailSection title={maintenanceTitles.ANALYSIS} extra={<>{editStage('ANALYSIS')}{record.faNumber && <Link to={faPath}>查看客诉解析</Link>}</>}>
      <dl className="process-quality-registration-fields">
        <div className="customer-ledger-detail-wide"><dt>旧件处置意见</dt><dd className="customer-ledger-raw">{maintenance?.dispositionNote ?? '—'}</dd></div>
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
        <div className="customer-ledger-detail-wide"><dt>旧件处置方案</dt><dd className="customer-ledger-raw">{maintenance?.dispositionPlan ?? '—'}</dd></div>
      </dl>
    </DetailSection>
    <DetailSection title="关闭跟进" extra={canClose ? <Tooltip title={blocked || undefined} trigger={['hover', 'focus']}><span tabIndex={blocked ? 0 : undefined}><Button disabled={!!blocked} size="small" aria-label={record.status === 'CLOSED' ? '恢复跟进' : '关闭台账'} onClick={() => start(record.status === 'CLOSED' ? 'reopen' : 'close')}>{record.status === 'CLOSED' ? '恢复跟进' : '关闭台账'}</Button></span></Tooltip> : null}>
      <dl className="process-quality-registration-fields">
        <div><dt>台账状态</dt><dd><Tag>{progressLabel(record)}</Tag></dd></div>
        <div><dt>关闭时间</dt><dd>{record.closedAt ?? '未关闭'}</dd></div>
        <div><dt>关闭人</dt><dd>{closer || '—'}</dd></div>
        <div className="customer-ledger-detail-wide"><dt>调查结论 / 关闭结果</dt><dd className="customer-ledger-raw">{record.closureNote ?? '未填写'}</dd></div>
      </dl>
    </DetailSection>
    <CustomerHistory record={record} organizationId={organizationId} />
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
        {action === 'receiving' ? <><label><span>是否涉及退件</span><Switch aria-label="是否涉及退件" checked={required} disabled={!canEditReturns || !actionAllowed || writer.busy || writer.uncertain || refreshing} onChange={value => { setRequired(value); setConfirmed(false); setDirty(true); }} /></label>
          {record.receivedOn && required !== record.returnRequired && <Alert type="warning" title="已有收件记录，调整后将保留原收件日期。" />}
          <label><span>故障件退库日期</span><Input aria-label="故障件退库日期" type="date" disabled={!canEditReturns} value={returned} onChange={event => { setReturned(event.target.value); setConfirmed(false); setDirty(true); }} /></label>
          <label><span>快递单号</span><Input aria-label="快递单号" value={courier} onChange={event => { setCourier(event.target.value); setConfirmed(false); setDirty(true); }} /></label><label><span>收件日期</span><Input aria-label="收件日期" type="date" value={received} onChange={event => { setReceived(event.target.value); setConfirmed(false); setDirty(true); }} /></label></> : <label className="customer-ledger-form-wide"><span>{action === 'close' ? '调查结论 / 关闭结果' : '恢复原因'}</span><Input.TextArea aria-label={action === 'close' ? '调查结论 / 关闭结果' : '恢复原因'} rows={4} value={note} onChange={event => { setNote(event.target.value); setDirty(true); }} /></label>}
      </fieldset>
    </Modal>
  </section>;
}
