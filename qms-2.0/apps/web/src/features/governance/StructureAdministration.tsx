import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Descriptions, Form, Input, Modal, Select, Space, Spin, Tabs } from 'antd';
import { LedgerTable, useLedgerPageSize } from '../../ui/ledger';
import { useNavigate } from 'react-router-dom';
import type { components } from '@qms/contracts';
import { ApiError, apiRequest, createAdminMutation } from '../../api/client';
import type { AdminOrganization, AdminUser } from '../admin/admin';
import { PositionSelector } from '../admin/PositionSelector';
import type { AuthorizationPreview } from '../admin/position-authorization';
import { allStructurePages as allPages, configurationPath, organizationPath, type Department, type Position, type PositionCategory, type UserPosition } from './governance';
import { GovernanceFeedback } from './GovernanceFeedback';
import { useLanguage } from '../../i18n/Language';
import { useCompletedSessionNavigation, useNavigationBusy, useNavigationGuard, useUnsavedChanges } from '../../layouts/UnsavedChanges';
import { StructureLifecycleActions } from './OrganizationAdministration';
import { PositionRolesDrawer } from './PositionRolesDrawer';
import { DepartmentResponsibilities } from './DepartmentResponsibilities';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { PositionMembers } from './PositionMembers';
import { AdministrativeForceDeleteDialog } from './AdministrativeForceDeleteDialog';

type StructureProps = { organization: AdminOrganization; onDenied?: (error: ApiError) => void; workspace?: { departments: Department[]; departmentId?: string; organizationDetails?: ReactNode; onRefresh: () => void; onChanged: () => void; showAssignments?: boolean; onShowAssignments?: (show: boolean) => void } };
type DirectoryRead<Row> = { revision: number; items?: Row[]; error?: unknown };

function structureRead() {
  const controller = new AbortController();
  const unsubscribe = useWorkTabsStore.subscribe((next, previous) => {
    if (next.sessionScope !== previous.sessionScope) controller.abort();
  });
  return { signal: controller.signal, stop: () => { controller.abort(); unsubscribe(); } };
}

export function StructureAdministration(props: StructureProps) {
  const sessionScope = useWorkTabsStore((state) => state.sessionScope);
  return <StructureScope key={JSON.stringify([sessionScope, props.organization.id, [...props.organization.permissions].sort(), props.workspace?.departmentId])} {...props} />;
}

function StructureScope({ organization, workspace, onDenied }: StructureProps) {
  const scopeId = workspace ? `department:${workspace.departmentId ?? 'root'}` : 'all';
  const departmentLedgerId = `structure-departments:${scopeId}`;
  const positionLedgerId = `structure-positions:${scopeId}`;
  const assignmentLedgerId = `structure-assignments:${scopeId}`;
  const [departmentPageSize, setDepartmentPageSize] = useLedgerPageSize(departmentLedgerId, organization.id);
  const [positionPageSize, setPositionPageSize] = useLedgerPageSize(positionLedgerId, organization.id);
  const [assignmentPageSize, setAssignmentPageSize] = useLedgerPageSize(assignmentLedgerId, organization.id);
  const [pages, setPages] = useState({ departments: 1, positions: 1, assignments: 1 });
  const { t, locale } = useLanguage();
  const navigate = useNavigate();
  const completeSessionNavigation = useCompletedSessionNavigation();
  const [standaloneDepartments, setStandaloneDepartments] = useState<Department[]>([]);
  const [positionRead, setPositionRead] = useState<DirectoryRead<Position>>();
  const [categoryRead, setCategoryRead] = useState<DirectoryRead<PositionCategory>>();
  const [revision, setRevision] = useState(0);
  const [activeTab, setActiveTab] = useState(workspace?.showAssignments ? 'assignments' : 'departments');
  const [showEditor, setShowEditor] = useState(false);
  const [membersRevision, setMembersRevision] = useState(0);
  const [departmentsLoading, setDepartmentsLoading] = useState(!workspace);
  const [error, setError] = useState<unknown>();
  const [editor, setEditor] = useState<{ kind: 'department' | 'position'; record?: Department | Position }>();
  const [saving, setSaving] = useState(false);
  const [editorDirty, setEditorDirty] = useState(false);
  const [userId, setUserId] = useState('');
  const [loadedUserId, setLoadedUserId] = useState<string>();
  const [assignments, setAssignments] = useState<UserPosition[]>([]);
  const [selectedPositions, setSelectedPositions] = useState<string[]>([]);
  const [expectedPositions, setExpectedPositions] = useState<string[]>([]);
  const [assignmentPreview, setAssignmentPreview] = useState<AuthorizationPreview>();
  const [assignmentConflict, setAssignmentConflict] = useState(false);
  const [assignmentRefreshError, setAssignmentRefreshError] = useState<unknown>();
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [userRevision, setUserRevision] = useState(0);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState<unknown>();
  const [rolePosition, setRolePosition] = useState<Position>();
  const roleTrigger = useRef<HTMLElement>(null);
  const structurePanel = useRef<HTMLElement>(null);
  const alive = useRef(false);
  const pending = useRef(false);
  const assignmentGeneration = useRef(0);
  const sessionEnding = useRef(false);
  const lifetime = useRef<AbortController | undefined>(undefined);
  const requestLeave = useNavigationGuard();
  const [form] = Form.useForm();
  const [mutate] = useState(createAdminMutation);
  const manage = organization.permissions.includes('organization:structure:manage');
  const canForceDelete = organization.permissions.includes('organization:departments:force-delete');
  const canForceDeletePosition = organization.permissions.includes('organization:positions:force-delete');
  const assign = organization.permissions.includes('organization:positions:assign');
  const readRoles = organization.permissions.includes('organization:structure:read') && organization.permissions.includes('account:roles:read');
  const writeRoles = readRoles && manage && organization.permissions.includes('account:roles:update') && organization.permissions.includes('account:roles:assign');
  const readUsers = organization.permissions.includes('account:users:read');
  const showRoster = !!workspace && readUsers && organization.type === 'INTERNAL' && organization.permissions.includes('organization:structure:read');
  const showUserPicker = !showRoster || showEditor;
  const needsPositions = activeTab === 'positions' || activeTab === 'assignments' || activeTab === 'management';
  const needsCategories = activeTab === 'positions' && organization.permissions.includes('configuration:read');
  const workspaceDepartments = workspace?.departments;
  const departments = useMemo(() => workspaceDepartments ? workspaceDepartments.filter(entry => entry.organizationId === organization.id) : standaloneDepartments, [workspaceDepartments, standaloneDepartments, organization.id]);
  const currentPositions = positionRead?.revision === revision ? positionRead : undefined;
  const currentCategories = categoryRead?.revision === revision ? categoryRead : undefined;
  const positions = currentPositions?.items ?? [];
  const categories = currentCategories?.items ?? [];
  const loading = (!workspaceDepartments && departmentsLoading) || (needsPositions && !currentPositions) || (needsCategories && !currentCategories);
  const directoryFailed = (needsPositions && !!currentPositions?.error) || (needsCategories && !!currentCategories?.error);
  const selectedDepartment = departments.find(entry => entry.id === workspace?.departmentId);
  const visiblePositions = workspace ? positions.filter(entry => entry.departmentId === (workspace.departmentId ?? null)) : positions;
  const visibleDepartments = workspace?.departmentId ? departments.filter(entry => entry.id === workspace.departmentId) : departments;
  const reportError = useCallback((cause: unknown) => {
    if (cause instanceof ApiError && cause.status === 401) {
      sessionEnding.current = true; setEditor(undefined); setEditorDirty(false); setLoadedUserId(undefined);
      completeSessionNavigation(() => { useWorkTabsStore.getState().reset(); navigate('/login', { replace: true }); });
    } else setError(cause);
  }, [completeSessionNavigation, navigate]);
  function refresh() {
    requestLeave(() => { setEditor(undefined); setEditorDirty(false); setLoadedUserId(undefined); setAssignmentPreview(undefined); if (workspace) workspace.onRefresh(); else setRevision(value => value + 1); });
  }
  function changeTab(key: string) {
    if (pending.current || key === activeTab) return;
    requestLeave(() => {
      setSelectedPositions(expectedPositions); setAssignmentPreview(undefined);
      if (editor) { setEditor(undefined); setEditorDirty(false); form.resetFields(); }
      setActiveTab(key);
      workspace?.onShowAssignments?.(key === 'assignments');
    });
  }
  useNavigationBusy(saving);
  useUnsavedChanges(!!editor && editorDirty);
  useUnsavedChanges(!!loadedUserId && JSON.stringify([...selectedPositions].sort()) !== JSON.stringify([...expectedPositions].sort()));
  useEffect(() => {
    alive.current = true; lifetime.current = new AbortController();
    return () => { alive.current = false; assignmentGeneration.current += 1; lifetime.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!readUsers || !showUserPicker || activeTab !== 'assignments') return;
    const { signal, stop } = structureRead();
    setUsersLoading(true); setUsers([]); setUsersError(undefined);
    const query = new URLSearchParams({ organizationId: organization.id, search: userSearch });
    void apiRequest<AdminUser[]>(`/api/v1/admin/users?${query}`, { signal }).then((result) => {
      if (!signal.aborted) setUsers(result.filter((user) => user.organizationId === organization.id));
    }).catch((cause) => { if (!signal.aborted) { if (cause instanceof ApiError && cause.status === 401) reportError(cause); else setUsersError(cause); } }).finally(() => { if (!signal.aborted) setUsersLoading(false); });
    return stop;
  }, [organization.id, readUsers, showUserPicker, activeTab, userSearch, userRevision, revision]);
  useEffect(() => {
    if (workspaceDepartments) return;
    const { signal, stop } = structureRead();
    setDepartmentsLoading(true); setError(undefined);
    void allPages<Department>(organizationPath(organization.id, '/departments'), signal)
      .then(items => { if (!signal.aborted) setStandaloneDepartments(items.filter(entry => entry.organizationId === organization.id)); })
      .catch(cause => { if (!signal.aborted) reportError(cause); })
      .finally(() => { if (!signal.aborted) setDepartmentsLoading(false); });
    return stop;
  }, [organization.id, revision, workspaceDepartments]);
  useEffect(() => {
    if (!needsPositions || currentPositions) return;
    const { signal, stop } = structureRead();
    void allPages<Position>(organizationPath(organization.id, '/positions'), signal)
      .then(items => { if (!signal.aborted) setPositionRead({ revision, items: items.filter(entry => entry.organizationId === organization.id) }); })
      .catch(cause => { if (!signal.aborted) { if (cause instanceof ApiError && cause.status === 401) reportError(cause); else setPositionRead({ revision, error: cause }); } });
    return stop;
  }, [organization.id, needsPositions, currentPositions, revision]);
  useEffect(() => {
    if (!needsCategories || currentCategories) return;
    const { signal, stop } = structureRead();
    void apiRequest<PositionCategory[]>(configurationPath(organization.id, 'position-categories'), { signal })
      .then(items => { if (!signal.aborted) setCategoryRead({ revision, items }); })
      .catch(cause => { if (!signal.aborted) { if (cause instanceof ApiError && cause.status === 401) reportError(cause); else setCategoryRead({ revision, error: cause }); } });
    return stop;
  }, [organization.id, needsCategories, currentCategories, revision]);
  function edit(kind: 'department' | 'position', record?: Department | Position) {
    if (kind === 'position' && (loading || directoryFailed)) return;
    form.resetFields(); form.setFieldsValue(record ?? { status: 'ACTIVE', departmentId: workspace?.departmentId, parentId: workspace?.departmentId });
    if (kind === 'position' && record && 'departmentId' in record && record.departmentId === null) form.setFieldValue('departmentId', '__organization_direct__');
    setEditorDirty(false); setError(undefined); setEditor({ kind, record });
  }
  async function save(values: { code: string; name: string; parentId?: string; departmentId: string; categoryId?: string; status: 'ACTIVE' | 'DISABLED' }) {
    if (!editor || !manage || pending.current || (editor.kind === 'position' && (loading || directoryFailed))) return;
    if (editor.kind === 'position' && values.departmentId !== '__organization_direct__' && !departments.some(entry => entry.id === values.departmentId && entry.status === 'ACTIVE')) return;
    pending.current = true;
    setSaving(true); setError(undefined);
    const session = useWorkTabsStore.getState().sessionScope;
    const current = () => alive.current && session === useWorkTabsStore.getState().sessionScope;
    const base = organizationPath(organization.id, editor.kind === 'department' ? '/departments' : '/positions');
    const detail = editor.kind === 'department' ? { parentId: values.parentId ?? null } : { departmentId: values.departmentId === '__organization_direct__' ? null : values.departmentId, categoryId: values.categoryId ?? null };
    try {
      if (editor.record) {
        if (editor.kind === 'department') {
          const body: components['schemas']['UpdateDepartmentDto'] = { code: values.code, name: values.name, parentId: values.parentId ?? null, expectedVersion: editor.record.version };
          await mutate(`${base}/${editor.record.id}`, 'PATCH', body);
        } else await mutate(`${base}/${editor.record.id}`, 'PATCH', { name: values.name, ...detail, status: values.status, expectedVersion: editor.record.version });
      }
      else await mutate(base, 'POST', { code: values.code, name: values.name, ...detail });
      if (current()) { setEditor(undefined); setEditorDirty(false); form.resetFields(); if (workspace) workspace.onChanged(); else setRevision((value) => value + 1); }
    } catch (cause) { if (current()) reportError(cause); } finally { pending.current = false; if (current()) setSaving(false); }
  }
  function effectivePositions(entries: UserPosition[]) {
    const now = Date.now();
    return [...new Set(entries.filter((entry) => new Date(entry.startedAt).getTime() <= now && (!entry.endedAt || new Date(entry.endedAt).getTime() > now)
      && entry.position.status === 'ACTIVE' && positions.some((position) => position.id === entry.positionId && position.status === 'ACTIVE')
      && (entry.position.departmentId === null || departments.some((department) => department.id === entry.position.departmentId && department.status === 'ACTIVE'))).map((entry) => entry.positionId))];
  }
  function acceptAssignments(result: UserPosition[], preserveDraft = false) {
    setAssignmentPreview(undefined);
    setAssignmentConflict(false);
    setAssignments(result);
    const ids = effectivePositions(result);
    if (!preserveDraft) setSelectedPositions(ids);
    setExpectedPositions(ids);
  }
  function selectUser(id: string) {
    requestLeave(() => { setUserId(id); setLoadedUserId(undefined); setAssignments([]); setSelectedPositions([]); setExpectedPositions([]); setAssignmentPreview(undefined); setAssignmentConflict(false); setAssignmentRefreshError(undefined); });
  }
  async function loadAssignments(preserveDraft = false) {
    if (pending.current || loading || directoryFailed || !userId.trim() || sessionEnding.current) return;
    const session = useWorkTabsStore.getState().sessionScope;
    const current = () => alive.current && session === useWorkTabsStore.getState().sessionScope;
    pending.current = true;
    setSaving(true); setError(undefined); setAssignmentRefreshError(undefined); setAssignmentPreview(undefined);
    if (!preserveDraft) setLoadedUserId(undefined);
    try {
      const result = await allPages<UserPosition>(organizationPath(organization.id, `/users/${encodeURIComponent(userId.trim())}/positions`), lifetime.current?.signal);
      if (current()) { acceptAssignments(result, preserveDraft); setLoadedUserId(userId.trim()); }
    } catch (cause) { if (current()) reportError(cause); } finally { pending.current = false; if (current()) setSaving(false); }
  }
  async function saveAssignments() {
    if (!loadedUserId || !assign || !assignmentPreview || assignmentConflict || pending.current || loading || directoryFailed || assignmentRefreshError || sessionEnding.current) return;
    const generation = ++assignmentGeneration.current;
    const sessionScope = useWorkTabsStore.getState().sessionScope;
    const current = () => alive.current && assignmentGeneration.current === generation && useWorkTabsStore.getState().sessionScope === sessionScope;
    pending.current = true;
    setSaving(true); setError(undefined);
    try {
      const body: components['schemas']['ReplaceUserPositionsWithPreviewDto'] = { positionIds: selectedPositions, expectedPositionIds: expectedPositions, authorizationBaseline: assignmentPreview.authorizationBaseline };
      const saved = await mutate<UserPosition[]>(organizationPath(organization.id, `/users/${encodeURIComponent(loadedUserId)}/positions`), 'PUT', body);
      if (!current()) return;
      acceptAssignments(saved);
      setMembersRevision(value => value + 1);
      try {
        const result = await allPages<UserPosition>(organizationPath(organization.id, `/users/${encodeURIComponent(loadedUserId)}/positions`), lifetime.current?.signal);
        if (current()) acceptAssignments(result);
      } catch (cause) {
        if (!current()) return;
        if (cause instanceof ApiError && cause.status === 401) {
          sessionEnding.current = true; setLoadedUserId(undefined);
          completeSessionNavigation(() => { useWorkTabsStore.getState().reset(); navigate('/login', { replace: true }); });
        } else setAssignmentRefreshError(cause);
      }
    } catch (cause) { if (current()) { reportError(cause); if (cause instanceof ApiError && cause.status === 409) { setAssignmentPreview(undefined); setAssignmentConflict(true); } } } finally { pending.current = false; if (current()) setSaving(false); }
  }
  const otherScopeAppointments = selectedPositions.filter(id => !visiblePositions.some(entry => entry.id === id));
  const codeColumn = { key: 'code', title: t('代码'), dataIndex: 'code' };
  const nameColumn = { key: 'name', title: t('名称'), dataIndex: 'name' };
  const statusColumn = { key: 'status', title: t('状态'), dataIndex: 'status', render: (value: string) => t(value === 'ACTIVE' ? '启用' : '停用') };
  const commonColumns = [codeColumn, nameColumn, statusColumn];
  const pagination = (kind: keyof typeof pages, pageSize: number, setPageSize: (size: number) => void) => ({ current: pages[kind], pageSize, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100], disabled: saving || loading, onChange: (page: number, size: number) => requestLeave(() => { setPages(value => ({ ...value, [kind]: size === pageSize ? page : 1 })); setPageSize(size); }) });
  function forceDelete(record: Department) {
    return <AdministrativeForceDeleteDialog path={organizationPath(organization.id, `/departments/${encodeURIComponent(record.id)}/force-delete`)} kind="DEPARTMENT" target={record} scopeKey={JSON.stringify([organization.id, [...organization.permissions].sort(), workspace?.departmentId])} allowed={canForceDelete} disabled={saving || loading} onBeforeOpen={() => { if (editor) form.resetFields(); setEditor(undefined); setEditorDirty(false); setSelectedPositions(expectedPositions); }} onDeleted={() => { if (workspace) workspace.onChanged(); else setRevision(value => value + 1); }} onDenied={onDenied} />;
  }
  function deletePosition(record: Position) {
    const path = organizationPath(organization.id, `/positions/${encodeURIComponent(record.id)}`);
    return <AdministrativeForceDeleteDialog path={`${path}/force-delete`} standardPath={manage ? path : undefined} kind="POSITION" target={record} scopeKey={scopeId} allowed={canForceDeletePosition} disabled={saving || loading} onBeforeOpen={() => {
      if (editor) form.resetFields();
      setEditor(undefined); setEditorDirty(false); setSelectedPositions(expectedPositions);
    }} onDeleted={() => {
      structurePanel.current?.focus();
      setLoadedUserId(undefined); setAssignmentPreview(undefined);
      setRevision(value => value + 1);
      workspace?.onChanged();
    }} onDenied={onDenied} />;
  }
  return <section ref={structurePanel} tabIndex={-1} className="governance-panel" aria-label={t('部门岗位')}>
    {!editor ? <GovernanceFeedback error={error} retry={refresh} /> : null}
    {needsPositions && <GovernanceFeedback error={currentPositions?.error} retry={!saving ? () => setPositionRead(undefined) : undefined} />}
    {needsCategories && <GovernanceFeedback error={currentCategories?.error} retry={!saving ? () => setCategoryRead(undefined) : undefined} />}
    {!!assignmentRefreshError && <Alert type="warning" showIcon title={t('任职已保存，但列表刷新失败。请重新加载任职后再编辑。')} description={assignmentRefreshError instanceof ApiError && assignmentRefreshError.traceId ? <span>{t('追踪标识')}：<code>{assignmentRefreshError.traceId}</code></span> : undefined} />}
    <Button disabled={saving || loading} onClick={refresh}>{t('刷新')}</Button>
    <Tabs activeKey={activeTab} onChange={changeTab} items={[
      { key: 'departments', label: t(workspace ? '基本信息' : '部门'), children: <>
        {workspace?.organizationDetails}
        {selectedDepartment && <><Descriptions title={selectedDepartment.name} column={1} size="small" items={[{ key: 'code', label: t('代码'), children: selectedDepartment.code }, { key: 'name', label: t('名称'), children: selectedDepartment.name }, { key: 'status', label: t('状态'), children: t(selectedDepartment.status === 'ACTIVE' ? '启用' : '停用') }]} />
        <Space wrap>{manage && <><Button disabled={saving} onClick={() => edit('department', selectedDepartment)}>{t('编辑')}</Button><StructureLifecycleActions key={`${selectedDepartment.id}:${selectedDepartment.version}`} path={organizationPath(organization.id, `/departments/${encodeURIComponent(selectedDepartment.id)}`)} record={selectedDepartment} onChanged={() => workspace?.onChanged()} /></>}{forceDelete(selectedDepartment)}</Space></>}
        <Space>{manage ? <Button disabled={saving || loading || selectedDepartment?.status === 'DISABLED'} onClick={() => edit('department')}>{t(workspace ? selectedDepartment ? '新增下级部门/科室' : '新增部门' : '新建')}</Button> : null}</Space><LedgerTable<Department> ledgerId={departmentLedgerId} organizationId={organization.id} requiredColumnKeys={['code', 'actions']} rowKey="id" loading={loading} pagination={pagination('departments', departmentPageSize, setDepartmentPageSize)} dataSource={workspace ? departments.filter(entry => entry.parentId === (workspace.departmentId ?? null)) : departments} columns={[...commonColumns, { key: 'parentId', title: t('上级部门'), dataIndex: 'parentId', render: (id: string) => departments.find((entry) => entry.id === id)?.name ?? '—' }, { key: 'actions', title: t('操作'), render: (_value, record) => <Space wrap>{manage ? <Button aria-label={workspace ? `${t('编辑')} · ${record.name}` : undefined} disabled={saving} onClick={() => edit('department', record)}>{t('编辑')}</Button> : !canForceDelete ? t('只读') : null}{forceDelete(record)}</Space> }]} /></> },
      { key: 'positions', label: t('岗位'), children: <><Space>{manage ? <Button disabled={saving || loading || selectedDepartment?.status === 'DISABLED'} onClick={() => edit('position')}>{t(workspace ? '新增岗位' : '新建')}</Button> : null}</Space><LedgerTable<Position> ledgerId={positionLedgerId} organizationId={organization.id} requiredColumnKeys={['code', 'actions']} className="position-structure-table" scroll={{ x: 820 }} rowKey="id" loading={loading} pagination={pagination('positions', positionPageSize, setPositionPageSize)} dataSource={visiblePositions} columns={[
        { ...codeColumn, width: 96 },
        { ...nameColumn, width: 184 },
        { ...statusColumn, width: 72 },
        { key: 'departmentId', title: t('部门'), dataIndex: 'departmentId', width: 156, render: (id: string | null) => id === null ? t('组织直属') : departments.find((entry) => entry.id === id)?.name ?? id },
        { key: 'categoryId', title: t('岗位类别'), dataIndex: 'categoryId', width: 112, render: (id: string) => categories.find((entry) => entry.id === id)?.name ?? id ?? '—' },
        { key: 'actions', title: t('操作'), width: 200, render: (_value, record) => <Space wrap size={4}>{manage ? <Button size="small" disabled={saving} onClick={() => edit('position', record)}>{t('编辑')}</Button> : !canForceDeletePosition ? t('只读') : null}{readRoles && <Button size="small" disabled={saving} onClick={(event) => { roleTrigger.current = event.currentTarget; setRolePosition(record); }}>{t('岗位权限')}</Button>}{deletePosition(record)}</Space> },
      ]} /></> },
      ...(selectedDepartment && organization.type === 'INTERNAL' ? [{ key: 'management', label: t('管理职责'), children: activeTab !== 'management' ? null : loading ? <Spin /> : directoryFailed ? null : <DepartmentResponsibilities organization={organization} departmentId={selectedDepartment.id} departments={departments} positions={positions} /> }] : []),
      { key: 'assignments', label: t('用户任职'), children: <div className="governance-panel">
        {showRoster && activeTab === 'assignments' && <>
          <div className="governance-toolbar">
            <Button type={assign ? 'primary' : 'default'} disabled={saving || loading || directoryFailed} aria-expanded={showEditor}
              onClick={() => requestLeave(() => {
                setSelectedPositions(expectedPositions); setLoadedUserId(undefined); setAssignmentPreview(undefined);
                setAssignmentRefreshError(undefined); setUserId(''); setUserSearch(''); setShowEditor(value => !value);
              })}>
              {showEditor ? (locale === 'en-US' ? 'Hide details' : '收起详情') : assign ? (locale === 'en-US' ? 'Manage users' : '管理用户') : t('历史任职')}
            </Button>
          </div>
          {!showEditor && <PositionMembers organizationId={organization.id} departmentId={workspace.departmentId} revision={membersRevision} disabled={saving} onSessionError={reportError} />}
        </>}
        {showUserPicker && <>
        <GovernanceFeedback error={usersError} retry={() => setUserRevision(value => value + 1)} />
        {readUsers ? <Select aria-label={t('用户')} showSearch={{ filterOption: false, onSearch: setUserSearch }} value={userId || undefined} onChange={selectUser} loading={usersLoading} disabled={saving} placeholder={t('用户')} options={users.map((user) => ({ value: user.id, label: `${user.username}${user.email ? ` · ${user.email}` : ''}`, disabled: user.status !== 'ACTIVE' }))} />
          : <label>{t('用户')} ID<Input aria-label={`${t('用户')} ID`} value={userId} onChange={(event) => selectUser(event.target.value)} disabled={saving} /></label>}<Button disabled={saving || loading || directoryFailed || !userId.trim()} onClick={() => requestLeave(() => void loadAssignments())}>{t('查看任职')}</Button>
        {loadedUserId ? <>
          {assignmentConflict && <Button disabled={saving || loading || directoryFailed} onClick={() => void loadAssignments(true)}>{t('读取最新任职基线')}</Button>}{workspace && otherScopeAppointments.length > 0 && <Alert type="info" showIcon title={t('其他范围任职（保留）')} description={otherScopeAppointments.map(id => positions.find(entry => entry.id === id)?.name ?? id).join(' · ')} />}
          <PositionSelector organizationId={organization.id} targetUserId={loadedUserId} directory={{ departments: visibleDepartments, positions: visiblePositions }} value={workspace ? selectedPositions.filter(id => visiblePositions.some(entry => entry.id === id)) : selectedPositions} previewPositionIds={selectedPositions} onChange={(value) => { setSelectedPositions(workspace ? [...selectedPositions.filter(id => !visiblePositions.some(entry => entry.id === id)), ...value.filter(id => visiblePositions.some(entry => entry.id === id))] : value); setAssignmentPreview(undefined); }} preview={assignmentPreview} onPreviewChange={setAssignmentPreview} disabled={!assign || saving || loading || directoryFailed || !!assignmentRefreshError || assignmentConflict} allowEmpty />
        {assign ? <Button disabled={saving || loading || directoryFailed || !!assignmentRefreshError || assignmentConflict || !assignmentPreview} loading={saving} onClick={() => void saveAssignments()}>{t('保存任职')}</Button> : null}
          <LedgerTable ledgerId={assignmentLedgerId} organizationId={organization.id} requiredColumnKeys={['position']} scroll={{ x: 600 }} rowKey="id" pagination={pagination('assignments', assignmentPageSize, setAssignmentPageSize)} dataSource={workspace ? assignments.filter(entry => entry.position.departmentId === (workspace.departmentId ?? null)) : assignments} columns={[{ key: 'position', title: t('岗位'), render: (_value, entry) => entry.position.name }, { key: 'startedAt', title: t('开始时间'), dataIndex: 'startedAt', render: (value: string) => new Date(value).toLocaleString(locale) }, { key: 'endedAt', title: t('结束时间'), dataIndex: 'endedAt', render: (value: string | null) => value ? new Date(value).toLocaleString(locale) : t('当前') }]} />
        </> : null}
        </>}
      </div> },
    ]} />
    {rolePosition && readRoles && <PositionRolesDrawer organization={organization} position={rolePosition} canWrite={writeRoles} onClose={() => setRolePosition(undefined)} afterClose={() => roleTrigger.current?.focus()} onDenied={onDenied} />}
    <Modal open={!!editor} title={t(editor?.kind === 'department' ? '部门' : '岗位')} onOk={() => form.submit()} onCancel={() => { if (pending.current) return; requestLeave(() => { setEditor(undefined); setEditorDirty(false); form.resetFields(); }); }} okText={t('保存')} cancelText={t('取消')} confirmLoading={saving} cancelButtonProps={{ disabled: saving }} closable={!saving} keyboard={!saving} mask={{ closable: !saving }}>
      <GovernanceFeedback error={error} /><Form name="organization-structure-editor" form={form} layout="vertical" onValuesChange={() => setEditorDirty(true)} onFinish={save} disabled={saving}>
        <Form.Item name="code" label={t('代码')} rules={[{ required: true }, { pattern: /^[A-Za-z0-9][A-Za-z0-9._-]*$/ }]}><Input maxLength={64} disabled={editor?.kind === 'position' && !!editor.record} /></Form.Item>
        <Form.Item name="name" label={t('名称')} rules={[{ required: true, whitespace: true }]}><Input maxLength={200} /></Form.Item>
        {editor?.kind === 'department' ? <Form.Item name="parentId" label={t('上级部门')}><Select allowClear options={departments.filter((entry) => entry.status === 'ACTIVE' && entry.id !== editor.record?.id).map((entry) => ({ value: entry.id, label: entry.name }))} /></Form.Item> : <><Form.Item name="departmentId" label={t('部门')} rules={[{ required: true }, { validator: (_rule, value) => value === '__organization_direct__' || departments.some(entry => entry.id === value && entry.status === 'ACTIVE') ? Promise.resolve() : Promise.reject(new Error(t('部门、岗位或任职引用不合法'))) }]}><Select options={[{ value: '__organization_direct__', label: t('组织直属') }, ...departments.filter((entry) => entry.status === 'ACTIVE').map((entry) => ({ value: entry.id, label: entry.name }))]} /></Form.Item><Form.Item name="categoryId" label={t('岗位类别')}><Select allowClear options={categories.filter((entry) => entry.status === 'ACTIVE').map((entry) => ({ value: entry.id, label: entry.name }))} /></Form.Item></>}
        {editor?.record && editor.kind === 'position' ? <Form.Item name="status" label={t('状态')}><Select options={['ACTIVE', 'DISABLED'].map((value) => ({ value, label: t(value === 'ACTIVE' ? '启用' : '停用') }))} /></Form.Item> : null}
      </Form>
    </Modal>
  </section>;
}
