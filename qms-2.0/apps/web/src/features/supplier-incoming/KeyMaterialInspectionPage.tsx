import type { components, operations } from '@qms/contracts';
import { Alert, Button, Descriptions, Drawer, Form, Input, Select, Space, Spin, Tabs, Tag, Typography } from 'antd';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError } from '../../api/client';
import { useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { AttachmentPanel } from '../attachments/AttachmentPanel';
import { SupplierReferenceSelect } from '../supplier-quality/SupplierReferenceSelect';
import { IncomingFilters, referencePath, type IncomingFilter } from './IncomingFilters';
import { defectSourceUrl, incomingApi, incomingPath, incomingUrl } from './incomingRoutes';
import { IncomingError, IncomingTable, isIncomingDenied, useIncomingGrants, useIncomingLedger, useIncomingMutation, useIncomingRead, useIncomingScope, uuid } from './incomingUi';
import { MaterialMasterSelect } from './MaterialMasterSelect';

type Schemas = components['schemas'];
type Check = Schemas['KeyMaterialCheckDto'];
type Requirement = Schemas['KeyMaterialRequirementDto'];
type Solder = Schemas['SolderabilityRecordDto'];
type Evidence = Schemas['KeyMaterialEvidenceDto'];
type RequirementItem = Schemas['KeyMaterialRequirementItemDto'];
type Query = NonNullable<operations['KeyMaterialController_listChecks']['parameters']['query']>;
type View = 'checks' | 'requirements' | 'solderability';
const endpoints = { checks: `${incomingApi}/key-material-checks`, requirements: `${incomingApi}/key-material-requirements`, solderability: `${incomingApi}/solderability-records` };
const viewLabels = { checks: '检查记录', requirements: '适用物料与要求', solderability: '可焊性记录' };
const titles = { checks: '重点物料检查', requirements: '检查要求', solderability: '可焊性记录' };
const statusLabels = { DRAFT: '草稿', AWAITING_ASSIGNMENT: '待指派', PENDING_REVIEW: '待核对', SUPPLEMENT_REQUIRED: '待补充', CONFIRMED: '已确认' };
const kindLabels = { APPEARANCE: '外观', DYNE: '达因值', ROUGHNESS: '粗糙度', MATING_FIT: '对手件适配', FILM_CAPACITOR_FIT: '薄膜电容专用适配' };
const barcodeLabels = { MATCH: '条码相符', MISMATCH: '条码不符', UNVERIFIED: '条码待校核' };
const conclusionLabels = { PASS: '合格', NG: '不合格' };
const optionList = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));
type Scope = { organizationId?: string; onDenied: () => void };
type Editor<T> = Scope & { record?: T; writable: boolean; close: () => void; saved: (value: T) => void };

export function KeyMaterialInspectionPage() {
  const scope = useIncomingScope();
  const view = scope.query.get('view');
  const inspectionId = scope.query.get('inspectionId') ?? undefined;
  const recordId = scope.query.get('recordId') ?? undefined;
  if (scope.invalid || (inspectionId && !uuid.test(inspectionId)) || (recordId && !uuid.test(recordId))) return <Alert type="error" showIcon title="重点物料检查链接参数无效" />;
  const activeView: View = view === 'requirements' || view === 'solderability' ? view : 'checks';
  return <KeyMaterialLedger key={`${scope.key}:${activeView}`} view={activeView} organizationId={scope.organizationId} inspectionId={inspectionId} recordId={recordId} />;
}

function KeyMaterialLedger({ view, organizationId, inspectionId, recordId }: { view: View; organizationId?: string; inspectionId?: string; recordId?: string }) {
  const { query, setQuery, userId } = useIncomingScope();
  const requestLeave = useNavigationGuard();
  const grants = useIncomingGrants(organizationId);
  const canInspect = grants.has('supplier-incoming:key-materials:inspect');
  const canConfigure = grants.has('supplier-incoming:key-materials:configure');
  const writable = view === 'requirements' ? canConfigure : canInspect;
  const [create, setCreate] = useState(!!inspectionId);
  const [filter, setFilter] = useState(new URLSearchParams());
  const [snapshot, setSnapshot] = useState<Check | Requirement | Solder>();
  const path = endpoints[view];
  const read = useIncomingLedger<Check | Requirement | Solder>(`key-material-${view}`, path, organizationId, filter);
  const detail = useIncomingRead<Check | Requirement | Solder>(recordId ? incomingUrl(`${path}/${recordId}`, organizationId) : undefined);
  const record = snapshot?.id === recordId ? snapshot : detail.data;
  const allowed = !isIncomingDenied(read.error) && !isIncomingDenied(detail.error);
  const fields: IncomingFilter<Query>[] = [{ key: 'materialCode', label: '物料编码' }, ...(view === 'checks' ? [{ key: 'status' as const, label: '核对进度', options: statusLabels }] : [])];
  function select(nextId?: string, nextView = view) {
    const next = new URLSearchParams(query);
    next.delete('inspectionId');
    next.delete('recordId');
    if (nextId) next.set('recordId', nextId);
    if (nextView === 'checks') next.delete('view'); else next.set('view', nextView);
    setSnapshot(undefined);
    setCreate(false);
    setQuery(next, { replace: true });
  }
  function saved(value: Check | Requirement | Solder) {
    if (value.id !== recordId) select(value.id);
    setSnapshot(value);
    read.reload();
  }
  const actions = { organizationId, writable, onDenied: grants.reload, close: () => select(), saved };
  return <main className="supplier-incoming-page">
    <h1 className="sr-only">重点物料检查</h1>
    <IncomingError error={grants.error} retry={grants.reload} />
    <Tabs activeKey={view} items={Object.entries(viewLabels).map(([key, label]) => ({ key, label }))} onChange={key => requestLeave(() => select(undefined, key as View))} />
    <IncomingFilters fields={fields} organizationId={organizationId} applied={filter} onApply={next => { setFilter(next); read.resetPage(); }}>
      {({ control, header }) => <IncomingTable read={read} empty={`暂无${viewLabels[view]}`} ledgerId={`key-material-${view}`} viewId={view} organizationId={organizationId} requiredColumnKeys={['materialCode']}
        scroll={{ x: view === 'checks' ? 1120 : 680 }} actionBar={<Space wrap>{control}<Button onClick={read.reload}>刷新</Button>{writable && allowed ? <Button type="primary" onClick={() => setCreate(true)}>新建{view === 'checks' ? '检查' : titles[view]}</Button> : null}</Space>}
        columns={[
          { key: 'materialCode', title: header('materialCode'), width: 160, render: (_, row) => <Button type="link" onClick={() => requestLeave(() => select(row.id))}>{row.materialCode}</Button> },
          { key: 'materialName', title: '物料名称', dataIndex: 'materialName', width: 160, render: name => name || '—' },
          ...(view === 'checks' ? [
            { key: 'date', title: '检验日期', dataIndex: 'inspectedOn', width: 120 },
            { key: 'mes', title: 'MES 检验单编码', dataIndex: 'mesInspectionCode', width: 180 },
            { key: 'barcode', title: '条码校核', width: 125, render: (_: unknown, row: Check | Requirement | Solder) => 'barcodeStatus' in row ? <Tag color={row.barcodeStatus === 'MISMATCH' ? 'red' : undefined}>{barcodeLabels[row.barcodeStatus as keyof typeof barcodeLabels]}</Tag> : null },
            { key: 'evidence', title: '证据完整性', width: 190, render: (_: unknown, row: Check | Requirement | Solder) => 'missingEvidence' in row ? evidenceSummary(row) : null },
            { key: 'status', title: header('status'), width: 120, render: (_: unknown, row: Check | Requirement | Solder) => 'status' in row ? <Tag>{statusLabels[row.status]}</Tag> : null },
          ] : view === 'requirements' ? [{ key: 'requirements', title: '适用检查项', width: 300, render: (_: unknown, row: Check | Requirement | Solder) => 'requirements' in row ? row.requirements.map(item => kindLabels[item.kind]).join('、') : null }] : [
            { key: 'testedOn', title: '测试日期', dataIndex: 'testedOn', width: 140 }, { key: 'batch', title: '批次', dataIndex: 'batch', width: 180 },
          ]),
          ...(view !== 'requirements' ? [{ key: 'result', title: '结论', width: 100, render: (_: unknown, row: Check | Requirement | Solder) => 'conclusion' in row && row.conclusion ? <Tag color={row.conclusion === 'NG' ? 'red' : 'green'}>{conclusionLabels[row.conclusion]}</Tag> : '—' }] : []),
          { key: 'version', title: '版本', dataIndex: 'version', width: 80 },
        ]} />}
    </IncomingFilters>
    {recordId && !record ? <Drawer open title={titles[view]} onClose={() => select()}>{detail.loading ? <Spin /> : <IncomingError error={detail.error} retry={detail.reload} />}</Drawer> : null}
    {allowed && view === 'checks' && isCheck(record) ? <CheckEditor key={`${record.id}:${record.version}`} {...actions} record={record} canAssign={canConfigure} canReview={grants.has('supplier-incoming:key-materials:review') && record.responsibleSqeId === userId} canRegister={grants.has('supplier-incoming:defects:write')} /> : null}
    {allowed && view === 'checks' && create && writable ? <CreateCheck {...actions} inspectionId={inspectionId} /> : null}
    {allowed && view === 'requirements' && ((record && 'requirements' in record && !('status' in record)) || (create && writable)) ? <RequirementEditor key={record?.version ?? 'new'} {...actions} record={record as Requirement | undefined} /> : null}
    {allowed && view === 'solderability' && ((record && 'testedOn' in record) || (create && writable)) ? <SolderEditor key={record?.version ?? 'new'} {...actions} record={record as Solder | undefined} /> : null}
    {inspectionId && !grants.loading && !writable ? <Alert type="warning" showIcon title="当前账号无权登记重点物料检查" /> : null}
  </main>;
}

function isCheck(record: Check | Requirement | Solder | undefined): record is Check {
  return !!record && 'requirementVersion' in record;
}

function evidenceSummary(record: Check) {
  return record.missingEvidence.length ? `缺少${record.missingEvidence.map(kind => kindLabels[kind]).join('、')}` : '证据齐全';
}

function EditDrawer({ title, busy, close, children }: { title: string; busy: boolean; close: () => void; children: ReactNode }) {
  const requestLeave = useNavigationGuard();
  return <Drawer open title={title} size="large" onClose={() => requestLeave(close, true)} keyboard={!busy} closable={!busy} mask={{ closable: false }}><div className="supplier-incoming-detail">{children}</div></Drawer>;
}

function CreateCheck({ organizationId, inspectionId, close, saved, onDenied }: Editor<Check> & { inspectionId?: string }) {
  const [material, setMaterial] = useState<string>();
  const [profile, setProfile] = useState<string>();
  const source = useIncomingRead<Schemas['IncomingInspectionDto']>(inspectionId ? incomingUrl(`${incomingApi}/inspections/${inspectionId}`, organizationId) : undefined);
  const materialCode = source.data?.materialCode ?? material;
  const applicable = useIncomingRead<Schemas['KeyMaterialRequirementPageDto']>(materialCode ? incomingUrl(endpoints.requirements, organizationId, new URLSearchParams({ materialCode })) : undefined);
  const requirement = applicable.data?.items[0];
  const mutation = useIncomingMutation(onDenied);
  useUnsavedChanges(!!material || !!profile);
  return <EditDrawer title="新建重点物料检查" busy={mutation.busy} close={close}>
    <IncomingError error={source.error || applicable.error || mutation.error} retry={source.error ? source.reload : applicable.error ? applicable.reload : undefined} />
    <Form layout="vertical" disabled={mutation.busy} onFinish={() => { if (materialCode && requirement) void mutation.run<Check>(endpoints.checks, 'POST', { organizationId, inspectionId: inspectionId ?? null, materialCode, profileId: profile ?? null } satisfies Schemas['CreateKeyMaterialCheckDto'], saved); }}>
      <Form.Item label="物料编码"><MaterialMasterSelect organizationId={organizationId} value={materialCode} disabled={!!inspectionId} originalCode={source.data?.materialCode} originalName={source.data?.materialName} onChange={setMaterial} /></Form.Item>
      {!inspectionId ? <Form.Item label="供应商"><SupplierReferenceSelect value={profile} onChange={setProfile} path={referencePath('profiles', organizationId)} /></Form.Item> : null}
      {materialCode && applicable.data ? requirement ? <Descriptions column={1} items={requirement.requirements.map(item => ({ key: item.kind, label: kindLabels[item.kind], children: item.parameters }))} /> : <Alert type="warning" showIcon title="该物料尚未配置检查要求" /> : null}
      <Button type="primary" htmlType="submit" loading={mutation.busy} disabled={!requirement}>创建检查草稿</Button>
    </Form>
  </EditDrawer>;
}

function CheckEditor({ record, organizationId, writable, canAssign, canReview, canRegister, close, saved, onDenied }: Editor<Check> & { record: Check; canAssign: boolean; canReview: boolean; canRegister: boolean }) {
  const canEdit = writable && (record.status === 'DRAFT' || record.status === 'SUPPLEMENT_REQUIRED');
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [evidence, setEvidence] = useState(record.evidence);
  const [reviewer, setReviewer] = useState<string>();
  const [note, setNote] = useState('');
  const [previewRequirements, setPreviewRequirements] = useState(false);
  const canRefreshRequirements = canEdit && record.status === 'DRAFT';
  const latestRequirements = useIncomingRead<Requirement>(canRefreshRequirements && previewRequirements
    ? incomingUrl(`${endpoints.requirements}/${record.requirementId}`, organizationId) : undefined);
  const latest = latestRequirements.data;
  const candidate = latest && latest.id === record.requirementId && latest.version > record.requirementVersion ? latest : undefined;
  const mutation = useIncomingMutation(onDenied);
  const requirementsChanged = mutation.error instanceof ApiError && mutation.error.code === 'SUPPLIER_KEY_MATERIAL_REQUIREMENT_CHANGED';
  const uploading = Object.values(pending).some(Boolean);
  const lock = mutation.busy || uploading;
  const blockSubmit = dirty || lock;
  useUnsavedChanges(dirty || uploading || !!reviewer || !!note.trim());
  const path = `${endpoints.checks}/${record.id}`;
  const run = (suffix: string, body: Schemas['UpdateKeyMaterialCheckDto'] | Schemas['AssignKeyMaterialCheckDto'] | Schemas['ReviewKeyMaterialCheckDto']) => void mutation.run<Check>(incomingUrl(`${path}${suffix}`, organizationId), 'PUT', body, saved);
  function confirmRequirements(requirement: Requirement) {
    if (blockSubmit) return;
    const retained = record.evidence.filter(item => {
      const original = record.requirements.find(entry => entry.kind === item.kind);
      const next = requirement.requirements.find(entry => entry.kind === item.kind);
      if (!original || !next || original.parameters !== next.parameters) return false;
      const previousGuidance = new Set(original.guidanceFileIds ?? []);
      const nextGuidance = new Set(next.guidanceFileIds ?? []);
      return previousGuidance.size === nextGuidance.size && [...previousGuidance].every(fileId => nextGuidance.has(fileId));
    });
    setPreviewRequirements(false);
    run('', { expectedVersion: record.version, confirmRequirementVersion: requirement.version,
      ...(retained.length !== record.evidence.length ? { evidence: retained } : {}),
    } satisfies Schemas['UpdateKeyMaterialCheckDto']);
  }
  function updateEvidence(kind: Evidence['kind'], update: (item: Evidence) => Evidence) {
    setDirty(true);
    setEvidence(current => [...current.filter(item => item.kind !== kind), update(current.find(item => item.kind === kind) ?? { kind, fileIds: [] })]);
  }
  return <EditDrawer title={`重点物料检查 · ${record.materialCode}`} busy={lock} close={close}>
    <IncomingError error={canRefreshRequirements && requirementsChanged ? undefined : mutation.error} />
    <Space wrap><Tag>{statusLabels[record.status]}</Tag><Tag>{barcodeLabels[record.barcodeStatus as keyof typeof barcodeLabels]}</Tag><Tag>{evidenceSummary(record)}</Tag></Space>
    <Typography.Text type="secondary">检查要求版本 {record.requirementVersion}</Typography.Text>
    {canRefreshRequirements && <section className="supplier-incoming-detail-section">
      {requirementsChanged && <Alert type="warning" showIcon title="检查要求已变更，请查看并确认采用新版要求" />}
      <Button loading={latestRequirements.loading} disabled={lock} onClick={() => previewRequirements ? latestRequirements.reload() : setPreviewRequirements(true)}>查看最新检查要求</Button>
      <IncomingError error={latestRequirements.error} retry={latestRequirements.reload} />
      {candidate ? <Space orientation="vertical" style={{ width: '100%' }}>
        <Typography.Title level={4}>新版检查要求（版本 {candidate.version}）</Typography.Title>
        <Descriptions column={1} items={candidate.requirements.map(item => ({ key: item.kind, label: kindLabels[item.kind], children: item.parameters }))} />
        {candidate.requirements.some(item => item.guidanceFileIds?.length) ? <AttachmentPanel resource={{ resourceType: 'supplier-key-material-requirement', resourceId: candidate.id }}
          heading="新版指导附件" fileIds={[...new Set(candidate.requirements.flatMap(item => item.guidanceFileIds ?? []))]} readOnly /> : null}
        {dirty && <Typography.Text type="secondary">请先保存当前检查记录</Typography.Text>}
        <Typography.Text>变更或移除的检查项证据保留在原版本。请按新版要求补录证据。</Typography.Text>
        <Button type="primary" disabled={blockSubmit} onClick={() => confirmRequirements(candidate)}>确认采用新版要求</Button>
      </Space> : latest && <Typography.Text type="secondary">当前草稿已使用最新版检查要求</Typography.Text>}
    </section>}
    {record.materialName && <Descriptions column={1} items={[{ key: 'materialName', label: '物料名称', children: record.materialName }]} />}
    {record.inspectionId ? <Link to={incomingUrl(incomingPath, organizationId, new URLSearchParams({ inspectionId: record.inspectionId }))}>查看来料检验</Link> : null}
    {record.reviewNote ? <Alert type="info" showIcon title="核对意见" description={record.reviewNote} /> : null}
    <Form<Schemas['UpdateKeyMaterialCheckDto']> layout="vertical" disabled={!canEdit || mutation.busy} initialValues={record} onValuesChange={() => setDirty(true)} onFinish={values => run('', { ...values, expectedVersion: record.version, evidence })}>
      <div className="supplier-incoming-form-grid">
        <Form.Item name="inspectedOn" label="检验日期" normalize={(value: string) => value || null}><Input type="date" /></Form.Item>
        <Form.Item name="mesInspectionCode" label="MES 检验单编码"><Input maxLength={160} /></Form.Item>
        <Form.Item name="barcode" label="被测件追溯码"><Input maxLength={160} /></Form.Item>
        <Form.Item name="expectedBarcode" label="应匹配追溯码"><Input maxLength={160} /></Form.Item>
        <Form.Item name="conclusion" label="检验结论"><Select options={optionList(conclusionLabels)} /></Form.Item>
      </div>
      {record.requirements.map(requirement => {
        const item = evidence.find(entry => entry.kind === requirement.kind);
        const kind = requirement.kind;
        return <section key={kind} className="supplier-incoming-detail-section">
          <Typography.Title level={4}>{kindLabels[kind]}</Typography.Title><Typography.Paragraph>{requirement.parameters}</Typography.Paragraph>
          {requirement.guidanceFileIds?.length ? <AttachmentPanel resource={{ resourceType: 'supplier-key-material-requirement', resourceId: record.requirementId }} heading="指导附件" fileIds={requirement.guidanceFileIds} readOnly /> : null}
          <Form.Item label="检查记录"><Input.TextArea aria-label={`${kindLabels[kind]}检查记录`} value={item?.observation ?? ''} maxLength={4000} onChange={event => updateEvidence(kind, old => ({ ...old, observation: event.target.value }))} /></Form.Item>
          <AttachmentPanel resource={{ resourceType: 'supplier-key-material-check', resourceId: record.id }} heading="检查证据" fileIds={item?.fileIds ?? []} readOnly={!canEdit || mutation.busy}
            onLocalPendingChange={value => setPending(old => old[kind] === value ? old : { ...old, [kind]: value })}
            onReady={file => updateEvidence(kind, old => ({ ...old, fileIds: [...new Set([...old.fileIds, file.id])] }))}
            onDetach={fileId => updateEvidence(kind, old => ({ ...old, fileIds: old.fileIds.filter(id => id !== fileId) }))} />
        </section>;
      })}
      {canEdit ? <Space wrap><Button type="primary" htmlType="submit" loading={mutation.busy} disabled={uploading}>保存检查</Button><Button disabled={blockSubmit || (canRefreshRequirements && (requirementsChanged || !!candidate))} onClick={() => run('/submit', { expectedVersion: record.version })}>提交核对</Button></Space> : null}
    </Form>
    {canAssign && (record.status === 'PENDING_REVIEW' || record.status === 'AWAITING_ASSIGNMENT') ? <Space wrap>
      <SupplierReferenceSelect placeholder="选择责任 SQE" value={reviewer ?? record.responsibleSqeId ?? undefined} onChange={setReviewer} path={referencePath('reviewers', organizationId)} disabled={lock} />
      <Button disabled={!reviewer || lock || reviewer === record.responsibleSqeId} onClick={() => reviewer && run('/assign', { expectedVersion: record.version, responsibleSqeId: reviewer })}>{record.status === 'AWAITING_ASSIGNMENT' ? '指派核对' : '改派核对'}</Button>
    </Space> : null}
    {canReview && record.status === 'PENDING_REVIEW' ? <Space orientation="vertical">
      <Input.TextArea aria-label="核对意见" placeholder="要求补充时请填写核对意见" maxLength={4000} value={note} onChange={event => setNote(event.target.value)} disabled={lock} />
      <Space wrap><Button type="primary" disabled={lock || record.barcodeStatus !== 'MATCH' || !!record.missingEvidence.length} onClick={() => run('/review', { expectedVersion: record.version, decision: 'CONFIRM', note: note.trim() || undefined })}>确认核对</Button>
        <Button disabled={lock || !note.trim()} onClick={() => run('/review', { expectedVersion: record.version, decision: 'SUPPLEMENT', note: note.trim() })}>要求补充</Button></Space>
    </Space> : null}
    {canRegister && record.conclusion === 'NG' && ['PENDING_REVIEW', 'AWAITING_ASSIGNMENT', 'CONFIRMED'].includes(record.status) ? <Link to={defectSourceUrl('KEY_MATERIAL_CHECK', record.id, record.version, organizationId)}>登记来料不良</Link> : null}
  </EditDrawer>;
}

function RequirementEditor({ record, writable, organizationId, close, saved, onDenied }: Editor<Requirement>) {
  const [items, setItems] = useState<RequirementItem[]>(record?.requirements ?? []);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const mutation = useIncomingMutation(onDenied);
  const uploading = Object.values(pending).some(Boolean);
  useUnsavedChanges(dirty || uploading);
  function guidance(kind: RequirementItem['kind'], fileId: string, attach: boolean) {
    setDirty(true);
    setItems(current => current.map(item => item.kind === kind ? { ...item, guidanceFileIds: attach ? [...new Set([...(item.guidanceFileIds ?? []), fileId])] : item.guidanceFileIds?.filter(id => id !== fileId) } : item));
  }
  return <EditDrawer title="适用物料与检查要求" busy={mutation.busy || uploading} close={close}>
    <IncomingError error={mutation.error} />
    <Form<Schemas['CreateKeyMaterialRequirementDto']> layout="vertical" disabled={!writable || mutation.busy} initialValues={record} onValuesChange={() => setDirty(true)} onFinish={values => {
      const input: Schemas['CreateKeyMaterialRequirementDto'] = { ...values, organizationId, requirements: items };
      void mutation.run<Requirement>(record ? `${endpoints.requirements}/${record.id}` : endpoints.requirements, record ? 'PUT' : 'POST', record ? { ...input, expectedVersion: record.version } satisfies Schemas['UpdateKeyMaterialRequirementDto'] : input, saved);
    }}>
      <div className="supplier-incoming-form-grid">
        <Form.Item name="materialCode" label="物料编码" rules={[{ required: true, whitespace: true }]}><MaterialMasterSelect organizationId={organizationId} originalCode={record?.materialCode} originalName={record?.materialName} /></Form.Item>
        <Form.Item name="responsibleSqeId" label="默认核对 SQE"><SupplierReferenceSelect path={referencePath('reviewers', organizationId)} /></Form.Item>
      </div>
      {writable ? <Form.Item label="适用检查项"><Select aria-label="适用检查项" mode="multiple" value={items.map(item => item.kind)} options={optionList(kindLabels)} onChange={(kinds: RequirementItem['kind'][]) => { setDirty(true); setItems(kinds.map(kind => items.find(item => item.kind === kind) ?? { kind, parameters: '' })); }} /></Form.Item> : null}
      {items.map(item => <section key={item.kind} className="supplier-incoming-detail-section">
        <Typography.Title level={4}>{kindLabels[item.kind]}</Typography.Title>
        <Form.Item label="检查参数"><Input.TextArea aria-label={`${kindLabels[item.kind]}检查参数`} value={item.parameters} maxLength={4000} onChange={event => { setDirty(true); setItems(current => current.map(entry => entry.kind === item.kind ? { ...entry, parameters: event.target.value } : entry)); }} /></Form.Item>
        {record ? <AttachmentPanel resource={{ resourceType: 'supplier-key-material-requirement', resourceId: record.id }} heading="指导附件" fileIds={item.guidanceFileIds ?? []} readOnly={!writable || mutation.busy}
          onLocalPendingChange={value => setPending(current => current[item.kind] === value ? current : { ...current, [item.kind]: value })}
          onReady={file => guidance(item.kind, file.id, true)} onDetach={fileId => guidance(item.kind, fileId, false)} /> : null}
      </section>)}
      {writable ? <Button type="primary" htmlType="submit" loading={mutation.busy} disabled={uploading || !items.length || items.some(item => !item.parameters.trim())}>保存检查要求</Button> : null}
    </Form>
  </EditDrawer>;
}

function SolderEditor({ record, writable, organizationId, close, saved, onDenied }: Editor<Solder>) {
  const [files, setFiles] = useState(record?.evidenceFileIds ?? []);
  const [dirty, setDirty] = useState(false);
  const [uploading, setUploading] = useState(false);
  const mutation = useIncomingMutation(onDenied);
  useUnsavedChanges(dirty || uploading);
  return <EditDrawer title="可焊性记录" busy={mutation.busy || uploading} close={close}>
    <IncomingError error={mutation.error} />
    <Form<Schemas['CreateSolderabilityRecordDto']> layout="vertical" initialValues={record} disabled={!writable || mutation.busy} onValuesChange={() => setDirty(true)} onFinish={values => {
      const input: Schemas['CreateSolderabilityRecordDto'] = { ...values, organizationId, evidenceFileIds: files };
      void mutation.run<Solder>(record ? `${endpoints.solderability}/${record.id}` : endpoints.solderability, record ? 'PUT' : 'POST', record ? { ...input, expectedVersion: record.version } satisfies Schemas['UpdateSolderabilityRecordDto'] : input, saved);
    }}>
      <div className="supplier-incoming-form-grid">
        <Form.Item name="materialCode" label="物料编码" rules={[{ required: true, whitespace: true }]}><MaterialMasterSelect organizationId={organizationId} originalCode={record?.materialCode} originalName={record?.materialName} /></Form.Item>
        <Form.Item name="profileId" label="供应商"><SupplierReferenceSelect path={referencePath('profiles', organizationId)} /></Form.Item>
        <Form.Item name="testedOn" label="测试日期" rules={[{ required: true }]}><Input type="date" /></Form.Item>
        <Form.Item name="batch" label="批次"><Input maxLength={160} /></Form.Item>
        <Form.Item name="conclusion" label="可焊性结论" rules={[{ required: true }]}><Select options={optionList(conclusionLabels)} /></Form.Item>
      </div>
      <Form.Item name="observation" label="测试记录"><Input.TextArea maxLength={4000} /></Form.Item>
      {record ? <AttachmentPanel resource={{ resourceType: 'supplier-solderability', resourceId: record.id }} heading="测试照片" fileIds={files} imagesOnly readOnly={!writable || mutation.busy}
        onLocalPendingChange={setUploading} onReady={file => { setDirty(true); setFiles(current => [...new Set([...current, file.id])]); }}
        onDetach={fileId => { setDirty(true); setFiles(current => current.filter(id => id !== fileId)); }} /> : null}
      {writable ? <Button type="primary" htmlType="submit" loading={mutation.busy} disabled={uploading}>保存可焊性记录</Button> : null}
    </Form>
  </EditDrawer>;
}
