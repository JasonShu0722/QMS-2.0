import type { components } from '@qms/contracts';
import { BusinessPersonSelect } from '../../ui/BusinessPersonSelect';
import { Button, Modal, Space, Tag } from 'antd';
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
type SourceLayout = { renderControls?: (status: ReactNode, action: ReactNode) => ReactNode };
type SourceControlProps = Source & SourceLayout & { materialLabel?: string; disabled?: boolean; canRequest: boolean; sourceDomain: 'PROCESS' | 'CUSTOMER' };

const endpoint = '/api/v1/material-analysis';
const readPermission = 'material-analysis:requests:read';
const createPermission = 'material-analysis:requests:create';

export function MaterialAnalysisSourceActions({ sourceDomain, ...props }: Source & SourceLayout & { sourceDomain: 'PROCESS' | 'CUSTOMER' | 'INCOMING'; materialLabel?: string; disabled?: boolean }) {
  const grants = useIncomingGrants(props.organizationId, sourceDomain !== 'INCOMING', true);
  if (sourceDomain === 'INCOMING' || !grants.has(readPermission)) return props.renderControls?.(null, null) ?? null;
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

function MaterialAnalysisSourceControls({ sourceDomain, sourceId, materialId, organizationId, materialLabel, disabled, canRequest, renderControls }: SourceControlProps) {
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
  const [draft, setDraft] = useState<{ version: number; sqe?: string | null }>();
  useEffect(() => { if (created && state?.latestRequestId === created.id) setCreated(undefined); }, [created, state?.latestRequestId]);
  const latest = state?.latestRequestId && state.latestRequestNumber && state.latestRequestStatus && (!created || state.latestRequestId === created.id)
    ? { id: state.latestRequestId, number: state.latestRequestNumber, status: state.latestRequestStatus } : created;
  const active = latest?.status === 'PENDING' || latest?.status === 'IN_ANALYSIS';
  const createLabel = latest && !active ? '再次发起物料解析' : '发起物料解析';
  const ready = !read.loading && !read.error && !!state?.canCreate && !!state.materialCode?.trim() && !active;
  function submit() {
    if (!state || !canRequest || !ready || active || disabled) return;
    setFailure(undefined);
    if (!draft || draft.version !== state.sourceVersion) return;
    const body: Application = { ...source, sourceVersion: state.sourceVersion,
      ...(draft.sqe !== state.responsibleSqeId ? { assigneeUserId: draft.sqe, confirmMaterialSync: true } : {}) };
    void mutation.run<Detail>(endpoint, 'POST', body, result => {
      setDraft(undefined);
      setCreated(result);
      read.reload();
      navigate(incomingUrl('/app/material-analysis', organizationId, new URLSearchParams({ id: result.id })));
    }, cause => {
      setFailure(cause);
      if (cause instanceof ApiError && cause.status === 409) read.reload();
    });
  }
  const link = latest && <Link to={incomingUrl('/app/material-analysis', organizationId, new URLSearchParams({ id: latest.id }))} aria-label={'查看解析 ' + latest.number}>{latest.number}</Link>;
  const status = latest && <Tag>{materialAnalysisStatusLabel(latest.status)}</Tag>;
  const action = canRequest && materialId && <Button size="small" disabled={disabled || !ready} loading={mutation.busy || read.loading}
    title={active ? '已有在办解析' : read.error ? '解析状态读取失败' : undefined}
    aria-label={materialLabel ? createLabel + ' ' + materialLabel : createLabel}
    onClick={() => requestLeave(() => { if (state) setDraft({ version: state.sourceVersion, sqe: state.responsibleSqeId }); })}>{createLabel}</Button>;
  return <div onClick={event => event.stopPropagation()}>
    {renderControls ? renderControls(latest && <>{link}{status}</>, action) : <Space wrap>{link}{status}{action}</Space>}
    {draft && state && <Modal title={createLabel} open okText="确认发起" cancelText="取消" onOk={submit} confirmLoading={mutation.busy}
      okButtonProps={{ disabled: !ready || draft.version !== state.sourceVersion }} onCancel={() => { if (!mutation.busy) setDraft(undefined); }}>
      <Space orientation="vertical" style={{ width: '100%' }}>
        <span>物料编码　{state.materialCode}</span>
        <span>样品数量　{state.failureQuantity ?? 1}</span>
        {state.canAssign ? <><span>责任 SQE</span><BusinessPersonSelect role="SQE" organizationId={organizationId} value={draft.sqe}
          disabled={mutation.busy} displayName={draft.sqe === state.responsibleSqeId ? state.responsibleSqeName : null}
          onChange={sqe => setDraft({ ...draft, sqe })} /></> : <span>责任 SQE　{state.responsibleSqeName ?? '未指派'}</span>}
        {draft.sqe !== state.responsibleSqeId && <span>确认后同步更新{state.sourceLabel}的责任 SQE，原为{state.responsibleSqeName ?? '未指派'}，调整为{draft.sqe ? '上方所选人员' : '未指派'}。</span>}
        {failure instanceof ApiError && failure.code === 'MATERIAL_ANALYSIS_ASSIGNEE_INVALID'
          ? <span role="alert">请选择符合岗位配置并有物料解析查看和办理权限的人员。制程来源还需制程台账查看权限。也可先清空责任 SQE，后续再配置。</span>
          : <IncomingError error={failure} />}
      </Space>
    </Modal>}
    <IncomingError error={read.error} retry={read.reload} />
    <IncomingError error={failure} />
  </div>;
}
