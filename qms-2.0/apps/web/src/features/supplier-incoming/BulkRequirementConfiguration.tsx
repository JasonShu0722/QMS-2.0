import type { components } from '@qms/contracts';
import { Button, Form, Input, Modal, Select, Space, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { IncomingError, isIncomingDenied, useIncomingMutation } from './incomingUi';
import { incomingUrl } from './incomingRoutes';
import { MaterialMasterSelect } from './MaterialMasterSelect';

type Schemas = components['schemas'];
type Requirement = Schemas['KeyMaterialRequirementDto'];
type Request = Schemas['BulkConfigureKeyMaterialRequirementsDto'];
type Kind = Request['requirements'][number]['kind'];

export function BulkRequirementConfiguration({ path, organizationId, initial, kinds, close, onDenied, onSaved }: {
  path: string;
  organizationId?: string;
  initial: Requirement[];
  kinds: Record<Kind, string>;
  close: () => void;
  onDenied: () => void;
  onSaved: () => void;
}) {
  const [materials, setMaterials] = useState(initial.map(row => row.materialCode));
  const [requirements, setRequirements] = useState<Request['requirements']>([]);
  const [preview, setPreview] = useState<Request['materials']>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<unknown>();
  const [submitted, setSubmitted] = useState(false);
  const check = useRef<AbortController>(undefined);
  const requestLeave = useNavigationGuard();
  const mutation = useIncomingMutation(onDenied);
  useUnsavedChanges(!!requirements.length || materials.join('\n') !== initial.map(row => row.materialCode).join('\n'));
  useNavigationBusy(checking);
  useEffect(() => () => check.current?.abort(), []);
  const busy = checking || mutation.busy;
  const stale = mutation.error instanceof ApiError && mutation.error.code === 'CONCURRENCY_CONFLICT';

  async function previewMaterials() {
    if (check.current) return;
    const controller = new AbortController();
    check.current = controller;
    setChecking(true);
    setError(undefined);
    try {
      const targets: Request['materials'] = [];
      for (const materialCode of materials) {
        const params = new URLSearchParams({ materialCode, page: '1', pageSize: '1' });
        const result = await apiRequest<Schemas['KeyMaterialRequirementPageDto']>(incomingUrl(path, organizationId, params), { signal: controller.signal });
        const current = result.items.find(row => row.materialCode === materialCode);
        targets.push({ materialCode, expectedVersion: current?.version, expectedId: current?.id });
      }
      if (!controller.signal.aborted) { setPreview(targets); setSubmitted(false); }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (isIncomingDenied(cause)) onDenied(); else setError(cause);
    } finally {
      check.current = undefined;
      if (!controller.signal.aborted) setChecking(false);
    }
  }

  function confirm() {
    if (!preview || stale && submitted) { void previewMaterials(); return; }
    setSubmitted(true);
    const input: Request = { organizationId, materials: preview, requirements: requirements.map(item => ({ ...item, parameters: item.parameters.trim() })) };
    void mutation.run<Requirement[]>(`${path}/bulk-configure`, 'POST', input, onSaved);
  }

  return <Modal open title="批量配置检查要求" width="min(720px, calc(100vw - 32px))" onCancel={() => requestLeave(close, true)}
    closable={!busy} keyboard={!busy} mask={{ closable: !busy }} confirmLoading={busy}
    okText={stale && submitted ? '重新预览' : preview ? submitted ? '重试原请求' : '确认保存' : '预览影响物料'}
    okButtonProps={{ disabled: !materials.length || !requirements.length || requirements.some(item => !item.parameters.trim()) }}
    cancelButtonProps={{ disabled: busy }} onOk={confirm}>
    <IncomingError error={error ?? (submitted ? mutation.error : undefined)} />
    {preview ? <>
      <Typography.Paragraph>本次为 {preview.length} 种物料设置所选检查项和参数。已有检查记录继续使用原要求。</Typography.Paragraph>
      <ul className="supplier-incoming-bulk-preview">{preview.map(item => <li key={item.materialCode}>{item.materialCode} · {item.expectedVersion ? `更新版本 ${item.expectedVersion}` : '新建'}</li>)}</ul>
      {requirements.map(item => <Typography.Paragraph key={item.kind}><strong>{kinds[item.kind]} </strong>{item.parameters}</Typography.Paragraph>)}
      {(!submitted || stale) && <Button disabled={busy} onClick={() => { setPreview(undefined); setSubmitted(false); }}>返回编辑</Button>}
    </> : <Form layout="vertical" disabled={busy}>
      <Form.Item label="物料">
        <Space wrap>{materials.map(code => <Button key={code} size="small" onClick={() => setMaterials(current => current.filter(item => item !== code))} aria-label={`移除物料 ${code}`}>{code} ×</Button>)}</Space>
        {materials.length < 100 && <MaterialMasterSelect organizationId={organizationId} disabled={busy} onChange={code => {
          if (code) setMaterials(current => current.includes(code) || current.length >= 100 ? current : [...current, code]);
        }} />}
      </Form.Item>
      <Form.Item label="适用检查项">
        <Select<Kind[]> aria-label="批量适用检查项" mode="multiple" value={requirements.map(item => item.kind)} options={Object.entries(kinds).map(([value, label]) => ({ value, label }))}
          onChange={values => setRequirements(current => values.map(kind => current.find(item => item.kind === kind) ?? { kind, parameters: '' }))} />
      </Form.Item>
      {requirements.map(item => <Form.Item key={item.kind} label={`${kinds[item.kind]}检查参数`}>
        <Input.TextArea aria-label={`${kinds[item.kind]}检查参数`} value={item.parameters} maxLength={4000} onChange={event => {
          const parameters = event.target.value;
          setRequirements(current => current.map(entry => entry.kind === item.kind ? { ...entry, parameters } : entry));
        }} />
      </Form.Item>)}
    </Form>}
  </Modal>;
}
