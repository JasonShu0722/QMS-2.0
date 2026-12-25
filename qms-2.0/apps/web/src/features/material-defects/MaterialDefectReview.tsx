import type { components } from '@qms/contracts';
import { Alert, Button, Descriptions, Space, Spin } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { apiRequest } from '../../api/client';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { CustomerLedgerDetail } from '../customer-quality/customer-ledger-detail';
import { ledgerBase, scopedLedger, type LedgerDetail } from '../customer-quality/customer-ledger-ui';
import { boardLabels, dispositionLabels, materialEntryLabel, ProcessDefectBoardDialog, type MaintenanceTarget } from '../process-quality/ProcessDefectBoardDialog';
import { categoryLabels } from '../process-quality/process-ledger';
import { ProcessFailureMaterials } from '../process-quality/ProcessDefectLedgerPage';
import { DefectEditor } from '../supplier-incoming/IncomingDefectLedgerPage';
import { incomingApi, incomingUrl } from '../supplier-incoming/incomingRoutes';
import { IncomingError, isIncomingDenied, useIncomingGrants, useIncomingRead, useIncomingScope } from '../supplier-incoming/incomingUi';
import { ProcessEightDWorkspace } from '../process-eight-d/ProcessEightDWorkspace';
import { SupplierEightDWorkspace } from '../supplier-eight-d/SupplierEightDWorkspace';
import { InternalEightDSourcePicker } from '../internal-eight-d/InternalEightDSourcePicker';

type Schemas = components['schemas'];
type Problem = Schemas['MaterialDefectEightDItemDto'];
type LedgerRow = Schemas['MaterialDefectLedgerItemDto'];
type ReviewProps = { row: LedgerRow; organizationId?: string; onSaved: (keep?: boolean) => void; onDenied: () => void };
const sourcePath = incomingApi + '/defects';
const processPath = '/api/v1/process-quality/defects';

function renderReviewError(error: unknown, retry: () => void) {
  const denied = isIncomingDenied(error);
  if (denied) return <Alert type="warning" showIcon title="暂无原单访问权限" />;
  return error ? <IncomingError error={error} retry={retry} fallback="原单加载失败" /> : null;
}

export function LedgerReview(props: ReviewProps) {
  if (props.row.source === 'PROCESS') return <ProcessReview {...props} />;
  if (props.row.source === 'CUSTOMER') return <CustomerReview {...props} />;
  return null;
}

function ProcessReview({ row, organizationId, onSaved, onDenied }: ReviewProps) {
  const { organization, userId } = useIncomingScope();
  const path = incomingUrl(processPath + '/' + row.id, organizationId);
  const detail = useIncomingRead<Schemas['ProcessDefectDetailDto']>(path);
  const capabilities = useIncomingRead<Schemas['ProcessLedgerWorkflowCapabilitiesDto']>(incomingUrl('/api/v1/process-quality/ledger-workflow-configuration/capabilities', organizationId));
  const grants = useIncomingGrants(organizationId);
  const [target, setTarget] = useState<MaintenanceTarget>();
  const record = detail.data;
  const error = detail.error || capabilities.error;
  const failure = renderReviewError(error, () => { detail.reload(); capabilities.reload(); });
  if (failure) return failure;
  if (detail.loading || capabilities.loading) return <Spin aria-label="正在加载制程原单" />;
  if (!record || !organization) return null;
  const boards = record.archivedAt ? [] : capabilities.data?.boards ?? [];
  const canReadSuppliers = grants.has('supplier-quality:profiles:read');
  const action = (board: MaintenanceTarget['board'], label = boardLabels[board], materialEntry?: boolean) => boards.includes(board) ? <Button size="small"
    disabled={!!target} onClick={() => setTarget({ board, records: [record], materialEntry })}>{label}</Button> : null;
  return <section className="material-defect-review process-quality-detail-sections" aria-label="制程复核与维护">
    <section className="process-quality-detail-section" aria-label="分析与失效物料">
      <Descriptions title="分析与失效物料" bordered size="small" column={1}
        extra={<Space wrap>{action('ANALYSIS')}{action('RESPONSIBILITY', materialEntryLabel, true)}</Space>}
        items={[{ key: 'progress', label: '分析进展', children: record.analysisProgress ?? '—' }]} />
      <ProcessFailureMaterials record={record} organizationId={organizationId} canEdit={boards.includes('RESPONSIBILITY')}
        canReview={boards.includes('MATERIAL_REVIEW') ? material => material.sqeUserId === userId && !!userId : undefined}
        supplierName={material => record.supplierReferences?.find(reference => material.supplierProfileId === reference.id ||
          (!!material.supplierOrganizationId && material.supplierOrganizationId === reference.supplierOrganizationId))?.displayName ?? '—'}
        onEdit={(board, materialId) => setTarget({ board, records: [record], materialId, materialEntry: board === 'RESPONSIBILITY' })} disabled={!!target} />
    </section>
    <section className="process-quality-detail-section" aria-label="责任判定">
      <Descriptions title="责任判定" bordered size="small" column={1} extra={action('RESPONSIBILITY')}
        items={[{ key: 'category', label: '责任类别', children: record.responsibilityCategory ? categoryLabels[record.responsibilityCategory] : '待分析' }]} />
    </section>
    <section className="process-quality-detail-section" aria-label="处置与跟进">
      <Descriptions title="处置与跟进" bordered size="small" column={{ xs: 1, sm: 2 }}
        extra={<Space wrap>{action('DISPOSITION')}{action('CLOSURE', record.ledgerStatus === 'CLOSED' ? '恢复跟进' : '问题关闭')}</Space>}
        items={[
          { key: 'status', label: '台账状态', children: record.ledgerStatus === 'CLOSED' ? '已关闭' : '跟进中' },
          { key: 'plan', label: '处置方案', children: record.dispositionPlan ? dispositionLabels[record.dispositionPlan] : '—' },
          { key: 'progress', label: '处置进展', span: 'filled', children: record.dispositionProgress ?? '—' },
        ]} />
    </section>
    <AttachmentPanel variant="standard" resource={{ resourceType: 'process-defect', resourceId: record.id }}
      fileIds={record.attachmentIds ?? (record.evidence ?? []).map(evidence => evidence.id)} readOnly={!boards.length || !grants.has('process-quality:defects:write')}
      onUploadCompleted={detail.reload} onRemoved={detail.reload} onAccessDenied={onDenied} onWriteAccessDenied={() => { capabilities.reload(); grants.reload(); }} />
    {target ? <ProcessDefectBoardDialog {...target} organizationId={organization} userId={userId} canReadSuppliers={canReadSuppliers}
      suppliers={canReadSuppliers ? record.supplierReferences ?? [] : []} onClose={() => setTarget(undefined)}
      onSaved={result => { setTarget(undefined); detail.reload(); onSaved(result.items.find(item => item.id === record.id)?.responsibilityCategory === 'MATERIAL'); }}
      onDenied={() => { setTarget(undefined); capabilities.reload(); detail.reload(); }} /> : null}
  </section>;
}

function CustomerReview({ row, organizationId, onSaved, onDenied }: ReviewProps) {
  const { userId } = useIncomingScope();
  const path = scopedLedger(ledgerBase + '/' + row.id, organizationId);
  const detail = useIncomingRead<LedgerDetail>(path);
  const capabilities = useIncomingRead<Schemas['CustomerLedgerCapabilitiesDto']>(scopedLedger(ledgerBase + '/capabilities', organizationId));
  const grants = useIncomingGrants(organizationId);
  const [updated, setUpdated] = useState<LedgerDetail>();
  const controller = useRef<AbortController>(undefined);
  useEffect(() => () => controller.current?.abort(), []);
  const failure = renderReviewError(detail.error || capabilities.error, () => { detail.reload(); capabilities.reload(); });
  if (failure) return failure;
  if (detail.loading || capabilities.loading || grants.loading) return <Spin aria-label="正在加载客诉原单" />;
  const record = updated ?? detail.data;
  if (!record) return null;
  const stages = capabilities.data?.stages ?? [];
  const permissions = new Set(grants.data?.permissions ?? []);
  if (stages.length > 0) permissions.add('customer-quality:complaints:write');
  if (stages.includes('CLOSURE')) permissions.add('customer-quality:complaints:close');
  const refreshDetail = async () => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    try {
      const latest = await apiRequest<LedgerDetail>(path, { signal: request.signal });
      if (request.signal.aborted) return undefined;
      setUpdated(latest);
      return latest;
    } catch (error) {
      if (isIncomingDenied(error)) onDenied();
      throw error;
    }
  };
  return <section className="material-defect-review" aria-label="客诉复核与维护">
    <CustomerLedgerDetail record={record} candidates={[]} permissions={[...permissions]} stages={stages} organizationId={organizationId} userId={userId}
      onDenied={onDenied} onSaved={value => { setUpdated(current => ({ ...(current ?? record), ...value })); onSaved(value.responsibilityCategory === 'MATERIAL'); }}
      refreshDetail={refreshDetail} />
  </section>;
}

export function IncomingReview({ row, organizationId, onSaved, onDenied, onClose, onCloseLockedChange }: ReviewProps & { onClose: () => void; onCloseLockedChange: (locked: boolean) => void }) {
  const detail = useIncomingRead<Schemas['IncomingDefectDto']>(incomingUrl(sourcePath + '/' + row.id, organizationId));
  const capabilities = useIncomingRead<Schemas['IncomingDefectCapabilitiesDto']>(incomingUrl(sourcePath + '/capabilities', organizationId));
  const grants = useIncomingGrants(organizationId);
  const failure = renderReviewError(detail.error || capabilities.error, () => { detail.reload(); capabilities.reload(); });
  if (failure || detail.loading || capabilities.loading || !detail.data) {
    return failure ?? <Spin aria-label="正在加载来料原单" />;
  }
  return <DefectEditor key={detail.data.id + ':' + detail.data.version} organizationId={organizationId} record={detail.data}
    canEdit={capabilities.data?.canRegister === true} canIssue={capabilities.data?.canIssue === true}
    canReadSource={detail.data.source?.type === 'IQC' ? grants.has('supplier-incoming:inspections:read') : grants.has('supplier-incoming:key-materials:read')}
    close={onClose} saved={() => { detail.reload(); onSaved(); }} onEmbeddedCloseLockedChange={onCloseLockedChange}
    onDenied={() => { detail.reload(); grants.reload(); capabilities.reload(); onDenied(); }} />;
}

const internalDomains = { 'process-quality': 'process', 'customer-quality': 'customer', 'new-product-quality': 'new-product' } as const;
export function EightDReview({ row, organizationId, onSaved, onDenied }: { row: Problem; organizationId?: string; onSaved: () => void; onDenied: () => void }) {
  if (row.domainCode === 'supplier-quality' && row.sourceType === 'supplier-quality') {
    return <SupplierEightDWorkspace supplierProblemId={row.sourceId} portal={false} organizationId={organizationId} onDenied={onDenied} />;
  }
  const domain = internalDomains[row.domainCode as keyof typeof internalDomains];
  return domain ? <ProcessEightDWorkspace problemId={row.id} domain={domain} title={row.title} onRefresh={onSaved} onAccessDenied={onDenied}
    renderSourcePicker={props => <InternalEightDSourcePicker {...props} />} /> : null;
}
