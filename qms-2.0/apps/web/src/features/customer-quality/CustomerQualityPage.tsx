import type { components } from '@qms/contracts';
import { Alert, Button, Drawer, Empty, Input, Popover, Space, Spin, Tag, Tooltip, Typography, type TableColumnsType } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, apiRequest, getSession, type SessionView } from '../../api/client';
import { useNavigationGuard } from '../../layouts/UnsavedChanges';
import { useWorkTabsStore } from '../../work-tabs/workTabsStore';
import { LedgerImportAction, LedgerRefreshAction, LedgerTable, useLedgerPageSize } from '../../ui/ledger';
import { ledgerSelectionColumn } from '../../ui/ledger/SelectionColumn';
import { LedgerFilterCondition, LedgerFilterHeader, LedgerFilterPanel, LedgerFilterPopover } from '../../ui/ledger/FilterPopover';
import { CustomerEngineerSelect } from './CustomerEngineerSelect';
import { CustomerLedgerDetail } from './customer-ledger-detail';
import { CustomerFailureAnalysisDetail } from './CustomerFailureAnalysisDetail';
import { CustomerAnalysisStopDialog, type CustomerAnalysisStopResult } from './CustomerAnalysisStopDialog';
import { CustomerLedgerEditor } from './customer-ledger-editor';
import { CustomerLedgerImportPanel } from './customer-ledger-import-panel';
import { customerResponsibilityOptions, maintenanceTitles, responsibilityLabel, type LedgerCapabilities } from './customer-ledger-maintenance';
import { CustomerLedgerBatchDialog, type CustomerBatchStage } from './CustomerLedgerBatchDialog';
import { CustomerExistingEightDDialog } from './CustomerExistingEightDDialog';
import { ledgerDenied } from './customer-ledger-write';
import { readOrganizationPermissions } from '../navigation/organization-permissions';
import { subscribeSessionSignals } from '../auth/session-invalidation';
import { SessionVerificationGate } from '../auth/SessionVerificationGate';
import { customerIssueSource, InternalEightDIssueDrawer } from '../internal-eight-d/InternalEightDIssueDrawer';
import { BusinessPersonSelect } from '../../ui/BusinessPersonSelect';
import { closureBlock, progressChoices, progressLabel, analysisStatusChoices, analysisStatusLabel, candidateLabel, LedgerError, LedgerWarnings, ledgerBarcodes, ledgerBase, ledgerProjectLabel, LedgerSeverityLabel, ledgerSeverityOptions, scopedLedger, stageLabel, typeLabel, uuid, type LedgerCandidate, type LedgerDetail, type LedgerItem } from './customer-ledger-ui';
import './customer-quality.css';
import '../process-quality/process-quality.css';

type LedgerPage = components['schemas']['CustomerLedgerPageDto'];
type Permissions = components['schemas']['PermissionsResponseDto'];
const defaultColumns = ['complaintNumber', 'occurredOn', 'customerName', 'productType', 'projectCode', 'defectDescription', 'severity', 'complaintType', 'stage', 'trace', 'quantity', 'responsibilityCategory', 'follower', 'status'];
const analysisColumns = ['faNumber', 'complaintType', 'projectCode', 'customerName', 'defectDescription', 'analysisStatus', 'analysisUserName', 'severity', 'analysisDueOn', 'analysisCompletedOn', 'failureMaterialCount'];
const ledgerFilterLabels = { customerId: '客户', componentCode: '组件号', projectCode: '项目号', stage: '项目状态', occurredFrom: '发生日期从', occurredTo: '发生日期至', qualityEngineerId: '客诉责任工程师', progress: '台账状态', followerUserId: '当前跟进人', responsibilityCategory: '责任类型', mine: '我负责的',
  complaintType: '客诉类型', productCategory: '产品类型', defectDescription: '问题描述', severity: '严重度', complaintNumber: '客诉单号', trace: '追溯信息', quantity: '不良数量', mileage: '里程',
  onlineFrom: '上线日期从', onlineTo: '上线日期至', productionFrom: '生产日期从', productionTo: '生产日期至', courierNumber: '快递单号', receivedFrom: '收件日期从', receivedTo: '收件日期至' };
const filterLabels = { ...ledgerFilterLabels, analysisUserId: 'FAE 解析人员', analysisStatus: '解析状态', analysisFrom: '解析完成日期从', analysisTo: '解析完成日期至',
  faNumber: 'FA 单号', analysisDueFrom: '要求完成日期从', analysisDueTo: '要求完成日期至', failureMaterialCount: '失效物料数' };
type FilterKey = keyof typeof filterLabels;
type Filters = Partial<Record<FilterKey, string>>;
const registrationFilterKeys = Object.keys(ledgerFilterLabels) as FilterKey[];
const analysisFilterKeys: FilterKey[] = ['customerId', 'componentCode', 'projectCode', 'occurredFrom', 'occurredTo', 'complaintType', 'productCategory', 'defectDescription', 'severity',
  'faNumber', 'analysisUserId', 'analysisStatus', 'analysisFrom', 'analysisTo', 'analysisDueFrom', 'analysisDueTo', 'failureMaterialCount'];
const analysisReadOnlyFilterKeys = analysisFilterKeys.filter(key => key !== 'analysisUserId');
const dateFilter = (key: FilterKey) => key.endsWith('From') || key.endsWith('To');
const containsFilters: FilterKey[] = ['defectDescription', 'complaintNumber', 'faNumber', 'trace', 'courierNumber'];
const numberFilters: FilterKey[] = ['quantity', 'mileage', 'failureMaterialCount'];
const complaintTypeChoices = [['ZERO_KM', '零公里'], ['AFTER_SALES', '售后']] as const;
type LedgerView = 'ALL' | typeof complaintTypeChoices[number][0];
const canStopAnalysisRow = (row: LedgerItem, canEditClosed: boolean) => row.faOpen === true && !row.archived && row.legacyStatus !== 'ARCHIVED'
  && (row.status !== 'CLOSED' || canEditClosed);

async function readLedgerGrants(organizationId: string, signal?: AbortSignal) {
  const capabilities = await apiRequest<LedgerCapabilities>(scopedLedger(`${ledgerBase}/capabilities`, organizationId), { signal, cache: 'no-store' }, { handleForbiddenLocally: true });
  if (!Array.isArray(capabilities?.stages)) throw new ApiError({ code: 'CLIENT_INVALID_RESPONSE', message: '台账能力响应无效' });
  const grants = ['customer-quality:complaints:read'];
  if (capabilities.stages.length) grants.push('customer-quality:complaints:write');
  if (capabilities.stages.includes('CLOSURE')) grants.push('customer-quality:complaints:close');
  if (capabilities.canDelete === true) grants.push('customer-quality:complaints:delete');
  return grants;
}

export function CustomerQualityPage({ analysis = false }: { analysis?: boolean } = {}) {
  const scope = useWorkTabsStore(state => state.sessionScope);
  const [query] = useSearchParams();
  const organizationId = query.get('organizationId') ?? undefined;
  const complaintId = query.get('complaintId') ?? undefined;
  if (query.getAll('organizationId').length > 1 || query.getAll('complaintId').length > 1 || organizationId !== undefined && !uuid.test(organizationId) || complaintId !== undefined && !uuid.test(complaintId)) return <Alert type="error" showIcon title="客诉链接参数无效" />;
  return <CustomerLedgerContent key={JSON.stringify([scope, organizationId, analysis])} organizationId={organizationId} initialComplaintId={complaintId} analysis={analysis} />;
}

function CustomerLedgerContent({ organizationId, initialComplaintId, analysis }: { organizationId?: string; initialComplaintId?: string; analysis: boolean }) {
  const scope = useWorkTabsStore(state => state.sessionScope);
  const [session, setSession] = useState<SessionView>(); const [permissions, setPermissions] = useState<string[]>([]);
  const targetOrganizationId = organizationId ?? session?.organizationId;
  const scopedTarget = !!organizationId && !!scope?.startsWith('INTERNAL:') && organizationId.toLowerCase() !== scope.split(':')[1]?.toLowerCase();
  const ledgerId = analysis ? 'customer-quality-analysis' : 'customer-quality-ledger';
  const [pageSize, setPageSize] = useLedgerPageSize(ledgerId, targetOrganizationId);
  const [authorized, setAuthorized] = useState(false); const [accessLost, setAccessLost] = useState(false);
  const [revalidating, setRevalidating] = useState(false);
  const [error, setError] = useState<unknown>(); const [permissionError, setPermissionError] = useState<unknown>(); const [detailError, setDetailError] = useState<unknown>();
  const [loading, setLoading] = useState(true); const [detailLoading, setDetailLoading] = useState(false);
  const [result, setResult] = useState<LedgerPage>(); const [detail, setDetail] = useState<LedgerDetail>();
  const [candidates, setCandidates] = useState<LedgerCandidate[]>();
  const [capabilities, setCapabilities] = useState<LedgerCapabilities>();
  const stages = capabilities?.stages ?? [];
  const canFilterAnalyst = stages.includes('ANALYSIS') && permissions.includes('customer-quality:complaints:write');
  const filterKeys = analysis ? canFilterAnalyst ? analysisFilterKeys : analysisReadOnlyFilterKeys : registrationFilterKeys;
  const [candidateError, setCandidateError] = useState<unknown>();
  const [customerError, setCustomerError] = useState<unknown>();
  const [capabilityError, setCapabilityError] = useState<unknown>();
  const [lookupRevision, setLookupRevision] = useState(0);
  const [capabilityRevision, setCapabilityRevision] = useState(0);
  const [engineerColumnVisible, setEngineerColumnVisible] = useState(false);
  const updateVisibleColumns = useCallback((keys: string[]) => setEngineerColumnVisible(keys.includes('qualityEngineer')), []);
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null);
  const [page, setPage] = useState(1); const [search, setSearch] = useState(''); const [searchDraft, setSearchDraft] = useState('');
  const [filters, setFilters] = useState<Filters>({});
  const view: LedgerView = filters.complaintType === 'ZERO_KM' || filters.complaintType === 'AFTER_SALES' ? filters.complaintType : 'ALL';
  const [draftFilters, setDraftFilters] = useState<Filters>({});
  const [productCategories, setProductCategories] = useState<string[]>();
  const [productCategoryError, setProductCategoryError] = useState<unknown>();
  const [customers, setCustomers] = useState<components['schemas']['CustomerMasterDto'][]>();
  const [revision, setRevision] = useState(0); const [editorOpen, setEditorOpen] = useState(false); const [importOpen, setImportOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [selectedSources, setSelectedSources] = useState<LedgerItem[]>([]);
  const [issueOpen, setIssueOpen] = useState(false);
  const [batch, setBatch] = useState<{ stage: CustomerBatchStage; records: LedgerItem[]; single?: boolean }>();
  const [stoppingAnalyses, setStoppingAnalyses] = useState<LedgerItem[]>();
  const [stopResult, setStopResult] = useState<CustomerAnalysisStopResult>();
  const [existingSources, setExistingSources] = useState<LedgerItem[]>();
  const [notice, setNotice] = useState<{ text: string; problemId?: string }>();
  const [filterSource, setFilterSource] = useState<FilterKey | 'toolbar'>();
  const filterOpen = filterSource !== undefined;
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const filterAnchor = useRef<HTMLElement>(undefined);
  const filterPanel = useRef<HTMLDivElement>(null);
  const [issued, setIssued] = useState<components['schemas']['ProcessIssueResultDto']>();
  const life = useRef<AbortController>(undefined); const detailController = useRef<AbortController>(undefined);
  const selectedId = useRef<string | undefined>(undefined); const detailSequence = useRef(0);
  const requestLeave = useNavigationGuard();
  useEffect(() => {
    if (!filterOpen) return;
    function dismiss(event: PointerEvent) {
      if (!(event.target instanceof Node)) return;
      if (filterAnchor.current?.contains(event.target) || filterPanel.current?.closest('[role="dialog"]')?.contains(event.target)) return;
      setFilterSource(undefined);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [filterOpen]);
  const revoke = useCallback((cause: unknown) => {
    life.current?.abort(); detailController.current?.abort(); detailSequence.current++;
    selectedId.current = undefined; setAccessLost(true); setAuthorized(false); setPermissions([]); setSession(undefined);
    setResult(undefined); setDetail(undefined); setDetailOpen(false); setCandidates(undefined); setCustomers(undefined); setCapabilities(undefined); setEditorOpen(false); setImportOpen(false);
    setSelectedSources([]); setIssueOpen(false); setBatch(undefined); setExistingSources(undefined); setNotice(undefined); setFilterSource(undefined); setIssued(undefined);
    setStoppingAnalyses(undefined); setStopResult(undefined);
    setSearchDraft(''); setSearch(''); setError(cause); setDetailError(undefined); setPermissionError(undefined); setLoading(false); setDetailLoading(false);
  }, []);
  useEffect(() => {
    if (!scopedTarget || !authorized) return;
    let request: AbortController | undefined;
    const stop = subscribeSessionSignals(signal => {
      request?.abort();
      if (signal === 'invalidate') {
        revoke(new ApiError({ code: 'AUTH_SESSION_REQUIRED', message: '' }, 401));
        return;
      }
      const controller = new AbortController();
      request = controller;
      setRevalidating(true);
      void readOrganizationPermissions(organizationId, { signal: controller.signal, readDomainGrants: readLedgerGrants }).then(access => {
        if (controller.signal.aborted) return;
        if (!access.permissions.includes('customer-quality:complaints:read')) {
          revoke(new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403));
          return;
        }
        if (permissions.some(permission => !access.permissions.includes(permission))) {
          detailController.current?.abort(); detailSequence.current++;
          selectedId.current = undefined;
          setDetail(undefined); setDetailOpen(false); setEditorOpen(false); setImportOpen(false);
          setSelectedSources([]); setIssueOpen(false); setBatch(undefined); setExistingSources(undefined);
          setStoppingAnalyses(undefined); setStopResult(undefined);
          setIssued(undefined); setNotice(undefined); setDetailLoading(false);
          setCapabilities(undefined);
        }
        setPermissions(access.permissions);
        setCapabilityRevision(value => value + 1);
        setRevalidating(false);
      }).catch(cause => { if (!controller.signal.aborted) revoke(cause); });
    });
    return () => { request?.abort(); stop(); };
  }, [authorized, organizationId, permissions, revoke, scopedTarget]);
  useEffect(() => {
    const controller = new AbortController(); life.current = controller;
    setAuthorized(false); setPermissionError(undefined);
    async function initialize() {
      try {
        const actor = await getSession(); controller.signal.throwIfAborted();
        if (actor.accountType !== 'INTERNAL' || useWorkTabsStore.getState().sessionScope !== scope || scope && scope !== `${actor.accountType}:${actor.organizationId}:${actor.userId}`) throw new ApiError({ code: 'AUTH_SESSION_REQUIRED', message: '' }, 401);
        const access = await readOrganizationPermissions(organizationId, { signal: controller.signal, readDomainGrants: readLedgerGrants });
        controller.signal.throwIfAborted();
        if (!access.permissions.includes('customer-quality:complaints:read')) throw new ApiError({ code: 'FEATURE_PERMISSION_DENIED', message: '' }, 403);
        setSession(actor); setPermissions(access.permissions); setAuthorized(true);
      } catch (cause) { if (!controller.signal.aborted) { if (ledgerDenied(cause)) revoke(cause); else { setPermissionError(cause); setLoading(false); } } }
    }
    void initialize();
    return () => { controller.abort(); detailController.current?.abort(); detailSequence.current++; };
  }, [organizationId, scope, revoke]);

  useEffect(() => {
    if (!authorized) return;
    const controller = new AbortController();
    setCapabilityError(undefined);
    void apiRequest<LedgerCapabilities>(scopedLedger(`${ledgerBase}/capabilities`, organizationId), { signal: controller.signal }).then(value => {
      if (controller.signal.aborted || life.current?.signal.aborted) return;
      setCapabilities(value);
      if (!value.canIssue) setIssueOpen(false);
    }).catch(cause => {
      if (controller.signal.aborted || life.current?.signal.aborted) return;
      if (ledgerDenied(cause)) revoke(cause); else setCapabilityError(cause);
    });
    return () => controller.abort();
  }, [authorized, capabilityRevision, organizationId, revoke]);

  const needsCustomers = filterOpen || !analysis && (editorOpen || importOpen || detailOpen);
  const needsCandidates = !analysis && (filterOpen || detailOpen || engineerColumnVisible);
  const hasCustomers = customers !== undefined;
  const hasCandidates = candidates !== undefined;
  useEffect(() => {
    if (!authorized || !needsCustomers || hasCustomers) return;
    const controller = new AbortController();
    setCustomerError(undefined);
    void apiRequest<components['schemas']['CustomerMasterDto'][]>(scopedLedger('/api/v1/customer-quality/customers', organizationId), { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted && !life.current?.signal.aborted) setCustomers(value);
    }).catch(cause => {
      if (controller.signal.aborted || life.current?.signal.aborted) return;
      if (ledgerDenied(cause)) revoke(cause); else setCustomerError(cause);
    });
    return () => controller.abort();
  }, [authorized, needsCustomers, hasCustomers, lookupRevision, organizationId, revoke]);
  useEffect(() => {
    if (!authorized || !needsCandidates || hasCandidates) return;
    const controller = new AbortController();
    setCandidateError(undefined);
    void apiRequest<components['schemas']['CustomerLedgerCandidatesDto']>(scopedLedger(`${ledgerBase}/candidates`, organizationId), { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted && !life.current?.signal.aborted) setCandidates(value.items);
    }).catch(cause => {
      if (controller.signal.aborted || life.current?.signal.aborted) return;
      if (ledgerDenied(cause)) revoke(cause); else setCandidateError(cause);
    });
    return () => controller.abort();
  }, [authorized, needsCandidates, hasCandidates, lookupRevision, organizationId, revoke]);

  useEffect(() => {
    if (!authorized || accessLost) return;
    const controller = new AbortController(); setLoading(true); setError(undefined);
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (search) query.set('search', search);
    for (const key of filterKeys) if (filters[key]) query.set(key, filters[key]);
    void apiRequest<LedgerPage>(scopedLedger(`${ledgerBase}${analysis ? '/failure-analyses' : ''}?${query}`, organizationId), { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted && !life.current?.signal.aborted) setResult(value);
    }).catch(cause => { if (!controller.signal.aborted && !life.current?.signal.aborted) { setResult(undefined); setError(cause); if (ledgerDenied(cause)) revoke(cause); } }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [authorized, accessLost, page, pageSize, search, filters, revision, organizationId, revoke, analysis, filterKeys]);

  const needsProductCategories = filterOpen && 'productCategory' in draftFilters;
  useEffect(() => {
    if (!authorized || accessLost || !needsProductCategories) return;
    const controller = new AbortController();
    setProductCategories(undefined); setProductCategoryError(undefined);
    apiRequest<components['schemas']['CustomerLedgerProductCategoriesDto']>(scopedLedger(ledgerBase + '/product-categories', organizationId), { signal: controller.signal, cache: 'no-store' }, { handleForbiddenLocally: true })
      .then(result => { if (!controller.signal.aborted) setProductCategories(result.items); })
      .catch(cause => { if (!controller.signal.aborted) { if (ledgerDenied(cause)) revoke(cause); else setProductCategoryError(cause); } });
    return () => controller.abort();
  }, [authorized, accessLost, needsProductCategories, organizationId, lookupRevision, revoke]);

  const openDetail = useCallback(async (id: string, preserve = false) => {
    detailController.current?.abort(); const controller = new AbortController(); detailController.current = controller;
    const sequence = ++detailSequence.current; selectedId.current = id;
    if (!preserve) setDetail(undefined);
    setDetailOpen(true); setDetailError(undefined); setDetailLoading(true);
    const current = () => !controller.signal.aborted && !life.current?.signal.aborted && sequence === detailSequence.current;
    try {
      const value = await apiRequest<LedgerDetail>(scopedLedger(`${ledgerBase}/${id}`, organizationId), { signal: controller.signal });
      if (current()) { setDetail(value); return value; }
    } catch (cause) {
      if (!controller.signal.aborted && !life.current?.signal.aborted && sequence === detailSequence.current) { setDetailError(cause); if (ledgerDenied(cause)) revoke(cause); else throw cause; }
    } finally { if (!controller.signal.aborted && sequence === detailSequence.current) setDetailLoading(false); }
  }, [organizationId, revoke]);
  useEffect(() => {
    if (!authorized || !initialComplaintId || accessLost) return;
    requestLeave(() => { void openDetail(initialComplaintId).catch(() => undefined); });
  }, [authorized, initialComplaintId, accessLost, openDetail, requestLeave]);

  function saved(value: LedgerItem) {
    setEditorOpen(false); setRevision(current => current + 1);
    if (detail?.id === value.id) setDetail(current => current ? { ...current, ...value } : current);
    void openDetail(value.id, true).catch(() => undefined);
  }
  function refresh() { requestLeave(() => { setRevision(current => current + 1); if (selectedId.current) void openDetail(selectedId.current).catch(() => undefined); }); }
  function clearDetail() {
    detailController.current?.abort(); detailSequence.current++; selectedId.current = undefined;
    setDetail(undefined); setDetailOpen(false); setDetailError(undefined); setDetailLoading(false);
  }
  function chooseView(next: LedgerView) { requestLeave(() => {
    if (next !== view) {
      setSelectedSources([]);
      setFilters(current => { const updated = { ...current }; if (next === 'ALL') delete updated.complaintType; else updated.complaintType = next; return updated; });
    }
    setPage(1); clearDetail();
  }); }
  function focusFilter() {
    const content = filterPanel.current;
    (content?.querySelector<HTMLElement>(`[data-filter-value="${filterSource}"]`) ?? content?.querySelector<HTMLElement>('select, input, button'))?.focus({ preventScroll: true });
  }
  function openFilters(anchor: HTMLElement, source: FilterKey | 'toolbar' = 'toolbar') {
    if (filterSource === source) { closeFilters(true); return; }
    filterAnchor.current = anchor;
    setDraftFilters(current => {
      const next = filterOpen ? current : filters;
      return source !== 'toolbar' && !(source in next) ? { ...next, [source]: '' } : next;
    });
    setFilterSource(source);
  }
  function closeFilters(restoreFocus: boolean) {
    setFilterSource(undefined);
    if (restoreFocus) filterAnchor.current?.focus({ preventScroll: true });
  }
  function applyFilters() {
    const next: Filters = {};
    for (const key of filterKeys) {
      const value = draftFilters[key]?.trim();
      if (value) next[key] = value;
    }
    requestLeave(() => { if (JSON.stringify(next) !== JSON.stringify(filters)) setSelectedSources([]); setFilters(next); setPage(1); closeFilters(true); });
  }
  function filterHeader(label: string, triggerLabel: string, key: FilterKey, active = !!filters[key]) {
    return <LedgerFilterHeader aria-label={label} triggerLabel={triggerLabel} active={active} expanded={filterSource === key} onOpen={anchor => openFilters(anchor, key)}
      wrapTrigger={button => <Popover open={filterSource === key} trigger={[]} placement="bottom" destroyOnHidden content={filterSource === key ? filterContents : null}
        afterOpenChange={next => { if (next) focusFilter(); }}>{button}</Popover>} />;
  }
  const retryLookup = () => setLookupRevision(current => current + 1);
  const lookupRetry = (label: string, cause: unknown) => cause ? <Button size="small" onClick={retryLookup}>{label}</Button> : null;
  const filterRows = filterKeys.filter(key => key in draftFilters);
  const unusedFilters = filterKeys.filter(key => !(key in draftFilters));
  const people = [...new Map((candidates ?? []).map(candidate => [candidate.userId, candidate])).values()];
  const choices: Partial<Record<FilterKey, readonly (readonly [string, string])[]>> = {
    customerId: (customers ?? []).map(customer => [customer.id, customer.name]),
    stage: [['NEW_PRODUCT', '新品'], ['MASS_PRODUCTION', '量产'], ['DISCONTINUED', '停产']],
    progress: progressChoices,
    analysisStatus: analysisStatusChoices,
    complaintType: complaintTypeChoices,
    severity: ledgerSeverityOptions.map(({ value, label }) => [value, label]),
    productCategory: [...new Set([...(productCategories ?? []), ...(draftFilters.productCategory ? [draftFilters.productCategory] : [])])].map(category => [category, category]),
    mine: [['true', '是']],
    responsibilityCategory: customerResponsibilityOptions.map(({ value, label }) => [value, label]),
  };
  const filterInputLabel = (key: FilterKey) => dateFilter(key) ? filterLabels[key] : `筛选${filterLabels[key]}`;
  const filterContents = <LedgerFilterPanel anchor={filterAnchor} trigger={filterTrigger} label="筛选面板" title="筛选条件" closeLabel="关闭筛选" onDismiss={closeFilters}>
    <div ref={filterPanel} className="process-quality-filter-rows">
      {filterRows.map((key, index) => {
        const update = (value: string) => setDraftFilters(current => ({ ...current, [key]: value }));
        const loadingChoices = key === 'customerId' && !hasCustomers || key === 'qualityEngineerId' && !hasCandidates || key === 'productCategory' && !productCategories;
        const lookupError = key === 'customerId' ? customerError : key === 'qualityEngineerId' ? candidateError : key === 'productCategory' ? productCategoryError : undefined;
        return <LedgerFilterCondition key={index} index={index} field={key} fields={[key, ...unusedFilters].map(field => [field, filterLabels[field]])}
          operator="matches" operators={[["matches", key.endsWith('From') ? '不早于' : key.endsWith('To') ? '不晚于' : containsFilters.includes(key) ? '包含' : '等于']]}
          onFieldChange={field => { setDraftFilters(current => { const next = { ...current }; delete next[key]; return { ...next, [field]: '' }; }); }}
          onRemove={() => { setDraftFilters(current => { const next = { ...current }; delete next[key]; return next; }); }}>
          {key === 'analysisUserId' || key === 'followerUserId' ? <BusinessPersonSelect role={key === 'analysisUserId' ? 'FAE' : 'FOLLOWER'} organizationId={organizationId} label={filterInputLabel(key)} value={draftFilters[key] || undefined} onChange={id => update(id ?? '')} /> : lookupError ? lookupRetry(`重试${filterLabels[key]}选项`, lookupError) : key === 'qualityEngineerId' ? <CustomerEngineerSelect label={filterInputLabel(key)} value={draftFilters[key] ?? ''} candidates={people} onChange={update} organizationId={organizationId} onDenied={revoke} disabled={loadingChoices} /> : choices[key] ? <select aria-label={filterInputLabel(key)} data-filter-value={key} value={draftFilters[key]} disabled={loadingChoices} onChange={event => update(event.target.value)}>
            <option value="">{loadingChoices ? '加载中' : '请选择'}</option>{choices[key]?.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select> : <input aria-label={filterInputLabel(key)} data-filter-value={key} type={dateFilter(key) ? 'date' : numberFilters.includes(key) ? 'number' : 'text'}
            min={numberFilters.includes(key) ? 0 : undefined} max={numberFilters.includes(key) ? 2147483647 : undefined} maxLength={['componentCode', 'projectCode', 'complaintNumber', 'faNumber'].includes(key) ? 100 : 200}
            value={draftFilters[key]} onChange={event => update(event.target.value)} />}
        </LedgerFilterCondition>;
      })}
    </div>
    <Space wrap>
      <Button disabled={!unusedFilters.length} onClick={() => setDraftFilters(current => ({ ...current, [unusedFilters[0]]: '' }))}>添加筛选条件</Button>
      <Button aria-label="清空筛选" onClick={() => setDraftFilters({})}>清空</Button>
      <Button type="primary" onClick={applyFilters}>应用筛选</Button>
    </Space>
  </LedgerFilterPanel>;
  const canIssue = !analysis && capabilities?.canIssue === true;
  const canDelete = !analysis && capabilities?.canDelete === true && (!scopedTarget || permissions.includes('customer-quality:complaints:delete'));
  const canLink = !analysis && !!targetOrganizationId && ['problem-index:read', 'customer-quality:issues:read', 'customer-quality:issues:sources'].every(permission => permissions.includes(permission));
  const batchStages = (['RESPONSIBILITY', 'DISPOSITION', 'CLOSURE'] as Exclude<CustomerBatchStage, 'DELETE'>[]).filter(stage => !analysis && stages.includes(stage)
    && permissions.includes('customer-quality:complaints:write') && (stage !== 'CLOSURE' || permissions.includes('customer-quality:complaints:close')));
  const blockedClosure = [...new Set(selectedSources.map(closureBlock).filter(Boolean))].join('；');
  const selectionLimit = 100;
  const canStopAnalysis = analysis && stages.includes('ANALYSIS') && permissions.includes('customer-quality:complaints:write');
  const canEditClosedAnalysis = permissions.includes('customer-quality:complaints:closed-edit');
  useEffect(() => {
    if (!analysis || !result) return;
    const actionable = new Set(result.items.filter(row => canStopAnalysis && canStopAnalysisRow(row, canEditClosedAnalysis)).map(row => row.id));
    setSelectedSources(current => {
      const next = current.filter(row => actionable.has(row.id));
      return next.length === current.length ? current : next;
    });
  }, [analysis, canEditClosedAnalysis, canStopAnalysis, result]);
  const busy = !!batch || !!existingSources || !!stoppingAnalyses || issueOpen;
  function refreshAfterBatch(ids: string[], removed = false) {
    const affected = new Set(ids);
    setBatch(undefined); setExistingSources(undefined);
    setSelectedSources(current => current.filter(row => !affected.has(row.id)));
    if (selectedId.current && affected.has(selectedId.current)) {
      if (removed) clearDetail();
      else void openDetail(selectedId.current, true).catch(() => undefined);
    }
    setRevision(current => current + 1);
    if (removed && result && page > 1 && result.total - ids.length <= (page - 1) * pageSize) setPage(page - 1);
  }
  function actionDenied(cause: unknown) {
    if (cause instanceof ApiError && cause.status === 401) revoke(cause);
    else setCapabilityRevision(current => current + 1);
  }
  const canRegister = !analysis && stages.includes('REGISTRATION') && permissions.includes('customer-quality:complaints:write');
  const canStopRow = (row: LedgerItem) => canStopAnalysis && canStopAnalysisRow(row, canEditClosedAnalysis);
  const pageSources = (result?.items ?? []).filter(row => !analysis || canStopRow(row));
  const selectedAnalyses = analysis ? selectedSources.filter(row => pageSources.some(visible => visible.id === row.id)) : [];
  const visibleSelection = analysis ? selectedAnalyses : selectedSources;
  const staleSelected = (result?.items ?? []).filter(row => visibleSelection.some(source => source.id === row.id && source.version !== row.version));
  const canSelect = canIssue || canDelete || canLink || batchStages.length > 0 || canStopAnalysis && pageSources.length > 0;
  const selectedIds = new Set(visibleSelection.map(source => source.id));
  const selectedOnPage = pageSources.filter(row => selectedIds.has(row.id)).length;
  const actionsDisabled = busy || revalidating || filterOpen || loading || !!error || !!staleSelected.length;
  const selectedArchived = selectedSources.some(row => row.archived || row.legacyStatus === 'ARCHIVED');
  const selectionColumn = canSelect ? ledgerSelectionColumn<LedgerItem>({
    label: '选择',
    all: {
      label: analysis ? '选择当前页客诉解析' : '选择当前页客诉', checked: pageSources.length > 0 && selectedOnPage === pageSources.length,
      indeterminate: selectedOnPage > 0 && selectedOnPage < pageSources.length,
      disabled: busy || loading || !pageSources.length || (selectedOnPage === 0 && selectedSources.length >= selectionLimit),
      onChange: checked => setSelectedSources(current => {
        if (!checked) {
          const pageIds = new Set(pageSources.map(row => row.id));
          return current.filter(source => !pageIds.has(source.id));
        }
        const currentIds = new Set(current.map(source => source.id));
        return [...current, ...pageSources.filter(row => !currentIds.has(row.id)).slice(0, selectionLimit - current.length)];
      }),
    },
    row: row => ({ label: analysis ? `选择客诉解析 ${row.faNumber ?? row.complaintNumber}` : `选择客诉 ${row.normalized.defectDescription ?? row.normalized.customerName ?? '待补正记录'}`, checked: selectedIds.has(row.id),
      disabled: busy || loading || analysis && !canStopRow(row) || selectedSources.length >= selectionLimit && !selectedIds.has(row.id),
      onChange: checked => setSelectedSources(current => checked
        ? current.length >= selectionLimit || current.some(source => source.id === row.id) ? current : [...current, row]
        : current.filter(source => source.id !== row.id)),
    }),
  }) : undefined;
  const columns: TableColumnsType<LedgerItem> = [
    { title: filterHeader('客诉单号', '按客诉单号筛选', 'complaintNumber'), key: 'complaintNumber', width: 165, ellipsis: true, render: (_, row) =>
      <button type="button" title={row.complaintNumber} className="process-quality-detail-link" onClick={() => requestLeave(() => { void openDetail(row.id).catch(() => undefined); })}>{row.complaintNumber}</button> },
    { title: filterHeader('FA 单号', '按 FA 单号筛选', 'faNumber'), key: 'faNumber', width: 155, ellipsis: true, render: (_, row) => !row.faNumber ? '—' :
      <button type="button" title={row.faNumber} className="process-quality-detail-link" onClick={() => requestLeave(() => { void openDetail(row.id).catch(() => undefined); })}>{row.faNumber}</button> },
    { title: filterHeader('发生日期', '按发生日期筛选', 'occurredFrom', !!(filters.occurredFrom || filters.occurredTo)), onHeaderCell: () => ({ 'aria-label': '发生日期' }), key: 'occurredOn', width: 120, className: 'process-quality-compact-column', align: 'center', render: (_, row) => row.normalized.occurredOn ?? '未填写' },
    { title: filterHeader('客户名称', '按客户筛选', 'customerId'), onHeaderCell: () => ({ 'aria-label': '客户名称' }), key: 'customerName', width: 150, className: 'process-quality-compact-column', align: 'center', ellipsis: true, render: (_, row) => row.normalized.customerName ?? '客户待匹配' },
    { title: filterHeader('产品类型', '按产品类型筛选', 'productCategory'), key: 'productType', width: 110, ellipsis: true, render: (_, row) => row.mapping?.mapping?.productCategory ?? '—' },
    { title: filterHeader('项目号', '按项目号筛选', 'projectCode'), onHeaderCell: () => ({ 'aria-label': '项目号' }), key: 'projectCode', width: 130, className: 'process-quality-compact-column', align: 'center', ellipsis: true, render: (_, row) => ledgerProjectLabel(row) },
    { title: filterHeader('问题描述', '按问题描述筛选', 'defectDescription'), key: 'defectDescription', width: 250, ellipsis: true, render: (_, row) => {
      const description = row.normalized.defectDescription || '查看待补正记录';
      return <div className="process-quality-description-heading"><button type="button" title={description} className="process-quality-detail-link" onClick={() => requestLeave(() => { void openDetail(row.id).catch(() => undefined); })}>{description}</button><LedgerWarnings label={description} warnings={row.warnings} raw={row.raw} /></div>;
    } },
    { title: filterHeader('严重度', '按严重度筛选', 'severity'), key: 'severity', width: 85, render: (_, row) => <LedgerSeverityLabel value={row.severity} /> },
    { title: filterHeader('客诉类型', '按客诉类型筛选', 'complaintType'), key: 'complaintType', width: 100, render: (_, row) => typeLabel(row.normalized.complaintType) },
    { title: filterHeader('项目状态', '按项目状态筛选', 'stage'), onHeaderCell: () => ({ 'aria-label': '项目状态' }), key: 'stage', width: 110, className: 'process-quality-compact-column', align: 'center', render: (_, row) => <Tag>{stageLabel(row.stage)}</Tag> },
    { title: filterHeader('追溯信息', '按追溯信息筛选', 'trace'), key: 'trace', width: 150, ellipsis: true, render: (_, row) => [row.normalized.complaintType === 'AFTER_SALES' ? row.normalized.vin : row.normalized.batch, ...ledgerBarcodes(row)].filter(Boolean).join(' / ') || '—' },
    { title: filterHeader('不良数量', '按不良数量筛选', 'quantity'), key: 'quantity', width: 90, render: (_, row) => row.normalized.quantity ?? '待补正' },
    { title: filterHeader('责任类型', '按责任类型筛选', 'responsibilityCategory'), onHeaderCell: () => ({ 'aria-label': '责任类型' }), key: 'responsibilityCategory', width: 110, render: (_, row) => responsibilityLabel(row.responsibilityCategory) },
    { title: filterHeader('组件号', '按组件号筛选', 'componentCode'), onHeaderCell: () => ({ 'aria-label': '组件号' }), key: 'componentCode', width: 120, render: (_, row) => row.normalized.componentCode ?? '—' },
    { title: filterHeader('里程', '按里程筛选', 'mileage'), key: 'mileage', width: 100, render: (_, row) => row.normalized.mileage ?? '—' },
    ...(view === 'ZERO_KM' ? [
      { title: filterHeader('上线日期', '按上线日期筛选', 'onlineFrom', !!(filters.onlineFrom || filters.onlineTo)), key: 'onlineOn', width: 120, render: (_: unknown, row: LedgerItem) => row.normalized.onlineOn ?? '未填写' },
      { title: filterHeader('生产日期 / 追溯', '按生产日期筛选', 'productionFrom', !!(filters.productionFrom || filters.productionTo)), key: 'productionTrace', width: 180, render: (_: unknown, row: LedgerItem) => <>{row.normalized.productionOn ?? '未填写'}<br />{(ledgerBarcodes(row).join(' / ') || row.normalized.batch) ?? '未填写'}</> },
    ] : view === 'AFTER_SALES' ? [
      { title: '里程分档 / MIS', key: 'mileageMis', width: 160, render: (_: unknown, row: LedgerItem) => <>{row.mileageBand ?? '未计算'}<br />{row.misTag ?? '未计算'} / {row.serviceMonths === null ? '月数未计算' : `${row.serviceMonths} 月`}</> },
      { title: filterHeader('收件', '按收件筛选', 'courierNumber', !!(filters.courierNumber || filters.receivedFrom || filters.receivedTo)), key: 'receipt', width: 150, render: (_: unknown, row: LedgerItem) => <>{row.courierNumber ?? '未填写'}<br />{row.receivedOn ?? '日期未填写'}</> },
    ] : []),
    { title: filterHeader('客诉责任工程师', '按客诉责任工程师筛选', 'qualityEngineerId', !!(filters.qualityEngineerId || filters.mine)), onHeaderCell: () => ({ 'aria-label': '客诉责任工程师' }), key: 'qualityEngineer', width: 180, render: (_, row) => { const person = candidates?.find(candidate => candidate.userId === row.qualityEngineerId); return person ? candidateLabel(person) : row.qualityEngineerName ? row.qualityEngineerName : row.qualityEngineerId ? hasCandidates ? '原客诉责任工程师（任职待核对）' : '—' : '待分配'; } },
    { title: filterHeader('当前跟进人', '按当前跟进人筛选', 'followerUserId'), key: 'follower', width: 130, render: (_, row) => row.followerUserName ?? '未分配' },
    { title: filterHeader('台账状态', '按台账状态筛选', 'progress'), onHeaderCell: () => ({ 'aria-label': '台账状态' }), key: 'status', width: 126, render: (_, row) => <Tag>{progressLabel(row)}</Tag> },
  ];
  const visibleColumns: TableColumnsType<LedgerItem> = analysis ? [
    ...analysisColumns.flatMap(key => columns.filter(column => column.key === key)),
    ...columns.filter(column => column.key === 'productType'),
    { title: filterHeader('解析状态', '按解析状态筛选', 'analysisStatus'), key: 'analysisStatus', width: 110, render: (_, row) => <Tag>{analysisStatusLabel(row.analysisStatus)}</Tag> },
    { title: canFilterAnalyst ? filterHeader('FAE 解析人员', '按解析人员筛选', 'analysisUserId') : 'FAE 解析人员', key: 'analysisUserName', width: 130, ellipsis: true, render: (_, row) => row.analysisUserName ?? '—' },
    { title: filterHeader('要求完成日期', '按要求完成日期筛选', 'analysisDueFrom', !!(filters.analysisDueFrom || filters.analysisDueTo)), key: 'analysisDueOn', width: 130, render: (_, row) => row.analysisDueOn ?? '—' },
    { title: filterHeader('解析完成日期', '按解析完成日期筛选', 'analysisFrom', !!(filters.analysisFrom || filters.analysisTo)), key: 'analysisCompletedOn', width: 150, render: (_, row) => row.analysisCompletedOn ?? '—' },
    { title: filterHeader('失效物料', '按失效物料数筛选', 'failureMaterialCount'), key: 'failureMaterialCount', width: 110, render: (_, row) => row.failureMaterialCount ?? 0 },
  ] : columns.filter(column => column.key !== 'faNumber');
  if (accessLost) return <main className="customer-quality-page"><Alert type="warning" showIcon title="访问已失效，当前列表、详情和草稿已清除。请重新登录或确认目标组织权限后重新进入。" /><LedgerError cause={error} /></main>;
  return <main className="customer-quality-page process-quality-page">
    <SessionVerificationGate open={revalidating} onUnavailable={() => revoke(new ApiError({ code: 'CLIENT_INVALID_RESPONSE', message: '暂时无法核验目标组织权限' }))}><Spin aria-label="正在核验目标组织权限" /></SessionVerificationGate>
    <h1 className="sr-only">{analysis ? '客诉解析清单' : '客诉台账'}</h1>
    <LedgerError cause={permissionError} /><LedgerError cause={error} />
    {issued ? <Alert type="success" showIcon title={`问题 ${issued.problem.reportNumber} 已发起`} action={<Space wrap>
      <Link to={scopedLedger(`/app/problem-workspace/${encodeURIComponent(issued.problem.id)}`, organizationId)}>查看问题</Link>
      <Link to={scopedLedger(`/app/customer-quality/problems?${new URLSearchParams({ search: issued.problem.reportNumber })}`, organizationId)}>在客诉问题跟进中查看</Link>
    </Space>} /> : null}
    {notice ? <Alert type="success" showIcon title={notice.text} action={notice.problemId ? <Link to={scopedLedger(`/app/problem-workspace/${notice.problemId}`, organizationId)}>查看 8D</Link> : undefined} /> : null}
    {stopResult ? <Alert type={stopResult.failures.length ? 'warning' : 'success'} showIcon
      title={`已停用 ${stopResult.stopped.length} 条客诉解析${stopResult.failures.length ? `，${stopResult.failures.length} 条未停用` : ''}`}
      description={stopResult.failures.length ? <ul>{stopResult.failures.map(({ number, reason }) => <li key={number}>{number} · {reason}</li>)}</ul> : undefined} /> : null}
    {authorized ? <>
      <section className="process-quality-card process-quality-compact-ledger">
        {canSelect && visibleSelection.length > 0 ? <div className="qms-ledger__floating-actions" role="toolbar" aria-label="台账批量操作">
          <span aria-live="polite">{analysis ? `已选择 ${selectedOnPage} 条` : `已选择 ${selectedSources.length}/${selectionLimit} 条（跨页保留）`}</span>
          <Button disabled={busy} onClick={() => requestLeave(() => setSelectedSources([]))}>取消选择</Button>
          {canStopAnalysis && selectedAnalyses.length ? <Button disabled={actionsDisabled} onClick={() => requestLeave(() => { setStoppingAnalyses(selectedAnalyses); setStopResult(undefined); })}>批量停用客诉解析</Button> : null}
          {canLink ? <Button disabled={actionsDisabled || selectedArchived} onClick={() => requestLeave(() => setExistingSources(selectedSources))}>关联已有问题</Button> : null}
          {batchStages.map(stage => {
            const blocked = stage === 'CLOSURE' && blockedClosure;
            const button = <Button key={stage} aria-label={`批量${stage === 'CLOSURE' ? '关闭跟进' : maintenanceTitles[stage]}`} disabled={actionsDisabled || selectedArchived || selectedSources.some(row => stage === 'CLOSURE' ? row.status !== 'FOLLOWING' || !!closureBlock(row) || row.qualityEngineerId !== session?.userId : row.status === 'CLOSED' && !permissions.includes('customer-quality:complaints:closed-edit'))} onClick={() => requestLeave(() => setBatch({ stage, records: selectedSources }))}>{stage === 'CLOSURE' ? '关闭跟进' : maintenanceTitles[stage]}</Button>;
            return blocked ? <Tooltip key={stage} title={blocked} trigger={['hover', 'focus']}><span tabIndex={0}>{button}</span></Tooltip> : button;
          })}
          {canDelete ? <Button danger disabled={actionsDisabled} onClick={() => requestLeave(() => setBatch({ stage: 'DELETE', records: selectedSources }))}>删除所选</Button> : null}
        </div> : null}
        {staleSelected.length ? <Alert type="warning" title="所选来源版本已更新。" action={<Button onClick={() => setSelectedSources(current => current.map(row => staleSelected.find(latest => latest.id === row.id) ?? row))}>更新所选版本</Button>} /> : null}
        <LedgerTable<LedgerItem> compactHeaders compactLayout pinnedHorizontalScroll actionBar={<div className="process-quality-toolbar-main" role="group" aria-label="台账工具栏">
        <div className="customer-ledger-views" role="group" aria-label="台账视图">{([['ALL', '全部'], ['ZERO_KM', '零公里'], ['AFTER_SALES', '售后']] as const).map(([value, label]) => <Button key={value} aria-label={label} type={view === value ? 'primary' : 'default'} aria-pressed={view === value} onClick={() => chooseView(value)}>{label}</Button>)}</div>
        <Input.Search aria-label="搜索客诉" placeholder="客诉单号、FA 单号、项目、描述或料号" allowClear maxLength={200} value={searchDraft} onChange={event => setSearchDraft(event.target.value)} onSearch={value => requestLeave(() => { if (search !== value.trim()) setSelectedSources([]); setSearch(value.trim()); setPage(1); })} />
        {canRegister ? <><Button aria-label="人工登记客诉" type="primary" onClick={() => requestLeave(() => setEditorOpen(true))}>人工登记客诉</Button><LedgerImportAction onClick={() => requestLeave(() => setImportOpen(true))} /></> : null}
        <LedgerFilterPopover open={filterSource === 'toolbar'} trigger={filterTrigger} label="筛选条件" count={Object.keys(filters).length} onOpen={openFilters} onDismiss={closeFilters} onFocus={focusFilter} placement="bottom">{filterContents}</LedgerFilterPopover>
        {canIssue ? <Button className={selectedSources.length ? 'qms-ledger-issue' : 'qms-ledger-issue--empty'} disabled={!selectedSources.length || actionsDisabled || selectedArchived} onClick={() => requestLeave(() => setIssueOpen(true))}>发起客户8D</Button> : null}
        <LedgerRefreshAction onClick={refresh} loading={loading} />
        {capabilityError ? <Button onClick={() => setCapabilityRevision(value => value + 1)}>重试操作权限</Button> : null}
        {engineerColumnVisible ? lookupRetry('重试客诉责任工程师选项', candidateError) : null}
        </div>} loading={loading && !!result} bodyFallback={loading && !result ? <div className="process-quality-loading"><Spin aria-label="加载客诉台账" /></div> : error ? <Button onClick={refresh}>重试台账读取</Button> : undefined} ledgerId={ledgerId} organizationId={targetOrganizationId} viewId={analysis ? view : `${view}:registration`} requiredColumnKeys={['defectDescription']} defaultVisibleColumnKeys={analysis ? analysisColumns : defaultColumns} insertNewColumnsBefore={[[ 'complaintNumber', 'occurredOn', true ], [ 'faNumber', 'occurredOn', true ]]} onResolvedVisibleColumnKeys={updateVisibleColumns} selectionColumn={selectionColumn} className="process-quality-ledger customer-ledger-table" tableLayout="fixed" rowKey="id" dataSource={result?.items ?? []} columns={visibleColumns.map(column => ({ ...column, align: column.key === 'defectDescription' ? 'left' : 'center' }))} locale={{ emptyText: <Empty description={analysis ? '暂无符合条件的客诉解析' : '权限范围内暂无符合条件的客诉'} /> }} pagination={{ current: page, pageSize, total: result?.total ?? 0, showTotal: total => <Typography.Text>共 {total} 条</Typography.Text>, showSizeChanger: true, pageSizeOptions: [10, 20, 50, 100], onChange: (next, size) => requestLeave(() => { if (analysis && (next !== page || size !== pageSize)) setSelectedSources([]); setPage(size === pageSize ? next : 1); setPageSize(size); }) }} />
      </section>
      <Drawer title={analysis ? '客诉解析详情' : '客诉详情'} open={detailOpen} onClose={() => requestLeave(clearDetail, true)} size="min(760px, 100vw)" destroyOnHidden classNames={{ header: 'process-quality-drawer-header' }} extra={<Space wrap><div ref={setHeaderActions} />{canDelete && detail ? <Button danger disabled={busy || detailLoading || !!detailError} onClick={() => requestLeave(() => setBatch({ stage: 'DELETE', records: [detail], single: true }))}>删除台账</Button> : null}</Space>}>
        {detailLoading && !detail ? <div className="process-quality-loading"><Spin aria-label="正在加载客诉详情" /></div> : null}<LedgerError cause={detailError} />
        {detailError && selectedId.current ? <Button onClick={() => { void openDetail(selectedId.current!).catch(() => undefined); }}>重试详情读取</Button> : null}
        {lookupRetry('重试客诉责任工程师选项', candidateError)}
        {lookupRetry('重试客户选项', customerError)}
        {detail ? analysis ? <CustomerFailureAnalysisDetail key={detail.id} record={detail} permissions={permissions} stages={stages} organizationId={organizationId} onDenied={revoke} onSaved={saved} refreshDetail={() => openDetail(detail.id, true)} headerActions={headerActions} />
          : <CustomerLedgerDetail key={detail.id} record={detail} candidates={candidates ?? []} customers={customers} userId={session?.userId} permissions={permissions} stages={stages} organizationId={organizationId} onDenied={revoke} onSaved={saved} refreshDetail={() => openDetail(detail.id, true)} headerActions={headerActions} /> : null}
      </Drawer>
      {editorOpen && canRegister ? <CustomerLedgerEditor organizationId={organizationId} canToggleAnalysis={stages.includes('ANALYSIS')} customers={customers} customerPickerFeedback={lookupRetry('重试客户选项', customerError) ?? (!hasCustomers ? <Spin size="small" aria-label="加载客户选项" /> : null)} onDenied={revoke} onClose={() => setEditorOpen(false)} onSaved={saved} refreshDetail={async () => undefined} /> : null}
      {importOpen && canRegister ? <CustomerLedgerImportPanel organizationId={organizationId} existing={result?.items ?? []} customers={customers} onDenied={revoke} onClose={() => setImportOpen(false)} onCommitted={() => setRevision(current => current + 1)} /> : null}
      {stoppingAnalyses ? <CustomerAnalysisStopDialog records={stoppingAnalyses} organizationId={organizationId} allowed={canStopAnalysis && !revalidating} onDenied={actionDenied}
        onClose={(stopped, uncertain) => { setStoppingAnalyses(undefined); if (stopped.length || uncertain) refreshAfterBatch(stopped, true); }}
        onFinished={value => { setStoppingAnalyses(undefined); setStopResult(value); refreshAfterBatch(value.stopped, true); }} /> : null}
      {batch ? <CustomerLedgerBatchDialog {...batch} organizationId={organizationId} allowed={batch.stage === 'DELETE' ? canDelete : batchStages.includes(batch.stage)} onDenied={actionDenied} onClose={() => setBatch(undefined)}
        onRefresh={() => refreshAfterBatch(batch.records.map(row => row.id))}
        onSaved={ids => { setNotice({ text: `已${batch.stage === 'DELETE' ? '删除' : '更新'} ${ids.length} 条客诉` }); refreshAfterBatch(ids, batch.stage === 'DELETE'); }} /> : null}
      {existingSources && canLink && targetOrganizationId ? <CustomerExistingEightDDialog sources={existingSources} organizationId={targetOrganizationId} onDenied={actionDenied} onClose={() => setExistingSources(undefined)}
        onRefresh={() => refreshAfterBatch(existingSources.map(row => row.id))}
        onLinked={report => { setNotice({ text: `已关联到 8D ${report.reportNumber}`, problemId: report.problemId }); refreshAfterBatch(existingSources.map(row => row.id)); }} /> : null}
      {issueOpen && canIssue ? <InternalEightDIssueDrawer domain="customer-quality" organizationId={organizationId} sources={selectedSources.map(customerIssueSource)} onClose={() => setIssueOpen(false)} onDenied={revoke} onIssued={value => { setIssued(value); setIssueOpen(false); setSelectedSources([]); setRevision(current => current + 1); }} /> : null}
    </> : loading ? <Spin aria-label="正在读取客诉台账权限" /> : <Typography.Paragraph>权限读取未完成，台账未加载。请重新进入页面重试。</Typography.Paragraph>}
  </main>;
}
