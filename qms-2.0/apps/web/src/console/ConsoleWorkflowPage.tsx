import { Alert, Button, Collapse, Form, Select, Space, Spin, Typography } from 'antd';
import type { components } from '@qms/contracts';
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { ApiError, apiRequest, csrfToken, safeAccountError } from '../api/client';
import { IncomingIssueConfiguration } from '../features/workflows/IncomingIssueConfiguration';
import { useLanguage } from '../i18n/Language';
import { useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../work-tabs/workTabsStore';
import { useConsoleContext } from './ConsoleLayout';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const uuidPattern = new RegExp(`^${uuid}$`, 'i');
const ledgerEndpoint = '/api/v1/process-quality/ledger-workflow-configuration';
const eightDEndpoint = '/api/v1/process-quality/eight-d-workflow-configuration';
type LedgerConfiguration = components['schemas']['ProcessLedgerWorkflowConfigurationDto'];
type LedgerUpdate = components['schemas']['UpdateProcessLedgerWorkflowConfigurationDto'];
type EightDConfiguration = components['schemas']['ProcessEightDWorkflowConfigurationDto'];
type EightDUpdate = components['schemas']['UpdateProcessEightDWorkflowConfigurationDto'];
type ProblemConfiguration = components['schemas']['ProblemWorkflowConfigurationDto'];
type ProblemUpdate = components['schemas']['UpdateProblemWorkflowConfigurationDto'];
type ProblemStage = ProblemUpdate['stages'][number]['stage'];
type PositionSelection<Key extends string> = { key: Key; positionIds: string[] };
type EditorConfiguration<Key extends string> = Pick<LedgerConfiguration, 'version' | 'positions'> & {
  selections: PositionSelection<Key>[];
  missing?: readonly Key[];
};
type WorkflowEditor<Key extends string> = {
  endpoint: string;
  labels: readonly (readonly [Key, string, string, (readonly [string, string])?])[];
  positionPolicy?: 'stage' | 'manual-issue';
  read: (init: RequestInit) => Promise<EditorConfiguration<Key>>;
  body: (expectedVersion: number, selections: PositionSelection<Key>[]) => LedgerUpdate | EightDUpdate | ProblemUpdate;
};

const ledgerEditor: WorkflowEditor<LedgerUpdate['boards'][number]['board']> = {
  endpoint: ledgerEndpoint,
  labels: [
    ['REGISTRATION', '表单登记', 'Registration'],
    ['ANALYSIS', '分析进度维护', 'Analysis progress'],
    ['RESPONSIBILITY', '责任判定', 'Responsibility assessment'],
    ['DISPOSITION', '处置维护', 'Disposition'],
    ['CLOSURE', '台账关闭判定', 'Ledger closure'],
  ],
  async read(init) {
    const { version, positions, boards } = await apiRequest<LedgerConfiguration>(ledgerEndpoint, init, init.method === 'PUT' ? { replayAfterReauthentication: false } : undefined);
    return { version, positions, selections: boards.map(({ board, positionIds }) => ({ key: board, positionIds })) };
  },
  body: (expectedVersion, selections) => ({ expectedVersion, boards: selections.map(({ key, positionIds }) => ({ board: key, positionIds })) }),
};

const eightDEditor: WorkflowEditor<EightDUpdate['stages'][number]['stage']> = {
  endpoint: eightDEndpoint,
  labels: [['ISSUE', '发单', 'Issue']],
  async read(init) {
    const { version, positions, stages, missingStages } = await apiRequest<EightDConfiguration>(eightDEndpoint, init, init.method === 'PUT' ? { replayAfterReauthentication: false } : undefined);
    return { version, positions, selections: stages.map(({ stage, positionIds }) => ({ key: stage, positionIds })), missing: missingStages };
  },
  body: (expectedVersion, selections) => ({ expectedVersion, stages: selections.map(({ key, positionIds }) => ({ stage: key, positionIds })) }),
};

function problemWorkflowEditor(slug: string, labels: WorkflowEditor<ProblemStage>['labels']): WorkflowEditor<ProblemStage> {
  const endpoint = `/api/v1/problem-workflow-configurations/${slug}`;
  return {
    endpoint, labels, positionPolicy: slug === 'business-people' ? undefined : slug === 'incoming-eight-d' ? 'manual-issue' : 'stage',
    async read(init) {
      const { version, positions, stages } = await apiRequest<ProblemConfiguration>(endpoint, init, init.method === 'PUT' ? { replayAfterReauthentication: false } : undefined);
      return { version, positions, selections: stages.map(({ stage, positionIds }) => ({ key: stage, positionIds })) };
    },
    body: (expectedVersion, selections) => ({ expectedVersion, stages: selections.map(({ key, positionIds }) => ({ stage: key, positionIds })) }),
  };
}

const peopleEditor = problemWorkflowEditor('business-people', [
  ['QUALITY_ENGINEER', '客诉责任工程师', 'Engineer responsible for the complaint', [
    '用于客诉登记及责任交接，确定负责调查、维护和关闭客诉的工程师。',
    'When registering or handing over a complaint, select the engineer responsible for investigating, maintaining and closing it.',
  ]],
  ['FOLLOWER', '客诉过程跟进人', 'Complaint follow-up contact', [
    '用于选择客诉台账和客诉解析清单共用的「当前跟进人」，调整后不转移整单责任。',
    'The complaint ledger and analysis list share the current follow-up contact. Changing this contact does not transfer responsibility for the complaint.',
  ]],
  ['FAE', '客诉 FAE 解析人员', 'Complaint FAE analyst', [
    '用于启动或调整客诉解析时选择负责失效分析的人员。',
    'Select the failure analyst when starting or updating a complaint analysis.',
  ]],
  ['SQE', '物料解析责任 SQE（含制程复核）', 'Material analysis SQE (including process review)', [
    '用于客诉失效物料、制程不合格台账及物料解析的责任人选择，制程复核与物料解析共用同一责任 SQE。',
    'Select the SQE for failed materials in complaints, process defects and material analysis. The same SQE handles process review and material analysis.',
  ]],
]);
const customerLedgerEditor = problemWorkflowEditor('customer-ledger', [
  ['REGISTRATION', '基本信息', 'Basic information'],
  ['ANALYSIS', '失效分析', 'Failure analysis'],
  ['RESPONSIBILITY', '责任判断', 'Responsibility assessment'],
  ['DISPOSITION', '处置跟进', 'Disposition follow-up'],
  ['CLOSURE', '关闭跟进', 'Closure follow-up'],
]);
const customerEightDEditor = problemWorkflowEditor('customer-eight-d', [['ISSUE', '发单', 'Issue']]);
const incomingLedgerEditor = problemWorkflowEditor('incoming-ledger', [['REGISTRATION', '登记', 'Registration']]);
const incomingEightDEditor = problemWorkflowEditor('incoming-eight-d', [['ISSUE', '手动发单', 'Manual issue']]);

export function ConsoleWorkflowPage() {
  const { context } = useConsoleContext();
  const { locale } = useLanguage();
  const text = (zh: string, en: string) => locale === 'en-US' ? en : zh;
  return <WorkflowScope path="/console/workflows">{session => <Collapse items={[{
    key: 'process-ledger', label: text('制程不合格台账', 'Process defect ledger'),
    children: <WorkflowPositionConfiguration session={session} editor={ledgerEditor} />,
  }, {
    key: 'process-eight-d', label: text('制程内部 8D', 'Internal Process 8D'),
    children: <WorkflowPositionConfiguration session={session} editor={eightDEditor} />,
  }, {
    key: 'business-people', label: text('业务人员候选岗位', 'Candidate positions'),
    children: <><Typography.Paragraph>{text(
      '各项可多选岗位。留空时不额外限制候选岗位，人员仍须满足当前组织的有效任职和业务资格要求。配置仅限定可选人员，不授予办理权限。',
      'Select one or more positions per role. An empty field adds no position restriction. Candidates still need an active assignment in this organization and the required business qualifications. This setting limits the candidate list and does not grant permission to act.',
    )}</Typography.Paragraph>
      <WorkflowPositionConfiguration session={session} editor={peopleEditor} /></>,
  }, {
    key: 'customer-ledger', label: text('客诉台账', 'Customer complaint ledger'),
    children: <WorkflowPositionConfiguration session={session} editor={customerLedgerEditor} />,
  }, {
    key: 'customer-eight-d', label: text('客诉 8D', 'Customer complaint 8D'),
    children: <WorkflowPositionConfiguration session={session} editor={customerEightDEditor} />,
  }, {
    key: 'incoming-ledger', label: text('来料不良台账', 'Incoming defect ledger'),
    children: <WorkflowPositionConfiguration session={session} editor={incomingLedgerEditor} />,
  }, {
    key: 'incoming-eight-d', label: text('来料 8D 发单', 'Issue incoming 8D'),
    children: <Space orientation="vertical" size="large" style={{ width: '100%' }}>
      <WorkflowPositionConfiguration session={session} editor={incomingEightDEditor} />
      <IncomingIssueConfiguration key={context.targetOrganization.id} organizationId={context.targetOrganization.id}
        organizationName={context.targetOrganization.id === context.actor.homeOrganization.id ? undefined : context.targetOrganization.name} />
    </Space>,
  }]} />}</WorkflowScope>;
}

export function ConsoleEightDBindingsRedirect() {
  const { search, hash } = useLocation();
  return <WorkflowScope path="/console/eight-d-bindings">{() =>
    <Navigate to={{ pathname: '/console/workflows', search, hash }} replace />
  }</WorkflowScope>;
}

function WorkflowScope({ path, children }: { path: string; children: (session: string) => ReactNode }) {
  const { context } = useConsoleContext();
  const session = useWorkTabsStore(state => state.sessionScope);
  const location = useLocation();
  const { t } = useLanguage();
  const module = context.modules.find(item => item.key === 'workflows');
  const home = context.actor.homeOrganization.id;
  if (!module?.permissions.includes('workflow:manage') || module.scope !== 'SESSION_HOME' || module.coverage !== 'ORGANIZATION'
    || module.organizationId !== home || session !== `INTERNAL:${home}:${context.actor.id}`) {
    return <Alert type="warning" showIcon role="alert" title={t('无权访问此管理模块')} />;
  }
  const query = new URLSearchParams(location.search);
  const target = query.get('organizationId');
  if (location.pathname !== path || /%(?![0-9a-f]{2})/i.test(location.search)
    || [...query.keys()].some(key => key !== 'organizationId') || query.getAll('organizationId').length > 1
    || target !== null && (!uuidPattern.test(target) || target.toLowerCase() !== context.targetOrganization.id.toLowerCase())) {
    return <Alert type="error" showIcon role="alert" title={t('管理定位无效：链接无效或与当前管理范围不匹配。')} />;
  }
  return <Fragment key={session}>{children(session)}</Fragment>;
}

function WorkflowPositionConfiguration<Key extends string>({ session, editor }: { session: string; editor: WorkflowEditor<Key> }) {
  const { context, invalidate } = useConsoleContext();
  const { locale, t } = useLanguage();
  const text = (zh: string, en: string) => locale === 'en-US' ? en : zh;
  const fieldId = useId();
  const [configuration, setConfiguration] = useState<EditorConfiguration<Key>>();
  const [changes, setChanges] = useState<Partial<Record<Key, string[]>>>({});
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [reloadRequired, setReloadRequired] = useState(false);
  const [error, setError] = useState<unknown>();
  const lifetime = useRef<AbortController>(undefined);
  const writeLock = useRef(false);
  const leave = useNavigationGuard();
  const dirty = Object.keys(changes).length > 0;
  const positions = configuration?.positions.map(position => ({ value: position.id, label: position.name })) ?? [];
  const available = new Set(positions.map(position => position.value));
  const ledger = editor.endpoint === ledgerEndpoint;
  const selections = editor.labels.map(([key]) => ({ key, positionIds: changes[key] ?? configuration?.selections.find(item => item.key === key)?.positionIds ?? [] }));
  const missing = editor.labels.filter(([key]) => configuration?.missing?.includes(key)).map(([, zh, en]) => text(zh, en));
  const missingProblemStages = editor.positionPolicy && configuration && configuration.version > 0
    ? editor.labels.filter(([key]) => !configuration.selections.find(item => item.key === key)?.positionIds.some(id => available.has(id)))
      .map(([, zh, en]) => text(zh, en))
    : [];
  const hasInactivePositions = selections.some(({ positionIds }) => positionIds.some(id => !available.has(id)));
  const canSave = !hasInactivePositions && (configuration?.version === 0 || dirty);
  useUnsavedChanges(dirty);
  useNavigationBusy(busy);

  function report(cause: unknown) {
    if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
      lifetime.current?.abort();
      setConfiguration(undefined);
      setChanges({});
      setBusy(false);
      setDenied(true);
      invalidate();
    } else setError(cause);
  }

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const unsubscribe = useWorkTabsStore.subscribe((next, previous) => {
      if (next.sessionScope !== previous.sessionScope) controller.abort();
    });
    setLoading(true);
    setError(undefined);
    void editor.read({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setConfiguration(result);
      setChanges({});
      setReloadRequired(false);
    }).catch(cause => {
      if (!controller.signal.aborted) report(cause);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => { controller.abort(); unsubscribe(); };
  }, [editor, revision, session]);

  async function save() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || writeLock.current || loading || reloadRequired || !configuration || !canSave) return;
    const body = editor.body(configuration.version, selections);
    writeLock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const token = await csrfToken(signal);
      signal.throwIfAborted();
      const saved = await editor.read({
        method: 'PUT', signal, headers: { 'x-csrf-token': token, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body),
      });
      if (signal.aborted) return;
      setConfiguration(saved);
      setChanges({});
    } catch (cause) {
      if (signal.aborted) return;
      report(cause);
      if (!(cause instanceof ApiError) || !cause.status || cause.code === 'CLIENT_REAUTHENTICATION_COMPLETED' || [408, 409, 425].includes(cause.status) || cause.status >= 500) setReloadRequired(true);
    } finally {
      writeLock.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  if (denied) return <Alert type="warning" role="alert" title={t('无权访问此管理模块')} />;
  const locked = loading || busy || reloadRequired;
  return <Form layout="vertical" onFinish={() => void save()} style={{ maxWidth: 640 }}>
    <Space wrap style={{ marginBottom: 16 }}>
      <Typography.Text type="secondary">{text('会话组织', 'Session organization')}</Typography.Text>
      <Typography.Text>{context.actor.homeOrganization.name}</Typography.Text>
    </Space>
    {error != null && <Alert type="error" showIcon role="alert" style={{ marginBottom: 16 }}
      title={reloadRequired
        ? error instanceof ApiError && error.status === 409
          ? text('配置版本已变化，请重新读取配置。', 'The configuration has changed. Reload to continue.')
          : text('配置保存结果未确认，请重新读取配置。', 'The save result could not be confirmed. Reload to continue.')
        : t(safeAccountError(error))}
      action={(reloadRequired || !configuration) && <Button disabled={loading} onClick={() => leave(() => setRevision(value => value + 1))}>{text('重新读取配置', 'Reload configuration')}</Button>} />}
    {loading && <Spin aria-label={text('正在读取配置', 'Loading configuration')} />}
    {configuration && <>
      {ledger && <Typography.Paragraph>
        {configuration.version === 0 && text('首次保存前，台账沿用现有业务权限。', 'Until the first save, existing ledger permissions apply. ')}
        {text('可为每个板块选择多个岗位。保存后，未选择岗位的板块无法维护。', 'Select multiple positions per board. After saving, boards with no positions cannot be maintained.')}
      </Typography.Paragraph>}
      {editor.positionPolicy && <Typography.Paragraph>
        {configuration.version === 0 && text('首次保存前沿用现有业务权限。', 'Existing business permissions apply until the first save. ')}
        {text('保存后，缺少有效岗位的环节普通账号无法操作，平台管理员除外。', 'After saving, only platform administrators can act at stages without an active position.')}
      </Typography.Paragraph>}
      {missingProblemStages.length > 0 && <Alert type="warning" showIcon style={{ marginBottom: 16 }}
        title={text(`${missingProblemStages.join('、')}缺少有效岗位`, `No active positions for ${missingProblemStages.join(', ')}`)} />}
      {missing.length > 0 && <Alert type="warning" showIcon style={{ marginBottom: 16 }}
        title={text('缺少有效岗位，普通用户无法发单。', 'Standard users need an active position to issue a report.')} />}
      {hasInactivePositions && <Alert type="warning" showIcon style={{ marginBottom: 16 }} title={text('请移除已失效的岗位后再保存。', 'Remove inactive positions before saving.')} />}
      {editor.labels.map(([board, zh, en, purpose]) => {
        const label = text(zh, en);
        const id = `${fieldId}-${board}`;
        const saved = configuration.selections.find(item => item.key === board)?.positionIds ?? [];
        return <Form.Item key={board} label={label} htmlFor={id}
          extra={purpose ? <span id={id + '-purpose'}>{text(...purpose)}</span> : ledger && board === 'RESPONSIBILITY' && text('同时适用于物料登记和 SQE 指派。', 'Also applies to material registration and SQE assignment.')}>
          <Select id={id} aria-label={label} aria-describedby={purpose ? id + '-purpose' : undefined} mode="multiple" allowClear disabled={locked} style={{ maxWidth: '100%' }}
            placeholder={text('选择岗位', 'Select positions')}
            value={changes[board] ?? saved}
            options={positions}
            labelRender={({ label: positionLabel, value }) => positionLabel ?? `${text('已失效岗位', 'Inactive position')} · ${value}`}
            showSearch={{ optionFilterProp: 'label' }}
            onChange={(positionIds: string[]) => setChanges(current => {
              const next = { ...current, [board]: positionIds };
              if (positionIds.length === saved.length && positionIds.every(id => saved.includes(id))) delete next[board];
              return next;
            })} />
        </Form.Item>;
      })}
      <Button htmlType="submit" type="primary" loading={busy} disabled={locked || !canSave}>{text('保存配置', 'Save configuration')}</Button>
    </>}
  </Form>;
}
