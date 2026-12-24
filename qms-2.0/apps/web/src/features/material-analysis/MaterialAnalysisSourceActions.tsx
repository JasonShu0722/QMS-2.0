import type { components } from '@qms/contracts';
import { Alert, Button, Descriptions, Form, Input, InputNumber, Modal, Select, Space, Tag } from 'antd';
import { useId, useRef, useState, type ReactNode } from 'react';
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
type Material = { id?: string | null; materialCode?: string | null; materialName?: string | null };
type SourceControlProps = Source & { allowConfirm?: boolean; materialLabel?: string; afterConfirm?: () => void; disabled?: boolean };

export function MaterialAnalysisSourceActions(props: SourceControlProps) {
  const grants = useIncomingGrants(props.organizationId, true, true);
  if (!grants.has('material-analysis:requests:read')) return null;
  return <MaterialAnalysisSourceControls key={[props.sourceDomain, props.sourceId, props.materialId].join(':')} {...props} />;
}

export function ProcessMaterialAnalysisSourceActions({ sourceId, organizationId, materials, sourceVersion, disabled, renderRows }: {
  sourceId: string; organizationId?: string; materials: readonly Material[]; sourceVersion?: number; disabled?: boolean;
  renderRows?: (renderAction: (material: Material) => ReactNode) => ReactNode;
}) {
  const grants = useIncomingGrants(organizationId, true, true);
  const [revision, setRevision] = useState(0);
  const allowed = grants.has('material-analysis:requests:read');
  const renderAction = (material: Material) => allowed && material.id ? <MaterialAnalysisSourceControls
    key={[organizationId, sourceId, sourceVersion, revision, material.id].join(':')} sourceDomain="PROCESS" sourceId={sourceId} organizationId={organizationId}
    materialId={material.id} materialLabel={material.materialCode || material.materialName || '失效物料'} allowConfirm={false} disabled={disabled} /> : null;
  return <>
    {allowed && materials.some(material => material.id) ? <MaterialAnalysisSourceControls key={[organizationId, sourceId, sourceVersion].join(':')} sourceDomain="PROCESS"
      sourceId={sourceId} organizationId={organizationId} disabled={disabled} afterConfirm={() => setRevision(current => current + 1)} /> : null}
    {renderRows ? renderRows(renderAction) : allowed && materials.map(material => material.id ? <div key={material.id}><Space wrap>
      {[material.materialCode, material.materialName].filter(Boolean).join(' · ') || '失效物料'}{renderAction(material)}
    </Space></div> : null)}
  </>;
}

function MaterialAnalysisSourceControls({ sourceDomain, sourceId, materialId, organizationId, allowConfirm = true, materialLabel, afterConfirm, disabled }: SourceControlProps) {
  const source = { sourceDomain, sourceId, materialId, organizationId };
  const parameters = new URLSearchParams({ sourceDomain, sourceId });
  if (materialId) parameters.set('materialId', materialId);
  const read = useIncomingRead<SourceState>(incomingUrl(endpoint + '/source', organizationId, parameters), true);
  const navigate = useNavigate();
  const requestLeave = useNavigationGuard();
  const [modal, setModal] = useState<'confirm' | 'create'>();
  const [conclusion, setConclusion] = useState('');
  const [dirty, setDirty] = useState(false);
  const confirmationId = useId();
  const trigger = useRef<HTMLElement>(null);
  const mutation = useIncomingMutation();
  useUnsavedChanges(dirty);
  const canPickAssignee = !read.data?.responsibleSqeId;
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
  const missingFacts = !state.sourceComplete;
  function close() { setDirty(false); setModal(undefined); setConclusion(''); setAssigneeSearch(''); form.resetFields(); }
  function cancel() {
    if (mutation.busy) return;
    requestLeave(() => { close(); requestAnimationFrame(() => trigger.current?.focus()); }, true);
  }
  const submit = () => {
    if (modal === 'confirm') {
      const body: Schemas['ConfirmMaterialAnalysisSourceDto'] = { ...source, expectedVersion: state.sourceVersion, conclusion: conclusion.trim() };
      void mutation.run<SourceState>(endpoint + '/source/confirm', 'POST', body, () => { close(); read.reload(); afterConfirm?.(); });
    } else if (!missingFacts) void form.validateFields().then(fields => {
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
      {state.eligible && allowConfirm && state.canConfirm && !state.analysisCompleted && <Button size="small" disabled={disabled}
        onClick={event => { trigger.current = event.currentTarget; setModal('confirm'); }}>确认分析完成</Button>}
      {state.eligible && state.canCreate && state.analysisCompleted && (sourceDomain !== 'PROCESS' || materialId) && <Button size="small" disabled={disabled}
        aria-label={materialLabel ? createLabel + ' ' + materialLabel : undefined}
        onClick={event => { trigger.current = event.currentTarget; setModal('create'); }}>{createLabel}</Button>}
    </Space>
    {modal && <Modal open title={modal === 'confirm' ? '确认分析完成' : '基础信息补充'} okText={modal === 'confirm' ? '确认' : '提交申请'}
      cancelText="取消" confirmLoading={mutation.busy} mask={{ closable: false }} closable={!mutation.busy} keyboard={!mutation.busy}
      cancelButtonProps={{ disabled: mutation.busy }} styles={{ body: { maxHeight: '65vh', overflowY: 'auto' } }} onCancel={cancel} onOk={submit}
      okButtonProps={{ disabled: modal === 'create' ? missingFacts : sourceDomain === 'INCOMING' && !conclusion.trim() }}>
      <IncomingError error={mutation.error} />
      {modal === 'confirm' ? <Form layout="vertical">
        <Form.Item label="分析结论" required={sourceDomain === 'INCOMING'} htmlFor={confirmationId}>
          <Input.TextArea id={confirmationId} value={conclusion} rows={3} maxLength={10000} onChange={event => { setConclusion(event.target.value); setDirty(true); }} />
        </Form.Item>
      </Form> : <Form<Proposal> form={form} layout="vertical" onValuesChange={() => setDirty(true)}>
        <Descriptions size="small" column={{ xs: 1, sm: 2 }} items={[
          { key: 'source', label: '原单', children: state.sourceLabel },
          { key: 'description', label: '不良描述', children: state.defectDescription || '—', span: 'filled' },
          { key: 'code', label: '物料编码', children: state.materialCode || '—' },
          { key: 'name', label: '物料名称', children: state.materialName || '—' },
          ...(state.supplierName ? [{ key: 'supplier', label: '供应商', children: state.supplierName }] : []),
          { key: 'batch', label: '批次', children: state.materialBatch || '—' },
          { key: 'trace', label: '追溯信息', children: state.traceCode || '—' },
          ...(!canPickAssignee ? [{ key: 'sqe', label: '责任 SQE', children: state.responsibleSqeName || '已指派' }] : []),
        ]} />
        {missingFacts && <Alert showIcon type="warning" title={sourceDomain === 'PROCESS' ? '请在原台账补齐不良描述及失效物料的编码和供应商' : '请在原台账补齐不良描述、物料编码和供应商'} />}
        {canPickAssignee && <Form.Item name="assigneeUserId" label="责任 SQE" rules={[{ required: true }]}>
          <Select showSearch filterOption={false} loading={assignees.loading} onSearch={setAssigneeSearch}
            options={assignees.data?.map(person => ({ label: person.name, value: person.id })) ?? []} />
        </Form.Item>}
        <Form.Item label="计划完成日期" name="dueOn" rules={[{ required: true }]}><Input type="date" /></Form.Item>
        <Form.Item label="原厂" name="manufacturer"><Input maxLength={240} /></Form.Item>
        <Form.Item label="样品数量" name="sampleQuantity"><InputNumber min={1} max={2147483647} precision={0} /></Form.Item>
        <Form.Item label="失效工况" name="operatingCondition"><Input.TextArea rows={2} maxLength={1000} /></Form.Item>
        {priorRequest && <Form.Item label="再次发起原因" name="reason" rules={[{ required: true, whitespace: true, message: '请填写再次发起原因' }]}>
          <Input.TextArea rows={2} maxLength={2000} />
        </Form.Item>}
      </Form>}
    </Modal>}
  </>;
}
