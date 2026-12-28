import { HttpException, Injectable, Optional } from '@nestjs/common';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { isUUID, validate } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { PROBLEM_WORKFLOW_SCOPES, allowedProblemWorkflowStages, assertProblemWorkflowPosition } from '../../common/problem-workflow/problem-workflow-access.js';
import { AdminMutationService, adminPermissions, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { canReadEmployeeNumber } from '../../common/security/employee-number.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { featurePredicate } from '../workflow/workflow-access-policy.js';
import type { SupplierCollaborationProjection } from '../../common/eight-d/supplier-collaboration.types.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { administrativeUserDisplayName, findActiveInternalUser, listActiveInternalUsers } from '../identity/administrative-identity-read-model.js';
import { ComponentProjectService, listComponentEngineerAssignments, readComponentEngineerAssignment } from '../platform-configuration/component-project.service.js';
import type { ComponentProjectResolutionDto } from '../platform-configuration/component-project.dto.js';
import { OrganizationService } from '../organization/organization.service.js';
import { MaterialMasterService } from '../material-master/material-master.service.js';
import { SupplierQualityService } from '../supplier-quality/supplier-quality.service.js';
import { CustomerFailureAnalysisLifecycleDto, CustomerLedgerBulkMaintenanceDto, CustomerLedgerMaintenanceUpdateDto, customerAnalysisStatuses, emptyCustomerLedgerMaintenance, type CustomerAnalysisStatus, type CustomerFailureMaterialDto, type CustomerFailureMaterialWriteDto, type CustomerLedgerMaintenanceOptionsQueryDto, type CustomerLedgerVersionedItemDto } from './customer-ledger-maintenance.dto.js';
import { NumberingService } from '../problem-index/numbering.service.js';
import { complaintFailureAnalysisNumber, customerFailureMaterialManufacturer, customerLedgerHistoryContents } from './customer-failure-analysis.js';
import type { DomainSourceRecord, DomainSourceReference } from '../problem-index/domain-source-issue.service.js';
import type { SupplierCopyMaterial, SupplierCopyProjection, SupplierCopySource } from '../../common/eight-d/supplier-copy.types.js';
import { complaintMileageBand, complaintMisTag, complaintServiceMonths, parseComplaintDate } from './customer-complaint-derived.js';
import { CustomerFailureAnalysisListDto, CustomerLedgerBulkDeleteDto, CustomerLedgerDeleteDto, CustomerLedgerCreateDto, CustomerLedgerImportDto, CustomerLedgerListDto, CustomerLedgerNoteDto, CustomerLedgerReceivingDto, CustomerLedgerReassignDto, CustomerLedgerUpdateDto,
  CustomerLedgerCandidatesQueryDto, CustomerLedgerMasterOptionsQueryDto, type CustomerLedgerCandidateDto, type CustomerLedgerDetailDto, type CustomerLedgerImportItemDto, type CustomerLedgerImportResultDto,
  customerLedgerSeverities, type CustomerLedgerImportRowDto, type CustomerLedgerItemDto } from './customer-complaint-ledger.dto.js';
import { COMPLAINT_REGIONS, CUSTOMER_SOURCE_PERMISSIONS, LEDGER_PERMISSIONS, ledgerDisplayStatus, ledgerFail, mergeComplaintFields, mergeComplaintSupplement, normalizeComplaintFields,
  type ComplaintFields, type ComplaintNormalized, type CustomerLedgerCase, type LedgerOperation, type LedgerStage } from './customer-complaint-ledger.types.js';

type Row = Record<string, any>;
type LedgerProject = { code: string; stage: LedgerStage };
const validId = (id: string) => { if (!isUUID(id)) ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID'); return id; };
const iso = (value: Date | string | null | undefined) => value == null ? null : value instanceof Date ? value.toISOString() : value;
const date = (value: Date | string | null | undefined) => iso(value)?.slice(0, 10) ?? null;
const json = (value: unknown) => JSON.stringify(value);
const nonempty = (value: unknown) => value != null && !(typeof value === 'string' && !value.trim());
const version = (value: number) => { if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647) ledgerFail('CUSTOMER_LEDGER_VERSION_INVALID'); };
const note = (value: string) => { if (!value?.trim() || value.trim().length > 10000) ledgerFail('CUSTOMER_LEDGER_NOTE_REQUIRED'); return value.trim(); };
const responsibilityCategory = (value: Row[string]) => value === 'FALSE_POSITIVE' ? 'NTF' : value ?? null;
const failureMaterials = (row: Row): CustomerFailureMaterialDto[] => row.ledger_maintenance?.materials ?? [];
const ledgerSeverity = (row: Row) => customerLedgerSeverities.find(level => level === row.ledger_maintenance?.severity) ?? null;
const containsLedgerText = (field: Prisma.Sql, value?: string) => value?.trim()
  ? Prisma.sql`AND strpos(lower(${field}),lower(${value.trim()})) > 0` : Prisma.empty;
const ledgerDateRange = (field: Prisma.Sql, from?: string, to?: string) => Prisma.sql`
  ${from ? Prisma.sql`AND ${field} >= ${from}` : Prisma.empty}
  ${to ? Prisma.sql`AND ${field} <= ${to}` : Prisma.empty}`;
const faNumberOf = (row: Row) => row.ledger_maintenance?.faOpen !== undefined ? complaintFailureAnalysisNumber(row.complaint_number) : null;
const faStatusOf = (row: Row): CustomerAnalysisStatus | null => {
  if (!faNumberOf(row)) return null;
  const status = row.ledger_maintenance?.analysisStatus;
  return customerAnalysisStatuses.find(value => value === status) ?? 'PENDING';
};
const faStarts = (current: Row, changes: Record<string, unknown>) => current.ledger_maintenance?.faOpen === true && faStatusOf(current) === 'PENDING'
  && (['analysisUserId', 'analysisNotes'] as const).some(field => nonempty(changes[field]) && changes[field] !== current.ledger_maintenance?.[field]);

function faVisibilityChange(row: Row, nextOpen: boolean | undefined) {
  const existing = faNumberOf(row);
  if (nextOpen === undefined || nextOpen === (row.ledger_maintenance?.faOpen === true)) return undefined;
  const faNumber = complaintFailureAnalysisNumber(row.complaint_number);
  if (!faNumber) ledgerFail('CUSTOMER_LEDGER_NUMBER_INVALID', 409);
  return { changes: { faOpen: nextOpen, ...(!existing ? { analysisStatus: 'PENDING' as const } : {}) }, faNumber,
    operation: !existing ? 'FA_REGISTERED' : nextOpen ? 'FA_REOPENED' : 'FA_CLOSED' };
}

@Injectable()
export class CustomerComplaintLedgerService {
  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService,
    private readonly audit: AuditLogService, private readonly components: ComponentProjectService,
    private readonly organizations: OrganizationService, @Optional() private readonly materials?: MaterialMasterService,
    @Optional() private readonly suppliers?: SupplierQualityService,
    private readonly numbering: NumberingService = new NumberingService(prisma)) {}

  private scope(actor: AdminActor): string {
    if (actor.accountType !== 'INTERNAL') ledgerFail('ORGANIZATION_SCOPE_DENIED', 403);
    return validId(actor.scopeOrganizationId ?? actor.organizationId);
  }

  private async input<T extends object>(type: ClassConstructor<T>, input: T): Promise<T> {
    const dto = plainToInstance(type, input);
    if ((await validate(dto, { whitelist: true, forbidNonWhitelisted: true })).length) ledgerFail('CUSTOMER_LEDGER_ENVELOPE_INVALID');
    return dto;
  }

  private async authorize(tx: AdminTransaction, actor: AdminActor, permission: string | string[] = LEDGER_PERMISSIONS.read) {
    const organizationId = this.scope(actor);
    await assertActiveAuthentication(tx, actor, 'SHARE');
    await assertAdminAccess(tx, actor, organizationId, permission);
    if ((await this.organizations.lookup(organizationId, tx))?.type !== 'INTERNAL') ledgerFail('ORGANIZATION_SCOPE_DENIED', 403);
    return organizationId;
  }

  private async row(tx: AdminTransaction, organizationId: string, id: string, lock = true): Promise<Row> {
    const [row] = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE organization_id = ${organizationId}::uuid AND id = ${validId(id)}::uuid AND deleted_at IS NULL ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
    if (!row) ledgerFail('CUSTOMER_COMPLAINT_NOT_FOUND', 404);
    return row;
  }

  private async authorizeSource(tx: AdminTransaction, actor: AdminActor) {
    const organizationId = await this.authorize(tx, actor);
    const granted = await adminPermissions(tx, actor.id, organizationId);
    if (!CUSTOMER_SOURCE_PERMISSIONS.some(permission => granted.includes(permission))) ledgerFail('FEATURE_PERMISSION_DENIED', 403);
    return organizationId;
  }

  async supplierCollaborationPredicate(tx: AdminTransaction, actualActor: AdminActor, sourceIdSql: Prisma.Sql): Promise<Prisma.Sql> {
    const organizationId = this.scope(actualActor);
    await assertActiveAuthentication(tx, actualActor, 'SHARE');
    return Prisma.sql`(
      ${featurePredicate(Prisma.sql`${actualActor.id}::uuid`, Prisma.sql`${organizationId}::uuid`, Prisma.sql`'customer-quality:complaints:read'`)}
      AND ${featurePredicate(Prisma.sql`${actualActor.id}::uuid`, Prisma.sql`${organizationId}::uuid`, Prisma.sql`'customer-quality:analyses:supplier'`)}
      AND EXISTS (SELECT 1 FROM customer_quality_complaints collaboration_complaint
        JOIN customer_complaint_analyses collaboration_analysis ON collaboration_analysis.organization_id = collaboration_complaint.organization_id AND collaboration_analysis.complaint_id = collaboration_complaint.id
        JOIN user_positions collaboration_assignment ON collaboration_assignment.id = collaboration_analysis.assignee_assignment_id
          AND collaboration_assignment.organization_id = collaboration_analysis.organization_id AND collaboration_assignment.user_id = collaboration_analysis.assignee_user_id
        JOIN positions collaboration_position ON collaboration_position.id = collaboration_assignment.position_id AND collaboration_position.organization_id = collaboration_assignment.organization_id
        JOIN departments collaboration_department ON collaboration_department.id = collaboration_position.department_id AND collaboration_department.organization_id = collaboration_position.organization_id
        JOIN organizations collaboration_organization ON collaboration_organization.id = collaboration_assignment.organization_id
        WHERE collaboration_complaint.organization_id = ${organizationId}::uuid AND collaboration_complaint.id = ${sourceIdSql} AND collaboration_complaint.deleted_at IS NULL
          AND collaboration_complaint.archived_at IS NULL AND (collaboration_complaint.ledger_status = 'FOLLOWING'
            OR collaboration_complaint.ledger_status IS NULL AND collaboration_complaint.status NOT IN ('CLOSED', 'ARCHIVED'))
          AND collaboration_analysis.section = 'SUPPLIER' AND collaboration_analysis.assignee_user_id = ${actualActor.id}::uuid
          AND collaboration_department.id = collaboration_analysis.department_id
          AND collaboration_assignment.started_at <= statement_timestamp() AND (collaboration_assignment.ended_at IS NULL OR collaboration_assignment.ended_at > statement_timestamp())
          AND collaboration_position.status = 'ACTIVE' AND collaboration_department.status = 'ACTIVE' AND collaboration_organization.status = 'ACTIVE')
    )`;
  }

  async supplierCollaborationProjection(tx: AdminTransaction, actualActor: AdminActor, sourceId: string): Promise<SupplierCollaborationProjection[]> {
    validId(sourceId);
    const organizationId = await this.authorize(tx, actualActor, [LEDGER_PERMISSIONS.read, 'customer-quality:analyses:supplier']);
    // Do not use readCase: a GET must not reconcile an empty quality engineer.
    const [row] = await tx.$queryRaw<Row[]>`SELECT ledger_status, status, archived_at FROM customer_quality_complaints
      WHERE organization_id = ${organizationId}::uuid AND id = ${sourceId}::uuid AND deleted_at IS NULL`;
    if (!row) ledgerFail('CUSTOMER_COMPLAINT_NOT_FOUND', 404);
    if (row.archived_at || ledgerDisplayStatus(row.ledger_status, row.status) === 'CLOSED') return [];
    const assignments = await this.organizations.currentAssignments(actualActor.id, organizationId, new Date(), tx);
    const rows = await tx.$queryRaw<Array<{ id: string; assignmentId: string; departmentId: string; progress: string | null; result: string | null }>>`
      SELECT id, assignee_assignment_id AS "assignmentId", department_id AS "departmentId", content->>'progress' AS progress, content->>'result' AS result
      FROM customer_complaint_analyses WHERE organization_id = ${organizationId}::uuid AND complaint_id = ${sourceId}::uuid
        AND section = 'SUPPLIER' AND assignee_user_id = ${actualActor.id}::uuid ORDER BY id`;
    return rows.filter(row => assignments.some(a => a.id === row.assignmentId && a.department?.id === row.departmentId)).map(row => ({
      sourceKind: 'CUSTOMER_LEDGER', sourceId, canonicalFactKey: `CUSTOMER_LEDGER:${sourceId}`, materialItemId: row.id,
      verification: null, progress: row.progress, result: row.result }));
  }

  async supplierCopyProjection(tx: AdminTransaction, actor: AdminActor, source: SupplierCopySource): Promise<SupplierCopyProjection> {
    if (source.kind !== 'CUSTOMER_LEDGER') ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID');
    validId(source.sourceId); version(source.sourceVersion);
    const organizationId = await this.authorize(tx, actor, [LEDGER_PERMISSIONS.read, 'supplier-quality:issues:copy']);
    const row = await this.row(tx, organizationId, source.sourceId);
    if (row.archived_at || row.status === 'ARCHIVED') ledgerFail('CUSTOMER_LEDGER_ARCHIVED', 409);
    if (row.version !== source.sourceVersion) ledgerFail('CONCURRENCY_CONFLICT', 409);
    const normalized = row.ledger_normalized ?? normalizeComplaintFields(row.ledger_raw ?? this.fields(row)).normalized;
    // FAE completion/text is not a prerequisite. Only saved failed-part facts are eligible, never its analysis or files.
    const failed = await tx.$queryRaw<Array<{ id: string; materialCode: string | null; materialName: string | null }>>`
      SELECT id, content->>'failedMaterialCode' AS "materialCode", content->>'failedPart' AS "materialName"
      FROM customer_complaint_analyses WHERE organization_id = ${organizationId}::uuid AND complaint_id = ${row.id}::uuid AND section = 'FAE'`;
    const materials: SupplierCopyMaterial[] = failed.filter(item => item.materialCode || item.materialName).map(item => ({ ...item,
      materialBatch: null, supplierProfileId: null, supplierOrganizationId: null }));
    return { organizationId, source, facts: [{ factKey: `CUSTOMER_LEDGER:${row.id}`,
      defectDescription: normalized.defectDescription ?? row.defect_description ?? '', defectQuantity: normalized.quantity ?? null, materials }] };
  }

  async sourceReference(actor: AdminActor, id: string): Promise<DomainSourceReference> {
    validId(id);
    return this.prisma.$transaction(async tx => {
      const organizationId = await this.authorizeSource(tx, actor);
      const [row] = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid AND deleted_at IS NULL`;
      if (!row) ledgerFail('CUSTOMER_COMPLAINT_NOT_FOUND', 404);
      const record = await this.sourceRecord(tx, row);
      return { sourceDomain: 'customer-quality', sourceType: 'customer-complaint', sourceId: id,
        sourceVersion: record.sourceVersion, sourceSnapshot: record.sourceSnapshot, createdBy: record.createdBy };
    }, { isolationLevel: 'ReadCommitted' });
  }

  async lockAndResolve(tx: Prisma.TransactionClient, reference: DomainSourceReference, actor: AdminActor): Promise<DomainSourceRecord | null> {
    const organizationId = await this.authorizeSource(tx, actor);
    if (reference.sourceDomain !== 'customer-quality' || reference.sourceType !== 'customer-complaint') return null;
    const [isolation] = await tx.$queryRaw<{ transaction_isolation: string }[]>`SHOW transaction_isolation`;
    if (isolation?.transaction_isolation !== 'read committed') ledgerFail('WORKFLOW_TRANSACTION_ISOLATION_UNSUPPORTED', 409);
    const [row] = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE organization_id = ${organizationId}::uuid AND id = ${validId(reference.sourceId)}::uuid AND deleted_at IS NULL FOR UPDATE`;
    return row ? this.sourceRecord(tx, row) : null;
  }

  private async sourceRecord(tx: AdminTransaction, row: Row): Promise<DomainSourceRecord> {
    if (row.archived_at || row.status === 'ARCHIVED') ledgerFail('CUSTOMER_LEDGER_ARCHIVED', 409);
    const raw = row.ledger_raw ?? this.fields(row);
    const currentFacts = normalizeComplaintFields(raw).normalized;
    const normalized = { ...currentFacts, ...row.ledger_normalized, barcodes: currentFacts.barcodes };
    const mapping = await this.mapping(tx, row.organization_id, normalized.componentCode ?? row.product_code);
    const project = this.mappedProject(mapping) ?? await this.activeProject(tx, row.organization_id, currentFacts.projectCode ?? normalized.projectCode);
    let customerName = normalized.customerName ?? null;
    if (!customerName && row.customer_id) {
      const [customer] = await tx.$queryRaw<{ name: string }[]>`SELECT name FROM customer_quality_customers WHERE organization_id = ${row.organization_id}::uuid AND id = ${row.customer_id}::uuid`;
      customerName = customer?.name ?? null;
    }
    // Analysis writers lock the source first, so this query needs no second row lock or service dependency.
    const analyses = await tx.$queryRaw<Row[]>`SELECT id, section, assignee_user_id AS "assigneeUserId",
      assignee_assignment_id AS "assigneeAssignmentId", department_id AS "departmentId", content, version,
      updated_by_user_id AS "updatedByUserId", updated_at AS "updatedAt"
      FROM customer_complaint_analyses WHERE organization_id = ${row.organization_id}::uuid AND complaint_id = ${row.id}::uuid ORDER BY id`;
    const savedAnalysis = (section: string) => {
      const analysis = analyses.find(item => item.section === section);
      return analysis ? { ...analysis, updatedAt: iso(analysis.updatedAt) } : null;
    };
    const occurredOn = parseComplaintDate(normalized.occurredOn);
    return { organizationId: row.organization_id, createdBy: row.created_by_id, sourceVersion: row.version, archivedAt: row.archived_at,
      sourceSnapshot: { id: row.id, complaintNumber: row.complaint_number, sourceKind: 'CUSTOMER_COMPLAINT',
        complaintType: normalized.complaintType ?? row.complaint_type, customerId: row.customer_id, customerName,
        raw, normalized, mappingSnapshot: row.ledger_mapping_snapshot, stage: project?.stage === 'DISCONTINUED' ? project.stage : row.registered_stage,
        quantity: normalized.quantity ?? null, occurredAt: occurredOn ? `${occurredOn}T00:00:00.000Z` : null,
        qualityEngineerId: row.quality_engineer_id, qualityEngineerAssignmentId: row.quality_engineer_assignment_id,
        qualityEngineerSource: row.quality_engineer_source, registeredByUserId: row.created_by_id,
        status: ledgerDisplayStatus(row.ledger_status, row.status), legacyStatus: row.status,
        courierNumber: row.courier_number, receivedOn: date(row.received_on),
        severity: row.severity, severityPolicyVersion: row.severity_policy_version, severitySnapshot: row.severity_snapshot,
        analyses: { fae: savedAnalysis('FAE'), supplier: savedAnalysis('SUPPLIER') },
      } as Prisma.InputJsonObject };
  }

  private fields(row: Row): ComplaintFields {
    if (row.ledger_raw) return row.ledger_raw as ComplaintFields;
    return { complaintType: row.complaint_type, customerName: row.customer_name ?? null, terminalCustomerName: row.terminal_customer_name,
      componentCode: row.product_code, productModel: row.product_model, defectDescription: row.defect_description,
      vin: row.vin, mileage: row.mileage, purchaseOn: date(row.purchase_date) };
  }

  private async mapping(tx: AdminTransaction, organizationId: string, componentCode: unknown) {
    return typeof componentCode === 'string' && componentCode ? this.components.resolveForDomain(tx, organizationId, componentCode) : null;
  }

  private mappedProject(mapping: ComponentProjectResolutionDto | null) {
    return mapping?.outcome !== 'inactive' && mapping?.project?.status === 'ACTIVE' ? mapping.project : null;
  }

  private async activeProject(tx: AdminTransaction, organizationId: string, code: ComplaintNormalized['projectCode'], lock = false) {
    if (typeof code !== 'string') return null;
    return (await this.components.activeProjectsForDomain(tx, organizationId, [code], lock)).get(code) ?? null;
  }

  private applyProject(facts: ReturnType<typeof normalizeComplaintFields>, mapping: ComponentProjectResolutionDto | null, standalone: LedgerProject | null, strict = false) {
    const entered = facts.normalized.projectCode;
    const effective = this.mappedProject(mapping) ?? standalone;
    if (typeof entered === 'string' && effective?.code !== entered) {
      const code = effective ? 'PROJECT_MISMATCH' : 'PROJECT_UNAVAILABLE';
      if (strict) ledgerFail(`CUSTOMER_LEDGER_${code}`, 409);
      facts.warnings.push({ field: 'projectCode', code });
    }
    facts.normalized.projectCode = effective?.code ?? null;
    return effective;
  }

  private applyDefaultMileage(facts: ReturnType<typeof normalizeComplaintFields>, defaultMileage: boolean) {
    if (defaultMileage && facts.normalized.complaintType === 'ZERO_KM' && !nonempty(facts.raw.mileage)) facts.normalized.mileage = 0;
  }

  private async eligible(tx: AdminTransaction, organizationId: string, assignmentId: string | null, stage: LedgerStage | null) {
    const assignment = await readComponentEngineerAssignment(tx, organizationId, assignmentId, new Date());
    if (!assignment.valid || !assignment.userId) return null;
    const granted = await adminPermissions(tx, assignment.userId, organizationId);
    if (!granted.includes(LEDGER_PERMISSIONS.read) || !granted.includes(LEDGER_PERMISSIONS.write) || (stage === 'NEW_PRODUCT' && !granted.includes(LEDGER_PERMISSIONS.project))) return null;
    return assignment;
  }

  private async project(tx: AdminTransaction, row: Row, resolution?: ComponentProjectResolutionDto | null, standalone?: LedgerProject | null): Promise<CustomerLedgerItemDto> {
    const facts = normalizeComplaintFields(this.fields(row));
    this.applyDefaultMileage(facts, row.ledger_normalized?.mileage === 0);
    if (row.customer_id && row.ledger_normalized?.customerName) facts.normalized.customerName = row.ledger_normalized.customerName;
    if (row.customer_id && !facts.normalized.customerName) {
      const [customer] = await tx.$queryRaw<{ name: string }[]>`SELECT name FROM customer_quality_customers WHERE organization_id = ${row.organization_id}::uuid AND id = ${row.customer_id}::uuid`;
      if (customer) facts.normalized.customerName = customer.name;
    }
    const mapping = resolution === undefined ? await this.mapping(tx, row.organization_id, facts.normalized.componentCode) : resolution;
    const effectiveProject = this.applyProject(facts, mapping, standalone === undefined && !this.mappedProject(mapping)
      ? await this.activeProject(tx, row.organization_id, facts.normalized.projectCode) : standalone ?? null);
    const matched = mapping?.outcome === 'matched';
    const stage = effectiveProject?.stage ?? row.registered_stage ?? null;
    const mappedAssignment = matched ? (stage === 'NEW_PRODUCT' ? mapping.projectEngineer.assignmentId : mapping.customerEngineer.assignmentId) : null;
    const candidate = mappedAssignment ? await this.eligible(tx, row.organization_id, mappedAssignment, stage) : null;
    const following = !row.archived_at && ledgerDisplayStatus(row.ledger_status, row.status) === 'FOLLOWING';
    const engineerId = row.quality_engineer_id ?? (following ? candidate?.userId : null) ?? null;
    const assignmentId = row.quality_engineer_assignment_id ?? (following ? candidate?.assignmentId : null) ?? null;
    const source = row.quality_engineer_source ?? (following && candidate ? 'MAPPING' : null);
    const warnings = facts.warnings.filter(warning => !(row.customer_id && warning.code === 'CUSTOMER_NOT_RECORDED'));
    if (!row.customer_id && facts.normalized.customerName) warnings.push({ field: 'customerName', code: 'CUSTOMER_UNRESOLVED' });
    if (!matched) warnings.push({ field: 'componentCode', code: 'MAPPING_NOT_FOUND' });
    if (!engineerId) warnings.push({ field: 'qualityEngineerId', code: 'ENGINEER_NOT_CONFIGURED' });
    if (row.quality_engineer_id && !await this.eligible(tx, row.organization_id, row.quality_engineer_assignment_id, row.registered_stage ?? stage)) warnings.push({ field: 'qualityEngineerId', code: 'ENGINEER_NO_LONGER_ELIGIBLE' });
    if (row.quality_engineer_id && candidate?.userId && candidate.userId !== row.quality_engineer_id) warnings.push({ field: 'qualityEngineerId', code: source === 'MANUAL' ? 'MANUAL_ENGINEER_DIFFERS' : 'ENGINEER_HANDOVER_REQUIRED' });
    if (row.quality_engineer_id && source === 'MAPPING' && matched && !candidate && mappedAssignment !== row.quality_engineer_assignment_id) warnings.push({ field: 'qualityEngineerId', code: 'ENGINEER_HANDOVER_REQUIRED' });
    if (row.registered_stage && stage && row.registered_stage !== stage) warnings.push({ field: 'stage', code: 'PROJECT_STAGE_CHANGED' });
    const singleAfterSales = facts.normalized.quantity === 1 && facts.normalized.complaintType === 'AFTER_SALES';
    return { id: row.id, organizationId: row.organization_id, complaintNumber: row.complaint_number, version: row.version,
      faNumber: faNumberOf(row), faOpen: row.ledger_maintenance?.faOpen === true, analysisStatus: faStatusOf(row),
      analysisUserName: row.ledger_maintenance?.analysisUserName ?? null, analysisCompletedOn: row.ledger_maintenance?.analysisCompletedOn ?? null,
      analysisDueOn: row.ledger_maintenance?.analysisDueOn ?? null, analysisPriority: row.ledger_maintenance?.analysisPriority ?? null,
      failureMaterialCount: failureMaterials(row).length, severity: ledgerSeverity(row),
      responsibilityCategory: responsibilityCategory(row.ledger_maintenance?.responsibilityCategory),
      status: ledgerDisplayStatus(row.ledger_status, row.status), legacyStatus: row.status, archived: !!row.archived_at, customerId: row.customer_id,
      normalized: facts.normalized, raw: facts.raw, warnings, registeredByUserId: row.created_by_id,
      qualityEngineerId: engineerId, qualityEngineerAssignmentId: assignmentId, qualityEngineerSource: source, stage,
      mapping,
      mileageBand: singleAfterSales ? complaintMileageBand(facts.normalized.mileage as number | null) : null,
      serviceMonths: singleAfterSales ? complaintServiceMonths(facts.normalized.productionOn as string | null, facts.normalized.occurredOn as string | null) : null,
      misTag: singleAfterSales ? complaintMisTag(facts.normalized.productionOn as string | null, facts.normalized.occurredOn as string | null) : null,
      courierNumber: row.courier_number, receivedOn: date(row.received_on), closedAt: iso(row.closed_at), closedByUserId: row.closed_by_id,
      closureNote: row.closure_note, createdAt: iso(row.created_at)! };
  }

  private recordAudit(tx: AdminTransaction, actor: AdminActor, row: Row, action: string, traceId: string) {
    return this.audit.record({ organizationId: row.organization_id, actorUserId: actor.id, action, resourceType: 'CustomerComplaint',
      resourceId: row.id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: row.version } }, tx);
  }

  private async reconcileEmptyEngineer(tx: AdminTransaction, actor: AdminActor, row: Row, resolution?: ComponentProjectResolutionDto | null): Promise<Row> {
    if (row.archived_at || row.ledger_status == null || row.quality_engineer_id || ledgerDisplayStatus(row.ledger_status, row.status) === 'CLOSED') return row;
    const current = await this.row(tx, row.organization_id, row.id);
    if (current.archived_at || current.quality_engineer_id || ledgerDisplayStatus(current.ledger_status, current.status) === 'CLOSED') return current;
    const projection = await this.project(tx, current, resolution);
    if (!projection.qualityEngineerId) return current;
    const [updated] = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET quality_engineer_id = ${projection.qualityEngineerId}::uuid,
      quality_engineer_assignment_id = ${projection.qualityEngineerAssignmentId}::uuid,quality_engineer_source = 'MAPPING',
      registered_stage = ${projection.stage},version = version + 1,updated_by_id = ${actor.id}::uuid,updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = ${current.organization_id}::uuid AND id = ${current.id}::uuid AND version = ${current.version} AND quality_engineer_id IS NULL RETURNING *`;
    if (!updated) ledgerFail('CONCURRENCY_CONFLICT', 409);
    await this.recordEvent(tx, actor, current, 'REASSIGNED', ledgerDisplayStatus(current.ledger_status,current.status), json({ operation: 'MAPPING_ENGINEER_FILLED',
      qualityEngineerId: projection.qualityEngineerId, qualityEngineerAssignmentId: projection.qualityEngineerAssignmentId, stage: projection.stage,
      previousAssignmentBasis: { userId: current.quality_engineer_id, assignmentId: current.quality_engineer_assignment_id, source: current.quality_engineer_source, stage: current.registered_stage },
      assignmentBasis: { userId: projection.qualityEngineerId, assignmentId: projection.qualityEngineerAssignmentId, source: 'MAPPING', stage: projection.stage } }));
    await this.recordAudit(tx, actor, updated, 'CUSTOMER_LEDGER_ENGINEER_AUTO_FILLED', `mapping-recovery:${randomUUID()}`);
    return updated;
  }

  // Server-only seam. An analysis lock grants no right to write FAE/SQE facts.
  async readCase(tx: AdminTransaction, actor: AdminActor, id: string, operation: LedgerOperation = 'read'): Promise<CustomerLedgerCase> {
    if (!['read', 'update', 'analysis', 'source-upload', 'receiving', 'close', 'reopen', 'closed-edit'].includes(operation)) ledgerFail('CUSTOMER_LEDGER_OPERATION_INVALID');
    const [isolation] = await tx.$queryRaw<{ transaction_isolation: string }[]>`SHOW transaction_isolation`;
    if (isolation?.transaction_isolation !== 'read committed') ledgerFail('WORKFLOW_TRANSACTION_ISOLATION_UNSUPPORTED', 409);
    const organizationId = await this.authorize(tx, actor);
    const row = await this.reconcileEmptyEngineer(tx, actor, await this.row(tx, organizationId, id));
    if (operation !== 'read' && row.archived_at) ledgerFail('CUSTOMER_LEDGER_ARCHIVED', 409);
    const item = await this.project(tx, row);
    if (!['read', 'analysis'].includes(operation)) {
      await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.write);
      const assignment = await this.eligible(tx, organizationId, item.qualityEngineerAssignmentId, row.registered_stage ?? item.stage);
      const corresponding = item.qualityEngineerId === actor.id && assignment?.userId === actor.id;
      if (operation === 'receiving') {
        if (row.created_by_id !== actor.id && !corresponding) ledgerFail('CUSTOMER_LEDGER_RESPONSIBILITY_DENIED', 403);
      } else {
        const registrar = row.created_by_id === actor.id && item.status === 'FOLLOWING'
          && (operation === 'source-upload' || (operation === 'update' && !item.qualityEngineerId));
        if (!corresponding && !registrar) ledgerFail('CUSTOMER_LEDGER_RESPONSIBILITY_DENIED', 403);
        if (operation === 'close' || operation === 'reopen') await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.close);
        if (((operation === 'update' || operation === 'source-upload') && item.status === 'CLOSED') || operation === 'closed-edit') await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.closedEdit);
      }
    }
    return { id: item.id, organizationId, version: item.version, status: item.status, legacyStatus: item.legacyStatus,
      registeredByUserId: item.registeredByUserId, qualityEngineerId: item.qualityEngineerId,
      qualityEngineerAssignmentId: item.qualityEngineerAssignmentId, qualityEngineerSource: item.qualityEngineerSource, stage: item.stage,
      responsibilityStage: row.registered_stage ?? item.stage };
  }

  assertReadCase(tx: AdminTransaction, actor: AdminActor, id: string) { return this.readCase(tx, actor, id, 'read'); }

  async lockCase(tx: AdminTransaction, actor: AdminActor, id: string, expectedVersion: number, operation: LedgerOperation = 'read') {
    version(expectedVersion);
    const current = await this.readCase(tx, actor, id, operation);
    if (current.version !== expectedVersion) ledgerFail('CONCURRENCY_CONFLICT', 409);
    return current;
  }

  async materialAnalysisFacts(tx: AdminTransaction, actor: AdminActor, id: string, materialId?: string, lock = false) {
    const organizationId = await this.authorize(tx, actor);
    const row = await this.row(tx, organizationId, id, lock);
    await this.authorize(tx, actor);
    return row.archived_at ? null : this.materialAnalysisSourceFacts(row, materialId);
  }

  async materialAnalysisFactsMany(tx: AdminTransaction, actor: AdminActor, refs: readonly { id: string; materialId?: string }[]) {
    const organizationId = await this.authorize(tx, actor);
    if (!refs.length) return new Map<string, ReturnType<CustomerComplaintLedgerService['materialAnalysisSourceFacts']>>();
    const ids = [...new Set(refs.map(ref => validId(ref.id)))];
    const rows = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE organization_id = ${organizationId}::uuid
      AND id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) AND deleted_at IS NULL AND archived_at IS NULL`;
    const byId = new Map(rows.map(row => [row.id, row]));
    return new Map(refs.flatMap(ref => {
      const row = byId.get(validId(ref.id));
      return row ? [[['CUSTOMER', ref.id, ref.materialId ?? ''].join(':'), this.materialAnalysisSourceFacts(row, ref.materialId)] as const] : [];
    }));
  }

  private materialAnalysisSourceFacts(row: Row, materialId?: string) {
    const maintenance = { ...emptyCustomerLedgerMaintenance, ...row.ledger_maintenance };
    const material = materialId ? failureMaterials(row).find(item => item.id === materialId.toLowerCase()) : undefined;
    const normalized = normalizeComplaintFields(row.ledger_raw ?? this.fields(row)).normalized;
    const facts = { ...normalized, ...row.ledger_normalized };
    return {
      version: Number(row.version), eligible: !!material?.materialCode && maintenance.faOpen === true,
      analysisCompleted: faStatusOf(row) === 'COMPLETED',
      sourceLabel: faNumberOf(row) ?? String(row.complaint_number), materialCode: materialId ? material?.materialCode ?? null : maintenance.materialCode,
      materialName: materialId ? material?.materialName ?? null : maintenance.materialName, materialBatch: null,
      materialAvailable: !materialId || !!material,
      manufacturer: material?.manufacturer,
      supplierId: materialId ? material?.supplierProfileId ?? null : maintenance.supplierProfileId, supplierName: materialId ? material?.supplierName ?? null : maintenance.supplierName,
      responsibleSqeId: null, defectDescription: facts.defectDescription ?? row.defect_description ?? null,
      traceCode: facts.barcode ?? null, productCode: facts.componentCode ?? row.product_code ?? null,
    };
  }

  async auditCase(tx: AdminTransaction, actor: AdminActor, id: string, action: string, traceId: string) {
    const current = await this.assertReadCase(tx, actor, id);
    return this.audit.record({ organizationId: current.organizationId, actorUserId: actor.id, action,
      resourceType: 'CustomerComplaint', resourceId: id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: current.version } }, tx);
  }

  async detail(actor: AdminActor, id: string): Promise<CustomerLedgerDetailDto> {
    return this.prisma.$transaction(async tx => {
      const current = await this.assertReadCase(tx, actor, id);
      const row = await this.row(tx, current.organizationId, id);
      const history = await tx.$queryRaw<Row[]>`SELECT id, seq, event_type, from_status, to_status, note, actor_user_id, created_at,
        ${administrativeUserDisplayName(Prisma.sql`actor_user_id`)} AS actor_name FROM customer_quality_complaint_events
        WHERE organization_id = ${current.organizationId}::uuid AND complaint_id = ${id}::uuid ORDER BY seq`;
      const item = await this.project(tx, row);
      const historyContents = customerLedgerHistoryContents(history.map(event => ({ eventType: event.event_type, note: event.note })));
      return { ...item, maintenance: { ...emptyCustomerLedgerMaintenance, ...row.ledger_maintenance, materials: failureMaterials(row), responsibilityCategory: item.responsibilityCategory }, history: history.map((event, index) => ({ id: event.id, sequence: event.seq, eventType: event.event_type,
        fromStatus: event.from_status, toStatus: event.to_status, note: event.note, actorUserId: event.actor_user_id, createdAt: iso(event.created_at)!,
        content: historyContents[index], actorName: event.actor_name || '姓名不可用' })) };
    }, { isolationLevel: 'ReadCommitted' });
  }

  async failureAnalysisLifecycle(actor: AdminActor, id: string, input: CustomerFailureAnalysisLifecycleDto, traceId: string, key?: string) {
    const dto = await this.input(CustomerFailureAnalysisLifecycleDto, input);
    const organizationId = this.scope(actor);
    const authorize = async (tx: AdminTransaction) => {
      await assertProblemWorkflowPosition(tx, actor, organizationId, 'CUSTOMER_LEDGER', 'ANALYSIS');
      const current = await this.assertReadCase(tx, actor, id);
      if (current.status === 'CLOSED') await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.closedEdit);
    };
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'CUSTOMER_LEDGER_MAINTENANCE_UPDATED', payload: { id, ...dto },
      permission: [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write], isolationLevel: 'ReadCommitted' }, async tx => {
      const current = await this.row(tx, organizationId, id);
      if (current.archived_at) ledgerFail('CUSTOMER_LEDGER_ARCHIVED', 409);
      if (ledgerDisplayStatus(current.ledger_status, current.status) === 'CLOSED') await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.closedEdit);
      if (dto.expectedVersion !== undefined && current.version !== dto.expectedVersion) ledgerFail('CONCURRENCY_CONFLICT', 409);
      const nextOpen = dto.action === 'OPEN';
      if (!nextOpen && !faNumberOf(current)) ledgerFail('CUSTOMER_COMPLAINT_NOT_FOUND', 404);
      const change = faVisibilityChange(current, nextOpen);
      if (!change) return this.project(tx, current);
      const { changes, operation, faNumber } = change;
      const [updated] = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET ledger_maintenance = ledger_maintenance || ${json(changes)}::jsonb,
        version = version + 1, updated_at = CURRENT_TIMESTAMP, updated_by_id = ${actor.id}::uuid
        WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid RETURNING *`;
      await this.recordChange(tx, actor, current, 'PROGRESS_RECORDED', current.status, { operation, faNumber });
      await this.recordAudit(tx, actor, updated!, 'CUSTOMER_LEDGER_MAINTENANCE_UPDATED', traceId);
      return this.project(tx, updated!);
    }, authorize);
  }

  async capabilities(actor: AdminActor) {
    return this.prisma.$transaction(async tx => {
      const organizationId = await this.authorize(tx, actor);
      const permissions = await adminPermissions(tx, actor.id, organizationId);
      const requested = PROBLEM_WORKFLOW_SCOPES.CUSTOMER_LEDGER.filter(stage => permissions.includes(LEDGER_PERMISSIONS.write)
        && (stage !== 'CLOSURE' || permissions.includes(LEDGER_PERMISSIONS.close)));
      const stages = await allowedProblemWorkflowStages(tx, actor, organizationId, 'CUSTOMER_LEDGER', requested);
      const canIssue = organizationId === actor.organizationId && permissions.includes('customer-quality:issues:issue')
        && (await allowedProblemWorkflowStages(tx, actor, organizationId, 'CUSTOMER_EIGHT_D', ['ISSUE'])).length > 0;
      return { stages, canIssue, canDelete: permissions.includes(LEDGER_PERMISSIONS.delete) };
    });
  }

  async maintenanceOptions(actor: AdminActor, { kind, search, selectedId, page, pageSize }: CustomerLedgerMaintenanceOptionsQueryDto) {
    return this.prisma.$transaction(async tx => {
      const organizationId = await this.authorize(tx, actor, [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write]);
      await assertProblemWorkflowPosition(tx, actor, organizationId, 'CUSTOMER_LEDGER', kind === 'departments' ? 'RESPONSIBILITY' : 'ANALYSIS');
      const options = { page, pageSize, search: search?.trim() };
      if (kind === 'materials' && this.materials) {
        const resolved = selectedId?.trim() ? await this.materials.findActiveByCode(tx, organizationId, selectedId.trim()) : null;
        const result = selectedId ? { items: resolved ? [resolved] : [], total: resolved ? 1 : 0 } : await this.materials.listForOrganization(tx, organizationId, options);
        return { total: result.total, items: result.items.map(material => ({ id: material.materialCode, label: `${material.materialCode} · ${material.materialName}` })) };
      }
      if (selectedId && !isUUID(selectedId)) ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID');
      if (kind === 'suppliers' && this.suppliers) return this.suppliers.profileReferences(tx, organizationId, { ...options, selectedId });
      if (kind === 'departments') {
        const departments = await this.responsibilityDepartments(organizationId);
        const term = search?.trim().toLowerCase();
        const matches = departments.filter(department => selectedId ? department.id === selectedId : !term ||
          department.code.toLowerCase().includes(term) || department.name.toLowerCase().includes(term));
        return { total: matches.length, items: matches.slice((page - 1) * pageSize, page * pageSize).map(department => ({ id: department.id, label: department.name })) };
      }
      if (kind !== 'personnel') return { items: [], total: 0 };
      const revealEmployeeNumber = canReadEmployeeNumber(await adminPermissions(tx, actor.id, organizationId));
      const { items, total } = await listActiveInternalUsers(tx, organizationId, { ...options, selectedId, revealEmployeeNumber });
      return { total, items: items.map(user => ({ id: user.id, label: user.fullName || user.username })) };
    });
  }

  private async responsibilityDepartments(organizationId: string) {
    const departments = [];
    for (let offset = 0; ; offset += 100) {
      const page = await this.organizations.departments(organizationId, { limit: 100, offset });
      departments.push(...page.filter(item => item.status === 'ACTIVE'));
      if (page.length < 100) return departments;
    }
  }

  private async failureMaterialChanges(tx: AdminTransaction, organizationId: string, input: CustomerFailureMaterialWriteDto[], current: CustomerFailureMaterialDto[]) {
    const existing = new Map(current.map(item => [item.id, item]));
    const processed = new Set<string>();
    const result: CustomerFailureMaterialDto[] = [];
    for (const item of input) {
      const id = item.id?.toLowerCase() ?? randomUUID();
      const previous = existing.get(id);
      const materialCode = item.materialCode.trim();
      if (!materialCode || processed.has(id) || (item.id && !previous)) ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID');
      processed.add(id);
      const material = previous?.materialCode === materialCode ? previous : await this.materials?.findActiveByCode(tx, organizationId, materialCode);
      if (!material) ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID');
      const supplierProfileId = item.supplierProfileId?.toLowerCase() ?? null;
      const supplier = supplierProfileId && supplierProfileId !== previous?.supplierProfileId
        ? await this.suppliers?.performanceProfile(tx, organizationId, supplierProfileId) : null;
      if (supplierProfileId && !supplier && supplierProfileId !== previous?.supplierProfileId) ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID');
      result.push({ id, materialCode: material.materialCode, materialName: material.materialName, supplierProfileId,
        supplierName: supplierProfileId ? supplier?.displayName ?? previous?.supplierName ?? null : null,
        ...customerFailureMaterialManufacturer(item, previous),
        failurePosition: item.failurePosition?.trim() || null, notes: item.notes?.trim() || null });
    }
    return result;
  }

  private async maintenanceChanges(tx: AdminTransaction, organizationId: string, stage: CustomerLedgerMaintenanceUpdateDto['stage'], fields: object, current?: Row) {
    const stageFields = {
      ANALYSIS: ['analysisUserId', 'analysisNotes', 'analysisCompletedOn', 'analysisStatus', 'analysisPriority', 'analysisDueOn', 'pcbaNumber', 'materials', 'materialCode', 'supplierProfileId'],
      RESPONSIBILITY: ['responsibilityCategory', 'responsibleDepartmentId'],
      DISPOSITION: ['dispositionNote', 'dispositionPlan', 'returnedOn'],
    } as const;
    const allowed: readonly string[] = stageFields[stage];
    const changes = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    if (!Object.keys(changes).length || Object.keys(changes).some(field => !allowed.includes(field))) ledgerFail('CUSTOMER_LEDGER_ENVELOPE_INVALID');
    if (changes.analysisStatus !== undefined && current?.ledger_maintenance?.faOpen !== true) ledgerFail('CUSTOMER_LEDGER_ENVELOPE_INVALID');
    if ([changes.analysisCompletedOn, changes.analysisDueOn, changes.returnedOn].some(day => day && !parseComplaintDate(day))) ledgerFail('CUSTOMER_LEDGER_DATE_INVALID');
    if (changes.materials !== undefined) {
      if (!current || !Array.isArray(changes.materials) || changes.materialCode !== undefined || changes.supplierProfileId !== undefined) ledgerFail('CUSTOMER_LEDGER_ENVELOPE_INVALID');
      changes.materials = await this.failureMaterialChanges(tx, organizationId, changes.materials, failureMaterials(current));
      const primary = changes.materials[0];
      changes.materialCode = primary?.materialCode ?? null;
      changes.materialName = primary?.materialName ?? null;
      changes.supplierProfileId = primary?.supplierProfileId ?? null;
      changes.supplierName = primary?.supplierName ?? null;
    } else if (current?.ledger_maintenance?.materials && (changes.materialCode !== undefined || changes.supplierProfileId !== undefined)) ledgerFail('CUSTOMER_LEDGER_ENVELOPE_INVALID');
    if (changes.responsibleDepartmentId !== undefined) {
      const departmentId = changes.responsibleDepartmentId?.toLowerCase();
      const department = departmentId ? (await this.responsibilityDepartments(organizationId)).find(item => item.id === departmentId) : null;
      if (departmentId && !department) ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID');
      changes.responsibleDepartmentId = department?.id ?? null;
      changes.responsibleDepartmentName = department?.name ?? null;
    }
    if (changes.analysisUserId !== undefined) {
      const analyst = changes.analysisUserId ? await findActiveInternalUser(tx, organizationId, changes.analysisUserId) : null;
      if (changes.analysisUserId && !analyst) ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID');
      changes.analysisUserName = analyst?.fullName || null;
    }
    if (changes.materialCode !== undefined) {
      const material = changes.materialCode?.trim() ? await this.materials?.findActiveByCode(tx, organizationId, changes.materialCode.trim()) : null;
      if (changes.materialCode?.trim() && !material) ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID');
      changes.materialCode = material?.materialCode ?? null;
      changes.materialName = material?.materialName ?? null;
    }
    if (changes.supplierProfileId !== undefined) {
      const supplier = changes.supplierProfileId ? await this.suppliers?.performanceProfile(tx, organizationId, changes.supplierProfileId) : null;
      if (changes.supplierProfileId && !supplier) ledgerFail('CUSTOMER_LEDGER_REFERENCE_INVALID');
      changes.supplierName = supplier?.displayName ?? null;
    }
    if (changes.responsibilityCategory !== undefined) changes.responsibilityCategory = responsibilityCategory(changes.responsibilityCategory);
    return changes;
  }

  async maintain(actor: AdminActor, id: string, input: CustomerLedgerMaintenanceUpdateDto, traceId: string, key?: string) {
    const dto = await this.input(CustomerLedgerMaintenanceUpdateDto, input);
    const organizationId = this.scope(actor);
    const { organizationId: _scope, expectedVersion, stage, ...fields } = dto;
    const authorize = async (tx: AdminTransaction) => {
      await assertProblemWorkflowPosition(tx, actor, organizationId, 'CUSTOMER_LEDGER', stage);
      const current = await this.assertReadCase(tx, actor, id);
      if (current.status === 'CLOSED') await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.closedEdit);
    };
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'CUSTOMER_LEDGER_MAINTENANCE_UPDATED', payload: { id, ...dto },
      permission: [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write], isolationLevel: 'ReadCommitted' }, async tx => {
      const current = await this.row(tx, organizationId, id);
      if (current.archived_at || current.version !== expectedVersion) ledgerFail('CONCURRENCY_CONFLICT', 409);
      const changes = await this.maintenanceChanges(tx, organizationId, stage, fields, current);
      if (changes.analysisStatus === undefined && faStarts(current, changes)) changes.analysisStatus = 'IN_PROGRESS';
      const [updated] = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET ledger_maintenance = ledger_maintenance || ${json(changes)}::jsonb,
        version = version + 1, updated_at = CURRENT_TIMESTAMP, updated_by_id = ${actor.id}::uuid
        WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid RETURNING *`;
      await this.recordChange(tx, actor, current, 'PROGRESS_RECORDED', current.status, { operation: stage, ...changes });
      await this.recordAudit(tx, actor, updated!, 'CUSTOMER_LEDGER_MAINTENANCE_UPDATED', traceId);
      return this.project(tx, updated!);
    }, authorize);
  }

  private async batchRows(tx: AdminTransaction, organizationId: string, items: CustomerLedgerVersionedItemDto[]) {
    const ids = items.map(item => item.id.toLowerCase());
    const rows = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints
      WHERE organization_id = ${organizationId}::uuid AND id = ANY(${ids}::uuid[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
    if (rows.length !== ids.length) ledgerFail('CUSTOMER_COMPLAINT_NOT_FOUND', 404);
    const versions = new Map(items.map((item, index) => [ids[index], item.expectedVersion]));
    if (rows.some(row => row.version !== versions.get(row.id))) ledgerFail('CONCURRENCY_CONFLICT', 409);
    return { ids, rows };
  }

  private async assertBulkClosure(tx: AdminTransaction, actor: AdminActor, organizationId: string, rows: Row[]) {
    const checked = new Map<string, boolean>();
    const assignments: { id: string; engineer_id: string; assignment_id: string; assignment_source: string | null }[] = [];
    for (const row of rows) {
      if (ledgerDisplayStatus(row.ledger_status, row.status) !== 'FOLLOWING') ledgerFail('CUSTOMER_LEDGER_TRANSITION_INVALID', 409);
      const item = await this.project(tx, row);
      if (item.qualityEngineerId !== actor.id || !item.qualityEngineerAssignmentId) ledgerFail('CUSTOMER_LEDGER_RESPONSIBILITY_DENIED', 403);
      const stage = row.registered_stage ?? item.stage;
      const key = `${item.qualityEngineerAssignmentId}:${stage}`;
      if (!checked.has(key)) {
        const candidate = await this.eligible(tx, organizationId, item.qualityEngineerAssignmentId, stage);
        checked.set(key, candidate?.userId === actor.id);
      }
      if (!checked.get(key)) ledgerFail('CUSTOMER_LEDGER_RESPONSIBILITY_DENIED', 403);
      assignments.push({ id: row.id, engineer_id: item.qualityEngineerId, assignment_id: item.qualityEngineerAssignmentId, assignment_source: item.qualityEngineerSource });
    }
    return assignments;
  }

  private auditBatch(tx: AdminTransaction, actor: AdminActor, rows: Row[], action: string, traceId: string) {
    return this.audit.recordMany(rows.map(row => ({ organizationId: row.organization_id, actorUserId: actor.id, action, resourceType: 'CustomerComplaint',
      resourceId: row.id, outcome: 'SUCCESS' as const, traceId, metadata: { resourceVersion: row.version + 1 } })), tx);
  }

  async bulkMaintain(actor: AdminActor, input: CustomerLedgerBulkMaintenanceDto, traceId: string, key?: string) {
    const dto = await this.input(CustomerLedgerBulkMaintenanceDto, input);
    const organizationId = this.scope(actor);
    const { organizationId: requestedScope, stage, items, note: closureNote, ...fields } = dto;
    if (requestedScope !== undefined && requestedScope !== organizationId) ledgerFail('ORGANIZATION_SCOPE_DENIED', 403);
    const closing = stage === 'CLOSURE';
    if ((closing && Object.values(fields).some(value => value !== undefined)) || (!closing && closureNote !== undefined)) ledgerFail('CUSTOMER_LEDGER_ENVELOPE_INVALID');
    const action = closing ? 'CUSTOMER_LEDGER_CLOSED' : 'CUSTOMER_LEDGER_MAINTENANCE_UPDATED';
    const permission: string[] = [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write];
    if (closing) permission.push(LEDGER_PERMISSIONS.close);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'CUSTOMER_LEDGER_BULK_MAINTAINED', payload: dto, permission, isolationLevel: 'ReadCommitted' }, async tx => {
      const { ids, rows } = await this.batchRows(tx, organizationId, items);
      if (rows.some(row => row.archived_at)) ledgerFail('CUSTOMER_LEDGER_ARCHIVED', 409);
      const assignments = closing ? await this.assertBulkClosure(tx, actor, organizationId, rows) : [];
      if (!closing && rows.some(row => ledgerDisplayStatus(row.ledger_status, row.status) === 'CLOSED')) await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.closedEdit);
      if (closing) await tx.$executeRaw`UPDATE customer_quality_complaints AS complaint SET
        quality_engineer_id = assignment.engineer_id, quality_engineer_assignment_id = assignment.assignment_id, quality_engineer_source = assignment.assignment_source
        FROM jsonb_to_recordset(${json(assignments)}::jsonb) AS assignment(id uuid, engineer_id uuid, assignment_id uuid, assignment_source text)
        WHERE complaint.organization_id = ${organizationId}::uuid AND complaint.id = assignment.id`;
      const changes = closing ? {} : await this.maintenanceChanges(tx, organizationId, stage, fields);
      const startedIds = stage === 'ANALYSIS' ? rows.filter(row => faStarts(row, changes)).map(row => row.id) : [];
      const description = closing ? note(closureNote ?? '') : json({ operation: stage, ...changes });
      await tx.$executeRaw`UPDATE customer_quality_complaints SET
        ledger_status = CASE WHEN ${closing} THEN 'CLOSED' ELSE ledger_status END,
        closed_at = CASE WHEN ${closing} THEN CURRENT_TIMESTAMP ELSE closed_at END,
        closed_by_id = CASE WHEN ${closing} THEN ${actor.id}::uuid ELSE closed_by_id END,
        closure_note = CASE WHEN ${closing} THEN ${description} ELSE closure_note END,
        ledger_maintenance = ledger_maintenance || ${json(changes)}::jsonb ||
          CASE WHEN id = ANY(${startedIds}::uuid[]) THEN '{"analysisStatus":"IN_PROGRESS"}'::jsonb ELSE '{}'::jsonb END,
        version = version + 1, updated_at = CURRENT_TIMESTAMP, updated_by_id = ${actor.id}::uuid
        WHERE organization_id = ${organizationId}::uuid AND id = ANY(${ids}::uuid[])`;
      if (description.length > 10_000) {
        for (const row of rows) await this.recordChange(tx, actor, row, 'PROGRESS_RECORDED', ledgerDisplayStatus(row.ledger_status, row.status), { operation: stage, ...changes });
      } else {
        const events = rows.map(row => ({ id: randomUUID(), complaint_id: row.id, from_status: ledgerDisplayStatus(row.ledger_status, row.status) }));
        await tx.$executeRaw`INSERT INTO customer_quality_complaint_events (id,organization_id,complaint_id,seq,event_type,from_status,to_status,note,actor_user_id)
          SELECT entry.id, ${organizationId}::uuid, entry.complaint_id,
            (SELECT COALESCE(MAX(seq),0)+1 FROM customer_quality_complaint_events WHERE organization_id = ${organizationId}::uuid AND complaint_id = entry.complaint_id),
            ${closing ? 'CLOSED' : 'PROGRESS_RECORDED'}, entry.from_status, CASE WHEN ${closing} THEN 'CLOSED' ELSE entry.from_status END,
            ${description}, ${actor.id}::uuid FROM jsonb_to_recordset(${json(events)}::jsonb) AS entry(id uuid, complaint_id uuid, from_status text)`;
      }
      await this.auditBatch(tx, actor, rows, action, traceId);
      return { updatedIds: ids };
    }, tx => assertProblemWorkflowPosition(tx, actor, organizationId, 'CUSTOMER_LEDGER', stage));
  }

  async delete(actor: AdminActor, id: string, input: CustomerLedgerDeleteDto, traceId: string, key?: string) {
    const { expectedVersion, organizationId } = await this.input(CustomerLedgerDeleteDto, input);
    return this.bulkDelete(actor, { organizationId, items: [{ id, expectedVersion }] }, traceId, key);
  }

  async bulkDelete(actor: AdminActor, input: CustomerLedgerBulkDeleteDto, traceId: string, key?: string) {
    const dto = await this.input(CustomerLedgerBulkDeleteDto, input);
    const organizationId = this.scope(actor);
    if (dto.organizationId !== undefined && dto.organizationId !== organizationId) ledgerFail('ORGANIZATION_SCOPE_DENIED', 403);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'CUSTOMER_LEDGER_DELETED', payload: dto,
      permission: [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.delete], isolationLevel: 'ReadCommitted' }, async tx => {
      const { ids, rows } = await this.batchRows(tx, organizationId, dto.items);
      await tx.$executeRaw`UPDATE customer_quality_complaints SET deleted_at = CURRENT_TIMESTAMP, version = version + 1,
        updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE organization_id = ${organizationId}::uuid AND id = ANY(${ids}::uuid[])`;
      await this.auditBatch(tx, actor, rows, 'CUSTOMER_LEDGER_DELETED', traceId);
      return { deletedIds: ids };
    }, async tx => { await this.authorize(tx, actor, [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.delete]); });
  }

  async candidates(actor: AdminActor, query: CustomerLedgerCandidatesQueryDto) {
    const dto = await this.input(CustomerLedgerCandidatesQueryDto, query);
    return this.prisma.$transaction(async tx => {
      const organizationId = await this.authorize(tx, actor);
      const items: CustomerLedgerCandidateDto[] = [];
      const resolution = dto.componentCode ? await this.mapping(tx, organizationId, dto.componentCode) : null;
      const stage = resolution?.outcome === 'matched' ? resolution.project!.stage : dto.stage ?? null;
      let page = 1;
      for (;;) {
        const result = await listComponentEngineerAssignments(tx, organizationId, { page, pageSize: 100, search: dto.search }, new Date());
        for (const assignment of result.items) {
          if (!assignment.assignmentId || !await this.eligible(tx, organizationId, assignment.assignmentId, stage)) continue;
          items.push({ assignmentId: assignment.assignmentId, userId: assignment.userId!, username: assignment.username, fullName: assignment.fullName,
            departmentName: assignment.departmentName, positionName: assignment.positionName,
            projectQualified: !!await this.eligible(tx, organizationId, assignment.assignmentId, 'NEW_PRODUCT') });
        }
        if (page++ * 100 >= result.total) break;
      }
      const mapping = resolution ? { mapping: resolution } : {};
      return dto.limit === undefined ? { items, ...mapping } : { items: items.slice(dto.offset ?? 0, (dto.offset ?? 0) + dto.limit), total: items.length, limit: dto.limit, offset: dto.offset ?? 0, ...mapping };
    }, { isolationLevel: 'ReadCommitted' });
  }

  async masterOptions(actor: AdminActor, input: CustomerLedgerMasterOptionsQueryDto, kind: 'component' | 'project') {
    const query = await this.input(CustomerLedgerMasterOptionsQueryDto, input);
    return this.prisma.$transaction(async tx => {
      const organizationId = await this.authorize(tx, actor);
      return this.components.optionsForDomain(tx, actor, organizationId, kind, query.search?.trim() ?? '');
    }, { isolationLevel: 'ReadCommitted' });
  }

  async list(actor: AdminActor, input: CustomerLedgerListDto, onlyFa = false) {
    const query = onlyFa ? await this.input(CustomerFailureAnalysisListDto, input as CustomerFailureAnalysisListDto) : await this.input(CustomerLedgerListDto, input);
    const analysis = onlyFa ? query as CustomerFailureAnalysisListDto : undefined;
    for (const [from, to] of [[query.occurredFrom, query.occurredTo], [query.receivedFrom, query.receivedTo], [query.onlineFrom, query.onlineTo],
      [query.productionFrom, query.productionTo], [analysis?.analysisFrom, analysis?.analysisTo], [analysis?.analysisDueFrom, analysis?.analysisDueTo]]) {
      if ((from !== undefined && !parseComplaintDate(from)) || (to !== undefined && !parseComplaintDate(to)) || (from && to && from > to)) ledgerFail('CUSTOMER_LEDGER_DATE_INVALID');
    }
    // Multi-source linkage belongs to the public issue read model, not its private tables.
    if (query.linked !== undefined) ledgerFail('CUSTOMER_LEDGER_LINK_FILTER_NOT_READY', 409);
    return this.prisma.$transaction(async tx => {
      const organizationId = await this.authorize(tx, actor);
      const needsEngineer = !!query.qualityEngineerId || query.mine === 'true';
      const needsProject = !!query.stage || !!query.projectCode;
      const resolutions = new Map<string, ComponentProjectResolutionDto | null>();
      const resolveComponents = async (codes: Iterable<string>) => {
        for (const code of new Set(codes)) if (!resolutions.has(code)) resolutions.set(code, await this.mapping(tx, organizationId, code));
      };
      const resolveProjects = async (rawValues: string[]) => {
        const codes = rawValues.map(raw => raw.trim()).filter(code => code.length > 0 && code.length <= 100);
        return this.components.activeProjectsForDomain(tx, organizationId, [...new Set(codes)]);
      };
      const state = Prisma.sql`COALESCE(c.ledger_status, CASE WHEN c.status IN ('CLOSED','ARCHIVED') THEN 'CLOSED' ELSE 'FOLLOWING' END)`;
      const effectiveEngineer = Prisma.sql`CASE WHEN c.quality_engineer_id IS NOT NULL THEN c.quality_engineer_id::text WHEN c.archived_at IS NULL AND ${state} = 'FOLLOWING' THEN m.engineer ELSE NULL END`;
      const component = Prisma.sql`COALESCE(c.ledger_normalized->>'componentCode', c.product_code)`;
      const description = Prisma.sql`CASE WHEN c.ledger_raw IS NULL THEN NULLIF(btrim(c.defect_description),'') ELSE c.ledger_normalized->>'defectDescription' END`;
      const trace = Prisma.sql`concat_ws(' / ', CASE WHEN c.complaint_type = 'AFTER_SALES' THEN COALESCE(c.ledger_normalized->>'vin',c.vin) ELSE c.ledger_normalized->>'batch' END,
        CASE WHEN jsonb_typeof(c.ledger_normalized->'barcodes') = 'array' THEN NULLIF((SELECT string_agg(code, ' / ') FROM jsonb_array_elements_text(c.ledger_normalized->'barcodes') AS code), '') ELSE c.ledger_normalized->>'barcode' END)`;
      const baseFilter = Prisma.sql`c.organization_id = ${organizationId}::uuid AND c.deleted_at IS NULL
        ${onlyFa ? Prisma.sql`AND c.ledger_maintenance->'faOpen' = 'true'::jsonb AND c.archived_at IS NULL` : Prisma.empty}
        ${analysis?.analysisUserId ? Prisma.sql`AND c.ledger_maintenance->>'analysisUserId' = ${analysis.analysisUserId}` : Prisma.empty}
        ${analysis?.analysisStatus ? Prisma.sql`AND COALESCE(c.ledger_maintenance->>'analysisStatus', 'PENDING') = ${analysis.analysisStatus}` : Prisma.empty}
        ${ledgerDateRange(Prisma.sql`c.ledger_maintenance->>'analysisCompletedOn'`, analysis?.analysisFrom, analysis?.analysisTo)}
        ${ledgerDateRange(Prisma.sql`c.ledger_maintenance->>'analysisDueOn'`, analysis?.analysisDueFrom, analysis?.analysisDueTo)}
        ${analysis?.analysisPriority ? Prisma.sql`AND c.ledger_maintenance->>'analysisPriority' = ${analysis.analysisPriority}` : Prisma.empty}
        ${analysis?.failureMaterialCount == null ? Prisma.empty : Prisma.sql`AND jsonb_array_length(COALESCE(c.ledger_maintenance->'materials', '[]'::jsonb)) = ${analysis.failureMaterialCount}::int`}
        ${containsLedgerText(Prisma.sql`CASE WHEN c.complaint_number ~ '^ZX-RMA-[0-9]{8}$' THEN replace(c.complaint_number, 'ZX-RMA-', 'ZX-FA-') END`, analysis?.faNumber)}
        ${query.complaintType ? Prisma.sql`AND c.complaint_type = ${query.complaintType}` : Prisma.empty}
        ${query.severity ? Prisma.sql`AND c.ledger_maintenance->>'severity' = ${query.severity}` : Prisma.empty}
        ${containsLedgerText(Prisma.sql`c.complaint_number`, query.complaintNumber)}
        ${containsLedgerText(description, query.defectDescription)}
        ${containsLedgerText(trace, query.trace)}
        ${containsLedgerText(Prisma.sql`c.courier_number`, query.courierNumber)}
        ${query.quantity == null ? Prisma.empty : Prisma.sql`AND c.ledger_normalized->>'quantity' = ${String(query.quantity)}`}
        ${query.mileage == null ? Prisma.empty : Prisma.sql`AND (CASE WHEN c.ledger_raw IS NULL THEN c.mileage::text ELSE c.ledger_normalized->>'mileage' END) = ${String(query.mileage)}`}
        ${ledgerDateRange(Prisma.sql`c.received_on::text`, query.receivedFrom, query.receivedTo)}
        ${ledgerDateRange(Prisma.sql`c.ledger_normalized->>'onlineOn'`, query.onlineFrom, query.onlineTo)}
        ${ledgerDateRange(Prisma.sql`c.ledger_normalized->>'productionOn'`, query.productionFrom, query.productionTo)}
        ${query.status ? Prisma.sql`AND ${state} = ${query.status}` : Prisma.empty}
        ${query.responsibilityCategory === 'NTF' ? Prisma.sql`AND c.ledger_maintenance->>'responsibilityCategory' IN ('NTF', 'FALSE_POSITIVE')`
          : query.responsibilityCategory ? Prisma.sql`AND c.ledger_maintenance->>'responsibilityCategory' = ${query.responsibilityCategory}` : Prisma.empty}
        ${query.customerId ? Prisma.sql`AND c.customer_id = ${query.customerId}::uuid` : Prisma.empty}
        ${query.componentCode ? Prisma.sql`AND COALESCE(c.ledger_normalized->>'componentCode',c.product_code) = ${query.componentCode}` : Prisma.empty}
        ${ledgerDateRange(Prisma.sql`c.ledger_normalized->>'occurredOn'`, query.occurredFrom, query.occurredTo)}
        ${query.productCategory?.trim() ? Prisma.sql`AND EXISTS (SELECT 1 FROM component_project_mappings category
          WHERE category.organization_id = c.organization_id AND category.component_code = ${component} AND category.product_category = ${query.productCategory.trim()})` : Prisma.empty}
        ${query.search ? Prisma.sql`AND (strpos(lower(COALESCE(c.ledger_raw::text,'') || ' ' || COALESCE(c.defect_description,'') || ' ' || c.complaint_number || ' ' || COALESCE(c.product_code,'')),lower(${query.search})) > 0
          OR (c.ledger_maintenance ? 'faOpen' AND strpos(lower(replace(c.complaint_number, 'ZX-RMA-', 'ZX-FA-')),lower(${query.search})) > 0)
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(c.ledger_maintenance->'materials', '[]'::jsonb)) AS material(value) WHERE strpos(lower(material.value->>'materialCode'),lower(${query.search})) > 0)
          OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(c.ledger_normalized->'barcodes') AS code(value) WHERE strpos(lower(code.value),lower(${query.search})) > 0)
          OR EXISTS (SELECT 1 FROM customer_quality_customers customer WHERE customer.organization_id = c.organization_id AND customer.id = c.customer_id AND strpos(lower(customer.name),lower(${query.search})) > 0))` : Prisma.empty}`;
      let join = Prisma.empty;
      if (needsEngineer || needsProject) {
        const codes = await tx.$queryRaw<{ code: string }[]>(Prisma.sql`SELECT DISTINCT COALESCE(c.ledger_normalized->>'componentCode',c.product_code) AS code
          FROM customer_quality_complaints c WHERE ${baseFilter} AND COALESCE(c.ledger_normalized->>'componentCode',c.product_code) IS NOT NULL`);
        await resolveComponents(codes.map(({ code }) => code));
        const mappedRows = [];
        for (const [code, resolution] of resolutions) {
          const stage = resolution?.outcome === 'matched' ? resolution.project!.stage : null;
          const assignmentId = stage === 'NEW_PRODUCT' ? resolution!.projectEngineer.assignmentId : resolution?.customerEngineer.assignmentId;
          const engineer = needsEngineer && stage ? await this.eligible(tx, organizationId, assignmentId ?? null, stage) : null;
          const mapped = this.mappedProject(resolution);
          mappedRows.push({ code, stage: mapped?.stage ?? null, project: mapped?.code ?? null, engineer: engineer?.userId ?? null });
        }
        join = Prisma.sql`LEFT JOIN jsonb_to_recordset(${json(mappedRows)}::jsonb) AS m(code text, stage text, project text, engineer text)
          ON m.code = COALESCE(c.ledger_normalized->>'componentCode',c.product_code)`;
      }
      if (needsProject) {
        const values = await tx.$queryRaw<{ raw: string }[]>(Prisma.sql`SELECT DISTINCT c.ledger_raw->>'projectCode' AS raw
          FROM customer_quality_complaints c WHERE ${baseFilter} AND jsonb_typeof(c.ledger_raw->'projectCode') = 'string'`);
        const projects = await resolveProjects(values.map(({ raw }) => raw));
        const projectRows = values.flatMap(({ raw }) => { const project = projects.get(raw.trim()); return project ? [{ raw, ...project }] : []; });
        join = Prisma.sql`${join} LEFT JOIN jsonb_to_recordset(${json(projectRows)}::jsonb) AS p(raw text, code text, stage text)
          ON jsonb_typeof(c.ledger_raw->'projectCode') = 'string' AND p.raw = c.ledger_raw->>'projectCode'`;
      }
      const filter = Prisma.sql`${baseFilter}
        ${query.stage ? Prisma.sql`AND COALESCE(m.stage,p.stage,c.registered_stage) = ${query.stage}` : Prisma.empty}
        ${query.projectCode ? Prisma.sql`AND COALESCE(m.project,p.code) = ${query.projectCode}` : Prisma.empty}
        ${query.qualityEngineerId ? Prisma.sql`AND ${effectiveEngineer} = ${query.qualityEngineerId}` : Prisma.empty}
        ${query.mine === 'true' ? Prisma.sql`AND ${effectiveEngineer} = ${actor.id}` : Prisma.empty}`;
      const [total] = await tx.$queryRaw<{ total: number }[]>(Prisma.sql`SELECT count(*)::int AS total FROM customer_quality_complaints c ${join} WHERE ${filter}`);
      const rows = await tx.$queryRaw<Row[]>(Prisma.sql`SELECT c.* FROM customer_quality_complaints c ${join} WHERE ${filter} ORDER BY c.created_at DESC,c.id LIMIT ${query.pageSize} OFFSET ${(query.page-1)*query.pageSize}`);
      await resolveComponents(rows.flatMap(row => {
        const code = row.ledger_normalized?.componentCode ?? row.product_code;
        return typeof code === 'string' ? [code] : [];
      }));
      const projects = await resolveProjects(rows.flatMap(row => typeof row.ledger_raw?.projectCode === 'string' ? [row.ledger_raw.projectCode] : []));
      const items: CustomerLedgerItemDto[] = [];
      for (const row of rows) {
        const resolution = resolutions.get(row.ledger_normalized?.componentCode ?? row.product_code) ?? null;
        const code = row.ledger_raw?.projectCode;
        const project = typeof code === 'string' ? projects.get(code.trim()) ?? null : null;
        items.push(await this.project(tx, await this.reconcileEmptyEngineer(tx, actor, row, resolution), resolution, project));
      }
      return { items, total: total!.total, page: query.page, pageSize: query.pageSize };
    }, { isolationLevel: 'ReadCommitted' });
  }

  productCategories(actor: AdminActor) {
    return this.prisma.$transaction(async tx => {
      const organizationId = await this.authorize(tx, actor);
      const categories = await tx.$queryRaw<{ category: string }[]>`SELECT DISTINCT mapping.product_category AS category
        FROM component_project_mappings mapping WHERE mapping.organization_id = ${organizationId}::uuid AND mapping.product_category IS NOT NULL
        AND EXISTS (SELECT 1 FROM customer_quality_complaints c WHERE c.organization_id = mapping.organization_id AND c.deleted_at IS NULL
          AND COALESCE(c.ledger_normalized->>'componentCode', c.product_code) = mapping.component_code)
        ORDER BY category`;
      return { items: categories.map(({ category }) => category) };
    }, { isolationLevel: 'ReadCommitted' });
  }

  private async customer(tx: AdminTransaction, organizationId: string, id: string | null | undefined, name?: ComplaintNormalized['customerName']) {
    if (id === undefined && typeof name === 'string' && name) {
      const matches = await tx.$queryRaw<{ id: string; name: string }[]>`SELECT id,name FROM customer_quality_customers
        WHERE organization_id = ${organizationId}::uuid AND active = true
          AND (lower(btrim(name)) = lower(${name}) OR lower(code) = lower(${name}))
        ORDER BY id LIMIT 2 FOR SHARE`;
      return matches.length === 1 ? matches[0]! : null;
    }
    if (!id) return null;
    const [row] = await tx.$queryRaw<{ id: string; name: string }[]>`SELECT id,name FROM customer_quality_customers WHERE organization_id = ${organizationId}::uuid AND id = ${validId(id)}::uuid AND active = true FOR SHARE`;
    if (!row) ledgerFail('CUSTOMER_LEDGER_CUSTOMER_UNAVAILABLE', 409);
    return row;
  }

  private async recordEvent(tx: AdminTransaction, actor: AdminActor, row: Row, eventType: 'CLOSED' | 'REOPENED' | 'PROGRESS_RECORDED' | 'REASSIGNED', toStatus: string, description: string) {
    await tx.$executeRaw`INSERT INTO customer_quality_complaint_events (id,organization_id,complaint_id,seq,event_type,from_status,to_status,note,actor_user_id)
      VALUES (${randomUUID()}::uuid,${row.organization_id}::uuid,${row.id}::uuid,
      (SELECT COALESCE(MAX(seq),0)+1 FROM customer_quality_complaint_events WHERE organization_id = ${row.organization_id}::uuid AND complaint_id = ${row.id}::uuid),
      ${eventType},${ledgerDisplayStatus(row.ledger_status,row.status)},${toStatus},${description},${actor.id}::uuid)`;
  }

  private async recordChange(tx: AdminTransaction, actor: AdminActor, row: Row, eventType: 'PROGRESS_RECORDED' | 'REASSIGNED', toStatus: string, change: object) {
    const serialized = json(change);
    if (serialized.length <= 10_000) return this.recordEvent(tx, actor, row, eventType, toStatus, serialized);
    const changeId = randomUUID();
    const chunks = serialized.match(/.{1,4000}/gsu) ?? [];
    for (const [index, chunk] of chunks.entries()) {
      await this.recordEvent(tx, actor, row, eventType, toStatus, json({ changeId, part: index + 1, parts: chunks.length, chunk }));
    }
  }

  private async writeMapping(tx: AdminTransaction, actor: AdminActor, organizationId: string, componentCode: ComplaintNormalized['componentCode'], register: boolean | undefined, traceId?: string) {
    if (!register || !traceId) return this.mapping(tx, organizationId, componentCode);
    if (typeof componentCode !== 'string') ledgerFail('CUSTOMER_LEDGER_COMPONENT_REQUIRED');
    const resolution = await this.components.registerPendingForDomain(tx, actor, organizationId, componentCode, traceId);
    if (resolution.outcome === 'inactive') ledgerFail('CUSTOMER_LEDGER_COMPONENT_UNAVAILABLE', 409);
    return resolution;
  }

  private async prepareCreation(tx: AdminTransaction, actor: AdminActor, input: CustomerLedgerCreateDto, traceId?: string, importing = false) {
    const organizationId = this.scope(actor);
    const facts = normalizeComplaintFields(input.fields);
    this.applyDefaultMileage(facts, true);
    if (!importing) {
      if (!input.customerId) ledgerFail('CUSTOMER_LEDGER_CUSTOMER_REQUIRED');
      if (!facts.normalized.componentCode) ledgerFail('CUSTOMER_LEDGER_COMPONENT_REQUIRED');
      if (!facts.normalized.defectDescription) ledgerFail('CUSTOMER_LEDGER_DESCRIPTION_REQUIRED');
      if (!facts.normalized.quantity) ledgerFail('CUSTOMER_LEDGER_QUANTITY_INVALID');
      if (!facts.normalized.occurredOn) ledgerFail('CUSTOMER_LEDGER_OCCURRED_ON_INVALID');
      if (facts.warnings.some(warning => warning.field === 'barcodes')) ledgerFail('CUSTOMER_LEDGER_BARCODES_INVALID');
      if (nonempty(input.fields.occurredAtRegion) && !COMPLAINT_REGIONS.includes(String(facts.normalized.occurredAtRegion))) ledgerFail('CUSTOMER_LEDGER_REGION_INVALID');
    }
    const customer = await this.customer(tx, organizationId, input.customerId, importing ? facts.normalized.customerName : undefined);
    if (customer) facts.normalized.customerName = customer.name;
    let resolution = await this.mapping(tx, organizationId, facts.normalized.componentCode);
    if (!importing) {
      if (!resolution?.mapping && input.registerPendingComponent) {
        resolution = await this.writeMapping(tx, actor, organizationId, facts.normalized.componentCode, true, traceId);
      }
      if (resolution?.mapping?.status !== 'ACTIVE') ledgerFail('CUSTOMER_LEDGER_COMPONENT_UNAVAILABLE', 409);
    }
    const standalone = this.mappedProject(resolution) ? null : await this.activeProject(tx, organizationId, facts.normalized.projectCode, !!traceId);
    const effectiveProject = this.applyProject(facts, resolution, standalone, !importing);
    const manualId = importing ? null : input.qualityEngineerAssignmentId;
    const stage = resolution?.outcome === 'matched' ? resolution.project!.stage : manualId ? effectiveProject?.stage ?? null : null;
    const automaticId = resolution?.outcome === 'matched' ? stage === 'NEW_PRODUCT' ? resolution.projectEngineer.assignmentId : resolution.customerEngineer.assignmentId : null;
    const assignment = await this.eligible(tx, organizationId, manualId ?? automaticId ?? null, stage);
    if (manualId && !assignment) ledgerFail('CUSTOMER_LEDGER_ENGINEER_UNAVAILABLE', 409);
    const source = assignment ? (manualId ? 'MANUAL' : 'MAPPING') : null;
    if (nonempty(input.fields.investigation) && assignment?.userId !== actor.id) ledgerFail('CUSTOMER_LEDGER_RESPONSIBILITY_DENIED', 403);
    return { organizationId, customer, facts, resolution, standalone, stage, assignment, source };
  }

  private async createRow(tx: AdminTransaction, actor: AdminActor, input: CustomerLedgerCreateDto, traceId: string, importing = false) {
    const { organizationId, customer, facts, resolution, standalone, stage, assignment, source } = await this.prepareCreation(tx, actor, input, traceId, importing);
    const id = randomUUID();
    const { number } = await this.numbering.allocateAnnualBusinessNumber(tx, { organizationId, classification: 'RMA', createdById: actor.id });
    const faChange = importing ? undefined : faVisibilityChange({ complaint_number: number }, input.faOpen);
    const maintenance = { ...faChange?.changes, ...(input.severity === undefined ? {} : { severity: input.severity }) };
    const [row] = await tx.$queryRaw<Row[]>`INSERT INTO customer_quality_complaints
      (id,organization_id,complaint_number,customer_id,complaint_type,terminal_customer_name,product_code,product_model,defect_description,vin,mileage,purchase_date,
      ledger_status,ledger_raw,ledger_normalized,ledger_mapping_snapshot,ledger_maintenance,quality_engineer_id,quality_engineer_assignment_id,quality_engineer_source,registered_stage,created_by_id,updated_by_id,updated_at)
      VALUES (${id}::uuid,${organizationId}::uuid,${number},${customer?.id ?? null}::uuid,${facts.normalized.complaintType},${facts.normalized.terminalCustomerName},${facts.normalized.componentCode},${facts.normalized.productModel},${facts.normalized.defectDescription},${facts.normalized.vin},${facts.normalized.mileage}::int,${facts.normalized.purchaseOn}::date,
      'FOLLOWING',${json(facts.raw)}::jsonb,${json(facts.normalized)}::jsonb,${resolution ? json(resolution) : null}::jsonb,${json(maintenance)}::jsonb,${assignment?.userId ?? null}::uuid,${assignment?.assignmentId ?? null}::uuid,${source},${stage},${actor.id}::uuid,${actor.id}::uuid,CURRENT_TIMESTAMP) RETURNING *`;
    if (input.severity) await this.recordChange(tx, actor, row!, 'PROGRESS_RECORDED', 'FOLLOWING', { operation: 'REGISTRATION', severity: input.severity });
    if (faChange) await this.recordChange(tx, actor, row!, 'PROGRESS_RECORDED', 'FOLLOWING', { operation: faChange.operation, faNumber: faChange.faNumber });
    await this.recordAudit(tx, actor, row!, 'CUSTOMER_LEDGER_CREATED', traceId);
    return this.project(tx, row!, resolution, standalone);
  }

  async create(actor: AdminActor, input: CustomerLedgerCreateDto, traceId: string, key?: string) {
    const dto = await this.input(CustomerLedgerCreateDto, input);
    return this.mutations.run({ actor, organizationId: this.scope(actor), key, traceId, action: 'CUSTOMER_LEDGER_CREATED', payload: dto,
      permission: [LEDGER_PERMISSIONS.read,LEDGER_PERMISSIONS.write], isolationLevel: 'ReadCommitted' },
    tx => this.createRow(tx, actor, dto, traceId), async tx => {
      const organizationId = await this.authorize(tx, actor, [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write]);
      await assertProblemWorkflowPosition(tx, actor, organizationId, 'CUSTOMER_LEDGER', 'REGISTRATION');
      if (dto.faOpen) await assertProblemWorkflowPosition(tx, actor, organizationId, 'CUSTOMER_LEDGER', 'ANALYSIS');
    });
  }

  private async prepareUpdate(tx: AdminTransaction, actor: AdminActor, id: string, input: CustomerLedgerUpdateDto, supplement = false, traceId?: string) {
    const current = await this.lockCase(tx, actor, id, input.expectedVersion, 'update');
    const row = await this.row(tx, current.organizationId, id);
    if (supplement && (input.qualityEngineerAssignmentId !== undefined || input.faOpen !== undefined)) ledgerFail('CUSTOMER_LEDGER_SUPPLEMENT_SCOPE_INVALID');
    if (current.status === 'CLOSED' && input.qualityEngineerAssignmentId === null) ledgerFail('CUSTOMER_LEDGER_CLOSED_ENGINEER_REQUIRED', 409);
    if (input.qualityEngineerAssignmentId !== undefined && (!input.qualityEngineerAssignmentId || current.qualityEngineerId !== actor.id || Object.keys(input.fields).length || input.customerId !== undefined || input.registerPendingComponent !== undefined || input.faOpen !== undefined || input.severity !== undefined)) ledgerFail('CUSTOMER_LEDGER_HANDOFF_REQUIRED', 409);
    const investigation = input.fields.investigation;
    if (investigation !== undefined && (supplement ? nonempty(investigation) : current.qualityEngineerId !== actor.id)) ledgerFail('CUSTOMER_LEDGER_RESPONSIBILITY_DENIED', 403);
    const previous = this.fields(row);
    const raw = supplement ? mergeComplaintSupplement(previous, input.fields) : mergeComplaintFields(previous, input.fields);
    const facts = normalizeComplaintFields(raw);
    this.applyDefaultMileage(facts, row.ledger_normalized?.mileage === 0 && (supplement || input.fields.mileage === undefined));
    if (!supplement && nonempty(input.fields.occurredAtRegion) && input.fields.occurredAtRegion !== previous.occurredAtRegion && !COMPLAINT_REGIONS.includes(String(facts.normalized.occurredAtRegion))) ledgerFail('CUSTOMER_LEDGER_REGION_INVALID');
    const inferCustomer = !supplement && !row.archived_at && current.status === 'FOLLOWING' &&
      !row.customer_id && input.customerId === undefined && input.fields.customerName !== undefined;
    const customer = await this.customer(tx, current.organizationId, input.customerId, inferCustomer ? facts.normalized.customerName : undefined);
    const customerId = input.customerId === undefined || (supplement && !input.customerId) ? customer?.id ?? row.customer_id : input.customerId;
    if (customer) {
      facts.normalized.customerName = customer.name;
    } else if (customerId && customerId === row.customer_id && row.ledger_normalized?.customerName) {
      facts.normalized.customerName = row.ledger_normalized.customerName;
    }
    const resolution = await this.writeMapping(tx, actor, current.organizationId, facts.normalized.componentCode, !supplement && input.registerPendingComponent, traceId);
    const standalone = this.mappedProject(resolution) ? null : await this.activeProject(tx, current.organizationId, facts.normalized.projectCode, !!traceId);
    const effectiveProject = this.applyProject(facts, resolution, standalone, !supplement && input.fields.projectCode !== undefined && input.fields.projectCode !== previous.projectCode);
    const stage = effectiveProject?.stage ?? row.registered_stage ?? null;
    const picked = input.qualityEngineerAssignmentId === undefined ? null : await this.eligible(tx, current.organizationId, input.qualityEngineerAssignmentId, stage);
    if (input.qualityEngineerAssignmentId && !picked) ledgerFail('CUSTOMER_LEDGER_ENGINEER_UNAVAILABLE', 409);
    const engineerId = input.qualityEngineerAssignmentId === undefined ? current.qualityEngineerId : picked?.userId ?? null;
    const assignmentId = input.qualityEngineerAssignmentId === undefined ? current.qualityEngineerAssignmentId : picked?.assignmentId ?? null;
    const source = input.qualityEngineerAssignmentId === undefined ? current.qualityEngineerSource : picked ? 'MANUAL' : null;
    // Mapping changes alone retain the accepted responsibility; explicit handoff accepts the current stage.
    const responsibilityStage = input.qualityEngineerAssignmentId === undefined ? row.registered_stage ?? (resolution?.outcome === 'matched' ? stage : null) : stage;
    return { current, row, facts, customerId, resolution, standalone, engineerId, assignmentId, source, responsibilityStage };
  }

  private async updateRow(tx: AdminTransaction, actor: AdminActor, id: string, input: CustomerLedgerUpdateDto, traceId: string, supplement = false,
    prepared?: Awaited<ReturnType<CustomerComplaintLedgerService['prepareUpdate']>>) {
    const { current, row, facts, customerId, resolution, standalone, engineerId, assignmentId, source, responsibilityStage } = prepared ?? await this.prepareUpdate(tx, actor, id, input, supplement, traceId);
    const faChange = faVisibilityChange(row, input.faOpen);
    const severityChange = input.severity !== undefined && input.severity !== ledgerSeverity(row) ? { severity: input.severity } : {};
    const [updated] = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET ledger_status = COALESCE(ledger_status,${current.status}),customer_id = ${customerId}::uuid,
      complaint_type = ${facts.normalized.complaintType},terminal_customer_name = ${facts.normalized.terminalCustomerName},product_code = ${facts.normalized.componentCode},product_model = ${facts.normalized.productModel},
      defect_description = ${facts.normalized.defectDescription},vin = ${facts.normalized.vin},mileage = ${facts.normalized.mileage}::int,purchase_date = ${facts.normalized.purchaseOn}::date,
      ledger_raw = ${json(facts.raw)}::jsonb,ledger_normalized = ${json(facts.normalized)}::jsonb,ledger_mapping_snapshot = COALESCE(ledger_mapping_snapshot,${resolution ? json(resolution) : null}::jsonb),
      ledger_maintenance = ledger_maintenance || ${json({ ...faChange?.changes, ...severityChange })}::jsonb,
      quality_engineer_id = ${engineerId}::uuid,quality_engineer_assignment_id = ${assignmentId}::uuid,quality_engineer_source = ${source},registered_stage = ${responsibilityStage},
      version = version + 1,updated_by_id = ${actor.id}::uuid,updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = ${current.organizationId}::uuid AND id = ${id}::uuid AND version = ${input.expectedVersion} RETURNING *`;
    if (!updated) ledgerFail('CONCURRENCY_CONFLICT', 409);
    const eventType = engineerId !== current.qualityEngineerId ? 'REASSIGNED' : 'PROGRESS_RECORDED';
    const changedFields = Object.keys(input.fields) as (keyof ComplaintFields)[];
    const next = Object.fromEntries(changedFields.map(field => [field, facts.raw[field] ?? null]));
    await this.recordChange(tx, actor, row, eventType, current.status, { operation: supplement ? 'SUPPLEMENT' : 'UPDATE', changedFields, previous: this.fields(row), next,
      ...('severity' in severityChange ? { previousSeverity: ledgerSeverity(row), ...severityChange } : {}),
      previousEngineerId: current.qualityEngineerId, qualityEngineerId: engineerId,
      ...(input.qualityEngineerAssignmentId === undefined ? {} : {
        previousAssignmentBasis: { userId: current.qualityEngineerId, assignmentId: current.qualityEngineerAssignmentId, source: current.qualityEngineerSource, stage: row.registered_stage ?? current.stage },
        assignmentBasis: { userId: engineerId, assignmentId, source, stage: responsibilityStage },
      }) });
    if (faChange) await this.recordChange(tx, actor, updated, 'PROGRESS_RECORDED', current.status, { operation: faChange.operation, faNumber: faChange.faNumber });
    await this.recordAudit(tx, actor, updated, 'CUSTOMER_LEDGER_UPDATED', traceId);
    return this.project(tx, updated, resolution, standalone);
  }

  async update(actor: AdminActor, id: string, input: CustomerLedgerUpdateDto, traceId: string, key?: string) {
    const dto = await this.input(CustomerLedgerUpdateDto, input); validId(id);
    return this.mutations.run({ actor, organizationId: this.scope(actor), key, traceId, action: 'CUSTOMER_LEDGER_UPDATED', payload: { id,...dto },
      permission: [LEDGER_PERMISSIONS.read,LEDGER_PERMISSIONS.write], isolationLevel: 'ReadCommitted' },
    tx => this.updateRow(tx, actor, id, dto, traceId), async tx => {
      await assertProblemWorkflowPosition(tx, actor, this.scope(actor), 'CUSTOMER_LEDGER', 'REGISTRATION');
      if (dto.faOpen !== undefined) await assertProblemWorkflowPosition(tx, actor, this.scope(actor), 'CUSTOMER_LEDGER', 'ANALYSIS');
      await this.readCase(tx, actor, id, 'update');
    });
  }

  private async reassignmentCase(tx: AdminTransaction, actor: AdminActor, id: string, assignmentId: string) {
    const organizationId = await this.authorize(tx, actor, [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, LEDGER_PERMISSIONS.reassign]);
    const row = await this.row(tx, organizationId, id);
    if (row.archived_at) ledgerFail('CUSTOMER_LEDGER_ARCHIVED', 409);
    const status = ledgerDisplayStatus(row.ledger_status, row.status);
    if (status === 'CLOSED') await assertAdminAccess(tx, actor, organizationId, LEDGER_PERMISSIONS.closedEdit);
    const { normalized } = normalizeComplaintFields(this.fields(row));
    const resolution = await this.mapping(tx, organizationId, normalized.componentCode);
    const project = this.mappedProject(resolution) ?? await this.activeProject(tx, organizationId, normalized.projectCode, true);
    const stage: LedgerStage | null = project?.stage ?? row.registered_stage ?? null;
    const target = await this.eligible(tx, organizationId, assignmentId, stage);
    if (!target) ledgerFail('CUSTOMER_LEDGER_ENGINEER_UNAVAILABLE', 409);
    return { row, status, stage, target, resolution };
  }

  async reassign(actor: AdminActor, id: string, input: CustomerLedgerReassignDto, traceId: string, key?: string) {
    const dto = await this.input(CustomerLedgerReassignDto, input); validId(id);
    const organizationId = this.scope(actor);
    if (dto.organizationId !== undefined && dto.organizationId !== organizationId) ledgerFail('ORGANIZATION_SCOPE_DENIED', 403);
    const authorize = async (tx: AdminTransaction) => { await this.reassignmentCase(tx, actor, id, dto.qualityEngineerAssignmentId); };
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'CUSTOMER_LEDGER_REASSIGNED', payload: { id, ...dto },
      permission: [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write, LEDGER_PERMISSIONS.reassign], isolationLevel: 'ReadCommitted' }, async tx => {
      const { row, status, stage, target, resolution } = await this.reassignmentCase(tx, actor, id, dto.qualityEngineerAssignmentId);
      if (row.version !== dto.expectedVersion) ledgerFail('CONCURRENCY_CONFLICT', 409);
      const previous = await this.eligible(tx, organizationId, row.quality_engineer_assignment_id, row.registered_stage ?? stage);
      const operation = !row.quality_engineer_id ? 'ENGINEER_ASSIGNMENT' : previous?.userId === row.quality_engineer_id ? 'ENGINEER_REASSIGNMENT' : 'STALE_ENGINEER_HANDOFF';
      const [updated] = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET
        quality_engineer_id = ${target.userId}::uuid,quality_engineer_assignment_id = ${target.assignmentId}::uuid,quality_engineer_source = 'MANUAL',registered_stage = ${stage},
        version = version + 1,updated_by_id = ${actor.id}::uuid,updated_at = CURRENT_TIMESTAMP
        WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid AND version = ${dto.expectedVersion} RETURNING *`;
      if (!updated) ledgerFail('CONCURRENCY_CONFLICT', 409);
      await authorize(tx);
      await this.recordChange(tx, actor, row, 'REASSIGNED', status, { operation, reason: dto.reason,
        previousAssignmentBasis: { userId: row.quality_engineer_id, assignmentId: row.quality_engineer_assignment_id, source: row.quality_engineer_source, stage: row.registered_stage ?? stage },
        assignmentBasis: { userId: target.userId, assignmentId: target.assignmentId, source: 'MANUAL', stage } });
      await this.recordAudit(tx, actor, updated, 'CUSTOMER_LEDGER_REASSIGNED', traceId);
      return this.project(tx, updated, resolution);
    }, authorize);
  }

  private async transition(actor: AdminActor, id: string, input: CustomerLedgerNoteDto, traceId: string, key: string | undefined, close: boolean) {
    const dto = await this.input(CustomerLedgerNoteDto, input); const description = note(dto.note); validId(id);
    const operation = close ? 'close' : 'reopen';
    return this.mutations.run({ actor, organizationId: this.scope(actor), key, traceId, action: close ? 'CUSTOMER_LEDGER_CLOSED' : 'CUSTOMER_LEDGER_REOPENED', payload: { id,...dto },
      permission: [LEDGER_PERMISSIONS.read,LEDGER_PERMISSIONS.write,LEDGER_PERMISSIONS.close], isolationLevel: 'ReadCommitted' }, async tx => {
      const current = await this.lockCase(tx, actor, id, dto.expectedVersion, operation);
      if (current.status !== (close ? 'FOLLOWING' : 'CLOSED')) ledgerFail('CUSTOMER_LEDGER_TRANSITION_INVALID', 409);
      const row = await this.row(tx, current.organizationId, id);
      const [updated] = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET ledger_status = ${close ? 'CLOSED' : 'FOLLOWING'},
        closed_at = CASE WHEN ${close} THEN CURRENT_TIMESTAMP ELSE closed_at END,
        closed_by_id = CASE WHEN ${close} THEN ${actor.id}::uuid ELSE closed_by_id END,
        closure_note = CASE WHEN ${close} THEN ${description} ELSE closure_note END,
        quality_engineer_id = ${current.qualityEngineerId}::uuid,quality_engineer_assignment_id = ${current.qualityEngineerAssignmentId}::uuid,quality_engineer_source = ${current.qualityEngineerSource},
        version = version + 1,updated_by_id = ${actor.id}::uuid,updated_at = CURRENT_TIMESTAMP
        WHERE id = ${id}::uuid AND organization_id = ${current.organizationId}::uuid AND version = ${dto.expectedVersion} RETURNING *`;
      if (!updated) ledgerFail('CONCURRENCY_CONFLICT', 409);
      await this.recordEvent(tx, actor, row, close ? 'CLOSED' : 'REOPENED', close ? 'CLOSED' : 'FOLLOWING', description);
      await this.recordAudit(tx, actor, updated, close ? 'CUSTOMER_LEDGER_CLOSED' : 'CUSTOMER_LEDGER_REOPENED', traceId);
      return this.project(tx, updated);
    }, async tx => {
      await assertProblemWorkflowPosition(tx, actor, this.scope(actor), 'CUSTOMER_LEDGER', 'CLOSURE');
      await this.readCase(tx, actor, id, operation);
    });
  }

  close(actor: AdminActor, id: string, input: CustomerLedgerNoteDto, traceId: string, key?: string) { return this.transition(actor, id, input, traceId, key, true); }
  reopen(actor: AdminActor, id: string, input: CustomerLedgerNoteDto, traceId: string, key?: string) { return this.transition(actor, id, input, traceId, key, false); }

  async receiving(actor: AdminActor, id: string, input: CustomerLedgerReceivingDto, traceId: string, key?: string) {
    const dto = await this.input(CustomerLedgerReceivingDto, input); validId(id);
    if (dto.receivedOn && !parseComplaintDate(dto.receivedOn)) ledgerFail('CUSTOMER_LEDGER_DATE_INVALID');
    return this.mutations.run({ actor, organizationId: this.scope(actor), key, traceId, action: 'CUSTOMER_LEDGER_RECEIVING_UPDATED', payload: { id,...dto },
      permission: [LEDGER_PERMISSIONS.read,LEDGER_PERMISSIONS.write], isolationLevel: 'ReadCommitted' }, async tx => {
      const current = await this.lockCase(tx, actor, id, dto.expectedVersion, 'receiving');
      const row = await this.row(tx, current.organizationId, id);
      const [updated] = await tx.$queryRaw<Row[]>`UPDATE customer_quality_complaints SET ledger_status = COALESCE(ledger_status,${current.status}),courier_number = ${dto.courierNumber === undefined ? row.courier_number : dto.courierNumber?.trim() || null},
        received_on = ${dto.receivedOn === undefined ? date(row.received_on) : dto.receivedOn || null}::date,version = version + 1,updated_by_id = ${actor.id}::uuid,updated_at = CURRENT_TIMESTAMP
        WHERE id = ${id}::uuid AND organization_id = ${current.organizationId}::uuid AND version = ${dto.expectedVersion} RETURNING *`;
      if (!updated) ledgerFail('CONCURRENCY_CONFLICT', 409);
      await this.recordEvent(tx, actor, row, 'PROGRESS_RECORDED', current.status, json({ operation: 'RECEIVING', courierNumber: updated.courier_number, receivedOn: date(updated.received_on) }));
      await this.recordAudit(tx, actor, updated, 'CUSTOMER_LEDGER_RECEIVING_UPDATED', traceId);
      return this.project(tx, updated);
    }, async tx => {
      await assertProblemWorkflowPosition(tx, actor, this.scope(actor), 'CUSTOMER_LEDGER', 'DISPOSITION');
      await this.readCase(tx, actor, id, 'receiving');
    });
  }

  private async similarities(tx: AdminTransaction, actor: AdminActor, fields: ComplaintFields) {
    const { normalized } = normalizeComplaintFields(fields);
    if (!normalized.vin && !normalized.barcodes.length && !normalized.batch) return [];
    const rows = await tx.$queryRaw<Row[]>`SELECT * FROM customer_quality_complaints WHERE organization_id = ${this.scope(actor)}::uuid AND deleted_at IS NULL AND
      (vin = ${normalized.vin} OR COALESCE(ledger_normalized->'barcodes', jsonb_build_array(ledger_normalized->>'barcode')) ?| ${normalized.barcodes}::text[]
        OR ledger_normalized->>'batch' = ${normalized.batch}) ORDER BY created_at DESC,id LIMIT 10`;
    const result: CustomerLedgerItemDto[] = [];
    for (const row of rows) result.push(await this.project(tx, await this.reconcileEmptyEngineer(tx, actor, row)));
    return result;
  }

  private receipt(row: CustomerLedgerImportRowDto, outcome: string, record: CustomerLedgerItemDto | null = null, errorCode: string | null = null): CustomerLedgerImportItemDto {
    return { rowNumber: row.rowNumber, outcome, complaintId: record?.id ?? null, errorCode,
      warnings: record?.warnings ?? normalizeComplaintFields(row.fields).warnings, record, similarities: [] };
  }

  private result(items: CustomerLedgerImportItemDto[]): CustomerLedgerImportResultDto {
    return { items, created: items.filter(i => i.outcome === 'CREATED').length, supplemented: items.filter(i => i.outcome === 'SUPPLEMENTED').length,
      skipped: items.filter(i => i.outcome === 'SKIPPED').length, failed: items.filter(i => i.outcome === 'FAILED').length,
      pendingCorrection: items.filter(i => ['CREATED','SUPPLEMENTED'].includes(i.outcome) && i.warnings.length > 0).length };
  }

  async preview(actor: AdminActor, input: CustomerLedgerImportDto) {
    const dto = await this.input(CustomerLedgerImportDto, input);
    return this.prisma.$transaction(async tx => {
      await this.authorize(tx, actor, [LEDGER_PERMISSIONS.read,LEDGER_PERMISSIONS.write]);
      const items: CustomerLedgerImportItemDto[] = [];
      for (const row of dto.rows) {
        const item = this.receipt(row, 'PREVIEW');
        item.similarities = await this.similarities(tx, actor, row.fields);
        if (row.action === 'ADD' || row.action === 'SUPPLEMENT') {
          try {
            if (row.action === 'ADD') {
              const { customer, facts } = await this.prepareCreation(tx, actor, row, undefined, true);
              item.customerId = customer?.id ?? null;
              item.warnings = facts.warnings.filter(warning => !(customer && warning.code === 'CUSTOMER_NOT_RECORDED'));
              if (!customer && facts.normalized.customerName) item.warnings.push({ field: 'customerName', code: 'CUSTOMER_UNRESOLVED' });
            } else {
              const prepared = await this.prepareUpdate(tx, actor, row.targetId!, { ...row, expectedVersion: row.expectedVersion! }, true);
              item.warnings = prepared.facts.warnings;
              if (dto.mode === 'SKIP_ERRORS' && item.warnings.some(w => ['INVALID_VALUE','BEFORE_PRODUCTION'].includes(w.code))) item.outcome = 'SKIPPED';
            }
          }
          catch (error) {
            if (!(error instanceof HttpException)) throw error;
            item.errorCode = (error.getResponse() as { code: string }).code; item.outcome = 'FAILED';
          }
        }
        items.push(item);
      }
      return this.result(items);
    }, { isolationLevel: 'ReadCommitted' });
  }

  async commit(actor: AdminActor, input: CustomerLedgerImportDto, traceId: string, key?: string) {
    const dto = await this.input(CustomerLedgerImportDto, input);
    const organizationId = this.scope(actor);
    const authorize = async (tx: AdminTransaction) => {
      await this.authorize(tx, actor, [LEDGER_PERMISSIONS.read, LEDGER_PERMISSIONS.write]);
      await assertProblemWorkflowPosition(tx, actor, organizationId, 'CUSTOMER_LEDGER', 'REGISTRATION');
    };
    const mutation = (action: string, payload: object, mutationKey: string | undefined) => ({ actor, organizationId, key: mutationKey, traceId, action, payload,
      permission: [LEDGER_PERMISSIONS.read,LEDGER_PERMISSIONS.write], isolationLevel: 'ReadCommitted' as const });
    // Use the existing component-import pattern: reserve exact input, then commit bounded row receipts independently.
    await this.mutations.run(mutation('CUSTOMER_LEDGER_IMPORTED', dto, key), async () => null, authorize);
    const digest = createHash('sha256').update(key!).digest('hex');
    const items: CustomerLedgerImportItemDto[] = [];
    for (const row of dto.rows) {
      const rowKey = `customer-ledger:${digest}:${row.rowNumber}`;
      const item = await this.mutations.run(mutation('CUSTOMER_LEDGER_IMPORT_ROW', { mode: dto.mode, row }, rowKey), async tx => {
        const warnings = normalizeComplaintFields(row.fields).warnings;
        if (dto.mode === 'CANCEL') return this.receipt(row, 'CANCELLED');
        if (row.action === 'SKIP' || (row.action === 'ADD' && dto.mode === 'SKIP_ERRORS' && warnings.some(w => ['INVALID_VALUE','BEFORE_PRODUCTION'].includes(w.code)))) return this.receipt(row, 'SKIPPED');
        await tx.$executeRaw`SAVEPOINT customer_ledger_import_row`;
        try {
          const update = { fields: row.fields, customerId: row.customerId, qualityEngineerAssignmentId: row.qualityEngineerAssignmentId, expectedVersion: row.expectedVersion! };
          const prepared = row.action === 'SUPPLEMENT' ? await this.prepareUpdate(tx, actor, row.targetId!, update, true, traceId) : undefined;
          if (prepared && dto.mode === 'SKIP_ERRORS' && prepared.facts.warnings.some(w => ['INVALID_VALUE','BEFORE_PRODUCTION'].includes(w.code))) {
            // Target checks can reconcile responsibility; a skipped row must retain every original fact.
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT customer_ledger_import_row`;
            await tx.$executeRaw`RELEASE SAVEPOINT customer_ledger_import_row`;
            return { ...this.receipt(row, 'SKIPPED'), warnings: prepared.facts.warnings };
          }
          const record = row.action === 'ADD' ? await this.createRow(tx, actor, row, traceId, true)
            : await this.updateRow(tx, actor, row.targetId!, update, traceId, true, prepared);
          await tx.$executeRaw`RELEASE SAVEPOINT customer_ledger_import_row`;
          return this.receipt(row, row.action === 'ADD' ? 'CREATED' : 'SUPPLEMENTED', record);
        } catch (error) {
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT customer_ledger_import_row`;
          await tx.$executeRaw`RELEASE SAVEPOINT customer_ledger_import_row`;
          // Database/audit failures roll back the current row; a retry replays prior successful receipts.
          if (!(error instanceof HttpException) || ![400,403,404,409].includes(error.getStatus())) throw error;
          return this.receipt(row, 'FAILED', null, (error.getResponse() as { code: string }).code);
        }
      }, async tx => {
        await authorize(tx);
        // Fresh row failures remain receipts; replay must recheck the target before exposing an old success.
        if (row.action === 'SUPPLEMENT') {
          const receipt = await tx.adminMutation.findUnique({ where: { actorUserId_organizationId_key: { actorUserId: actor.id, organizationId, key: rowKey } }, select: { response: true } });
          if ((receipt?.response as { value?: CustomerLedgerImportItemDto } | undefined)?.value?.outcome === 'SUPPLEMENTED') await this.readCase(tx, actor, row.targetId!, 'update');
        }
      });
      items.push(item);
    }
    return this.result(items);
  }
}
