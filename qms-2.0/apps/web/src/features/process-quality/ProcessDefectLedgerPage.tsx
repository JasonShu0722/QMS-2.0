import type { components } from '@qms/contracts';
import { Alert, Button, Checkbox, Descriptions, Drawer, Empty, Input, Space, Spin, Tag, Typography, type TableColumnsType } from 'antd';
import { Eye, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, apiRequest, safeAccountError } from '../../api/client';
import { useLanguage } from '../../i18n/Language';
import './process-quality.css';
import { useCompletedSessionNavigation, useNavigationGuard } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { DetailUpdateHistory } from '../../ui/DetailUpdateHistory';
import { LedgerImportAction, LedgerRefreshAction, LedgerTable, useLedgerPageSize } from '../../ui/ledger';
import { DefectImportPanel } from '../imports/DefectImportPanel';
import { ProcessMaterialAnalysisSourceActions } from '../material-analysis/MaterialAnalysisSourceActions';
import { ledgerSelectionColumn } from '../../ui/ledger/SelectionColumn';
import { LedgerFilterCondition, LedgerFilterHeader, LedgerFilterPanel, LedgerFilterPopover } from '../../ui/ledger/FilterPopover';
import { RecordList } from '../../ui/list/RecordList';
import { preferenceKey } from '../../ui/ledger/model';
import { useLedgerScope, usePreference } from '../../ui/ledger/preferences';
import { lazyRoute, RouteContent } from '../../components/RouteContent';
import { ProcessEightDIssueDrawer } from './ProcessEightDIssueDrawer';
import { ProcessExistingEightDDialog } from './ProcessExistingEightDDialog';
import { ProcessPcbaWarning } from './ProcessPcba';
import { ProcessDefectEditor } from './ProcessDefectEditor';
import { ProcessDefectDeletionDialog } from './ProcessDefectDeletionDialog';
import { boardLabels, dispositionLabels, maintenanceLimit, materialEntryLabel, ProcessDefectBoardDialog, type MaintenanceBoard, type MaintenanceTarget } from './ProcessDefectBoardDialog';
import { ProcessAiDescription } from './ProcessAiDescription';
import { categoryLabels, categoryOptions, CompletionStatus, denied, MappingHint, ProcessError, verificationLabels } from './process-ledger';
import { factoryChoices, factoryFieldLabel, factoryLabel } from './process-factory';
import { useInternalAccess } from '../navigation/InternalAccess';
import { scopedProcessLedgerOrganization } from '../navigation/internal-route-access';
import { readOrganizationPermissions } from '../navigation/organization-permissions';
import { subscribeSessionSignals } from '../auth/session-invalidation';
import { SessionVerificationGate } from '../auth/SessionVerificationGate';

const AttachmentPanel = lazyRoute(() => import('../attachments/AttachmentPanel').then(module => ({ default: module.AttachmentPanel })));

type Defect = components['schemas']['ProcessDefectSummaryDto'];
type FullDefect = components['schemas']['ProcessDefectDto'];
type DefectDetail = components['schemas']['ProcessDefectDetailDto'];
type DefectPage = components['schemas']['ProcessDefectSummaryPageDto'];
type SelectedDefect = Defect & Pick<DefectDetail, 'supplierReferences'>;
type IssueResult = components['schemas']['ProcessIssueResultDto'];
type ExistingEightD = Pick<components['schemas']['ProcessEightDReportDto'], 'problemId' | 'reportNumber' | 'organizationId'>;

async function searchExistingEightD(keyword: string, organizationId: string, signal: AbortSignal) {
  const query = new URLSearchParams({ organizationId, domainCode: 'process-quality', sourceType: 'process-defect', responseForm: 'EIGHT_D', search: keyword, pageSize: '100' });
  const result = await apiRequest<components['schemas']['ProblemIndexPageResponseDto']>(`/api/v1/problem-index?${query}`, { signal });
  return result.items.filter(item => item.organizationId === organizationId && item.status !== 'ARCHIVED')
    .map(item => ({ problemId: item.id, reportNumber: item.reportNumber, title: item.summary.title }));
}
type LinkedProblem = components['schemas']['ProcessIssueProblemDto'];
type BoardCapabilities = components['schemas']['ProcessLedgerWorkflowCapabilitiesDto'];

const deletionLimit = 1000;
const formalIssueLimit = 100;
const pageSizeOptions = [10, 20, 50, 100, 500, deletionLimit];
const occurrenceDateOptions = { year: 'numeric', month: '2-digit', day: '2-digit' } as const;
const occurrenceTimestampOptions = { ...occurrenceDateOptions, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false } as const;
const occurrenceDate = new Intl.DateTimeFormat('zh-CN', { ...occurrenceDateOptions, timeZone: 'Asia/Shanghai' });
const occurrenceTimestamp = new Intl.DateTimeFormat('zh-CN', occurrenceTimestampOptions);
const listTimestamp = new Intl.DateTimeFormat('zh-CN', { ...occurrenceTimestampOptions, timeZone: 'Asia/Shanghai' });
const maintenanceColumnKeys = ['analysisProgress', 'dispositionPlan', 'dispositionProgress', 'dispositionCompletedAt'] as const;
const responsibility = (value: Defect['responsibilityCategory']) => value ? categoryLabels[value] : '待分析';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type FilterLogic = 'ALL' | 'ANY';
type FilterField = components['schemas']['ProcessDefectFilterDto']['field'];
type FilterItem = { field: FilterField; operator: string; value?: string };
type FilterState = { currentMonth: boolean; logic: FilterLogic; items: FilterItem[] };
type FilterPreference = { search: string; filters: FilterState };
const filterFields = [
  ['occurredAt', '发生时间', 'Occurred at'], ['factoryCode', ...factoryFieldLabel], ['shift', '班次', 'Shift'], ['projectCode', '项目号', 'Project number'], ['projectStage', '项目状态', 'Project stage'], ['productCategory', '产品类型', 'Product category'], ['productSubcategory', '细分类型', 'Product subcategory'],
  ['description', '不良描述', 'Defect description'], ['traceCode', '追溯码', 'Trace code'], ['lineName', '生产线名称', 'Line name'], ['operationName', '工序名称', 'Operation name'],
  ['operationSector', '板块', 'Sector'], ['defectQuantity', '不良数量', 'Defect quantity'], ['ledgerStatus', '台账状态', 'Ledger status'], ['responsibilityCategory', '责任类别', 'Responsibility category'],
  ['pendingCompletion', '完善情况', 'Completion pending'], ['pendingConfiguration', '配置情况', 'Configuration pending'],
  ['defectTypeCode', '不良类型', 'Defect type'], ['productCode', '成品编码', 'Product code'], ['batchCode', '批次', 'Batch code'], ['workOrderCode', '工单号', 'Work order'],
  ['lineCode', '生产线编码', 'Line code'], ['operationCode', '工序编码', 'Operation code'], ['materialCode', '物料编码', 'Material code'],
  ['registeredByName', '登记人', 'Registrant'], ['firstMaterialCode', '首条物料 / 供应商', 'First material / supplier'], ['manualProjectCode', '人工项目', 'Manual project'], ['batchOrWorkOrder', '批次 / 工单', 'Batch / work order'],
  ['analysisProgress', '分析进度', 'Analysis progress'], ['dispositionPlan', '处置方案', 'Disposition plan'], ['dispositionProgress', '处置进度', 'Disposition progress'], ['dispositionCompletedAt', '处置完成时间', 'Disposition completion date'],
] as const satisfies ReadonlyArray<readonly [FilterField, string, string]>;
const equals = [['EQ', '等于', 'Equals'], ['NE', '不等于', 'Does not equal']];
const empty = [['EMPTY', '为空', 'Is empty'], ['NOT_EMPTY', '不为空', 'Is not empty']];
const textOperators = [['CONTAINS', '包含', 'Contains'], ['NOT_CONTAINS', '不包含', 'Does not contain'], ...equals, ...empty];
const dateOperators = [['AFTER', '晚于', 'After'], ['BEFORE', '早于', 'Before'], ...equals, ...empty];
const numberOperators = [...equals, ['GT', '大于', 'Greater than'], ['GTE', '大于等于', 'At least'], ['LT', '小于', 'Less than'], ['LTE', '小于等于', 'At most'], ...empty];
const enumOperators = [...equals, ...empty];
const filterChoices: Partial<Record<FilterField, string[][]>> = {
  factoryCode: factoryChoices,
  shift: [['DAY', '白班', 'Day'], ['NIGHT', '夜班', 'Night']],
  projectStage: [['NEW_PRODUCT', '新品', 'New product'], ['MASS_PRODUCTION', '量产', 'Mass production'], ['DISCONTINUED', '停产', 'Discontinued']],
  ledgerStatus: [['FOLLOWING', '跟进中', 'Following'], ['CLOSED', '已关闭', 'Closed']],
  responsibilityCategory: categoryOptions.map(({ value, label }) => [value, label, value]),
  dispositionPlan: Object.entries(dispositionLabels).map(([value, label]) => [value, label, value]),
  pendingCompletion: [['true', '待完善', 'Pending'], ['false', '已完善', 'Complete']],
  pendingConfiguration: [['true', '待补配', 'Pending'], ['false', '已配置', 'Configured']],
};
const allowedFields = new Set<string>(filterFields.map(([field]) => field));
const booleanField = (field: FilterField) => field === 'pendingCompletion' || field === 'pendingConfiguration';
const dateField = (field: FilterField) => field === 'occurredAt' || field === 'dispositionCompletedAt';
const emptyOperator = (operator: string) => operator === 'EMPTY' || operator === 'NOT_EMPTY';
const defaultFilters: FilterState = { currentMonth: true, logic: 'ALL', items: [] };
function operatorsFor(field: FilterField) {
  return dateField(field) ? dateOperators : field === 'defectQuantity' ? numberOperators : booleanField(field) ? equals.slice(0, 1) : filterChoices[field] ? enumOperators : textOperators;
}
function filterItem(field: FilterField): FilterItem { return { field, operator: operatorsFor(field)[0][0], value: '' }; }
function filterValue(item: FilterItem): string | number | boolean | undefined {
  const value = item.value?.trim();
  if (emptyOperator(item.operator) || !value) return undefined;
  if (filterChoices[item.field] && !filterChoices[item.field]?.some(([choice]) => choice === value)) return undefined;
  if (booleanField(item.field)) return value === 'true';
  if (item.field === 'defectQuantity') {
    const number = Number(value);
    return Number.isInteger(number) && number >= -2147483648 && number <= 2147483647 ? number : undefined;
  }
  if (dateField(item.field)) {
    const date = new Date(`${value}T00:00:00Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
  }
  return value.length <= 200 ? value : undefined;
}
function serializeFilters({ logic, items }: FilterState) {
  return items.length ? JSON.stringify({ logic, items: items.map(item => ({ field: item.field, operator: item.operator, value: filterValue(item) })) }) : '';
}
// Leave room for the search text and paging in the gateway's request line.
const filtersTooLong = (serialized: string) => new URLSearchParams({ filters: serialized }).toString().length > 5500;
function normalizeFilterPreference(input: unknown): FilterPreference {
  if (!input || typeof input !== 'object') return { search: '', filters: defaultFilters };
  const { search, filters } = input as Partial<FilterPreference>;
  if (!Array.isArray(filters?.items) || filters.items.length > 10 || !['ALL', 'ANY'].includes(filters.logic)) return { search: '', filters: defaultFilters };
  const items = filters.items.filter(item => item && allowedFields.has(item.field) && operatorsFor(item.field as FilterField).some(([operator]) => operator === item.operator) && (emptyOperator(item.operator) || typeof item.value === 'string' && filterValue(item as FilterItem) !== undefined)) as FilterItem[];
  if (items.length !== filters.items.length) return { search: '', filters: defaultFilters };
  const preference = { currentMonth: filters.currentMonth === true, logic: filters.logic, items };
  return { search: typeof search === 'string' ? search.trim().slice(0, 200) : '', filters: filtersTooLong(serializeFilters(preference)) ? defaultFilters : preference };
}
function monthBounds() {
  const parts = Intl.DateTimeFormat('en', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric' }).formatToParts(new Date());
  const year = Number(parts.find(part => part.type === 'year')?.value);
  const month = Number(parts.find(part => part.type === 'month')?.value);
  return { occurredFrom: new Date(Date.UTC(year, month - 1, 1, -8)).toISOString(), occurredTo: new Date(Date.UTC(year, month, 1, -8)).toISOString() };
}

function isDenied(cause: unknown) {
  return cause instanceof ApiError && (cause.status === 403 || cause.code === 'FEATURE_PERMISSION_DENIED' || cause.code === 'ORGANIZATION_SCOPE_DENIED');
}

function errorText(cause: unknown, fallback: string) {
  if (cause instanceof ApiError) return safeAccountError(cause);
  return fallback;
}

export function ProcessDefectLedgerPage() {
  const scope = useWorkTabsStore(state => state.sessionScope);
  const location = useLocation();
  const [query] = useSearchParams();
  const organizationId = query.get('organizationId') ?? undefined;
  const defectId = query.get('defectId') ?? undefined;
  const materialId = query.get('materialId');
  if (materialId !== null && (!defectId || !uuidPattern.test(materialId) || query.getAll('materialId').length > 1)) return <Alert type="error" showIcon title="制程物料链接参数无效" />;
  if (query.getAll('organizationId').length > 1 || organizationId !== undefined && !uuidPattern.test(organizationId) || defectId !== undefined && !uuidPattern.test(defectId)) return <Alert type="error" showIcon title="制程来源链接参数无效" />;
  const scopedOrganization = scopedProcessLedgerOrganization(location.pathname, location.search, scope);
  if (scopedOrganization) return <ScopedProcessLedger key={`${scope}:${scopedOrganization}`} organizationId={scopedOrganization} defectId={defectId} />;
  const targetOrganizationId = organizationId ?? scope?.split(':')[1];
  return <ProcessLedgerContent key={`${scope ?? 'unbound'}:${targetOrganizationId ?? 'current'}`} organizationId={organizationId} targetOrganizationId={targetOrganizationId} initialDefectId={defectId} />;
}

function ScopedProcessLedger({ organizationId, defectId }: { organizationId: string; defectId?: string }) {
  const [access, setAccess] = useState<'loading' | 'allowed' | 'denied' | 'unavailable'>('loading');
  const [confirmed, setConfirmed] = useState<{ grants: string[]; epoch: number }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let request: AbortController | undefined;
    let invalidated = false;
    function read() {
      if (invalidated) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setAccess('loading');
      void readOrganizationPermissions(organizationId, { signal: controller.signal, readDomainGrants: async (target, signal) => {
        const query = new URLSearchParams({ organizationId: target });
        const capability = await apiRequest<BoardCapabilities>(`/api/v1/process-quality/ledger-workflow-configuration/capabilities?${query}`, { signal, cache: 'no-store' }, { handleForbiddenLocally: true });
        if (!Array.isArray(capability?.boards)) throw new ApiError({ code: 'CLIENT_INVALID_RESPONSE', message: '台账能力响应无效' });
        const grants = ['process-quality:defects:read'];
        if (capability.boards.some(board => ['REGISTRATION', 'ANALYSIS', 'RESPONSIBILITY', 'DISPOSITION'].includes(board))) grants.push('process-quality:defects:write');
        if (capability.boards.includes('CLOSURE')) grants.push('process-quality:defects:close');
        return grants;
      } }).then(result => {
        if (controller.signal.aborted) return;
        if (!result.permissions.includes('process-quality:defects:read')) {
          setConfirmed(undefined);
          setAccess('denied');
          return;
        }
        setConfirmed(previous => ({ grants: result.permissions, epoch: (previous?.epoch ?? 0) + Number(previous?.grants.some(grant => !result.permissions.includes(grant)) ?? false) }));
        setAccess('allowed');
      }).catch(cause => {
        if (!controller.signal.aborted) { setConfirmed(undefined); setAccess(denied(cause) ? 'denied' : 'unavailable'); }
      });
    }
    const stop = subscribeSessionSignals(signal => {
      if (signal === 'revalidate') { read(); return; }
      invalidated = true;
      request?.abort();
      setConfirmed(undefined);
      setAccess('denied');
    });
    read();
    return () => { request?.abort(); stop(); };
  }, [organizationId, retry]);
  if (access === 'denied') return <Alert type="warning" showIcon title="暂无制程不良访问权限" />;
  if (access === 'unavailable') return <Alert type="error" showIcon title="暂时无法核验目标组织权限" action={<Button onClick={() => setRetry(value => value + 1)}>重试</Button>} />;
  const pending = access === 'loading';
  const loading = <Spin aria-label="正在核验目标组织权限" />;
  if (!confirmed) return loading;
  return <>
    <SessionVerificationGate open={pending} onUnavailable={() => setConfirmed(undefined)}>{loading}</SessionVerificationGate>
    <div hidden={pending} inert={pending}><ProcessLedgerContent key={confirmed.epoch} organizationId={organizationId} targetOrganizationId={organizationId} initialDefectId={defectId} targetPermissions={confirmed.grants} /></div>
  </>;
}

function ProcessLedgerContent({ organizationId, targetOrganizationId, initialDefectId, targetPermissions }: { organizationId?: string; targetOrganizationId?: string; initialDefectId?: string; targetPermissions?: string[] }) {
  const english = useLanguage().locale === 'en-US';
  const factoryTitle = factoryFieldLabel[english ? 1 : 0];
  const [query] = useSearchParams();
  const sessionScope = useWorkTabsStore(state => state.sessionScope);
  const { snapshot: internalPermissions, provided: internalAccessProvided } = useInternalAccess();
  const homeOrganizationId = sessionScope?.split(':')[1];
  const usesHomePermissions = internalAccessProvided && !!targetOrganizationId && targetOrganizationId.toLowerCase() === homeOrganizationId?.toLowerCase();
  const sessionUserId = sessionScope?.split(':')[2];
  const [pageSize, setPageSize] = useLedgerPageSize('process-defects', targetOrganizationId, deletionLimit);
  const ledgerScope = useLedgerScope(targetOrganizationId);
  const viewId = 'ALL';
  const filterPreferenceStorageKey = preferenceKey(ledgerScope, 'process-defects', 'filters', viewId);
  const filterPreferenceStateKey = filterPreferenceStorageKey ?? JSON.stringify([ledgerScope, 'process-defects', 'filters', viewId]);
  const [savedFilterPreference, saveFilterPreference] = usePreference<FilterPreference>(filterPreferenceStorageKey, ledgerScope.sessionScope, normalizeFilterPreference, filterPreferenceStateKey);
  const navigate = useNavigate();
  const completeSessionNavigation = useCompletedSessionNavigation();
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState(savedFilterPreference.search);
  const search = savedFilterPreference.search;
  const [draftFilters, setDraftFilters] = useState<FilterState>(() => savedFilterPreference.filters);
  const appliedFilters = savedFilterPreference.filters;
  const [filterOpen, setFilterOpen] = useState(false);
  const [result, setResult] = useState<DefectPage>();
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<Record<string, SelectedDefect>>({});
  const [detail, setDetail] = useState<DefectDetail>();
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<unknown>();
  const [linked, setLinked] = useState<LinkedProblem[]>([]);
  const [issued, setIssued] = useState<IssueResult>();
  const [existingSources, setExistingSources] = useState<Defect[]>();
  const [linkedEightD, setLinkedEightD] = useState<ExistingEightD>();
  const [scopedPermissions, setScopedPermissions] = useState<string[]>();
  const [scopedPermissionsChecked, setScopedPermissionsChecked] = useState(false);
  const [accessLost, setAccessLost] = useState(false);
  const [unauthorized, setUnauthorized] = useState(false);
  const [formalOpen, setFormalOpen] = useState(false);
  const [editor, setEditor] = useState<FullDefect | 'new'>();
  const [importing, setImporting] = useState(false);
  const [boardTarget, setBoardTarget] = useState<MaintenanceTarget>();
  const [boardDenied, setBoardDenied] = useState(false);
  const [capabilities, setCapabilities] = useState<{ revision: number; value: BoardCapabilities }>();
  const [capabilityError, setCapabilityError] = useState<unknown>();
  const [deletionTargets, setDeletionTargets] = useState<Defect[]>();
  const [deletionOpen, setDeletionOpen] = useState(false);
  const alive = useRef(true);
  const filterAnchor = useRef<HTMLElement>(undefined);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const filterControl = useRef<HTMLSelectElement>(null);
  const [filterRow, setFilterRow] = useState<number>();
  const detailRequest = useRef(0);
  const detailTarget = useRef<string>(undefined);
  const detailController = useRef<AbortController>(undefined);
  const listController = useRef<AbortController>(undefined);
  const requestedMonthStart = useRef<string>(undefined);
  const linkedTarget = useRef<string>(undefined);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      linkedTarget.current = undefined;
      detailController.current?.abort();
      detailRequest.current += 1;
    };
  }, []);
  const permissions = targetPermissions ?? (usesHomePermissions ? (internalPermissions.status === 'ready' ? [...internalPermissions.grants] : []) : scopedPermissions ?? []);
  const permissionsChecked = !!targetPermissions || (usesHomePermissions ? internalPermissions.status === 'ready' : scopedPermissionsChecked);
  const canRead = permissions.includes('process-quality:defects:read');
  const canWrite = permissions.includes('process-quality:defects:write');
  const canDelete = canRead && permissions.includes('process-quality:defects:delete');
  const selectionLimit = canDelete ? deletionLimit : formalIssueLimit;
  const boards = capabilities?.revision === revision && Array.isArray(capabilities.value?.boards) ? capabilities.value.boards : [];
  const canRegister = canWrite && boards.includes('REGISTRATION');
  const canIssue = permissions.includes('process-quality:issues:issue');
  const canLinkExisting = canRead && !!targetOrganizationId && ['problem-index:read', 'process-quality:issues:read', 'process-quality:issues:sources'].every(permission => permissions.includes(permission));
  const canReadSuppliers = permissions.includes('supplier-quality:profiles:read');
  const suppliers = canReadSuppliers ? [...detail?.supplierReferences ?? [], ...result?.supplierReferences ?? []] : [];
  function revoke(cause?: unknown) {
    if (!alive.current) return;
    detailController.current?.abort(); listController.current?.abort();
    detailRequest.current += 1; setAccessLost(true); setResult(undefined); setSelected({}); setDetail(undefined); setLinked([]);
    setDetailOpen(false); setFormalOpen(false); setEditor(undefined); setBoardTarget(undefined);
    setDeletionTargets(undefined); setDeletionOpen(false);
    setExistingSources(undefined); setLinkedEightD(undefined);
    if (cause instanceof ApiError && cause.status === 401) setUnauthorized(true);
  }
  useEffect(() => {
    if (unauthorized) completeSessionNavigation(() => { useWorkTabsStore.getState().reset(); navigate('/login', { replace: true }); });
  }, [unauthorized, completeSessionNavigation, navigate]);
  const requestLeave = useNavigationGuard();

  useEffect(() => {
    if (usesHomePermissions || targetPermissions) return;
    const controller = new AbortController();
    void readOrganizationPermissions(organizationId, { force: revision > 0, signal: controller.signal }).then(value => { if (!controller.signal.aborted) { setScopedPermissions(value.permissions ?? []); setScopedPermissionsChecked(true); } }).catch(cause => { if (!controller.signal.aborted) { setScopedPermissions([]); setScopedPermissionsChecked(false); if (denied(cause)) revoke(cause); } });
    return () => controller.abort();
  }, [usesHomePermissions, targetPermissions, organizationId, revision]);
  function scoped(path: string, scopeId = organizationId) {
    return scopeId ? `${path}${path.includes('?') ? '&' : '?'}organizationId=${encodeURIComponent(scopeId)}` : path;
  }
  useEffect(() => {
    if (accessLost) return;
    const controller = new AbortController();
    setCapabilityError(undefined);
    void apiRequest<BoardCapabilities>(scoped('/api/v1/process-quality/ledger-workflow-configuration/capabilities', targetOrganizationId), { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setCapabilities({ revision, value });
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) revoke(cause);
      else setCapabilityError(cause);
    });
    return () => controller.abort();
  }, [revision, targetOrganizationId, accessLost]);
  const serializedFilters = serializeFilters(appliedFilters);
  function supplierName(item: Defect['materials'][number], references = suppliers) {
    const profile = item.supplierProfileId
      ? references.find(supplier => supplier.id === item.supplierProfileId)
      : item.supplierOrganizationId ? references.find(supplier => supplier.supplierOrganizationId === item.supplierOrganizationId) : undefined;
    if (profile) return `${profile.displayName}（${profile.businessCode}）`;
    return item.supplierProfileId || item.supplierOrganizationId ? '供应商名称不可用' : '—';
  }
  function saved(record: FullDefect) {
    if (detail?.id === record.id) {
      setDetail({ ...detail, ...record, evidence: record.evidence ?? detail.evidence });
      void openDetail(record.id, true);
    }
    setRevision(value => value + 1);
  }
  useEffect(() => {
    if (accessLost) return;
    const month = appliedFilters.currentMonth ? monthBounds() : undefined;
    const monthChanged = month && requestedMonthStart.current && month.occurredFrom !== requestedMonthStart.current;
    requestedMonthStart.current = month?.occurredFrom;
    setLoading(true);
    setListError(undefined);
    if (monthChanged) {
      setSelected({});
      setResult(undefined);
      if (page !== 1) {
        setPage(1);
        return;
      }
    }
    const controller = new AbortController(); listController.current = controller;
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize), projection: 'summary' });
    if (search) query.set('search', search);
    if (month) for (const [key, value] of Object.entries(month)) query.set(key, value);
    if (serializedFilters) query.set('filters', serializedFilters);
    void apiRequest<DefectPage>(scoped(`/api/v1/process-quality/defects?${query}`), { signal: controller.signal }).then((value) => {
      if (controller.signal.aborted) return;
      setResult(value);
      const lastPage = Math.max(1, Math.ceil(value.total / pageSize));
      if (page > lastPage) setPage(lastPage);
      else setLoading(false);
    }).catch((cause) => {
      if (!controller.signal.aborted) { setResult(undefined); setListError(cause); setLoading(false); if (denied(cause)) revoke(cause); }
    });
    return () => controller.abort();
  }, [page, pageSize, search, revision, serializedFilters, appliedFilters.currentMonth, accessLost, organizationId]);

  async function openDetail(id: string, refresh = false) {
    detailController.current?.abort();
    const controller = new AbortController(); detailController.current = controller;
    const request = ++detailRequest.current;
    detailTarget.current = id;
    setDetailError(undefined);
    if (!refresh) {
      setDetailOpen(true);
      setDetail(undefined);
      setLinked([]);
      setDetailLoading(true);
    }
    try {
      const [record, problems] = await Promise.all([
        apiRequest<DefectDetail>(scoped(`/api/v1/process-quality/defects/${id}`), { signal: controller.signal }),
        apiRequest<LinkedProblem[]>(scoped(`/api/v1/process-quality/defects/${id}/issues`), { signal: controller.signal }),
      ]);
      if (!controller.signal.aborted && alive.current && request === detailRequest.current) {
        setDetail(current => refresh && current?.id === record.id && current.version > record.version ? current : record);
        setLinked(problems);
      }
    } catch (cause) { if (!controller.signal.aborted && alive.current && request === detailRequest.current) { setDetailError(cause); if (denied(cause)) revoke(cause); } }
    finally { if (!controller.signal.aborted && alive.current && request === detailRequest.current) setDetailLoading(false); }
  }

  useEffect(() => {
    if (!initialDefectId) {
      if (linkedTarget.current) { detailController.current?.abort(); detailRequest.current += 1; setDetailOpen(false); setDetail(undefined); setLinked([]); linkedTarget.current = undefined; }
      return;
    }
    if (!permissionsChecked || accessLost) return;
    if (!canRead) { revoke(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403)); return; }
    if (linkedTarget.current === initialDefectId) return;
    linkedTarget.current = initialDefectId;
    void openDetail(initialDefectId);
  }, [initialDefectId, permissionsChecked, canRead, accessLost]);

  function selectedDefect(record: SelectedDefect, previous?: SelectedDefect): SelectedDefect {
    const references = canReadSuppliers ? [...record.supplierReferences ?? [], ...result?.supplierReferences ?? [], ...previous?.supplierReferences ?? []] : [];
    const ids = new Set(record.materials?.map(material => material.supplierProfileId).filter(Boolean));
    const organizations = new Set(record.materials?.filter(material => !material.supplierProfileId).map(material => material.supplierOrganizationId).filter(Boolean));
    const matching = new Map<string, typeof references[number]>();
    for (const supplier of references) {
      if (!matching.has(supplier.id) && (ids.has(supplier.id) || organizations.has(supplier.supplierOrganizationId))) matching.set(supplier.id, supplier);
    }
    return { ...record, supplierReferences: [...matching.values()] };
  }

  function toggle(record: SelectedDefect, checked: boolean) {
    setSelected((current) => {
      if (checked) return current[record.id] || Object.keys(current).length >= selectionLimit ? current : { ...current, [record.id]: selectedDefect(record) };
      const next = { ...current };
      delete next[record.id];
      return next;
    });
  }

  const selectedCount = Object.keys(selected).length;
  const exceedsFormalIssueLimit = selectedCount > formalIssueLimit;
  const staleSelected = (result?.items ?? []).filter(item => selected[item.id] && selected[item.id].version !== item.version);
  const locked = formalOpen || deletionOpen || !!boardTarget || !!existingSources;
  const selectablePage = (result?.items ?? []).filter(record => !record.archivedAt);
  const selectedOnPage = selectablePage.filter(record => selected[record.id]);
  const selectedRecords = Object.values(selected);
  const selectedArchived = result?.items.some(record => selected[record.id] && record.archivedAt);
  const exceedsMaintenanceLimit = selectedCount > maintenanceLimit;
  const boardBatchDisabled = locked || filterOpen || !!deletionTargets || loading || !!listError || !!staleSelected.length || !!selectedArchived || exceedsMaintenanceLimit;
  function validExistingSources(records: Defect[]) {
    return records.length > 0 && records.length <= formalIssueLimit && records.every(record => !record.archivedAt && record.organizationId === targetOrganizationId);
  }
  function openExistingEightD(records: Defect[]) {
    if (canLinkExisting && validExistingSources(records)) requestLeave(() => setExistingSources(records));
  }
  function refreshAfterExistingLink(ids: string[]) {
    const affected = new Set(ids);
    setExistingSources(undefined);
    setSelected(current => Object.fromEntries(Object.entries(current).filter(([id]) => !affected.has(id))));
    setRevision(value => value + 1);
    if (detailOpen && detail && affected.has(detail.id)) void openDetail(detail.id, true);
  }
  const canReviewMaterial = (item: Defect['materials'][number]) => !!sessionUserId && !!item.id && item.sqeUserId === sessionUserId;
  function openBoard(board: MaintenanceBoard, records: Defect[], materialId?: string, materialEntry = false) {
    if (!boards.includes(board) || !targetOrganizationId || !records.length || records.length > maintenanceLimit || records.some(record => record.archivedAt || record.organizationId !== targetOrganizationId)) return;
    requestLeave(() => { setBoardDenied(false); setBoardTarget({ board, records, materialId, materialEntry }); });
  }
  function saveBoard(items: FullDefect[], supplierReferences: NonNullable<SelectedDefect['supplierReferences']>) {
    const updated = new Map(items.map(item => [item.id, item]));
    setSelected(current => Object.fromEntries(Object.entries(current).map(([id, record]) => {
      const next = updated.get(id);
      return [id, next ? selectedDefect({ ...next, supplierReferences }, record) : record];
    })));
    setDetail(current => {
      if (!current) return current;
      const next = updated.get(current.id);
      return next ? { ...current, ...next, evidence: next.evidence ?? current.evidence } : current;
    });
    if (detail && updated.has(detail.id)) void openDetail(detail.id, true);
    setBoardTarget(undefined);
    setRevision(value => value + 1);
  }
  function denyBoard(cause?: unknown) {
    if (cause instanceof ApiError && cause.status === 403) {
      setBoardTarget(undefined);
      setEditor(undefined);
      setBoardDenied(true);
      setRevision(value => value + 1);
      if (detailOpen && detail) void openDetail(detail.id, true);
    } else revoke(cause);
  }
  function openDeletion(records: Defect[]) { requestLeave(() => { setDeletionTargets(records); setDeletionOpen(true); }); }
  function refreshAfterDeletion(ids: string[]) {
    const retired = new Set(ids);
    setSelected(current => Object.fromEntries(Object.entries(current).filter(([id]) => !retired.has(id))));
    if (detail && retired.has(detail.id)) {
      detailController.current?.abort(); detailRequest.current += 1;
      setDetailOpen(false); setDetail(undefined); setLinked([]);
    }
    setDeletionOpen(false); setDeletionTargets(undefined); setRevision(value => value + 1);
  }
  function togglePage(checked: boolean) {
    requestLeave(() => {
      setSelected(current => {
        const next = { ...current };
        let remaining = selectionLimit - Object.keys(current).length;
        for (const record of selectablePage) {
          if (!checked) delete next[record.id];
          else if (!next[record.id] && remaining > 0) { next[record.id] = selectedDefect(record); remaining -= 1; }
        }
        return next;
      });
    });
  }
  useEffect(() => { if (filterOpen) filterControl.current?.focus(); }, [filterOpen, filterRow]);
  const completeDraft = { ...draftFilters, items: draftFilters.items.filter(item => emptyOperator(item.operator) || filterValue(item) !== undefined) };
  const draftTooLong = filtersTooLong(serializeFilters(completeDraft));
  const changesSelection = filterOpen && !draftTooLong && (completeDraft.currentMonth !== appliedFilters.currentMonth || serializeFilters(completeDraft) !== serializedFilters);
  function saveAppliedFilters(next: FilterState, submittedSearch?: string, reset = false, restoreFocus = true) {
    const nextSearch = submittedSearch ?? search;
    const nextFilters = serializeFilters(next);
    if (locked || deletionTargets || filtersTooLong(nextFilters)) return false;
    const changed = nextSearch !== search || next.currentMonth !== appliedFilters.currentMonth || nextFilters !== serializedFilters;
    if (changed) { setSelected({}); setPage(1); setResult(undefined); setLoading(true); }
    if (submittedSearch !== undefined) setSearchInput(nextSearch);
    if (reset || changed || next.logic !== appliedFilters.logic) saveFilterPreference(reset ? undefined : { search: nextSearch, filters: next });
    setFilterOpen(false);
    setDraftFilters(next);
    if (filterOpen && restoreFocus) filterAnchor.current?.focus();
    return true;
  }
  function openFilters(anchor: HTMLElement, field?: FilterField) {
    filterAnchor.current = anchor;
    const items = filterOpen ? draftFilters.items : appliedFilters.items;
    const found = field ? items.findIndex(item => item.field === field) : -1;
    const append = !!field && found < 0 && items.length < 10;
    setFilterRow(found >= 0 ? found : append ? items.length : undefined);
    setDraftFilters({ ...(filterOpen ? draftFilters : appliedFilters), items: append ? [...items, filterItem(field)] : items });
    setFilterOpen(true);
  }
  function filterTitle(field: FilterField, label: string) {
    const triggerLabel = english && field === 'factoryCode' ? 'Filter by factory' : `按${label}筛选`;
    return <LedgerFilterHeader aria-label={label} triggerLabel={triggerLabel} expanded={filterOpen && filterAnchor.current?.getAttribute('aria-label') === triggerLabel} active={appliedFilters.items.some(item => item.field === field) || field === 'occurredAt' && appliedFilters.currentMonth} disabled={locked || !!deletionTargets} onOpen={anchor => openFilters(anchor, field)} />;
  }
  function updateFilterItem(index: number, next: FilterItem) {
    setDraftFilters(current => ({ ...current, items: current.items.map((item, itemIndex) => itemIndex === index ? next : item) }));
  }
  const dismissFilters = (restoreFocus: boolean) => saveAppliedFilters(completeDraft, undefined, false, restoreFocus);
  const filterPanel = <LedgerFilterPanel anchor={filterAnchor} trigger={filterTrigger} label="筛选面板" title="筛选条件" closeLabel="关闭筛选" onDismiss={dismissFilters}>
    <Checkbox checked={draftFilters.currentMonth} onChange={event => setDraftFilters(current => ({ ...current, currentMonth: event.target.checked }))}>仅当前自然月（北京时间）</Checkbox>
    <div className="process-quality-filter-logic"><span>满足条件</span>
      <select ref={filterRow === undefined ? filterControl : undefined} aria-label="筛选逻辑" value={draftFilters.logic} onChange={event => setDraftFilters(current => ({ ...current, logic: event.target.value as FilterLogic }))}><option value="ALL">全部条件</option><option value="ANY">任一条件</option></select>
    </div>
    <div className="process-quality-filter-rows">
      {draftFilters.items.map((item, index) => <LedgerFilterCondition key={index} index={index} field={item.field} operator={item.operator}
        fieldRef={filterRow === index ? filterControl : undefined}
        fields={filterFields.map(([field, label]) => [field, field === 'factoryCode' ? factoryTitle : label])}
        operators={operatorsFor(item.field).map(([operator, zh, en]) => [operator, english && item.field === 'factoryCode' ? en : zh])}
        onFieldChange={field => updateFilterItem(index, filterItem(field as FilterField))}
        onOperatorChange={operator => updateFilterItem(index, { ...item, operator })}
        onRemove={() => { setFilterRow(undefined); setDraftFilters(current => ({ ...current, items: current.items.filter((_, entryIndex) => entryIndex !== index) })); }}>
        {emptyOperator(item.operator) ? <span /> : filterChoices[item.field] ? <select aria-label={`筛选值 ${index + 1}`} value={item.value ?? ''} onChange={event => updateFilterItem(index, { ...item, value: event.target.value })}><option value="">{english && item.field === 'factoryCode' ? 'Select' : '请选择'}</option>{filterChoices[item.field]!.map(([value, zh, en]) => <option key={value} value={value}>{english && item.field === 'factoryCode' ? en : zh}</option>)}</select> : <input aria-label={`筛选值 ${index + 1}`} type={dateField(item.field) ? 'date' : item.field === 'defectQuantity' ? 'number' : 'text'} maxLength={200} value={item.value ?? ''} onChange={event => updateFilterItem(index, { ...item, value: event.target.value })} />}
      </LedgerFilterCondition>)}
    </div>
    {draftTooLong ? <Alert type="warning" showIcon title="筛选内容过长，请缩短文字或减少条件。" /> : null}
    <Space wrap>
      <Button disabled={draftFilters.items.length >= 10} onClick={() => { setFilterRow(draftFilters.items.length); setDraftFilters(current => ({ ...current, items: [...current.items, filterItem('description')] })); }}>添加筛选条件</Button>
      <Button onClick={() => saveAppliedFilters(defaultFilters, '', true)}>恢复系统默认筛选</Button>
      <Button aria-label="清空" onClick={() => setDraftFilters({ currentMonth: false, logic: 'ALL', items: [] })}>清空</Button>
      <Button type="primary" disabled={draftTooLong} onClick={() => saveAppliedFilters(completeDraft)}>应用筛选</Button>
    </Space>
  </LedgerFilterPanel>;
  if (accessLost) return <main className="process-quality-page"><Alert type="warning" showIcon title="暂无制程不良访问权限" description="当前会话或权限已变化，已清除来源、选择与草稿；请重新进入。" /></main>;

  const columns: TableColumnsType<Defect> = ([
    ledgerSelectionColumn<Defect>({ label: '选择', all: {
      label: '选择当前页制程不良', checked: !!selectablePage.length && selectedOnPage.length === selectablePage.length,
      indeterminate: !!selectedOnPage.length && selectedOnPage.length < selectablePage.length,
      disabled: locked || loading || !selectablePage.length || (!selectedOnPage.length && selectedCount >= selectionLimit),
      onChange: checked => togglePage(checked && selectedCount < selectionLimit),
    }, row: record => ({ label: `选择制程不良 ${record.description}`, checked: Boolean(selected[record.id]),
      disabled: locked || loading || (!selected[record.id] && selectedCount >= selectionLimit) || !!record.archivedAt,
      onChange: checked => toggle(record, checked),
    }) }),
    { title: filterTitle('occurredAt', '发生时间'), key: 'occurredAt', dataIndex: 'occurredAt', width: 104, className: 'process-quality-compact-column', align: 'center', ellipsis: { showTitle: false }, onCell: record => ({ title: record.occurredAt ? listTimestamp.format(new Date(record.occurredAt)) : undefined }), render: (value: string | null) => value ? occurrenceDate.format(new Date(value)) : '—' },
    { title: filterTitle('factoryCode', factoryTitle), key: 'factoryCode', dataIndex: 'factoryCode', width: 100, className: 'process-quality-compact-column', align: 'center', render: (_, record) => factoryLabel(record.factoryCode, english) },
    { title: filterTitle('shift', '班次'), key: 'shift', dataIndex: 'shift', width: 88, className: 'process-quality-compact-column', align: 'center', render: value => value === 'DAY' ? '白班' : value === 'NIGHT' ? '夜班' : '未知' },
    { title: filterTitle('projectCode', '项目号'), key: 'project', width: 108, className: 'process-quality-compact-column', align: 'center', ellipsis: true, render: (_, record) => record.componentProject?.project?.code ?? '未确认' },
    { title: filterTitle('productCategory', '产品类型'), key: 'productCategory', width: 84, className: 'process-quality-compact-column', align: 'center', ellipsis: true, render: (_, record) => record.productCategory ?? '未确认' },
    { title: filterTitle('productSubcategory', '细分类型'), key: 'productSubcategory', dataIndex: 'productSubcategory', width: 112, className: 'process-quality-compact-column', align: 'center', ellipsis: true, render: value => value ?? '/' },
    { title: filterTitle('projectStage', '项目状态'), key: 'projectStage', dataIndex: 'projectStage', width: 100, className: 'process-quality-compact-column', align: 'center', render: value => value === 'DISCONTINUED' ? '停产' : value === 'NEW_PRODUCT' ? '新品' : value === 'MASS_PRODUCTION' ? '量产' : '未确认' },
    { title: filterTitle('description', '不良描述'), key: 'description', dataIndex: 'description', width: 260, align: 'left', ellipsis: true, render: (value: string, record) => <div className="process-quality-description-heading"><button type="button" title={value || '查看待完善记录'} className="process-quality-detail-link" onClick={() => void openDetail(record.id)}>{value || '查看待完善记录'}</button><MappingHint record={record} /></div> },
    { title: filterTitle('traceCode', '追溯码'), key: 'traceCode', dataIndex: 'traceCode', width: 180, align: 'center', ellipsis: true },
    { title: filterTitle('lineName', '生产线名称'), key: 'lineName', dataIndex: 'lineName', width: 144, align: 'center', ellipsis: true },
    { title: filterTitle('operationName', '工序名称'), key: 'operationName', dataIndex: 'operationName', width: 144, align: 'center', ellipsis: true },
    { title: filterTitle('operationSector', '板块'), key: 'operationSector', dataIndex: 'operationSector', width: 76, className: 'process-quality-compact-column', align: 'center', ellipsis: true, render: value => value ?? '未确认' },
    { title: filterTitle('defectTypeCode', '类型'), key: 'defectTypeCode', dataIndex: 'defectTypeCode', width: 115, align: 'center' },
    { title: filterTitle('defectQuantity', '不良数量'), key: 'defectQuantity', dataIndex: 'defectQuantity', width: 80, className: 'process-quality-compact-column', align: 'center' },
    { title: filterTitle('productCode', '成品编码'), key: 'productCode', dataIndex: 'productCode', width: 150 },
    { title: filterTitle('workOrderCode', '工单号'), key: 'workOrderCode', dataIndex: 'workOrderCode', width: 150 },
    { title: filterTitle('lineCode', '生产线编码'), key: 'lineCode', dataIndex: 'lineCode', width: 130 },
    { title: filterTitle('operationCode', '工序编码'), key: 'operationCode', dataIndex: 'operationCode', width: 130 },
    { title: filterTitle('registeredByName', '登记人'), key: 'registeredByName', width: 120, render: (_, record) => record.sourceKind === 'IMS' ? '自动' : record.registeredByName ?? '—' },
    { title: filterTitle('pendingCompletion', '完善情况'), key: 'completion', width: 170, render: (_, record) => <><span>{record.pendingCompletion ? '待完善' : '已完善'}</span><CompletionStatus record={record} /></> },
    { title: filterTitle('responsibilityCategory', '责任类别'), key: 'responsibilityCategory', dataIndex: 'responsibilityCategory', width: 105, render: responsibility },
    { title: filterTitle('ledgerStatus', '状态'), key: 'ledgerStatus', dataIndex: 'ledgerStatus', width: 100, render: value => <Tag>{value === 'CLOSED' ? '已关闭' : '跟进中'}</Tag> },
    { title: filterTitle('firstMaterialCode', '首条物料 / 供应商'), key: 'material', width: 190, render: (_, record) => record.materials?.length ?
      <button type="button" className="process-quality-material-link" disabled={locked} onClick={() => requestLeave(() => { void openDetail(record.id); })}>
        {record.materials[0].materialCode ?? '—'} / {supplierName(record.materials[0])}{record.materials.length > 1 ? '（共' + record.materials.length + '项）' : ''}
      </button> : '—' },
    { title: filterTitle('manualProjectCode', '人工项目 / 映射'), key: 'mapping', width: 150, render: (_, record) => record.projectCode ?? '—' },
    { title: filterTitle('batchOrWorkOrder', '批次 / 工单'), key: 'source', width: 175, render: (_, record) => `${record.batchCode ?? '—'} / ${record.workOrderCode ?? '—'}` },
    { title: filterTitle('analysisProgress', '分析进度'), key: 'analysisProgress', dataIndex: 'analysisProgress', width: 150, ellipsis: true, render: value => value ?? '—' },
    { title: filterTitle('dispositionPlan', '处置方案'), key: 'dispositionPlan', width: 100, render: (_, record) => record.dispositionPlan ? dispositionLabels[record.dispositionPlan] : '—' },
    { title: filterTitle('dispositionProgress', '处置进度'), key: 'dispositionProgress', dataIndex: 'dispositionProgress', width: 150, ellipsis: true, render: value => value ?? '—' },
    { title: filterTitle('dispositionCompletedAt', '处置完成时间'), key: 'dispositionCompletedAt', width: 130, ellipsis: { showTitle: false }, onCell: record => ({ title: record.dispositionCompletedAt ? listTimestamp.format(new Date(record.dispositionCompletedAt)) : undefined }), render: (_, record) => record.dispositionCompletedAt ? occurrenceDate.format(new Date(record.dispositionCompletedAt)) : '—' },
    { title: '操作', key: 'actions', width: canDelete ? 112 : 64, align: 'center', render: (_, record) => <div className="process-quality-row-actions">
      <button type="button" aria-label="查看详情" title="查看详情" onClick={() => void openDetail(record.id)}><Eye size={16} aria-hidden="true" /></button>
      {canDelete && !record.archivedAt ? <button type="button" className="process-quality-delete-action" aria-label="删除台账" title="删除台账" disabled={locked || !!deletionTargets} onClick={() => openDeletion([record])}><Trash2 size={16} aria-hidden="true" /></button> : null}
    </div> },
  ] satisfies TableColumnsType<Defect>).map(column => 'onHeaderCell' in column ? column : { ...column, onHeaderCell: () => ({ 'aria-label': typeof column.title === 'string' ? column.title : column.title.props['aria-label'] }) });

  const toolbar = <div className="process-quality-toolbar-main" role="group" aria-label="台账工具栏">
    <Input.Search aria-label="搜索制程不良" placeholder="搜索追溯码、成品编码、工单、不良描述或批次" value={searchInput} allowClear maxLength={200} disabled={locked || !!deletionTargets} onChange={event => setSearchInput(event.target.value)} onSearch={value => requestLeave(() => saveAppliedFilters(filterOpen ? completeDraft : appliedFilters, value.trim()))} />
    {canRegister ? <Button type="primary" disabled={locked} onClick={() => requestLeave(() => setEditor('new'))}>登记不良</Button> : null}
    {canRegister ? <LedgerImportAction disabled={locked} onClick={() => requestLeave(() => setImporting(true))} /> : null}
    <LedgerFilterPopover open={filterOpen} trigger={filterTrigger} label="筛选条件" count={appliedFilters.items.length + Number(appliedFilters.currentMonth)} disabled={locked || !!deletionTargets} onOpen={openFilters} onDismiss={dismissFilters} onFocus={() => filterControl.current?.focus()}>{filterPanel}</LedgerFilterPopover>
    {canIssue ? <Button className={selectedCount ? 'qms-ledger-issue' : 'qms-ledger-issue--empty'} aria-label="发起 8D" disabled={locked || filterOpen || !selectedCount || exceedsFormalIssueLimit || !!listError || loading || !!staleSelected.length} onClick={() => requestLeave(() => setFormalOpen(true))}>发起 8D</Button> : null}
    <LedgerRefreshAction disabled={locked} onClick={() => requestLeave(() => { if (!filterOpen || saveAppliedFilters(completeDraft, undefined, false, false)) setRevision(value => value + 1); })} loading={loading} />
  </div>;

  return <main className="process-quality-page">
    <h1 className="sr-only">不良品台账</h1>
    {issued ? <Alert type="success" showIcon title={`问题 ${issued.problem.reportNumber} 已发起`} action={<Link to={`/app/problem-workspace/${issued.problem.id}`}>查看问题</Link>} /> : null}
    {linkedEightD && canLinkExisting ? <Alert type="success" showIcon title={`已关联到 8D ${linkedEightD.reportNumber}`} action={<Link to={`/app/problem-workspace/${linkedEightD.problemId}?organizationId=${encodeURIComponent(linkedEightD.organizationId)}`}>查看 8D</Link>} /> : null}
    <section className="process-quality-card process-quality-compact-ledger">
      {selectedCount ? <div className="qms-ledger__floating-actions" role="toolbar" aria-label="台账批量操作">
        <span aria-live="polite">已选择 {selectedCount} 条来源</span>
        {canIssue && exceedsFormalIssueLimit ? <span>发起 8D 最多选择 {formalIssueLimit} 条</span> : null}
        <Button disabled={locked || !!deletionTargets} onClick={() => requestLeave(() => setSelected({}))}>取消选择</Button>
        {canLinkExisting ? <Button disabled={locked || filterOpen || !!deletionTargets || loading || !!listError || !!staleSelected.length || !!selectedArchived || !validExistingSources(selectedRecords)} onClick={() => openExistingEightD(selectedRecords)}>关联已有问题</Button> : null}
        {boards.some(board => board !== 'REGISTRATION') && exceedsMaintenanceLimit ? <span>板块维护最多选择 {maintenanceLimit} 条</span> : null}
        {(Object.keys(boardLabels) as MaintenanceBoard[]).filter(board => boards.includes(board) && (board !== 'MATERIAL_REVIEW' || selectedRecords.some(record => record.materials?.some(canReviewMaterial)))).map(board =>
          <Button key={board} disabled={boardBatchDisabled} onClick={() => openBoard(board, selectedRecords)}>{boardLabels[board]}</Button>)}
        {boards.includes('RESPONSIBILITY') ? <Button disabled={boardBatchDisabled} onClick={() => openBoard('RESPONSIBILITY', selectedRecords, undefined, true)}>{materialEntryLabel}</Button> : null}
        {canDelete ? <Button danger disabled={locked || filterOpen || !!deletionTargets || loading || !!listError || !!staleSelected.length} onClick={() => openDeletion(Object.values(selected))}>删除所选</Button> : null}
      </div> : <span className="sr-only" role="status">已选择 0 条来源</span>}
      {deletionTargets && !deletionOpen ? <Alert type="warning" title="删除结果尚待确认" action={<Button onClick={() => setDeletionOpen(true)}>恢复删除操作</Button>} /> : null}
      {staleSelected.length ? <Alert type="warning" title="所选来源版本已更新。" action={<Button disabled={locked} onClick={() => requestLeave(() => setSelected(current => ({ ...current, ...Object.fromEntries(staleSelected.map(item => [item.id, selectedDefect(item, current[item.id])])) })))}>更新所选版本</Button>} /> : null}
      {boardDenied && !detailOpen ? <Alert showIcon type="warning" title="当前板块操作已被拒绝，正在刷新台账与操作权限。" /> : null}
      <ProcessError cause={capabilityError} fallback="维护权限加载失败，请刷新重试。" />
      <LedgerTable<Defect> pinnedHorizontalScroll actionBar={toolbar} bodyFallback={listError ? <Alert type={isDenied(listError) ? 'warning' : 'error'} showIcon title={isDenied(listError) ? '暂无制程不良访问权限' : errorText(listError, '台账加载失败，请重试。')} action={!isDenied(listError) ? <Button onClick={() => setRevision((value) => value + 1)}>重试</Button> : undefined} /> : undefined} compactHeaders compactLayout ledgerId="process-defects" organizationId={targetOrganizationId} viewId={viewId} className="process-quality-ledger" requiredColumnKeys={['select', 'description', 'actions']} defaultVisibleColumnKeys={['select', 'occurredAt', 'factoryCode', 'shift', 'project', 'productCategory', 'productSubcategory', 'projectStage', 'description', 'traceCode', 'lineName', 'operationName', 'operationSector', 'defectQuantity', 'actions']} insertNewColumnsBefore={[['factoryCode', 'shift', true], ['productCategory', 'productSubcategory'], ...maintenanceColumnKeys.map(key => [key, 'actions', false, true] as const)]} resetColumnsLabel="恢复录单默认列" rowKey="id" columns={columns} dataSource={result?.items ?? []} loading={loading} locale={{ emptyText: <Empty description={search || appliedFilters.currentMonth || appliedFilters.items.length ? '没有匹配的不良记录' : '暂无不良记录'} /> }} pagination={{ current: page, pageSize, total: result?.total ?? 0, showSizeChanger: true, pageSizeOptions, onChange: (next, size) => { if (!locked) requestLeave(() => { if (filterOpen && !saveAppliedFilters(completeDraft, undefined, false, false)) return; setPage(size === pageSize && !changesSelection ? next : 1); setPageSize(size); }); } }} />
    </section>
    <Drawer title="不良品详情" open={detailOpen} onClose={() => requestLeave(() => { detailController.current?.abort(); detailRequest.current += 1; setDetailOpen(false); setDetail(undefined); setLinked([]); }, true)} size="min(760px, 100vw)" destroyOnHidden
      classNames={{ header: 'process-quality-drawer-header' }}
      extra={!detailLoading && detail && !detail.archivedAt ? <Space wrap>
        {canRegister ? <Button disabled={locked} onClick={() => requestLeave(() => setEditor(detail))}>维护登记信息</Button> : null}
        {canDelete ? <Button danger disabled={locked || !!deletionTargets} onClick={() => openDeletion([detail])}>删除台账</Button> : null}
        {canIssue ? <Button disabled={locked || (!selected[detail.id] && selectedCount >= formalIssueLimit)} onClick={() => requestLeave(() => { toggle(detail, true); setDetailOpen(false); })}>选择此条并返回台账</Button> : null}
      </Space> : null}>
      {boardDenied ? <Alert showIcon type="warning" title="当前板块操作已被拒绝，正在刷新台账与操作权限。" /> : null}
      {detailError ? <Alert type={isDenied(detailError) ? 'warning' : 'error'} showIcon title={isDenied(detailError) ? '暂无该来源访问权限' : errorText(detailError, '详情加载失败，请重试。')}
        action={!isDenied(detailError) ? <Button size="small" aria-label="重试" onClick={() => { if (detailTarget.current) void openDetail(detailTarget.current, !!detail); }}>重试</Button> : undefined} /> : null}
      {detailLoading ? <div className="process-quality-loading"><Spin /></div> : detail ? <>
        <div className="process-quality-detail-sections">
        <section className="process-quality-detail-section process-quality-registration">
        <ProcessAiDescription key={detail.id} record={detail} permissions={permissions} canRegister={canRegister} onSaved={saved} onDenied={revoke} onAdoptDenied={denyBoard}
          renderRegistration={refreshAction => <>
            <header className="process-quality-registration-header">
              <Typography.Title level={5}>表单登记</Typography.Title>
              {refreshAction}
            </header>
            <dl className="process-quality-registration-fields process-quality-registration-primary">
              {[
                { key: 'description', label: '不良描述', value: <span className="process-quality-description">{detail.description || '待完善'}</span> },
                { key: 'quantity', label: '数量', value: detail.defectQuantity },
                { key: 'occurredAt', label: '发生时间', value: detail.occurredAt ? <time dateTime={detail.occurredAt}>{new Date(detail.occurredAt).toLocaleString('zh-CN')}</time> : '未知' },
                { key: 'factoryCode', label: factoryTitle, value: factoryLabel(detail.factoryCode, english) },
                { key: 'shift', label: '班次', value: detail.shift === 'DAY' ? '白班' : detail.shift === 'NIGHT' ? '夜班' : '未知' },
                { key: 'project', label: '项目号', value: detail.componentProject?.project?.code ?? '未确认' },
                { key: 'stage', label: '项目状态', value: detail.projectStage === 'DISCONTINUED' ? '停产' : detail.projectStage === 'NEW_PRODUCT' ? '新品' : detail.projectStage === 'MASS_PRODUCTION' ? '量产' : '未确认' },
                { key: 'subcategory', label: '细分类型', value: detail.productSubcategory ?? '未确认' },
                { key: 'sector', label: '板块', value: detail.operationSector ?? '未确认' },
                { key: 'lineName', label: '生产线名称', value: detail.lineName ?? '—' },
                { key: 'operationName', label: '工序名称', value: detail.operationName ?? '—' },
                { key: 'registrant', label: '登记人', value: detail.sourceKind === 'IMS' ? '自动' : detail.registeredByName ?? '—' },
                { key: 'trace', label: '条码', value: detail.traceCode ?? '—' },
                { key: 'operation', label: '工序 / 产线', value: `${detail.operationCode ?? '—'} / ${detail.lineCode ?? '—'}` },
                { key: 'workOrder', label: '工单号', value: detail.workOrderCode ?? '—' },
                { key: 'source', label: '来源', value: <Space wrap><Tag>{detail.sourceKind === 'IMS' ? '自动' : '人工录入'}</Tag>{detail.externalSourceSystem ? <Tag>{detail.externalSourceSystem}</Tag> : null}</Space> },
                { key: 'product', label: '成品编码', value: detail.productCode ?? '—' },
              ].map(({ key, label, value }, index) => <div key={key} className={index > 0 && index % 2 === 0 ? 'process-quality-registration-wide-value' : undefined}>
                <dt>{label}</dt><dd>{value}</dd>
              </div>)}
            </dl>
          </>} />
        </section>
        <section className="process-quality-detail-section">
        <Descriptions title="分析" bordered size="small" column={1}
          extra={!detail.archivedAt ? <Space wrap>
            {boards.includes('ANALYSIS') ? <Button size="small" disabled={locked || !!deletionTargets} onClick={() => openBoard('ANALYSIS', [detail])}>{boardLabels.ANALYSIS}</Button> : null}
            {boards.includes('RESPONSIBILITY') ? <Button size="small" disabled={locked || !!deletionTargets} onClick={() => openBoard('RESPONSIBILITY', [detail], undefined, true)}>{materialEntryLabel}</Button> : null}
          </Space> : null}
          items={[{ key: 'progress', label: '分析进展', children: detail.analysisProgress ?? '—' }]} />
          <ProcessFailureMaterials targetId={initialDefectId === detail.id ? query.get('materialId') : null} record={detail} organizationId={organizationId} supplierName={supplierName}
            canEdit={!detail.archivedAt && boards.includes('RESPONSIBILITY')}
            canReview={!detail.archivedAt && boards.includes('MATERIAL_REVIEW') ? canReviewMaterial : undefined}
            onEdit={(board, materialId) => openBoard(board, [detail], materialId, board === 'RESPONSIBILITY')} disabled={locked || !!deletionTargets} />
        </section>
        <section className="process-quality-detail-section">
          <Descriptions title="责任" bordered size="small" column={1}
            extra={!detail.archivedAt && boards.includes('RESPONSIBILITY') ? <Button size="small" disabled={locked || !!deletionTargets} onClick={() => openBoard('RESPONSIBILITY', [detail])}>{boardLabels.RESPONSIBILITY}</Button> : null}
            items={[{ key: 'responsibility', label: '责任类别', children: responsibility(detail.responsibilityCategory) }]} />
        </section>
        <section className="process-quality-detail-section">
        <Descriptions title="处置" bordered size="small" column={{ xs: 1, sm: 2 }}
          extra={!detail.archivedAt && boards.includes('DISPOSITION') ? <Button size="small" disabled={locked || !!deletionTargets} onClick={() => openBoard('DISPOSITION', [detail])}>{boardLabels.DISPOSITION}</Button> : null}
          items={[
            { key: 'dispositionPlan', label: '处置方案', children: detail.dispositionPlan ? dispositionLabels[detail.dispositionPlan] : '—' },
            { key: 'dispositionCompletedAt', label: '处置完成时间', children: detail.dispositionCompletedAt ? occurrenceTimestamp.format(new Date(detail.dispositionCompletedAt)) : '—' },
            { key: 'dispositionProgress', label: '处置进度', span: 'filled', children: detail.dispositionProgress ?? '—' },
          ]} />
        </section>
        <section className="process-quality-detail-section">
        <Descriptions title="不良跟进状态" bordered size="small" column={1}
          extra={!detail.archivedAt && boards.includes('CLOSURE') ? <Button size="small" disabled={locked || !!deletionTargets} onClick={() => openBoard('CLOSURE', [detail])}>{detail.ledgerStatus === 'CLOSED' ? '恢复跟进' : '问题关闭'}</Button> : null}
          items={[{ key: 'ledgerStatus', label: '台账状态', children: detail.ledgerStatus === 'CLOSED' ? '已关闭' : '跟进中' }]} />
        </section>
        <RouteContent><AttachmentPanel variant="standard" resource={{ resourceType: 'process-defect', resourceId: detail.id }} fileIds={detail.attachmentIds ?? (detail.evidence ?? []).map(evidence => evidence.id)} readOnly={!canWrite || !!detail.archivedAt}
          onUploadCompleted={() => { void openDetail(detail.id, true); }} onRemoved={() => { void openDetail(detail.id, true); }} onAccessDenied={revoke} onWriteAccessDenied={denyBoard} /></RouteContent>
        <section className="process-quality-detail-section">
          <Typography.Title level={5}>已关联问题</Typography.Title>
          {canLinkExisting && validExistingSources([detail]) ? <Button size="small" disabled={locked || !!deletionTargets || !!detailError} onClick={() => openExistingEightD([detail])}>关联已有问题</Button> : null}
          <RecordList items={linked} itemKey={problem => problem.id} renderItem={problem => <Link to={scoped(`/app/problem-workspace/${problem.id}`)}>{problem.reportNumber}</Link>} empty={<Typography.Text type="secondary">尚未关联正式问题</Typography.Text>} />
        </section>
        <DetailUpdateHistory key={detail.id} entries={(detail.updateRecords ?? []).map(entry => ({ ...entry,
          content: !entry.fileName && !entry.analysisNumbers?.length ? entry.content : <div className="process-update-detail">
            <span>{entry.content}</span>
            {entry.analysisNumbers?.map(number => {
              const ref = detail.analysisReferences?.find(item => item.number === number);
              return ref && <Link key={ref.id} to={'/app/material-analysis?' + new URLSearchParams({ id: ref.id, organizationId: detail.organizationId })}>{number}</Link>;
            })}
            {entry.fileId ? <RouteContent><AttachmentPanel variant="standard" resource={{ resourceType: 'process-defect', resourceId: detail.id }} fileIds={[entry.fileId]} readOnly /></RouteContent> : entry.fileName}
          </div>,
        }))}
          note={detail.updateRecords?.length === 100 ? <Typography.Text type="secondary">显示最近 100 条</Typography.Text> : null} />
        </div>
        {canIssue && !selected[detail.id] && selectedCount >= formalIssueLimit ? <Alert type="warning" showIcon title={`已选满${formalIssueLimit}条来源，请先取消一条已选来源，再选择此条。`} /> : null}
      </> : null}
    </Drawer>
    {deletionTargets ? <ProcessDefectDeletionDialog sources={deletionTargets} organizationId={organizationId} open={deletionOpen} onClose={uncertain => { setDeletionOpen(false); if (!uncertain) setDeletionTargets(undefined); }} onDenied={revoke} onRefresh={() => refreshAfterDeletion(deletionTargets.map(record => record.id))} onDeleted={response => refreshAfterDeletion(response.deletedIds)} /> : null}
    {formalOpen ? <ProcessEightDIssueDrawer sources={Object.values(selected)} onClose={() => setFormalOpen(false)} onDenied={revoke} onIssued={response => { setIssued(response); setFormalOpen(false); setSelected({}); setRevision(value => value + 1); }} /> : null}
    {existingSources && canLinkExisting && targetOrganizationId ? <ProcessExistingEightDDialog sources={existingSources} organizationId={targetOrganizationId} loadTargets={searchExistingEightD}
      onClose={() => setExistingSources(undefined)} onSessionExpired={revoke}
      onRefreshSources={() => refreshAfterExistingLink(existingSources.map(record => record.id))}
      onLinked={(report, ids) => { setLinkedEightD(report); refreshAfterExistingLink(ids); }} /> : null}
    {canRegister && importing && <DefectImportPanel kind="process" key={targetOrganizationId} organizationId={organizationId} onClose={() => setImporting(false)}
      onCommitted={() => setRevision(value => value + 1)} onDenied={cause => { setImporting(false); denyBoard(cause); }} />}
    {editor ? <ProcessDefectEditor key={editor === 'new' ? 'new' : editor.id} record={editor === 'new' ? undefined : editor} organizationId={organizationId} onClose={() => setEditor(undefined)} onSaved={saved} onDenied={revoke} onWriteDenied={denyBoard} /> : null}
    {boardTarget && targetOrganizationId ? <ProcessDefectBoardDialog {...boardTarget} organizationId={targetOrganizationId} userId={sessionUserId} suppliers={canReadSuppliers ? [...suppliers, ...boardTarget.records.flatMap(record => selected[record.id]?.supplierReferences ?? [])] : []} canReadSuppliers={canReadSuppliers}
      onClose={() => setBoardTarget(undefined)} onSaved={(result, references) => saveBoard(result.items, references)} onDenied={denyBoard} /> : null}
  </main>;
}

type Material = Defect['materials'][number];

export function ProcessFailureMaterials({ targetId, record, organizationId, supplierName, canEdit, canReview, onEdit, disabled }: {
  targetId?: string | null; record: Defect; organizationId?: string; supplierName: (item: Material) => string; canEdit: boolean; canReview?: (item: Material) => boolean;
  onEdit: (board: 'RESPONSIBILITY' | 'MATERIAL_REVIEW', id: string) => void; disabled: boolean;
}) {
  const target = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!targetId || !target.current) return;
    target.current.open = true;
    target.current.focus();
    target.current.scrollIntoView?.({ block: 'nearest' });
  }, [targetId, record.id]);
  function editBoard(item: Material) {
    if (canEdit) return 'RESPONSIBILITY';
    if (canReview?.(item)) return 'MATERIAL_REVIEW';
    return undefined;
  }
  if (!record.materials?.length && record.responsibilityCategory !== 'MATERIAL') return null;
  const hasAnalysisSource = !record.archivedAt && record.materials?.some(item => item.id && item.materialCode?.trim());
  const renderRows: NonNullable<React.ComponentProps<typeof ProcessMaterialAnalysisSourceActions>['renderRows']> = renderAction => <div className="process-material-cards">
    {!record.materials?.length && <span>暂无物料明细</span>}
    {targetId && !record.materials?.some(item => item.id === targetId) && <Alert type="warning" title="原失效物料已移除或不可查看" />}
    {record.materials?.map((item, index) => {
      const board = editBoard(item);
      const code = item.materialCode ?? '—';
      const id = item.id;
      const selected = !!id && id === targetId;
      return <div key={id ?? index} className="process-material-card">
        <div className="process-material-heading">
          {id && board ? <button type="button" className="process-quality-material-link" aria-label={'编辑异常物料 ' + code} disabled={disabled}
            onClick={() => onEdit(board, id)}>{code}</button> : <span>{code}</span>}
          <span>{item.manufacturer ?? '—'}</span><span>{item.failureLocation ?? '—'}</span>
          <span>责任 SQE {item.sqeUserId ? item.sqeName || '姓名不可用' : '未指派'}</span>
          <span>复核状态 {verificationLabels[item.verification] ?? '未复核'}</span>
          {id && canEdit && canReview?.(item) && <Button size="small" aria-label={'复核异常物料 ' + code} disabled={disabled}
            onClick={() => onEdit('MATERIAL_REVIEW', id)}>复核</Button>}
        </div>
        {hasAnalysisSource && renderAction(item)}
        <details ref={selected ? target : undefined} tabIndex={selected ? -1 : undefined}>
          <summary>物料明细 {index + 1} · <span>{supplierName(item)}</span></summary>
          <Descriptions size="small" column={{ xs: 1, sm: 2 }} bordered items={[
            { key: 'name', label: '物料名称', children: item.materialName || (item.materialCode ? '未匹配' : '—') },
            { key: 'batch', label: '物料批次', children: item.materialBatch ?? '—' },
            { key: 'quantity', label: '失效数量', children: item.failureQuantity ?? 1 },
            { key: 'pcba', label: 'PCBA 编号', children: <>{item.pcbaNumber ?? '—'}<ProcessPcbaWarning record={record} label={String(index + 1)} value={item.pcbaNumber} confirmed={item.pcbaConfirmed} /></> },
            { key: 'notes', label: '补充信息', children: item.notes ?? '—' },
            { key: 'review', label: '复核说明', children: item.verificationNotes ?? '—' },
          ]} />
        </details>
      </div>;
    })}
  </div>;
  return <>
    <Typography.Title level={5}>失效物料</Typography.Title>
    {hasAnalysisSource ? <ProcessMaterialAnalysisSourceActions
      sourceId={record.id} organizationId={organizationId} sourceVersion={record.version} materials={record.materials} disabled={disabled} renderRows={renderRows} />
      : renderRows(() => null)}
  </>;
}
