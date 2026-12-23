import type { components } from '@qms/contracts';
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Space, Tag } from 'antd';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { incomingUrl } from '../supplier-incoming/incomingRoutes';
import { IncomingError, useIncomingGrants, useIncomingMutation, useIncomingRead } from '../supplier-incoming/incomingUi';
import { materialAnalysisStatuses } from './material-analysis-labels';

type Schemas = components['schemas'];
type SourceState = Schemas['MaterialAnalysisSourceStateDto'];
type Application = Schemas['CreateMaterialAnalysisDto'];
type Source = Pick<Application, 'sourceDomain' | 'sourceId' | 'materialId' | 'organizationId'>;
type Detail = Schemas['MaterialAnalysisDetailDto'];
type Proposal = Pick<Application, 'dueOn' | 'assigneeUserId' | 'manufacturer' | 'sampleQuantity' | 'operatingCondition' | 'previousId' | 'reason'>;

const endpoint = '/api/v1/material-analysis';

export function MaterialAnalysisSourceActions(props: Source & { allowConfirm?: boolean }) {
  const grants = useIncomingGrants(props.organizationId, true, true);
  if (!grants.has('material-analysis:requests:read')) return null;
  return <MaterialAnalysisSourceControls key={[props.sourceDomain, props.sourceId, props.materialId].join(':')} {...props} />;
}

export function ProcessMaterialAnalysisSourceActions({ sourceId, organizationId, materials }: {
  sourceId: string; organizationId?: string; materials: readonly { id?: string; materialCode?: string | null; materialName?: string | null }[];
}) {
  const grants = useIncomingGrants(organizationId, true, true);
  const [selected, select] = useState<string>();
  const eligibleMaterials = materials.flatMap(material => material.id ? [{ ...material, id: material.id }] : []);
  if (!eligibleMaterials.length || !grants.has('material-analysis:requests:read')) return null;
  const materialId = eligibleMaterials.length === 1 ? eligibleMaterials[0]?.id : eligibleMaterials.find(material => material.id === selected)?.id;
  return <Space wrap>
    {eligibleMaterials.length > 1 && <Select aria-label="选择需要解析的物料" placeholder="选择物料" value={materialId} onChange={select}
      options={eligibleMaterials.map(material => ({ value: material.id, label: [material.materialCode, material.materialName].filter(Boolean).join(' · ') || '未维护编码' }))} />}
    <MaterialAnalysisSourceControls key={materialId ?? sourceId} sourceDomain="PROCESS" sourceId={sourceId} organizationId={organizationId} materialId={materialId} />
  </Space>;
}

function MaterialAnalysisSourceControls({ sourceDomain, sourceId, materialId, organizationId, allowConfirm = true }: Source & { allowConfirm?: boolean }) {
  const source = { sourceDomain, sourceId, materialId, organizationId };
  const parameters = new URLSearchParams({ sourceDomain, sourceId });
  if (materialId) parameters.set('materialId', materialId);
  const read = useIncomingRead<SourceState>(incomingUrl(endpoint + '/source', organizationId, parameters), true);
  const navigate = useNavigate();
  const requestLeave = useNavigationGuard();
  const [modal, setModal] = useState<'confirm' | 'create'>();
  const [conclusion, setConclusion] = useState('');
  const [dirty, setDirty] = useState(false);
  const mutation = useIncomingMutation();
  useUnsavedChanges(dirty);
  const canPickAssignee = sourceDomain === 'CUSTOMER';
  const [assigneeSearch, setAssigneeSearch] = useState('');
  const assignees = useIncomingRead<Schemas['MaterialAnalysisAssigneeDto'][]>(modal === 'create' && canPickAssignee
    ? incomingUrl(endpoint + '/assignees', organizationId, new URLSearchParams({ search: assigneeSearch })) : undefined);
  const [form] = Form.useForm<Proposal>();
  if (read.loading) return null;
  if (read.error) return <IncomingError error={read.error} retry={read.reload} />;
  const state = read.data;
  if (!state) return null;
  const priorRequest = state.latestRequestId && state.latestRequestStatus &&
    !['PENDING', 'IN_ANALYSIS'].includes(state.latestRequestStatus) ? state.latestRequestId : undefined;
  const createLabel = priorRequest ? '再次发起物料解析' : '发起物料解析';
  function close() { setDirty(false); setModal(undefined); setConclusion(''); form.resetFields(); }
  const submit = () => {
    if (modal === 'confirm') {
      const body: Schemas['ConfirmMaterialAnalysisSourceDto'] = { ...source, expectedVersion: state.sourceVersion, conclusion: conclusion.trim() };
      void mutation.run<SourceState>(endpoint + '/source/confirm', 'POST', body, () => { close(); read.reload(); });
    } else void form.validateFields().then(fields => {
      const body: Application = { ...source, ...fields, sourceVersion: state.sourceVersion,
        ...(priorRequest ? { previousId: priorRequest, reason: fields.reason?.trim() } : {}) };
      return mutation.run<Detail>(endpoint, 'POST', body, result => {
        close();
        navigate(incomingUrl('/app/material-analysis', organizationId, new URLSearchParams({ id: result.id })));
      });
    }).catch(() => undefined);
  };
  return <>
    <Space wrap>
      {state.latestRequestId && state.latestRequestNumber && <Link to={incomingUrl('/app/material-analysis', organizationId, new URLSearchParams({ id: state.latestRequestId }))}>{state.latestRequestNumber}</Link>}
      {state.latestRequestStatus && <Tag>{materialAnalysisStatuses[state.latestRequestStatus]}</Tag>}
      {state.eligible && allowConfirm && state.canConfirm && !state.analysisCompleted && <Button onClick={() => setModal('confirm')}>确认分析完成</Button>}
      {state.eligible && state.canCreate && state.analysisCompleted && (sourceDomain !== 'PROCESS' || materialId) && <Button onClick={() => setModal('create')}>{createLabel}</Button>}
    </Space>
    {modal && <Modal open title={modal === 'confirm' ? '确认分析完成' : createLabel} okText={modal === 'confirm' ? '确认' : '提交申请'}
      cancelText="取消" confirmLoading={mutation.busy} mask={{ closable: false }} closable={!mutation.busy}
      onCancel={() => requestLeave(close, true)} onOk={submit}
      okButtonProps={{ disabled: modal === 'confirm' && sourceDomain === 'INCOMING' && !conclusion.trim() }}>
      <IncomingError error={mutation.error} />
      {modal === 'confirm' ? <Form layout="vertical">
        <Form.Item label="分析结论" required={sourceDomain === 'INCOMING'} htmlFor="material-analysis-confirmation">
          <Input.TextArea id="material-analysis-confirmation" value={conclusion} rows={3} maxLength={10000} onChange={event => { setConclusion(event.target.value); setDirty(true); }} />
        </Form.Item>
      </Form> : <Form<Proposal> form={form} layout="vertical" onValuesChange={() => setDirty(true)}>
        {!canPickAssignee && !state.responsibleSqeId && <Alert showIcon type="warning" title="请先在原台账指派责任 SQE" />}
        {canPickAssignee && <Form.Item name="assigneeUserId" label="责任 SQE" rules={[{ required: true }]}>
          <Select showSearch filterOption={false} loading={assignees.loading} onSearch={setAssigneeSearch}
            options={assignees.data?.map(person => ({ label: person.name, value: person.id })) ?? []} />
        </Form.Item>}
        <Form.Item label="计划完成日期" name="dueOn" rules={[{ required: true }]}><Input type="date" /></Form.Item>
        <Form.Item label="原厂" name="manufacturer"><Input maxLength={240} /></Form.Item>
        <Form.Item label="样品数量" name="sampleQuantity"><InputNumber min={1} precision={0} /></Form.Item>
        <Form.Item label="失效工况" name="operatingCondition"><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
        {priorRequest && <Form.Item label="再次发起原因" name="reason" rules={[{ required: true, whitespace: true, message: '请填写再次发起原因' }]}>
          <Input.TextArea rows={2} maxLength={2000} />
        </Form.Item>}
      </Form>}
    </Modal>}
  </>;
}
