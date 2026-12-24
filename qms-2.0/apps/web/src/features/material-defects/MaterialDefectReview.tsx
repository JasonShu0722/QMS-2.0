import type { components } from '@qms/contracts';
import { Alert, Button, Drawer, Space, Spin } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../../api/client';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { CustomerLedgerDetail } from '../customer-quality/customer-ledger-detail';
import { ledgerBase, scopedLedger, type LedgerDetail } from '../customer-quality/customer-ledger-ui';
import { boardLabels, materialEntryLabel, ProcessDefectBoardDialog, type MaintenanceTarget } from '../process-quality/ProcessDefectBoardDialog';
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
  const allowed = boards.filter(board => board !== 'REGISTRATION' && board !== 'MATERIAL_REVIEW');
  const canReadSuppliers = grants.has('supplier-quality:profiles:read');
  return <section className="material-defect-review" aria-label="制程复核与维护">
    <Space wrap>{allowed.map(board => <Button key={board} onClick={() => setTarget({ board, records: [record] })}>{boardLabels[board]}</Button>)}</Space>
    <section aria-label="分析">
      {boards.includes('RESPONSIBILITY') ? <Button size="small" onClick={() => setTarget({ board: 'RESPONSIBILITY', records: [record], materialEntry: true })}>{materialEntryLabel}</Button> : null}
      <ProcessFailureMaterials record={record} organizationId={organizationId} canEdit={boards.includes('RESPONSIBILITY')}
        canReview={boards.includes('MATERIAL_REVIEW') ? material => material.sqeUserId === userId && !!userId : undefined}
        supplierName={material => record.supplierReferences?.find(reference => material.supplierProfileId === reference.id ||
          (!!material.supplierOrganizationId && material.supplierOrganizationId === reference.supplierOrganizationId))?.displayName ?? '—'}
        onEdit={(board, materialId) => setTarget({ board, records: [record], materialId, materialEntry: board === 'RESPONSIBILITY' })} disabled={!!target} />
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

export function IncomingReview({ row, organizationId, onSaved, onDenied, onClose, originalPath }: ReviewProps & { onClose: () => void; originalPath: string }) {
  const detail = useIncomingRead<Schemas['IncomingDefectDto']>(incomingUrl(sourcePath + '/' + row.id, organizationId));
  const capabilities = useIncomingRead<Schemas['IncomingDefectCapabilitiesDto']>(incomingUrl(sourcePath + '/capabilities', organizationId));
  const grants = useIncomingGrants(organizationId);
  const failure = renderReviewError(detail.error || capabilities.error, () => { detail.reload(); capabilities.reload(); });
  if (failure || detail.loading || capabilities.loading || !detail.data) {
    return <Drawer open title="来料不良详情" onClose={onClose} extra={<Link to={originalPath}>打开原台账</Link>}>
      {failure ?? <Spin aria-label="正在加载来料原单" />}
    </Drawer>;
  }
  return <DefectEditor key={detail.data.id + ':' + detail.data.version} organizationId={organizationId} record={detail.data}
    canEdit={capabilities.data?.canRegister === true} canIssue={capabilities.data?.canIssue === true}
    canReadSource={detail.data.source?.type === 'IQC' ? grants.has('supplier-incoming:inspections:read') : grants.has('supplier-incoming:key-materials:read')}
    close={onClose} saved={() => { detail.reload(); onSaved(); }}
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
