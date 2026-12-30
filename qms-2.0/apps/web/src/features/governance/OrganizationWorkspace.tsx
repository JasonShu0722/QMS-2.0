import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { components } from '@qms/contracts';
import { Alert, Button, Empty, Spin, Typography } from 'antd';
import { useNavigate } from 'react-router-dom';
import { ApiError, apiRequest } from '../../api/client';
import type { AdminOrganization } from '../admin/admin';
import { useCompletedSessionNavigation, useNavigationGuard } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { allStructurePages, organizationPath, type Department, type Organization } from './governance';
import { GovernanceFeedback } from './GovernanceFeedback';
import { OrganizationAdministration } from './OrganizationAdministration';
import { StructureAdministration } from './StructureAdministration';
import { RoleAdministration } from '../admin/RoleAdministration';
import { canReadAuthorizationSources, useAuthorizationLanguage } from './AuthorizationSources';
import { LegacyAuthorizationAdministration } from './LegacyAuthorizationAdministration';
import './OrganizationWorkspace.css';

type Counts = components['schemas']['PositionMemberCountsDto'];
const canSeeCounts = (entry: AdminOrganization) => entry.type === 'INTERNAL' && entry.permissions.includes('organization:structure:read') && entry.permissions.includes('account:users:read');

type Props = { organization: AdminOrganization; organizations: AdminOrganization[]; initialAssignments?: boolean; onSelectOrganization: (id: string, showAssignments?: boolean) => void; onChanged?: () => void; onDenied?: (error: ApiError) => void };
export function OrganizationWorkspace(props: Props) {
  const session = useWorkTabsStore(state => state.sessionScope);
  const [showAssignments, setShowAssignments] = useState(() => props.initialAssignments === true && canSeeCounts(props.organization));
  return <WorkspaceScope key={JSON.stringify([session, props.organization.id, [...props.organization.permissions].sort()])} {...props} showAssignments={showAssignments} onShowAssignments={setShowAssignments} />;
}

function WorkspaceScope({ organization, organizations, onSelectOrganization, onChanged, onDenied, showAssignments, onShowAssignments }: Props & { showAssignments: boolean; onShowAssignments: (show: boolean) => void }) {
  const { t } = useAuthorizationLanguage();
  const requestLeave = useNavigationGuard();
  const completeSessionNavigation = useCompletedSessionNavigation();
  const navigate = useNavigate();
  const navigation = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const tree = navigation.current;
    if (!tree) return;
    function measure() {
      if (!tree) return;
      const top = tree.getBoundingClientRect().top + window.scrollY;
      tree.style.setProperty('--organization-tree-top', String(Math.round(top)) + 'px');
    }
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(document.body);
    observer?.observe(tree);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [tree, setTree] = useState<Organization[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [counts, setCounts] = useState<Record<string, Counts>>({});
  const [countError, setCountError] = useState<{ id: string; cause: unknown }>();
  const eligibleIds = organizations.filter(entry => canSeeCounts(entry.id === organization.id ? organization : entry)).map(item => item.id).sort().join(',');
  const selectedRead = useRef<AbortController | undefined>(undefined);
  const acceptCounts = useCallback((value?: Counts) => {
    selectedRead.current?.abort();
    setCountError(previous => previous?.id === organization.id ? undefined : previous);
    setCounts(previous => {
      const next = { ...previous };
      if (value) next[organization.id] = value;
      else delete next[organization.id];
      return next;
    });
  }, [organization.id]);
  const [loading, setLoading] = useState(true);
  const [treeError, setTreeError] = useState<unknown>();
  const [structureError, setStructureError] = useState<unknown>();
  const mounted = useRef(false);
  const readOrganizations = organization.permissions.includes('organization:read');
  const readStructure = organization.permissions.includes('organization:structure:read');
  const readRoles = organization.permissions.includes('account:roles:read');
  const readSources = canReadAuthorizationSources(organization);
  useEffect(() => {
    setCounts({}); setCountError(undefined);
    const controllers = eligibleIds.split(',').filter(Boolean).map(id => {
      const controller = new AbortController();
      const { signal } = controller;
      if (id === organization.id) selectedRead.current = controller;
      void apiRequest<Counts>(organizationPath(id, '/position-member-counts'), { signal, cache: 'no-store' }).then(result => {
        if (!signal.aborted) setCounts(previous => ({ ...previous, [id]: result }));
      }).catch(cause => {
        if (signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 401) {
          completeSessionNavigation(() => { useWorkTabsStore.getState().reset(); navigate('/login', { replace: true }); });
        } else setCountError({ id, cause });
      });
      return controller;
    });
    return () => controllers.forEach(controller => controller.abort());
  }, [organization.id, eligibleIds, revision, completeSessionNavigation, navigate]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const session = useWorkTabsStore.getState().sessionScope;
    const current = () => active && useWorkTabsStore.getState().sessionScope === session;
    setLoading(true); setTreeError(undefined); setStructureError(undefined); setTree([]); setDepartments([]);
    function failure(cause: unknown, section: 'tree' | 'structure') {
      if (!current()) return;
      if (cause instanceof ApiError && cause.status === 401) {
        active = false;
        completeSessionNavigation(() => { useWorkTabsStore.getState().reset(); navigate('/login', { replace: true }); });
      } else if (section === 'tree') setTreeError(cause); else setStructureError(cause);
    }
    void Promise.all([
      readOrganizations ? allStructurePages<Organization>(`/api/v1/organizations/tree?organizationId=${encodeURIComponent(organization.id)}`, controller.signal)
        .then(result => { if (current()) setTree(result); }).catch(cause => failure(cause, 'tree')) : Promise.resolve(),
      readStructure ? allStructurePages<Department>(organizationPath(organization.id, '/departments'), controller.signal)
        .then(result => { if (current()) { const scoped = result.filter(entry => entry.organizationId === organization.id); setDepartments(scoped); setSelectedId(id => scoped.some(entry => entry.id === id) ? id : undefined); } }).catch(cause => failure(cause, 'structure')) : Promise.resolve(),
    ]).finally(() => { if (current()) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [organization.id, readOrganizations, readStructure, revision, completeSessionNavigation, navigate]);

  const visibleOrganizations = organizations.filter(entry => entry.permissions.some(code => ['organization:read', 'organization:structure:read', 'account:roles:read'].includes(code)));
  const visibleIds = new Set(visibleOrganizations.map(entry => entry.id));
  const parents = new Map(tree.filter(entry => visibleIds.has(entry.id)).map(entry => [entry.id, entry.parentId]));
  function departmentNodes(parentId: string | null, ancestors: string[] = []): ReactNode {
    return departments.filter(entry => (entry.parentId && departments.some(parent => parent.id === entry.parentId) ? entry.parentId : null) === parentId && !ancestors.includes(entry.id)).map(entry => <li key={entry.id}>
      <Button type="text" aria-label={`${entry.name} · ${t('部门/科室')}`} aria-pressed={selectedId === entry.id} onClick={() => { if (selectedId !== entry.id) requestLeave(() => setSelectedId(entry.id)); }}>{entry.name}<small>{entry.code}</small>
        {counts[organization.id]?.departmentTotals && <span className="organization-member-count">{counts[organization.id]!.departmentTotals[entry.id] ?? 0}</span>}
      </Button>
      <ul>{departmentNodes(entry.id, [...ancestors, entry.id])}</ul>
    </li>);
  }
  function organizationNodes(parentId: string | null, ancestors: string[] = []): ReactNode {
    return visibleOrganizations.filter(entry => (parents.get(entry.id) && visibleIds.has(parents.get(entry.id)!) ? parents.get(entry.id) : null) === parentId && !ancestors.includes(entry.id)).map(entry => <li key={entry.id}>
      <Button type="text" aria-label={`${entry.name} · ${t('组织')}`} aria-pressed={entry.id === organization.id && !selectedId} onClick={() => { if (entry.id !== organization.id || selectedId) requestLeave(() => { if (entry.id === organization.id) setSelectedId(undefined); else onSelectOrganization(entry.id, showAssignments); }); }}>{entry.name}<small>{t('组织')} · {entry.code}</small>
        {canSeeCounts(entry.id === organization.id ? organization : entry) && <span className="organization-member-count">{counts[entry.id]?.organizationTotal}</span>}
      </Button>
      {entry.id === organization.id && readStructure && <ul>{departmentNodes(null)}</ul>}
      <ul>{organizationNodes(entry.id, [...ancestors, entry.id])}</ul>
    </li>);
  }
  function refreshStructure() { if (mounted.current) setRevision(value => value + 1); }
  function changed() { if (mounted.current) { refreshStructure(); onChanged?.(); } }
  const organizationDetails = !selectedId && (readOrganizations
    ? <OrganizationAdministration organization={organization} organizations={organizations} items={tree} onChanged={changed} onDenied={onDenied} />
    : <Alert type="info" showIcon title={t('无组织基本信息读取权限')} />);
  return <section aria-label={t('组织与岗位')} className="organization-workspace">
    <aside ref={navigation} className="organization-workspace-tree" aria-label={t('组织架构导航')}>
      <div className="governance-toolbar"><Typography.Text strong>{t('组织架构')}</Typography.Text><Button disabled={loading} onClick={() => requestLeave(() => setRevision(value => value + 1))}>{t('刷新架构')}</Button></div>
      <GovernanceFeedback error={treeError} retry={() => requestLeave(() => setRevision(value => value + 1))} />
      <GovernanceFeedback error={countError?.cause} retry={() => requestLeave(refreshStructure)} />
      <GovernanceFeedback error={structureError} retry={() => requestLeave(() => setRevision(value => value + 1))} />
      {loading ? <Spin /> : <nav aria-label={t('可读组织与部门')}><ul>{organizationNodes(null)}</ul></nav>}
      {!readStructure && <Alert type="info" showIcon title={t('无部门岗位读取权限')} />}
    </aside>
    <div className="organization-workspace-context">
      <div key={`${revision}:${selectedId ?? ''}`}>{loading ? <Spin /> : <>
        {!readStructure && organizationDetails}
        {readStructure && !structureError && <StructureAdministration organization={organization} onDenied={onDenied} workspace={{ organizations, onCounts: acceptCounts, departments, departmentId: selectedId, organizationDetails, onRefresh: refreshStructure, onChanged: refreshStructure, showAssignments, onShowAssignments }} />}
        {!!structureError && organizationDetails}
        {!!structureError && <Empty description={t('部门岗位加载失败，请重试')} />}
      </>}</div>
      {!selectedId && readRoles && (readSources ? <LegacyAuthorizationAdministration organization={organization} onDenied={onDenied} onChanged={refreshStructure} /> : <>
        <Alert type="info" showIcon title={t('仅可读取角色定义与权限概览，缺少结构及完整来源读取权限。')} />
        <RoleAdministration organization={organization} readOnly />
      </>)}
    </div>
  </section>;
}
