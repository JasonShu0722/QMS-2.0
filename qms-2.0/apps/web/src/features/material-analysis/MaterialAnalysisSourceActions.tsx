import type { components } from '@qms/contracts';
import { Button, Space, Tag } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { useNavigationGuard } from '../../layouts/UnsavedChanges';
import { incomingUrl } from '../supplier-incoming/incomingRoutes';
import { IncomingError, useIncomingGrants, useIncomingMutation, useIncomingRead } from '../supplier-incoming/incomingUi';
import { materialAnalysisStatusLabel } from './material-analysis-labels';

type Schemas = components['schemas'];
type SourceState = Schemas['MaterialAnalysisSourceStateDto'];
type Application = Schemas['CreateMaterialAnalysisDto'];
type Source = Omit<Pick<Application, 'sourceDomain' | 'sourceId' | 'materialId' | 'organizationId'>, 'sourceDomain'>;
type Detail = Schemas['MaterialAnalysisDetailDto'];
type Material = { id?: string | null; materialCode?: string | null; materialName?: string | null };
type SourceControlProps = Source & { materialLabel?: string; disabled?: boolean; canRequest: boolean; sourceDomain: 'PROCESS' | 'CUSTOMER' };

const endpoint = '/api/v1/material-analysis';
const readPermission = 'material-analysis:requests:read';
const createPermission = 'material-analysis:requests:create';

export function MaterialAnalysisSourceActions({ sourceDomain, ...props }: Source & { sourceDomain: 'PROCESS' | 'CUSTOMER' | 'INCOMING'; materialLabel?: string; disabled?: boolean }) {
  const grants = useIncomingGrants(props.organizationId, sourceDomain !== 'INCOMING', true);
  if (sourceDomain === 'INCOMING' || !grants.has(readPermission)) return null;
  return <MaterialAnalysisSourceControls key={[props.organizationId, sourceDomain, props.sourceId, props.materialId].join(':')} sourceDomain={sourceDomain}
    canRequest={grants.has(createPermission)} {...props} />;
}

export function ProcessMaterialAnalysisSourceActions({ sourceId, organizationId, materials, sourceVersion, disabled, renderRows }: {
  sourceId: string; organizationId?: string; materials: readonly Material[]; sourceVersion?: number; disabled?: boolean;
  renderRows?: (renderAction: (material: Material) => ReactNode) => ReactNode;
}) {
  const grants = useIncomingGrants(organizationId, true, true);
  const allowed = grants.has(readPermission);
  const renderAction = (material: Material) => allowed && material.id && material.materialCode?.trim() ? <MaterialAnalysisSourceControls
    key={[organizationId, sourceId, sourceVersion, material.id].join(':')} sourceDomain="PROCESS" sourceId={sourceId} organizationId={organizationId}
    materialId={material.id} materialLabel={material.materialCode} disabled={disabled} canRequest={grants.has(createPermission)} /> : null;
  return <>{renderRows ? renderRows(renderAction) : allowed && materials.map(material => material.id ? <div key={material.id}><Space wrap>
    {[material.materialCode, material.materialName].filter(Boolean).join(' · ') || '失效物料'}{renderAction(material)}
  </Space></div> : null)}</>;
}

function MaterialAnalysisSourceControls({ sourceDomain, sourceId, materialId, organizationId, materialLabel, disabled, canRequest }: SourceControlProps) {
  const source = { sourceDomain, sourceId, materialId, organizationId };
  const parameters = new URLSearchParams({ sourceDomain, sourceId });
  if (materialId) parameters.set('materialId', materialId);
  const read = useIncomingRead<SourceState>(incomingUrl(endpoint + '/source', organizationId, parameters), true);
  const requestLeave = useNavigationGuard();
  const navigate = useNavigate();
  const mutation = useIncomingMutation();
  const [created, setCreated] = useState<Pick<Detail, 'id' | 'number' | 'status'>>();
  const [failure, setFailure] = useState<unknown>();
  const state = read.data;
  useEffect(() => { if (created && state?.latestRequestId === created.id) setCreated(undefined); }, [created, state?.latestRequestId]);
  const latest = state?.latestRequestId && state.latestRequestNumber && state.latestRequestStatus && (!created || state.latestRequestId === created.id)
    ? { id: state.latestRequestId, number: state.latestRequestNumber, status: state.latestRequestStatus } : created;
  const active = latest?.status === 'PENDING' || latest?.status === 'IN_ANALYSIS';
  const createLabel = latest && !active ? '再次发起物料解析' : '发起物料解析';
  const ready = !read.loading && !read.error && !!state?.canCreate && !!state.materialCode?.trim() && !active;
  function submit() {
    if (!state || !canRequest || !ready || active || disabled) return;
    setFailure(undefined);
    const body: Application = { ...source, sourceVersion: state.sourceVersion };
    void mutation.run<Detail>(endpoint, 'POST', body, result => {
      setCreated(result);
      read.reload();
      navigate(incomingUrl('/app/material-analysis', organizationId, new URLSearchParams({ id: result.id })));
    }, cause => {
      setFailure(cause);
      if (cause instanceof ApiError && cause.status === 409) read.reload();
    });
  }
  return <div onClick={event => event.stopPropagation()}>
    <Space wrap>
      {latest && <Link to={incomingUrl('/app/material-analysis', organizationId, new URLSearchParams({ id: latest.id }))} aria-label={'查看解析 ' + latest.number}>{latest.number}</Link>}
      {latest && <Tag>{materialAnalysisStatusLabel(latest.status)}</Tag>}
      {canRequest && materialId && <Button size="small" disabled={disabled || !ready} loading={mutation.busy || read.loading}
        title={active ? '已有在办解析' : read.error ? '解析状态读取失败' : undefined}
        aria-label={materialLabel ? createLabel + ' ' + materialLabel : createLabel}
        onClick={() => requestLeave(submit)}>{createLabel}</Button>}
    </Space>
    <IncomingError error={read.error} retry={read.reload} />
    <IncomingError error={failure} />
  </div>;
}
