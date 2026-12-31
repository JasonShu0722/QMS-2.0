import { businessPeople, businessPerson } from '../../common/security/business-person.js';
import { analysisReferences, materialSync, type SharedMaterialPatch } from '../../common/material-sync.js';
import { HttpException, Injectable, Optional } from '@nestjs/common';
import { isISO8601 } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { Prisma, ProcessDefectDispositionPlan, type ProcessDefect } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { ControlledValidationException } from '../../common/contracts/controlled-validation.exception.js';
import { AdminMutationService, adminPermissions, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { employeeNumberMask } from '../../common/security/employee-number.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { featurePredicate } from '../workflow/workflow-access-policy.js';
import { effectivePositionAssignmentWhere } from '../../common/security/effective-role-grants.js';
import type { SupplierCollaborationProjection } from '../../common/eight-d/supplier-collaboration.types.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { administrativeUserDisplayName } from '../identity/administrative-identity-read-model.js';
import { MaterialMasterService } from '../material-master/material-master.service.js';
import type { DomainSourceRecord, DomainSourceReference } from '../problem-index/domain-source-issue.service.js';
import { COMPONENT_PROJECT_STAGES } from '../platform-configuration/component-project.dto.js';
import { ComponentProjectService } from '../platform-configuration/component-project.service.js';
import { SupplierQualityService, supplierProfileIdentityForReference } from '../supplier-quality/supplier-quality.service.js';
import type { SupplierCopyProjection, SupplierCopySource } from '../../common/eight-d/supplier-copy.types.js';
import { isProcessFactoryCode, PROCESS_FACTORY_CODES, processDefectRequiredIssues, processDefectShift } from './process-defect-registration.policy.js';
import { ProcessDefectCompletionService, processProjectSnapshot } from './process-defect-completion.service.js';
import { processDeletionProblemReferences } from '../problem-index/process-deletion-references.read-model.js';
import { processDeletionSelectionReferences } from '../new-product-quality/process-deletion-references.read-model.js';
import { processDeletionCopyReferences } from '../supplier-eight-d-source/process-deletion-references.read-model.js';
import { ProblemDomainRegistry } from '../problem-index/problem-domain-registry.js';
import type { BulkMaintainProcessDefectsDto } from './process-quality.dto.js';
import { ProcessLedgerWorkflowConfigurationService } from './process-ledger-workflow-configuration.service.js';
import { appendProcessChanges, processUpdateDetail, type ProcessUpdateDetail, processDefectChanges, processDefectUpdateRecords, recordProcessDefectUpdate, type ProcessDefectUpdateField } from './process-defect-update-records.js';

type DeletionSelection = { defectId: string; expectedVersion: number };

export const PROCESS_RESPONSIBILITY_CATEGORIES = ['MATERIAL', 'OPERATION', 'EQUIPMENT', 'PROCESS', 'DESIGN', 'FALSE_POSITIVE'] as const;
export const PROCESS_MATERIAL_VERIFICATIONS = ['UNREVIEWED', 'CONFIRMED_DEFECT', 'NOT_MATERIAL', 'NEGOTIATED', 'RETURN_ANALYSIS'] as const;
export const PROCESS_DISPOSITION_PLANS = Object.values(ProcessDefectDispositionPlan);
const PROCESS_LEDGER_BOARD_FIELDS = {
  ANALYSIS: ['analysisProgress'],
  RESPONSIBILITY: ['responsibilityCategory', 'materials', 'removedMaterialIds'],
  DISPOSITION: ['dispositionPlan', 'dispositionProgress', 'dispositionCompletedAt'],
  CLOSURE: ['status', 'reason'],
  MATERIAL_REVIEW: ['reviews'],
} as const;
export const PROCESS_LEDGER_BOARDS = Object.keys(PROCESS_LEDGER_BOARD_FIELDS) as ProcessLedgerBoard[];
export const PROCESS_LEDGER_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
export const PROCESS_DEFECT_LEDGER_MAX_ROWS = 1000;
export type ProcessDispositionPlan = ProcessDefectDispositionPlan;
export type ProcessLedgerBoard = keyof typeof PROCESS_LEDGER_BOARD_FIELDS;
type ConfiguredLedgerBoard = Exclude<ProcessLedgerBoard, 'MATERIAL_REVIEW'> | 'REGISTRATION';
export type ProcessMaterialVerification = (typeof PROCESS_MATERIAL_VERIFICATIONS)[number];
export type ProcessLedgerStatus = 'FOLLOWING' | 'CLOSED';
export type ProcessResponsibilityCategory = (typeof PROCESS_RESPONSIBILITY_CATEGORIES)[number];
export type ProcessExternalSourceSystem = 'MES' | 'IMS';
export type ProcessIngestionStatus = 'PENDING_VERIFICATION';

// A future verified adapter may map an external payload to these fields. No live client is registered.
export interface ProcessDefectSourceAdapter<ExternalRecord> {
  readonly system: ProcessExternalSourceSystem;
  map(record: ExternalRecord): ProcessDefectInput & { externalSourceSystem: ProcessExternalSourceSystem; externalRecordKey: string; sourceObservedAt: Date };
}

export interface ProcessDefectInput {
  confirmMaterialSync?: boolean;
  factoryCode?: string | null;
  defectTypeCode?: string | null;
  description?: string;
  defectQuantity?: number | null;
  occurredAt?: Date | null;
  batchCode?: string | null;
  workOrderCode?: string | null;
  operationCode?: string | null;
  lineCode?: string | null;
  lineName?: string | null;
  operationName?: string | null;
  projectCode?: string | null;
  productCode?: string | null;
  materialCode?: string | null;
  supplierOrganizationId?: string | null;
  responsibilityCategory?: ProcessResponsibilityCategory | null;
  traceCode?: string | null;
  analysisProgress?: string | null;
  materials?: ProcessDefectMaterialInput[];
  externalSourceSystem?: ProcessExternalSourceSystem | null;
  externalRecordKey?: string | null;
  sourceObservedAt?: Date | null;
}

export interface ProcessDefectMaterialInput {
  failureLocation?: string | null;
  failureQuantity?: number;
  pcbaNumber?: string | null;
  pcbaConfirmed?: boolean;
  id?: string;
  materialCode?: string | null;
  materialName?: string | null;
  supplierOrganizationId?: string | null;
  supplierProfileId?: string | null;
  manufacturer?: string | null;
  materialBatch?: string | null;
  sqeUserId?: string | null;
  notes?: string | null;
}

export interface ProcessDefectMaterial extends Omit<Required<ProcessDefectMaterialInput>, 'id' | 'manufacturer'> {
  id: string;
  manufacturer?: string | null;
  organizationId: string;
  defectId: string;
  position: number;
  sqeName?: string | null;
  verification: ProcessMaterialVerification;
  verificationNotes: string | null;
  verifiedById: string | null;
  verifiedAt: Date | null;
  verificationHistory: ProcessMaterialVerificationHistory[];
}

export interface ProcessMaterialVerificationHistory {
  id: string;
  materialItemId: string;
  verification: Exclude<ProcessMaterialVerification, 'UNREVIEWED'>;
  verificationNotes: string | null;
  actorUserId: string;
  recordedAt: Date;
  defectVersion: number;
  materialSnapshot: ProcessDefectMaterialInput;
}

export interface ProcessLedgerHistory {
  id: string;
  fromStatus: ProcessLedgerStatus;
  toStatus: ProcessLedgerStatus;
  actorUserId: string;
  reason: string | null;
  recordedAt: Date;
  defectVersion: number;
}

type ProcessClassificationHistory = {
  id: string;
  previousCategory: ProcessResponsibilityCategory | null;
  category: ProcessResponsibilityCategory | null;
  actorUserId: string;
  recordedAt: Date;
  defectVersion: number;
};

function appendToGroup<Value>(groups: Map<string, Value[]>, key: string, value: Value) {
  const items = groups.get(key);
  if (items) items.push(value);
  else groups.set(key, [value]);
}

function groupByDefect<Value extends { defectId: string }>(rows: Value[]) {
  const groups = new Map<string, Omit<Value, 'defectId'>[]>();
  for (const { defectId, ...row } of rows) appendToGroup(groups, defectId, row);
  return groups;
}

export interface ProcessDefectQuery {
  projection?: 'summary';
  page: number;
  pageSize: number;
  search?: string;
  defectTypeCode?: string;
  batchCode?: string;
  workOrderCode?: string;
  operationCode?: string;
  lineCode?: string;
  projectCode?: string;
  productCode?: string;
  materialCode?: string;
  responsibilityCategory?: ProcessResponsibilityCategory;
  ledgerStatus?: ProcessLedgerStatus;
  traceCode?: string;
  includeArchived?: boolean;
  pendingCompletion?: boolean;
  pendingConfiguration?: boolean;
  filters?: string;
  occurredFrom?: string;
  occurredTo?: string;
}

export const PROCESS_FILTER_FIELDS = {
  description: 'text', defectTypeCode: 'text', batchCode: 'text', workOrderCode: 'text', operationCode: 'text', lineCode: 'text',
  projectCode: 'text', productCode: 'text', materialCode: 'text', traceCode: 'text', lineName: 'text', operationName: 'text',
  operationSector: 'text', productCategory: 'text', productSubcategory: 'text', occurredAt: 'date', defectQuantity: 'number', shift: 'enum', projectStage: 'enum',
  ledgerStatus: 'enum', responsibilityCategory: 'enum', pendingCompletion: 'boolean', pendingConfiguration: 'boolean', factoryCode: 'enum',
  registeredByName: 'text', firstMaterialCode: 'text', manualProjectCode: 'text', batchOrWorkOrder: 'text',
  analysisProgress: 'text', dispositionPlan: 'enum', dispositionProgress: 'text', dispositionCompletedAt: 'date',
} as const;
type ProcessFilterField = keyof typeof PROCESS_FILTER_FIELDS;
type ProcessFilterType = (typeof PROCESS_FILTER_FIELDS)[ProcessFilterField];
type ProcessFilterOperator = 'CONTAINS' | 'NOT_CONTAINS' | 'EQ' | 'NE' | 'EMPTY' | 'NOT_EMPTY' | 'BEFORE' | 'AFTER' | 'GT' | 'GTE' | 'LT' | 'LTE';
type ProcessFilter = { field: ProcessFilterField; operator: ProcessFilterOperator; value?: unknown };
type ProcessFilterSet = { logic: 'ALL' | 'ANY'; items: ProcessFilter[] };
export const PROCESS_FILTER_OPERATORS: Record<ProcessFilterType, readonly ProcessFilterOperator[]> = {
  text: ['CONTAINS', 'NOT_CONTAINS', 'EQ', 'NE', 'EMPTY', 'NOT_EMPTY'],
  date: ['EQ', 'NE', 'BEFORE', 'AFTER', 'EMPTY', 'NOT_EMPTY'],
  enum: ['EQ', 'NE', 'EMPTY', 'NOT_EMPTY'],
  number: ['EQ', 'NE', 'GT', 'GTE', 'LT', 'LTE', 'EMPTY', 'NOT_EMPTY'],
  boolean: ['EQ'],
};
const PROCESS_FILTER_ENUMS: Partial<Record<ProcessFilterField, readonly string[]>> = {
  shift: ['DAY', 'NIGHT'], projectStage: COMPONENT_PROJECT_STAGES, ledgerStatus: ['FOLLOWING', 'CLOSED'],
  responsibilityCategory: PROCESS_RESPONSIBILITY_CATEGORIES, factoryCode: PROCESS_FACTORY_CODES, dispositionPlan: PROCESS_DISPOSITION_PLANS,
};

function reject(code: string, status: number): never {
  throw new HttpException({ code, message: code }, status);
}

function rejectFactory(code: 'PROCESS_DEFECT_INPUT_INVALID' | 'PROCESS_DEFECT_DERIVED_FIELD_READ_ONLY'): never {
  throw new ControlledValidationException(code, [{ path: 'factoryCode', message: '' }]);
}

function required(value: string, maximum: number): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || trimmed.length > maximum) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  return trimmed;
}

function optional(value: string | null | undefined, maximum: number): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  return !value.trim() ? null : required(value, maximum);
}

function uuid(value: string): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  return value.toLowerCase();
}

function version(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  return value;
}

export function processLedgerBoardPermission(board: unknown) {
  if (board === 'CLOSURE') return 'process-quality:defects:close';
  if (board === 'MATERIAL_REVIEW') return 'process-quality:defects:read';
  return 'process-quality:defects:write';
}

export function processDefectWriteBoards(input: ProcessDefectInput & { organizationId?: string; expectedVersion?: number }, operation: 'create' | 'update') {
  const fields = Object.entries(input).filter(([, value]) => value !== undefined).map(([field]) => field);
  const responsibilityFields = ['responsibilityCategory', 'materials', 'materialCode', 'supplierOrganizationId'];
  const nonRegistration = [...responsibilityFields, 'analysisProgress', 'organizationId', 'expectedVersion', 'confirmMaterialSync'];
  const boards: ConfiguredLedgerBoard[] = [];
  if (operation === 'create' || fields.some(field => !nonRegistration.includes(field))) boards.push('REGISTRATION');
  if (input.analysisProgress !== undefined) boards.push('ANALYSIS');
  if (responsibilityFields.some(field => fields.includes(field) && !(operation === 'create' && field === 'materials' && input.materials?.length === 0))) boards.push('RESPONSIBILITY');
  return boards;
}

type ProcessMaterialReviewInput = {
  materialId: string;
  verification: Exclude<ProcessMaterialVerification, 'UNREVIEWED'>;
  verificationNotes?: string | null;
};

function materialReview(input: ProcessMaterialReviewInput): ProcessMaterialReviewInput {
  if (!(PROCESS_MATERIAL_VERIFICATIONS.slice(1) as readonly string[]).includes(input.verification)) reject('PROCESS_DEFECT_VERIFICATION_INVALID', 400);
  return { materialId: uuid(input.materialId), verification: input.verification,
    verificationNotes: input.verificationNotes === undefined ? undefined : optional(input.verificationNotes, 2000) };
}

function dispositionTime(value: string | null): Date | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !PROCESS_LEDGER_TIMESTAMP.test(value) || !isISO8601(value, { strict: true, strictSeparator: true })) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  return date;
}

export const PROCESS_FILTER_MAX_LENGTH = 12000;
export const PROCESS_FILTER_MAX_ITEMS = 10;

function parseProcessFilters(raw: string | undefined): ProcessFilterSet | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || raw.length > PROCESS_FILTER_MAX_LENGTH) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { reject('PROCESS_DEFECT_FILTER_INVALID', 400); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
  const input = parsed as Record<string, unknown>;
  if (Object.keys(input).some(key => !['logic', 'items'].includes(key))) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
  if ((input.logic !== 'ALL' && input.logic !== 'ANY') || !Array.isArray(input.items) || input.items.length < 1 || input.items.length > PROCESS_FILTER_MAX_ITEMS) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
  const items = input.items.map((value): ProcessFilter => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
    const item = value as Record<string, unknown>;
    if (Object.keys(item).some(key => !['field', 'operator', 'value'].includes(key)) || typeof item.field !== 'string' || typeof item.operator !== 'string') reject('PROCESS_DEFECT_FILTER_INVALID', 400);
    const field = item.field as ProcessFilterField;
    const operator = item.operator as ProcessFilterOperator;
    if (!Object.hasOwn(PROCESS_FILTER_FIELDS, field)) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
    const type = PROCESS_FILTER_FIELDS[field];
    if (!PROCESS_FILTER_OPERATORS[type].includes(operator)) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
    const hasValue = Object.hasOwn(item, 'value');
    if (['EMPTY', 'NOT_EMPTY'].includes(operator) ? hasValue : !hasValue) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
    if (hasValue) {
      const valueType = typeof item.value;
      if (type === 'text' && (typeof item.value !== 'string' || !item.value.trim() || item.value.length > 200 || item.value.includes('\0'))) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
      if (type === 'number' && (valueType !== 'number' || !Number.isSafeInteger(item.value) || (item.value as number) < -2147483648 || (item.value as number) > 2147483647)) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
      if (type === 'boolean' && valueType !== 'boolean') reject('PROCESS_DEFECT_FILTER_INVALID', 400);
      if (type === 'enum' && (valueType !== 'string' || !PROCESS_FILTER_ENUMS[field]?.includes(item.value as string))) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
      if (type === 'date' && (valueType !== 'string' || !validProcessDate(item.value as string))) reject('PROCESS_DEFECT_FILTER_INVALID', 400);
    }
    return { field, operator, ...(hasValue ? { value: item.value } : {}) };
  });
  return { logic: input.logic, items };
}

function validProcessDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (/^\d{4}-\d\d-\d\d$/.test(value)) { const [year, month, day] = value.split('-').map(Number); const date = new Date(Date.UTC(year!, month! - 1, day!)); return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day; }
  return /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    && isISO8601(value, { strict: true }) && Number.isFinite(Date.parse(value));
}

function processDateValue(value: string, boundary: 'start' | 'end' = 'start') {
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return new Date(`${value}T${boundary === 'end' ? '23:59:59.999' : '00:00:00'}+08:00`);
  return new Date(value);
}

const FILTER_COMPARISONS = { EQ: '=', NE: '<>', BEFORE: '<', AFTER: '>', GT: '>', GTE: '>=', LT: '<', LTE: '<=' } as const;

function materialExists(predicate: Prisma.Sql) {
  return Prisma.sql`EXISTS (SELECT 1 FROM process_defect_material_items mi WHERE mi.organization_id = d.organization_id AND mi.defect_id = d.id AND mi.removed_at IS NULL AND ${predicate})`;
}

function filterComparison(column: Prisma.Sql, type: ProcessFilterType, operator: ProcessFilterOperator, value: unknown): Prisma.Sql {
  if (operator === 'EMPTY') return Prisma.sql`${column} IS NULL`;
  if (operator === 'NOT_EMPTY') return Prisma.sql`${column} IS NOT NULL`;
  if (operator === 'CONTAINS' || operator === 'NOT_CONTAINS') {
    const pattern = `%${(value as string).replace(/[\\%_]/g, '\\$&')}%`;
    return Prisma.sql`${column} ${Prisma.raw(operator === 'CONTAINS' ? 'ILIKE' : 'NOT ILIKE')} ${pattern} ESCAPE '\\'`;
  }
  const comparison = Prisma.raw(FILTER_COMPARISONS[operator]);
  if (type === 'date' && /^\d{4}-\d\d-\d\d$/.test(value as string)) {
    const start = processDateValue(value as string);
    if (operator === 'EQ') return Prisma.sql`${column} >= ${start} AND ${column} < ${new Date(start.getTime() + 86400000)}`;
    if (operator === 'NE') return Prisma.sql`(${column} < ${start} OR ${column} >= ${new Date(start.getTime() + 86400000)})`;
    if (operator === 'BEFORE') return Prisma.sql`${column} < ${start}`;
    if (operator === 'AFTER') return Prisma.sql`${column} >= ${new Date(start.getTime() + 86400000)}`;
  }
  if (type === 'text') return Prisma.sql`LOWER(${column}) ${comparison} LOWER(${value})`;
  return Prisma.sql`${column} ${comparison} ${type === 'date' ? processDateValue(value as string) : value}`;
}

function firstMaterialFilter(operator: ProcessFilterOperator, value: unknown, canReadSuppliers: boolean): Prisma.Sql {
  const supplier = canReadSuppliers ? supplierProfileIdentityForReference(
    Prisma.sql`d.organization_id`, Prisma.sql`mi.supplier_profile_id`, Prisma.sql`mi.supplier_organization_id`,
  ) : undefined;
  const candidates = [Prisma.sql`mi.material_code`, ...(supplier?.columns ?? [])];
  const nonEmpty = candidates.map(column => Prisma.sql`NULLIF(${column}, '')`);
  const present = Prisma.sql`COALESCE(${Prisma.join(nonEmpty)}) IS NOT NULL`;
  const matchingOperator = operator === 'NE' ? 'EQ' : operator === 'NOT_CONTAINS' ? 'CONTAINS' : operator;
  const matching = Prisma.sql`COALESCE((${Prisma.join(nonEmpty.map(column => filterComparison(column, 'text', matchingOperator, value)), ' OR ')}), false)`;
  const condition = operator === 'EMPTY' ? Prisma.sql`NOT (${present})` : operator === 'NOT_EMPTY' ? present
    : matchingOperator !== operator ? Prisma.sql`${present} AND NOT ${matching}` : matching;
  return Prisma.sql`COALESCE((SELECT ${condition} FROM (
    SELECT material_code, supplier_profile_id, supplier_organization_id FROM process_defect_material_items
    WHERE organization_id = d.organization_id AND defect_id = d.id AND removed_at IS NULL ORDER BY position, id LIMIT 1
  ) mi ${supplier?.join ?? Prisma.empty}), ${operator === 'EMPTY'})`;
}

function processFilterPredicate({ field, operator, value }: ProcessFilter, canReadSuppliers: boolean): Prisma.Sql {
  if (field === 'materialCode') {
    const material = Prisma.sql`NULLIF(mi.material_code, '')`;
    const present = materialExists(Prisma.sql`${material} IS NOT NULL`);
    if (operator === 'EMPTY') return Prisma.sql`NOT ${present}`;
    if (operator === 'NOT_EMPTY') return present;
    if (operator === 'NE' || operator === 'NOT_CONTAINS') {
      const matching = materialExists(filterComparison(material, 'text', operator === 'NE' ? 'EQ' : 'CONTAINS', value));
      return Prisma.sql`(${present} AND NOT ${matching})`;
    }
    return materialExists(filterComparison(material, 'text', operator, value));
  }
  if (field === 'firstMaterialCode') return firstMaterialFilter(operator, value, canReadSuppliers);
  const type = PROCESS_FILTER_FIELDS[field];
  const projections: Partial<Record<ProcessFilterField, Prisma.Sql>> = {
    projectStage: Prisma.sql`d.project_snapshot #>> '{project,stage}'`,
    projectCode: Prisma.sql`d.project_snapshot #>> '{project,code}'`,
    manualProjectCode: Prisma.sql`d.project_code`,
    registeredByName: Prisma.sql`CASE WHEN d.source_kind = 'IMS' THEN '自动' ELSE ${administrativeUserDisplayName(Prisma.sql`d.created_by_id`)} END`,
    batchOrWorkOrder: Prisma.sql`CONCAT_WS(' / ', NULLIF(d.batch_code, ''), NULLIF(d.work_order_code, ''))`,
    dispositionPlan: Prisma.sql`d.disposition_plan::text`,
  };
  const column = projections[field] ?? Prisma.sql`d.${Prisma.raw(field.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`))}`;
  return filterComparison(type === 'text' || type === 'enum' ? Prisma.sql`NULLIF(${column}, '')` : column, type, operator, value);
}

export function normalizeProcessDefectFacts(input: ProcessDefectInput, mode: 'MANUAL' | 'UPDATE' | 'IMS' = 'UPDATE') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  const factoryCode = isProcessFactoryCode(input.factoryCode) ? input.factoryCode : null;
  if (factoryCode === null && (mode === 'MANUAL' || (mode === 'UPDATE' && input.factoryCode != null))) rejectFactory('PROCESS_DEFECT_INPUT_INVALID');
  if (input.defectQuantity != null && (!Number.isSafeInteger(input.defectQuantity) || input.defectQuantity < 1 || input.defectQuantity > 2147483647)) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  if (input.occurredAt != null && (!(input.occurredAt instanceof Date) || Number.isNaN(input.occurredAt.getTime()))) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  if (input.responsibilityCategory != null && !PROCESS_RESPONSIBILITY_CATEGORIES.includes(input.responsibilityCategory)) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 10000)) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
  const { externalSourceSystem, externalRecordKey, sourceObservedAt } = input;
  if ((mode === 'MANUAL' || mode !== 'IMS' && externalSourceSystem !== 'IMS') && [externalSourceSystem, externalRecordKey, sourceObservedAt].some(value => value != null) &&
    (!['MES', 'IMS'].includes(externalSourceSystem ?? '') || typeof externalRecordKey !== 'string' || !externalRecordKey.trim() || !(sourceObservedAt instanceof Date) || Number.isNaN(sourceObservedAt.getTime()))) reject('PROCESS_DEFECT_EXTERNAL_IDENTITY_INVALID', 400);
  const facts = {
    factoryCode,
    defectTypeCode: optional(input.defectTypeCode, 64)?.toUpperCase() ?? null, description: input.description?.trim() ?? '',
    defectQuantity: mode === 'IMS' ? 1 : input.defectQuantity === undefined && mode === 'MANUAL' ? 1 : input.defectQuantity ?? null, occurredAt: input.occurredAt ?? null,
    batchCode: optional(input.batchCode, 100), workOrderCode: optional(input.workOrderCode, 100), operationCode: optional(input.operationCode, 100), lineCode: optional(input.lineCode, 100),
    projectCode: optional(input.projectCode, 100), productCode: optional(input.productCode, 100), traceCode: optional(input.traceCode, 200), analysisProgress: optional(input.analysisProgress, 10000),
    lineName: optional(input.lineName, 200), operationName: optional(input.operationName, 200), shift: processDefectShift(input.occurredAt ?? null),
    responsibilityCategory: input.responsibilityCategory ?? null,
    externalSourceSystem: externalSourceSystem ?? null, externalRecordKey: optional(externalRecordKey, 200), sourceObservedAt: sourceObservedAt ?? null,
  };
  if (mode === 'MANUAL' && (processDefectRequiredIssues(facts).length || facts.defectQuantity === null)) reject('PROCESS_DEFECT_REQUIRED_FACTS_MISSING', 400);
  return facts;
}

const materialUpdateFields = ['materialCode', 'materialName', 'supplierOrganizationId', 'supplierProfileId', 'manufacturer', 'materialBatch', 'sqeUserId', 'notes', 'failureLocation', 'failureQuantity', 'pcbaNumber', 'pcbaConfirmed'] as const;
const materialFields = ['id', ...materialUpdateFields] as const;
const registrationUpdateFields = ['defectTypeCode', 'description', 'defectQuantity', 'occurredAt', 'factoryCode', 'shift', 'batchCode', 'workOrderCode',
  'operationCode', 'operationName', 'lineCode', 'lineName', 'projectCode', 'productCode', 'traceCode', 'externalRecordKey', 'analysisProgress', 'responsibilityCategory'] as const;
const boardUpdateFields = ['analysisProgress', 'responsibilityCategory', 'dispositionPlan', 'dispositionProgress', 'dispositionCompletedAt'] as const;

export function normalizeProcessDefectMaterials(items: ProcessDefectMaterialInput[], keepIdentified = false) {
  if (!Array.isArray(items) || items.length > 100) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
  const normalized = items.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !(materialFields as readonly string[]).includes(key))) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
    if (item.failureQuantity !== undefined && (!Number.isInteger(item.failureQuantity) || item.failureQuantity < 1 || item.failureQuantity > 2147483647)
      || item.pcbaConfirmed !== undefined && typeof item.pcbaConfirmed !== 'boolean') reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
    const row = {
      failureLocation: optional(item.failureLocation, 100), failureQuantity: item.failureQuantity ?? 1,
      pcbaNumber: item.pcbaNumber === undefined && !item.id ? undefined : optional(item.pcbaNumber, 200), pcbaConfirmed: item.pcbaConfirmed ?? false,
      ...(item.id === undefined ? {} : { id: uuid(item.id) }), materialCode: optional(item.materialCode, 100), materialName: optional(item.materialName, 200),
      supplierOrganizationId: item.supplierOrganizationId == null ? null : uuid(item.supplierOrganizationId), supplierProfileId: item.supplierProfileId == null ? null : uuid(item.supplierProfileId),
      ...(item.manufacturer === undefined ? {} : { manufacturer: optional(item.manufacturer, 240) }),
      materialBatch: optional(item.materialBatch, 100), sqeUserId: item.sqeUserId == null ? null : uuid(item.sqeUserId), notes: optional(item.notes, 2000),
    };
    return row;
  }).filter(item => (keepIdentified && item.id) || Object.entries(item).some(([key, value]) => !['id', 'failureQuantity', 'pcbaConfirmed'].includes(key) && value != null));
  const ids = normalized.flatMap(item => item.id ? [item.id] : []);
  if (new Set(ids).size !== ids.length) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
  return normalized;
}

export function processMaterialIdentityChanged(previous: ProcessDefectMaterialInput, next: ProcessDefectMaterialInput): boolean {
  const previousOrganization = previous.supplierOrganizationId?.toLowerCase() ?? null;
  const nextOrganization = next.supplierOrganizationId?.toLowerCase() ?? null;
  const previousProfile = previous.supplierProfileId?.toLowerCase() ?? null;
  const nextProfile = next.supplierProfileId?.toLowerCase() ?? null;
  // A shared profile bridges a missing organization mapping; never compare IDs across fields.
  const sameSupplier = previousOrganization && nextOrganization ? previousOrganization === nextOrganization
    : previousProfile && nextProfile ? previousProfile === nextProfile
    : previousOrganization === nextOrganization && previousProfile === nextProfile;
  return (['materialCode', 'materialName', 'materialBatch'] as const).some(field => (previous[field] ?? null) !== (next[field] ?? null))
    || !sameSupplier;
}

const materialColumns = Prisma.sql`id, organization_id AS "organizationId", defect_id AS "defectId", position, material_code AS "materialCode", material_name AS "materialName",
  supplier_organization_id AS "supplierOrganizationId", supplier_profile_id AS "supplierProfileId", manufacturer AS "storedManufacturer", material_batch AS "materialBatch", sqe_user_id AS "sqeUserId", notes,
  failure_location AS "failureLocation", failure_quantity AS "failureQuantity", pcba_number AS "pcbaNumber", pcba_confirmed AS "pcbaConfirmed",
  (SELECT NULLIF(BTRIM(person.full_name), '') FROM users person WHERE person.id = sqe_user_id AND person.organization_id = process_defect_material_items.organization_id
    AND person.status = 'ACTIVE' AND person.deleted_at IS NULL) AS "sqeName",
  verification, verification_notes AS "verificationNotes", verified_by_id AS "verifiedById", verified_at AS "verifiedAt"`;

@Injectable()
export class ProcessDefectLedgerService {
  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService, private readonly audit: AuditLogService,
    @Optional() private readonly projects?: ComponentProjectService, @Optional() private readonly suppliers?: SupplierQualityService,
    @Optional() private readonly completion?: ProcessDefectCompletionService, @Optional() private readonly readRegistry?: ProblemDomainRegistry,
    @Optional() private readonly workflowConfiguration: ProcessLedgerWorkflowConfigurationService = new ProcessLedgerWorkflowConfigurationService(prisma, mutations, audit),
    @Optional() private readonly materialMaster?: MaterialMasterService) {}

  private scope(actor: AdminActor): string {
    if (actor.accountType !== 'INTERNAL') reject('ORGANIZATION_SCOPE_DENIED', 403);
    return actor.scopeOrganizationId ?? actor.organizationId;
  }

  async createDefectType(actor: AdminActor, input: { code: string; name: string }, traceId: string, key?: string) {
    const organizationId = this.scope(actor);
    const code = required(input.code, 64).toUpperCase();
    const name = required(input.name, 200);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'PROCESS_DEFECT_TYPE_CREATED', payload: { code, name }, permission: 'process-quality:defects:write', authentication: 'active' }, async (tx) => {
      const type = await tx.processDefectType.create({ data: { organizationId, code, name, createdById: actor.id } });
      await this.audit.record({ organizationId, actorUserId: actor.id, action: 'PROCESS_DEFECT_TYPE_CREATED', resourceType: 'ProcessDefectType', resourceId: type.id, outcome: 'SUCCESS', traceId }, tx);
      return type;
    });
  }

  async defectTypes(actor: AdminActor) {
    const organizationId = this.scope(actor);
    return this.prisma.$transaction(async (tx) => {
      await assertAdminAccess(tx, actor, organizationId, 'process-quality:defects:read');
      return tx.processDefectType.findMany({ where: { organizationId, active: true }, orderBy: { code: 'asc' } });
    });
  }

  async updateDefectType(actor: AdminActor, id: string, input: { expectedVersion: number; name: string; active: boolean }, traceId: string, key?: string) {
    const organizationId = this.scope(actor);
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1 || typeof input.active !== 'boolean') reject('PROCESS_DEFECT_INPUT_INVALID', 400);
    const name = required(input.name, 200);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'PROCESS_DEFECT_TYPE_UPDATED', payload: { id, expectedVersion: input.expectedVersion, name, active: input.active }, permission: 'process-quality:defects:write', authentication: 'active' }, async (tx) => {
      const changed = await tx.processDefectType.updateMany({ where: { id, organizationId, version: input.expectedVersion }, data: { name, active: input.active, version: { increment: 1 } } });
      if (changed.count !== 1) reject('CONCURRENCY_CONFLICT', 409);
      const type = await tx.processDefectType.findUniqueOrThrow({ where: { id } });
      await this.audit.record({ organizationId, actorUserId: actor.id, action: 'PROCESS_DEFECT_TYPE_UPDATED', resourceType: 'ProcessDefectType', resourceId: id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: type.version } }, tx);
      return type;
    }, async (tx) => {
      if (!(await tx.processDefectType.findFirst({ where: { id, organizationId } }))) reject('PROCESS_DEFECT_TYPE_NOT_FOUND', 404);
    });
  }

  async create(actor: AdminActor, input: ProcessDefectInput, traceId: string, key?: string) {
    const organizationId = this.scope(actor);
    this.validateInputFields(input);
    const boards = processDefectWriteBoards(input, 'create');
    const facts = normalizeProcessDefectFacts(input, 'MANUAL');
    const materials = this.materialInput(input, []);
    if (materials?.some(item => item.id)) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'PROCESS_DEFECT_CREATED', payload: { ...facts, materials, occurredAt: facts.occurredAt?.toISOString() ?? null, sourceObservedAt: facts.sourceObservedAt?.toISOString() }, permission: 'process-quality:defects:write', authentication: 'active', isolationLevel: 'ReadCommitted' }, async (tx) => {
      await this.validateReferences(tx, organizationId, facts);
      const derived = await this.completionFor(tx, organizationId, facts);
      const record = await tx.processDefect.create({ data: { ...facts, ...derived, registrationVersion: 1,
        manualFields: Object.keys(input).filter(field => !['organizationId', 'externalSourceSystem', 'externalRecordKey', 'sourceObservedAt'].includes(field)),
        organizationId, createdById: actor.id, updatedById: actor.id, sourceKind: 'MANUAL', ingestionStatus: facts.externalSourceSystem ? 'PENDING_VERIFICATION' : null } });
      await ProcessDefectCompletionService.history(tx, record, null, actor.id, 'MANUAL_CREATED');
      await this.saveMaterials(tx, actor, record, materials ?? [], []);
      if (facts.externalSourceSystem && facts.externalRecordKey) {
        await tx.processDefectIngestionAudit.create({ data: { organizationId, defectId: record.id, externalSourceSystem: facts.externalSourceSystem, externalRecordKey: facts.externalRecordKey, status: 'PENDING_VERIFICATION', observedAt: facts.sourceObservedAt, recordedById: actor.id } });
      }
      await this.audit.record({ organizationId, actorUserId: actor.id, action: 'PROCESS_DEFECT_CREATED', resourceType: 'ProcessDefect', resourceId: record.id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: record.version, changedFields: 'factoryCode' } }, tx);
      return this.view(tx, await this.find(tx, organizationId, record.id));
    }, tx => this.workflowConfiguration.assertCanMaintain(tx, actor, organizationId, boards));
  }

  async update(actor: AdminActor, id: string, input: Partial<ProcessDefectInput> & { expectedVersion: number }, traceId: string, key?: string) {
    const organizationId = this.scope(actor);
    version(input.expectedVersion);
    this.validateInputFields(input);
    const boards = processDefectWriteBoards(input, 'update');
    if (!boards.length) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
    if (input.externalSourceSystem !== undefined || input.sourceObservedAt !== undefined) reject('PROCESS_DEFECT_EXTERNAL_IDENTITY_IMMUTABLE', 409);
    const { externalRecordKey: supplementIdentity, ...updateInput } = input;
    normalizeProcessDefectFacts(updateInput, 'UPDATE');
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'PROCESS_DEFECT_UPDATED', payload: { id, ...input, occurredAt: input.occurredAt === undefined ? undefined : input.occurredAt?.toISOString() ?? null }, permission: 'process-quality:defects:write', authentication: 'active', isolationLevel: 'ReadCommitted' }, async (tx) => {
      if (supplementIdentity !== undefined) {
        const identity = `${organizationId}:IMS:${required(supplementIdentity ?? '', 200)}`;
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${identity}, 0))::text`;
      }
      await this.lock(tx, organizationId, id);
      const existing = await this.find(tx, organizationId, id);
      if (existing.archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
      if (existing.sourceKind === 'IMS' && input.factoryCode !== undefined) rejectFactory('PROCESS_DEFECT_DERIVED_FIELD_READ_ONLY');
      if (input.factoryCode === null || (existing.sourceKind === 'MANUAL' && !isProcessFactoryCode(input.factoryCode ?? existing.factoryCode))) rejectFactory('PROCESS_DEFECT_INPUT_INVALID');
      if (existing.registrationVersion === 1 && input.defectQuantity === null) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
      if (supplementIdentity !== undefined) {
        if (existing.sourceKind !== 'IMS' || existing.externalRecordKey) reject('PROCESS_DEFECT_EXTERNAL_IDENTITY_IMMUTABLE', 409);
        const identity = required(supplementIdentity ?? '', 200);
        const conflict = await tx.processDefect.findFirst({ where: { organizationId, externalSourceSystem: 'IMS', externalRecordKey: identity, id: { not: id } }, select: { id: true } });
        if (conflict) reject('PROCESS_DEFECT_EXTERNAL_IDENTITY_CONFLICT', 409);
      }
      const changes = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
      const facts = normalizeProcessDefectFacts({ ...existing, responsibilityCategory: existing.responsibilityCategory as ProcessResponsibilityCategory | null, externalSourceSystem: existing.externalSourceSystem as ProcessExternalSourceSystem | null, ...changes }, 'UPDATE');
      if (facts.defectTypeCode !== existing.defectTypeCode) await this.validateReferences(tx, organizationId, facts);
      const previousMaterials = await this.materials(tx, organizationId, id);
      const materials = this.materialInput(input, previousMaterials);
      const derived = existing.registrationVersion === 1 ? await this.completionFor(tx, organizationId, facts, existing, Object.keys(changes)) : {};
      const manualFields = [...new Set([...existing.manualFields, ...Object.keys(changes).filter(field => !['expectedVersion', 'organizationId', 'confirmMaterialSync'].includes(field))])];
      const changed = await tx.processDefect.updateMany({ where: { id, organizationId, version: input.expectedVersion, archivedAt: null }, data: { ...facts, ...derived, manualFields, ...(changes.description !== undefined ? { descriptionSource: 'MANUAL' } : {}), updatedById: actor.id, version: { increment: 1 } } });
      if (changed.count !== 1) reject('CONCURRENCY_CONFLICT', 409);
      const record = await this.find(tx, organizationId, id);
      if (existing.registrationVersion === 1 || record.factoryCode !== existing.factoryCode) await ProcessDefectCompletionService.history(tx, record, existing, actor.id, 'MANUAL_UPDATED');
      const detail = processUpdateDetail();
      appendProcessChanges(detail, existing, record, processDefectChanges(existing, record, registrationUpdateFields));
      const contextChanged = existing.traceCode !== record.traceCode || existing.operationSector !== record.operationSector;
      if (materials) {
        if (contextChanged) for (const item of materials) item.pcbaConfirmed = false;
        await this.saveMaterials(tx, actor, record, materials, previousMaterials);
      }
      if (materials || contextChanged && previousMaterials.some(item => item.pcbaConfirmed)) {
        await this.materialChanges(tx, actor, record, previousMaterials, detail, traceId, input.confirmMaterialSync);
      }
      await this.classificationHistory(tx, actor, existing, record);
      await this.audit.record({ organizationId, actorUserId: actor.id, action: 'PROCESS_DEFECT_UPDATED', resourceType: 'ProcessDefect', resourceId: id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: record.version, previousResponsibilityCategory: existing.responsibilityCategory, responsibilityCategory: record.responsibilityCategory, changedFields: existing.factoryCode === record.factoryCode ? undefined : 'factoryCode' } }, tx);
      await recordProcessDefectUpdate(this.audit, tx, { organizationId, actorUserId: actor.id, resourceId: id, traceId }, detail.lines.map(line => line.field), detail);
      return this.view(tx, await this.find(tx, organizationId, id));
    }, async tx => {
      await this.workflowConfiguration.assertCanMaintain(tx, actor, organizationId, boards);
      if ((await this.find(tx, organizationId, id)).archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
    });
  }

  async archive(actor: AdminActor, id: string, expectedVersion: number, traceId: string, key?: string, reason?: string) {
    await this.deleteDefects(actor, { sources: [{ defectId: id, expectedVersion }], reason }, traceId, key);
    return this.detail(actor, id);
  }

  private deletionSources(input: { sources: DeletionSelection[]; organizationId?: string }, actor: AdminActor) {
    if (input.organizationId !== undefined && input.organizationId !== this.scope(actor)) reject('ORGANIZATION_SCOPE_DENIED', 403);
    if (!Array.isArray(input.sources) || input.sources.length < 1 || input.sources.length > PROCESS_DEFECT_LEDGER_MAX_ROWS) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
    const sources = input.sources.map(source => {
      if (!source || typeof source !== 'object') reject('PROCESS_DEFECT_INPUT_INVALID', 400);
      return { defectId: uuid(source.defectId), expectedVersion: version(source.expectedVersion) };
    }).sort((left, right) => left.defectId.localeCompare(right.defectId));
    if (new Set(sources.map(source => source.defectId)).size !== sources.length) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
    return sources;
  }

  private async deletionItems(tx: AdminTransaction, actor: AdminActor, sources: DeletionSelection[]) {
    const organizationId = this.scope(actor);
    const ids = sources.map(source => source.defectId);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM process_defects WHERE organization_id = ${organizationId}::uuid
      AND id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`);
    const records = await tx.processDefect.findMany({ where: { organizationId, id: { in: ids } }, orderBy: { id: 'asc' },
      select: { id: true, version: true, archivedAt: true, description: true } });
    if (records.length !== sources.length) reject('PROCESS_DEFECT_NOT_FOUND', 404);
    const expectedVersions = new Map(sources.map(source => [source.defectId, source.expectedVersion]));
    for (const record of records) {
      if (record.archivedAt || record.version !== expectedVersions.get(record.id)) reject('CONCURRENCY_CONFLICT', 409);
    }
    const granted = await adminPermissions(tx, actor.id, organizationId);
    const visibility = granted.includes('process-quality:issues:read') ? this.readRegistry?.visibility(actor, organizationId) : undefined;
    const problems = await processDeletionProblemReferences(tx, organizationId, ids, visibility);
    const selections = await processDeletionSelectionReferences(tx, organizationId, ids, actor);
    const copies = await processDeletionCopyReferences(tx, organizationId, ids);
    const blockersByDefect = new Map<string, { code: string; reportNumber: string | null }[]>();
    const selectedIds = new Set(ids);
    for (const problem of problems) {
      const references = new Set(problem.domainSourceLinks.map(link => link.sourceId));
      if (problem.domainCode === 'process-quality' && problem.sourceType === 'process-defect' && problem.sourceId && selectedIds.has(problem.sourceId)) {
        references.add(problem.sourceId);
      }
      for (const id of references) appendToGroup(blockersByDefect, id, { code: 'FORMAL_PROBLEM', reportNumber: problem.reportNumber });
    }
    const canReadProjects = granted.includes('new-product-quality:projects:read');
    for (const selected of selections) appendToGroup(blockersByDefect, selected.defectId, { code: 'NEW_PRODUCT_SELECTION', reportNumber: canReadProjects ? selected.projectCode : null });
    for (const copy of copies) appendToGroup(blockersByDefect, copy.defectId, { code: 'SUPPLIER_SOURCE_COPY', reportNumber: null });
    return records.map(record => {
      const blockers = blockersByDefect.get(record.id) ?? [];
      return { defectId: record.id, expectedVersion: record.version, description: record.description, blocked: blockers.length > 0, blockers };
    });
  }

  async previewDeletion(actor: AdminActor, input: { sources: DeletionSelection[]; organizationId?: string }) {
    const organizationId = this.scope(actor), sources = this.deletionSources(input, actor);
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor);
      await assertAdminAccess(tx, actor, organizationId, ['process-quality:defects:read', 'process-quality:defects:delete']);
      const items = await this.deletionItems(tx, actor, sources);
      return { items, count: items.length, canDelete: items.every(item => !item.blocked) };
    }, { isolationLevel: 'ReadCommitted' });
  }

  async deleteDefects(actor: AdminActor, input: { sources: DeletionSelection[]; reason?: string; organizationId?: string }, traceId: string, key?: string) {
    const organizationId = this.scope(actor), sources = this.deletionSources(input, actor);
    const ids = sources.map(source => source.defectId);
    const reason = input.reason === undefined ? undefined : required(input.reason, 300);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'PROCESS_DEFECTS_DELETED', payload: { sources, reason },
      permission: ['process-quality:defects:read', 'process-quality:defects:delete'], authentication: 'active', isolationLevel: 'ReadCommitted' }, async tx => {
      const items = await this.deletionItems(tx, actor, sources);
      if (items.some(item => item.blocked)) reject('PROCESS_DEFECT_DELETE_BLOCKED', 409);
      const changed = await tx.processDefect.updateMany({ where: { organizationId, id: { in: ids }, archivedAt: null },
        data: { archivedAt: new Date(), updatedById: actor.id, version: { increment: 1 }, descriptionAiStatus: 'STALE' } });
      if (changed.count !== sources.length) reject('CONCURRENCY_CONFLICT', 409);
      await this.audit.recordMany(sources.map(source => ({ organizationId, actorUserId: actor.id, action: 'PROCESS_DEFECTS_DELETED', resourceType: 'ProcessDefect', resourceId: source.defectId,
        outcome: 'SUCCESS', traceId, metadata: { deletionReason: reason, rowCount: sources.length, previousResourceVersion: source.expectedVersion, resourceVersion: source.expectedVersion + 1 } })), tx);
      return { deletedIds: ids, count: sources.length };
    }, async tx => {
      if (await tx.processDefect.count({ where: { organizationId, id: { in: ids } } }) !== ids.length) reject('PROCESS_DEFECT_NOT_FOUND', 404);
    });
  }

  async close(actor: AdminActor, id: string, input: { expectedVersion: number; reason?: string | null }, traceId: string, key?: string) {
    return this.changeStatus(actor, id, input, 'CLOSED', traceId, key);
  }

  async reopen(actor: AdminActor, id: string, input: { expectedVersion: number; reason: string }, traceId: string, key?: string) {
    required(input.reason, 2000);
    return this.changeStatus(actor, id, input, 'FOLLOWING', traceId, key);
  }

  private async changeStatus(actor: AdminActor, id: string, input: { expectedVersion: number; reason?: string | null }, status: ProcessLedgerStatus, traceId: string, key?: string) {
    const organizationId = this.scope(actor);
    version(input.expectedVersion);
    const reason = status === 'FOLLOWING' ? required(input.reason ?? '', 2000) : optional(input.reason, 2000);
    const action = status === 'CLOSED' ? 'PROCESS_DEFECT_CLOSED' : 'PROCESS_DEFECT_REOPENED';
    return this.mutations.run({ actor, organizationId, key, traceId, action, payload: { id, expectedVersion: input.expectedVersion, reason }, permission: 'process-quality:defects:close', authentication: 'active', isolationLevel: 'ReadCommitted' }, async tx => {
      await this.lock(tx, organizationId, id);
      const current = await this.find(tx, organizationId, id);
      if (current.archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
      if (current.ledgerStatus === status) reject('PROCESS_DEFECT_STATUS_CONFLICT', 409);
      const changed = await tx.processDefect.updateMany({ where: { id, organizationId, version: input.expectedVersion, archivedAt: null, ledgerStatus: current.ledgerStatus },
        data: { ...this.statusFields(actor, status), updatedById: actor.id, version: { increment: 1 } } });
      if (changed.count !== 1) reject('CONCURRENCY_CONFLICT', 409);
      await this.statusHistory(tx, actor, current, status, reason, traceId);
      return this.view(tx, await this.find(tx, organizationId, id));
    }, async tx => {
      await this.workflowConfiguration.assertCanMaintain(tx, actor, organizationId, 'CLOSURE');
      if ((await this.find(tx, organizationId, id)).archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
    });
  }

  private statusFields(actor: AdminActor, status: ProcessLedgerStatus) {
    return { ledgerStatus: status, closedAt: status === 'CLOSED' ? new Date() : null, closedById: status === 'CLOSED' ? actor.id : null };
  }

  private async statusHistory(tx: AdminTransaction, actor: AdminActor, current: ProcessDefect, status: ProcessLedgerStatus, reason: string | null, traceId: string) {
    const { organizationId, id, ledgerStatus, version } = current;
    const action = status === 'CLOSED' ? 'PROCESS_DEFECT_CLOSED' : 'PROCESS_DEFECT_REOPENED';
    await tx.$executeRaw`INSERT INTO process_defect_ledger_history (id, organization_id, defect_id, from_status, to_status, actor_user_id, reason, defect_version)
      VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${id}::uuid, ${ledgerStatus}, ${status}, ${actor.id}::uuid, ${reason}, ${version + 1})`;
    await this.audit.record({ organizationId, actorUserId: actor.id, action, resourceType: 'ProcessDefect', resourceId: id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: version + 1, status } }, tx);
    const field = status === 'CLOSED' ? 'ledgerClosed' : 'ledgerReopened';
    const detail = processUpdateDetail();
    appendProcessChanges(detail, { [field]: ledgerStatus }, { [field]: status }, [field]);
    if (reason) detail.lines.push({ field, text: '原因  ' + reason });
    await recordProcessDefectUpdate(this.audit, tx, { organizationId, actorUserId: actor.id, resourceId: id, traceId }, [field], detail);
  }

  async bulkMaintenance(actor: AdminActor, input: BulkMaintainProcessDefectsDto, traceId: string, key?: string) {
    const organizationId = this.scope(actor);
    if (uuid(input.organizationId) !== organizationId) reject('ORGANIZATION_SCOPE_DENIED', 403);
    const { board } = input;
    if (!PROCESS_LEDGER_BOARDS.includes(board) || !Array.isArray(input.sources) || input.sources.length < 1 || input.sources.length > 100) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
    const sources = input.sources.map(source => {
      if (!source || !source.fields || typeof source.fields !== 'object' || Array.isArray(source.fields)) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
      const provided = Object.entries(source.fields).filter(([, value]) => value !== undefined).map(([field]) => field);
      const allowed: readonly string[] = PROCESS_LEDGER_BOARD_FIELDS[board];
      if (source.compareOnly !== undefined && typeof source.compareOnly !== 'boolean') reject('PROCESS_DEFECT_INPUT_INVALID', 400);
      if (source.compareOnly ? board !== 'RESPONSIBILITY' || provided.length !== 0 : !provided.length || provided.some(field => !allowed.includes(field))) {
        reject('PROCESS_DEFECT_INPUT_INVALID', 400);
      }
      const removed = source.fields.removedMaterialIds;
      if (removed !== undefined && (input.sources.length !== 1 || !Array.isArray(removed) || !removed.length || removed.length > 100)) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
      const removedMaterialIds = (removed ?? []).map(uuid);
      if (new Set(removedMaterialIds).size !== removedMaterialIds.length) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
      const reviews = board === 'MATERIAL_REVIEW' ? this.normalizeReviews(source.fields.reviews) : [];
      return { defectId: uuid(source.defectId), expectedVersion: version(source.expectedVersion), fields: source.fields, reviews, removedMaterialIds,
        ...(source.compareOnly ? { compareOnly: true } : {}) };
    });
    if (new Set(sources.map(source => source.defectId)).size !== sources.length) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
    const ordered = [...sources].sort((left, right) => left.defectId.localeCompare(right.defectId));
    const targets = new Map<string, { current: ProcessDefect; materials: ProcessDefectMaterial[] }>();
    const authorize = async (tx: AdminTransaction) => {
      if (board !== 'MATERIAL_REVIEW') await this.workflowConfiguration.assertCanMaintain(tx, actor, organizationId, board);
      for (const { defectId, fields, reviews, removedMaterialIds } of ordered) {
        await this.lock(tx, organizationId, defectId);
        const current = await this.find(tx, organizationId, defectId);
        if (current.archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
        const materials = reviews.length ? await this.designatedMaterials(tx, actor, current, reviews)
          : fields.materials !== undefined || removedMaterialIds.length ? await this.materials(tx, organizationId, defectId) : [];
        if (Array.isArray(fields.materials)) {
          for (const patch of fields.materials) {
            if (patch?.id === undefined) continue;
            const materialId = uuid(patch.id);
            if (!materials.some(item => item.id === materialId)) reject('PROCESS_DEFECT_MATERIAL_NOT_FOUND', 404);
          }
        }
        targets.set(defectId, { current, materials });
      }
    };
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'PROCESS_DEFECTS_MAINTAINED', payload: { board, sources, confirmMaterialSync: input.confirmMaterialSync }, permission: processLedgerBoardPermission(board), authentication: 'active', isolationLevel: 'ReadCommitted' }, async tx => {
      const records = new Map<string, ProcessDefect>();
      for (const source of ordered) {
        if (targets.get(source.defectId)!.current.version !== source.expectedVersion) reject('CONCURRENCY_CONFLICT', 409);
      }
      for (const source of ordered) {
        const { current, materials } = targets.get(source.defectId)!;
        records.set(current.id, source.compareOnly ? current : await this.maintainSource(tx, actor, board, current, materials, source, traceId, input.confirmMaterialSync));
      }
      return { items: await this.views(tx, organizationId, sources.map(source => records.get(source.defectId)!)) };
    }, authorize);
  }

  private normalizeReviews(reviews: ProcessMaterialReviewInput[] | undefined) {
    if (!Array.isArray(reviews) || reviews.length < 1 || reviews.length > 100) reject('PROCESS_DEFECT_VERIFICATION_INVALID', 400);
    const normalized = reviews.map(review => {
      if (!review || typeof review !== 'object' || Array.isArray(review) || Object.keys(review).some(field => !['materialId', 'verification', 'verificationNotes'].includes(field))) reject('PROCESS_DEFECT_VERIFICATION_INVALID', 400);
      return materialReview(review);
    });
    if (new Set(normalized.map(review => review.materialId)).size !== normalized.length) reject('PROCESS_DEFECT_VERIFICATION_INVALID', 400);
    return normalized;
  }

  private async maintainSource(tx: AdminTransaction, actor: AdminActor, board: ProcessLedgerBoard, current: ProcessDefect, materials: ProcessDefectMaterial[],
    source: { expectedVersion: number; fields: BulkMaintainProcessDefectsDto['sources'][number]['fields']; reviews: ProcessMaterialReviewInput[]; removedMaterialIds: string[] }, traceId: string, confirmed?: boolean) {
    const { id, organizationId } = current;
    const { fields, expectedVersion, removedMaterialIds } = source;
    const data: Prisma.ProcessDefectUpdateManyMutationInput = { updatedById: actor.id, version: { increment: 1 } };
    let reason: string | null = null;
    let materialChanges: ReturnType<typeof normalizeProcessDefectMaterials> | undefined;
    let action = 'PROCESS_DEFECT_UPDATED';
    switch (board) {
      case 'ANALYSIS':
        data.analysisProgress = optional(fields.analysisProgress, 10000);
        data.manualFields = [...new Set([...current.manualFields, 'analysisProgress'])];
        action = 'PROCESS_DEFECT_ANALYSIS_UPDATED';
        break;
      case 'RESPONSIBILITY':
        if (removedMaterialIds.some(materialId => !materials.some(item => item.id === materialId))) reject('PROCESS_DEFECT_MATERIAL_NOT_FOUND', 404);
        if (fields.responsibilityCategory !== undefined) {
          if (fields.responsibilityCategory !== null && !PROCESS_RESPONSIBILITY_CATEGORIES.includes(fields.responsibilityCategory)) reject('PROCESS_DEFECT_CLASSIFICATION_INVALID', 400);
          data.responsibilityCategory = fields.responsibilityCategory;
        }
        if (fields.materials !== undefined) {
          const patches = fields.materials;
          if (!Array.isArray(patches) || !patches.length || patches.some(patch => !patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.entries(patch).some(([field, value]) => field !== 'id' && value !== undefined))) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
          materialChanges = this.materialInput({ materials: patches }, materials);
          if (!materialChanges || materialChanges.length !== patches.length || materialChanges.some(item => item.id && removedMaterialIds.includes(item.id))
            || materials.length - removedMaterialIds.length + materialChanges.filter(item => !item.id).length > 100) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
        }
        data.manualFields = [...new Set([...current.manualFields, ...Object.entries(fields).filter(([, value]) => value !== undefined).map(([field]) => field === 'removedMaterialIds' ? 'materials' : field)])];
        action = 'PROCESS_DEFECT_RESPONSIBILITY_UPDATED';
        break;
      case 'DISPOSITION':
        if (fields.dispositionPlan !== undefined) {
          if (fields.dispositionPlan !== null && !PROCESS_DISPOSITION_PLANS.includes(fields.dispositionPlan)) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
          data.dispositionPlan = fields.dispositionPlan;
        }
        if (fields.dispositionProgress !== undefined) data.dispositionProgress = optional(fields.dispositionProgress, 10000);
        if (fields.dispositionCompletedAt !== undefined) data.dispositionCompletedAt = dispositionTime(fields.dispositionCompletedAt);
        action = 'PROCESS_DEFECT_DISPOSITION_UPDATED';
        break;
      case 'CLOSURE':
        if (fields.status !== 'CLOSED' && fields.status !== 'FOLLOWING') reject('PROCESS_DEFECT_INPUT_INVALID', 400);
        if (current.ledgerStatus === fields.status) reject('PROCESS_DEFECT_STATUS_CONFLICT', 409);
        reason = fields.status === 'FOLLOWING' ? required(fields.reason ?? '', 2000) : optional(fields.reason, 2000);
        Object.assign(data, this.statusFields(actor, fields.status));
        break;
    }
    const changed = await tx.processDefect.updateMany({ where: { id, organizationId, version: expectedVersion, archivedAt: null }, data });
    if (changed.count !== 1) reject('CONCURRENCY_CONFLICT', 409);
    const record = await this.find(tx, organizationId, id);
    if (removedMaterialIds.length) await this.removeMaterials(tx, actor, record, removedMaterialIds);
    const detail = processUpdateDetail();
    appendProcessChanges(detail, current, record, processDefectChanges(current, record, boardUpdateFields));
    if (materialChanges) await this.saveMaterials(tx, actor, record, materialChanges, materials, true);
    if (materialChanges || removedMaterialIds.length) await this.materialChanges(tx, actor, record, materials, detail, traceId, confirmed);
    if (board === 'RESPONSIBILITY') await this.classificationHistory(tx, actor, current, record);
    if (board === 'DISPOSITION') {
      const { dispositionPlan, dispositionProgress, dispositionCompletedAt } = record;
      await tx.processDefectDispositionHistory.create({ data: { organizationId, defectId: id, dispositionPlan, dispositionProgress, dispositionCompletedAt, actorUserId: actor.id, defectVersion: record.version } });
    }
    if (board === 'CLOSURE') await this.statusHistory(tx, actor, current, fields.status!, reason, traceId);
    else if (board === 'MATERIAL_REVIEW') {
      const reviewUpdates: ProcessDefectUpdateField[] = [];
      for (const [index, review] of source.reviews.entries()) reviewUpdates.push(...await this.saveMaterialReview(tx, actor, record, materials[index]!, review, traceId, detail));
      await recordProcessDefectUpdate(this.audit, tx, { organizationId, actorUserId: actor.id, resourceId: id, traceId }, reviewUpdates, detail);
    } else {
      await this.audit.record({ organizationId, actorUserId: actor.id, action, resourceType: 'ProcessDefect', resourceId: id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: record.version } }, tx);
      await recordProcessDefectUpdate(this.audit, tx, { organizationId, actorUserId: actor.id, resourceId: id, traceId }, detail.lines.map(line => line.field), detail);
    }
    return record;
  }

  async classify(actor: AdminActor, input: { sources: Array<{ defectId: string; expectedVersion: number }>; responsibilityCategory: ProcessResponsibilityCategory | null }, traceId: string, key?: string) {
    const organizationId = this.scope(actor);
    if (!Array.isArray(input.sources) || input.sources.length < 1 || input.sources.length > 100 ||
      (input.responsibilityCategory !== null && !PROCESS_RESPONSIBILITY_CATEGORIES.includes(input.responsibilityCategory))) reject('PROCESS_DEFECT_CLASSIFICATION_INVALID', 400);
    const sources = input.sources.map(item => {
      if (!item || typeof item !== 'object') reject('PROCESS_DEFECT_CLASSIFICATION_INVALID', 400);
      return { defectId: uuid(item.defectId), expectedVersion: version(item.expectedVersion) };
    });
    if (new Set(sources.map(item => item.defectId)).size !== sources.length) reject('PROCESS_DEFECT_CLASSIFICATION_INVALID', 400);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'PROCESS_DEFECTS_CLASSIFIED', payload: { sources, responsibilityCategory: input.responsibilityCategory }, permission: 'process-quality:defects:write', authentication: 'active', isolationLevel: 'ReadCommitted' }, async tx => {
      const results = [];
      for (const source of [...sources].sort((a, b) => a.defectId.localeCompare(b.defectId))) {
        await this.lock(tx, organizationId, source.defectId);
        const current = await this.find(tx, organizationId, source.defectId);
        if (current.archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
        const changed = await tx.processDefect.updateMany({ where: { id: source.defectId, organizationId, version: source.expectedVersion, archivedAt: null }, data: { responsibilityCategory: input.responsibilityCategory, manualFields: [...new Set([...current.manualFields, 'responsibilityCategory'])], updatedById: actor.id, version: { increment: 1 } } });
        if (changed.count !== 1) reject('CONCURRENCY_CONFLICT', 409);
        const record = await this.find(tx, organizationId, source.defectId);
        await this.classificationHistory(tx, actor, current, record);
        await this.audit.record({ organizationId, actorUserId: actor.id, action: 'PROCESS_DEFECT_CLASSIFIED', resourceType: 'ProcessDefect', resourceId: record.id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: record.version, changedFields: ['responsibilityCategory'] } }, tx);
        const classificationFields = processDefectChanges(current, record, ['responsibilityCategory']);
        const detail = processUpdateDetail();
        appendProcessChanges(detail, current, record, classificationFields);
        await recordProcessDefectUpdate(this.audit, tx, { organizationId, actorUserId: actor.id, resourceId: record.id, traceId }, classificationFields, detail);
        results.push(await this.view(tx, record));
      }
      return { items: results.sort((a, b) => sources.findIndex(source => source.defectId === a.id) - sources.findIndex(source => source.defectId === b.id)) };
    }, async tx => {
      await this.workflowConfiguration.assertCanMaintain(tx, actor, organizationId, 'RESPONSIBILITY');
      for (const source of sources) if ((await this.find(tx, organizationId, source.defectId)).archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
    });
  }

  async verifyMaterial(actor: AdminActor, id: string, materialId: string, input: { expectedVersion: number; verification: Exclude<ProcessMaterialVerification, 'UNREVIEWED'>; verificationNotes?: string | null }, traceId: string, key?: string) {
    const organizationId = this.scope(actor);
    version(input.expectedVersion);
    const review = materialReview({ materialId, verification: input.verification, verificationNotes: input.verificationNotes ?? null });
    const designated = async (tx: AdminTransaction) => {
      const current = await this.find(tx, organizationId, id);
      if (current.archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
      return (await this.designatedMaterials(tx, actor, current, [review]))[0]!;
    };
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'PROCESS_DEFECT_MATERIAL_VERIFIED', payload: { id, expectedVersion: input.expectedVersion, ...review }, permission: 'process-quality:defects:read', authentication: 'active' }, async tx => {
      await this.lock(tx, organizationId, id);
      const material = await designated(tx);
      const changed = await tx.processDefect.updateMany({ where: { id, organizationId, version: input.expectedVersion, archivedAt: null }, data: { updatedById: actor.id, version: { increment: 1 } } });
      if (changed.count !== 1) reject('CONCURRENCY_CONFLICT', 409);
      const record = await this.find(tx, organizationId, id);
      const detail = processUpdateDetail();
      const reviewUpdates = await this.saveMaterialReview(tx, actor, record, material, review, traceId, detail);
      await recordProcessDefectUpdate(this.audit, tx, { organizationId, actorUserId: actor.id, resourceId: id, traceId }, reviewUpdates, detail);
      return this.view(tx, record);
    }, async tx => { await designated(tx); });
  }

  private async designatedMaterials(tx: AdminTransaction, actor: AdminActor, record: ProcessDefect, reviews: ProcessMaterialReviewInput[]) {
    const materials = await this.materials(tx, record.organizationId, record.id);
    const selected = reviews.map(review => {
      const material = materials.find(item => item.id === review.materialId);
      if (!material) reject('PROCESS_DEFECT_MATERIAL_NOT_FOUND', 404);
      if (material.sqeUserId !== actor.id) reject('PROCESS_DEFECT_SQE_REQUIRED', 403);
      return material;
    });
    if (!(await this.validSqe(tx, record.organizationId, actor.id))) reject('PROCESS_DEFECT_SQE_REQUIRED', 403);
    return selected;
  }

  private async saveMaterialReview(tx: AdminTransaction, actor: AdminActor, record: ProcessDefect, material: ProcessDefectMaterial, review: ProcessMaterialReviewInput, traceId: string, detail: ProcessUpdateDetail) {
    const { id, organizationId, version } = record;
    const { materialId, verification } = review;
    const notes = review.verificationNotes === undefined ? material.verificationNotes : review.verificationNotes;
    const changed = await tx.$executeRaw`UPDATE process_defect_material_items SET verification = ${verification}, verification_notes = ${notes}, verified_by_id = ${actor.id}::uuid,
      verified_at = CURRENT_TIMESTAMP, updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${materialId}::uuid AND organization_id = ${organizationId}::uuid AND defect_id = ${id}::uuid AND removed_at IS NULL`;
    if (changed !== 1) reject('CONCURRENCY_CONFLICT', 409);
    await tx.$executeRaw`INSERT INTO process_defect_material_verifications (id, organization_id, defect_id, material_item_id, verification, verification_notes, actor_user_id, defect_version, material_snapshot)
      VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${id}::uuid, ${materialId}::uuid, ${verification}, ${notes}, ${actor.id}::uuid, ${version}, ${JSON.stringify(this.editableMaterial(material))}::jsonb)`;
    await this.audit.record({ organizationId, actorUserId: actor.id, action: 'PROCESS_DEFECT_MATERIAL_VERIFIED', resourceType: 'ProcessDefect', resourceId: id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: version, status: verification } }, tx);
    const fields = processDefectChanges(
      { verification: material.verification, verificationNotes: material.verificationNotes },
      { verification, verificationNotes: notes }, ['verification', 'verificationNotes'],
    );
    appendProcessChanges(detail, material, { verification, verificationNotes: notes }, fields, '明细 ' + (material.position + 1) + '（' + (material.materialCode ?? '—') + '）');
    return fields;
  }

  async listAssignedMaterialReviews(actor: AdminActor) {
    const organizationId = this.scope(actor);
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor, 'SHARE');
      if (!(await adminPermissions(tx, actor.id, organizationId)).includes('process-quality:defects:read')) return [];
      const rows = await tx.$queryRaw<{ id: string; defectId: string; materialCode: string }[]>`
        SELECT item.id, item.defect_id AS "defectId", COALESCE(item.material_code, item.material_name, '失效物料') AS "materialCode"
        FROM process_defect_material_items item JOIN process_defects defect ON defect.organization_id = item.organization_id AND defect.id = item.defect_id
        WHERE item.organization_id = ${organizationId}::uuid AND item.sqe_user_id = ${actor.id}::uuid AND item.removed_at IS NULL
          AND item.verification = 'UNREVIEWED' AND defect.archived_at IS NULL`;
      return rows.length && await this.validSqe(tx, organizationId, actor.id) ? rows : [];
    });
  }

  async materialSqes(actor: AdminActor, query: { page: number; pageSize: number; search?: string }) {
    const organizationId = this.scope(actor);
    if (!Number.isSafeInteger(query.page) || query.page < 1 || !Number.isSafeInteger(query.pageSize) || query.pageSize < 1 || query.pageSize > 100) reject('PROCESS_DEFECT_QUERY_INVALID', 400);
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor);
      await assertAdminAccess(tx, actor, organizationId, 'process-quality:defects:read');
      const result = await businessPeople(tx, organizationId, 'SQE', { search: query.search, offset: (query.page - 1) * query.pageSize, limit: query.pageSize });
      return { items: result.items.map(person => ({ id: person.userId, fullName: person.name, username: employeeNumberMask,
        departmentName: person.departments.join('、') || null })), total: result.total, page: query.page, pageSize: query.pageSize };
    });
  }

  async list(actor: AdminActor, query: ProcessDefectQuery) {
    const organizationId = this.scope(actor);
    const offset = (query.page - 1) * query.pageSize;
    if (!Number.isSafeInteger(query.page) || query.page < 1 || !Number.isSafeInteger(query.pageSize) || query.pageSize < 1 || query.pageSize > PROCESS_DEFECT_LEDGER_MAX_ROWS || !Number.isSafeInteger(offset)) reject('PROCESS_DEFECT_QUERY_INVALID', 400);
    if ((query.occurredFrom !== undefined && !validProcessDate(query.occurredFrom)) || (query.occurredTo !== undefined && !validProcessDate(query.occurredTo))) reject('PROCESS_DEFECT_QUERY_INVALID', 400);
    const from = query.occurredFrom === undefined ? null : new Date(query.occurredFrom);
    const to = query.occurredTo === undefined ? null : new Date(query.occurredTo);
    if (from && to && from >= to) reject('PROCESS_DEFECT_QUERY_INVALID', 400);
    const defectTypeCode = query.defectTypeCode?.trim().toUpperCase();
    const filterSet = parseProcessFilters(query.filters);
    return this.prisma.$transaction(async (tx) => {
      await assertActiveAuthentication(tx, actor);
      const granted = await assertAdminAccess(tx, actor, organizationId, 'process-quality:defects:read');
      const canReadSuppliers = granted.includes('supplier-quality:profiles:read');
      const search = `%${query.search ?? ''}%`;
      const where = Prisma.sql`d.organization_id = ${organizationId}::uuid AND d.archived_at IS NULL
        ${from ? Prisma.sql`AND d.occurred_at >= ${from}` : Prisma.empty}
        ${to ? Prisma.sql`AND d.occurred_at < ${to}` : Prisma.empty}
        ${query.pendingCompletion === undefined ? Prisma.empty : Prisma.sql`AND d.pending_completion = ${query.pendingCompletion}`}
        ${query.pendingConfiguration === undefined ? Prisma.empty : Prisma.sql`AND d.pending_configuration = ${query.pendingConfiguration}`}
        ${defectTypeCode ? Prisma.sql`AND d.defect_type_code = ${defectTypeCode}` : Prisma.empty}
        ${query.batchCode ? Prisma.sql`AND d.batch_code = ${query.batchCode}` : Prisma.empty}
        ${query.workOrderCode ? Prisma.sql`AND d.work_order_code = ${query.workOrderCode}` : Prisma.empty}
        ${query.operationCode ? Prisma.sql`AND d.operation_code = ${query.operationCode}` : Prisma.empty}
        ${query.lineCode ? Prisma.sql`AND d.line_code = ${query.lineCode}` : Prisma.empty}
        ${query.projectCode ? Prisma.sql`AND d.project_code = ${query.projectCode}` : Prisma.empty}
        ${query.productCode ? Prisma.sql`AND d.product_code = ${query.productCode}` : Prisma.empty}
        ${query.materialCode ? Prisma.sql`AND ${materialExists(Prisma.sql`mi.material_code = ${query.materialCode}`)}` : Prisma.empty}
        ${query.responsibilityCategory ? Prisma.sql`AND d.responsibility_category = ${query.responsibilityCategory}` : Prisma.empty}
        ${query.ledgerStatus ? Prisma.sql`AND d.ledger_status = ${query.ledgerStatus}` : Prisma.empty}
        ${query.traceCode ? Prisma.sql`AND d.trace_code = ${query.traceCode}` : Prisma.empty}
        ${query.search ? Prisma.sql`AND (d.description ILIKE ${search} OR d.batch_code ILIKE ${search} OR d.work_order_code ILIKE ${search} OR d.trace_code ILIKE ${search} OR d.product_code ILIKE ${search})` : Prisma.empty}
        ${filterSet ? Prisma.sql`AND (${Prisma.join(filterSet.items.map(filter => processFilterPredicate(filter, canReadSuppliers)), filterSet.logic === 'ALL' ? ' AND ' : ' OR ')})` : Prisma.empty}`;
      const [pageIds, [count]] = await Promise.all([
        tx.$queryRaw<{ id: string }[]>`SELECT d.id FROM process_defects d WHERE ${where} ORDER BY d.occurred_at DESC NULLS LAST, d.created_at DESC, d.id DESC LIMIT ${query.pageSize} OFFSET ${offset}`,
        tx.$queryRaw<{ total: bigint }[]>`SELECT count(*) AS total FROM process_defects d WHERE ${where}`,
      ]);
      const items = await tx.processDefect.findMany({ where: { organizationId, id: { in: pageIds.map(item => item.id) } }, orderBy: [{ occurredAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }, { id: 'desc' }] });
      const summary = query.projection === 'summary';
      const views = await this.views(tx, organizationId, items, summary);
      const result = { items: views, total: Number(count!.total), page: query.page, pageSize: query.pageSize };
      if (!summary) return result;
      const supplierReferences = canReadSuppliers ? await this.suppliers?.ledgerProfileReferences(tx, organizationId, views.flatMap(item => item.materials)) ?? [] : [];
      return { ...result, supplierReferences,
        items: views.map(({ materialVerificationHistory, ledgerHistory, classificationHistory, dispositionHistory,
          materials, descriptionInput, descriptionAi, ...item }) => ({ ...item,
          materials: materials.map(({ verificationHistory, ...material }) => material) })) };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async detail(actor: AdminActor, id: string) {
    const organizationId = this.scope(actor);
    return this.prisma.$transaction(async (tx) => {
      await assertActiveAuthentication(tx, actor);
      const granted = await assertAdminAccess(tx, actor, organizationId, 'process-quality:defects:read');
      const record = await this.find(tx, organizationId, id);
      const files = await tx.fileObject.findMany({
        where: { organizationId, resourceType: 'process-defect', resourceId: id, status: { not: 'DELETED' }, uploadCompletedAt: { not: null } },
        select: { id: true, originalName: true, scanStatus: true, status: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      const view = await this.view(tx, record);
      const references = view.materials.length ? await analysisReferences(tx, actor, 'PROCESS', id) : [];
      return {
        ...view, analysisReferences: references,
        supplierReferences: granted.includes('supplier-quality:profiles:read') ? await this.suppliers?.ledgerProfileReferences(tx, organizationId, view.materials) ?? [] : [],
        evidence: files.filter(file => file.status === 'AVAILABLE' && file.scanStatus === 'CLEAN'),
        attachmentIds: files.map(file => file.id),
        updateRecords: await processDefectUpdateRecords(this.audit, tx, organizationId, id, references, granted.includes('supplier-quality:profiles:read'),
          files.filter(file => file.status === 'AVAILABLE' && file.scanStatus === 'CLEAN').map(file => file.id)),
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async materialAnalysisFacts(tx: AdminTransaction, actor: AdminActor, id: string, materialId: string | undefined, lock: boolean) {
    const organizationId = this.scope(actor);
    await assertActiveAuthentication(tx, actor, 'SHARE');
    await assertAdminAccess(tx, actor, organizationId, 'process-quality:defects:read');
    if (lock) {
      await this.lock(tx, organizationId, id);
      await assertAdminAccess(tx, actor, organizationId, 'process-quality:defects:read');
    }
    const record = await tx.processDefect.findFirst({ where: { id, organizationId, archivedAt: null } });
    if (!record) return null;
    const materials = materialId ? await this.materialRows(tx, Prisma.sql`organization_id = ${organizationId}::uuid
      AND defect_id = ${id}::uuid AND id = ${materialId}::uuid`) : [];
    const [material] = materials;
    const references = material ? await this.suppliers?.ledgerProfileReferences(tx, organizationId, [material]) ?? [] : [];
    const supplier = references.length === 1 ? references[0] : undefined;
    return this.materialAnalysisSourceFacts(record, materialId, material, supplier);
  }

  async materialAnalysisFactsMany(tx: AdminTransaction, actor: AdminActor, refs: readonly { id: string; materialId?: string }[]) {
    const organizationId = this.scope(actor);
    await assertActiveAuthentication(tx, actor, 'SHARE');
    await assertAdminAccess(tx, actor, organizationId, 'process-quality:defects:read');
    const ids = [...new Set(refs.map(ref => uuid(ref.id)))];
    const materialIds = [...new Set(refs.flatMap(ref => ref.materialId ? [uuid(ref.materialId)] : []))];
    const records = await tx.processDefect.findMany({ where: { id: { in: ids }, organizationId, archivedAt: null } });
    const materials = ids.length && materialIds.length ? await this.materialRows(tx, Prisma.sql`organization_id = ${organizationId}::uuid AND defect_id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) AND id IN (${Prisma.join(materialIds.map(id => Prisma.sql`${id}::uuid`))})`) : [];
    const suppliers = await this.suppliers?.ledgerProfileReferences(tx, organizationId, materials) ?? [];
    const suppliersById = new Map(suppliers.map(supplier => [supplier.id, supplier]));
    const suppliersByOrg = new Map<string, { id: string; displayName: string } | null>();
    for (const supplier of suppliers) {
      const id = supplier.supplierOrganizationId;
      if (id) suppliersByOrg.set(id, suppliersByOrg.has(id) ? null : supplier);
    }
    const recordById = new Map(records.map(record => [record.id, record]));
    const materialById = new Map(materials.map(material => [material.id, material]));
    return new Map(refs.flatMap(ref => {
      const record = recordById.get(uuid(ref.id));
      if (!record) return [];
      const candidate = ref.materialId ? materialById.get(uuid(ref.materialId)) : undefined;
      const material = candidate?.defectId === record.id ? candidate : undefined;
      const supplier = material?.supplierProfileId ? suppliersById.get(material.supplierProfileId)
        : material?.supplierOrganizationId ? suppliersByOrg.get(material.supplierOrganizationId) ?? undefined : undefined;
      return [[['PROCESS', ref.id, ref.materialId ?? ''].join(':'), this.materialAnalysisSourceFacts(record, ref.materialId, material, supplier)] as const];
    }));
  }

  private materialAnalysisSourceFacts(record: ProcessDefect, materialId?: string, material?: ProcessDefectMaterialInput, supplier?: { id: string; displayName: string }) {
    return {
      version: record.version, eligible: materialId === undefined ? record.responsibilityCategory === 'MATERIAL' : !!material,
      sourceLabel: record.externalRecordKey ?? record.id,
      analysisProgress: record.analysisProgress,
      analysisRevision: record.analysisRevision,
      materialCode: material?.materialCode ?? null, materialName: material?.materialName ?? null,
      materialAvailable: !materialId || !!material,
      manufacturer: material?.manufacturer,
      materialBatch: material?.materialBatch ?? null, supplierId: supplier?.id ?? null,
      supplierName: supplier?.displayName ?? null, responsibleSqeId: material?.sqeUserId ?? null,
      failurePosition: material?.failureLocation ?? null, failureQuantity: material?.failureQuantity ?? 1, notes: material?.notes ?? null,
      pcbaNumber: material?.pcbaNumber ?? null, pcbaConfirmed: material?.pcbaConfirmed ?? false, operationSector: record.operationSector,
      defectDescription: record.description, traceCode: record.traceCode, productCode: record.productCode,
    };
  }

  async applyAnalysisMaterial(tx: AdminTransaction, actor: AdminActor, id: string, materialId: string, patch: SharedMaterialPatch, analysisNumber: string, traceId: string): Promise<void> {
    const organizationId = this.scope(actor);
    const current = await this.find(tx, organizationId, id);
    if (current.archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
    const previous = await this.materials(tx, organizationId, id);
    const old = previous.find(item => item.id === uuid(materialId));
    if (!old) reject('PROCESS_DEFECT_MATERIAL_NOT_FOUND', 404);
    const changes = this.materialInput({ materials: [{ id: old.id, materialCode: patch.materialCode, materialName: patch.materialName,
      supplierProfileId: patch.supplierId, supplierOrganizationId: patch.supplierId === undefined ? undefined : null,
      manufacturer: patch.manufacturer, materialBatch: patch.materialBatch, sqeUserId: patch.responsibleSqeId,
      failureLocation: patch.failurePosition, failureQuantity: patch.failureQuantity, notes: patch.notes,
      pcbaNumber: patch.pcbaNumber, pcbaConfirmed: patch.pcbaConfirmed }] }, previous)!;
    const result = await tx.processDefect.updateMany({ where: { id, organizationId, version: current.version, archivedAt: null },
      data: { version: { increment: 1 }, updatedById: actor.id, manualFields: [...new Set([...current.manualFields, 'materials'])] } });
    if (result.count !== 1) reject('CONCURRENCY_CONFLICT', 409);
    const record = await this.find(tx, organizationId, id);
    await this.saveMaterials(tx, actor, record, changes, previous, true);
    const detail = processUpdateDetail();
    detail.fromAnalysis = true;
    detail.analysisNumbers.push(analysisNumber);
    await this.materialChanges(tx, actor, record, previous, detail, traceId);
    await recordProcessDefectUpdate(this.audit, tx, { organizationId, actorUserId: actor.id, resourceId: id, traceId }, detail.lines.map(line => line.field), detail);
  }

  private async materialChanges(tx: AdminTransaction, actor: AdminActor, record: ProcessDefect, previous: ProcessDefectMaterial[],
    detail: ProcessUpdateDetail, traceId: string, confirmed?: boolean) {
    const { organizationId, id } = record;
    const current = await this.materialRows(tx, Prisma.sql`organization_id = ${organizationId}::uuid AND defect_id = ${id}::uuid`);
    const all = [...previous, ...current];
    const suppliers = all.some(item => item.supplierProfileId || item.supplierOrganizationId)
      ? await this.suppliers?.ledgerProfileReferences(tx, organizationId, all) ?? [] : [];
    const supplier = (item: (typeof all)[number]) => suppliers.find(entry => item.supplierProfileId ? entry.id === item.supplierProfileId
      : !!item.supplierOrganizationId && entry.supplierOrganizationId === item.supplierOrganizationId);
    const display = (item: (typeof all)[number]) => ({ ...item, sqeUserId: item.sqeUserId ? item.sqeName || '姓名不可用' : null,
      supplierProfileId: item.supplierProfileId || item.supplierOrganizationId ? supplier(item)?.displayName ?? '名称不可用' : null });
    for (const old of previous) {
      if (!current.some(item => item.id === old.id)) detail.lines.push({ field: 'materialRemoved', text: '移除失效物料 ' + (old.materialCode ?? '—') });
    }
    for (const item of current) {
      const old = previous.find(row => row.id === item.id);
      const title = '明细 ' + (item.position + 1) + '（' + (item.materialCode ?? '—') + '）';
      if (!old) {
        detail.lines.push({ field: 'materialAdded', text: '新增失效物料 ' + title });
        appendProcessChanges(detail, {}, display(item), materialUpdateFields.filter(field => field !== 'supplierOrganizationId' && item[field] != null), title);
        continue;
      }
      const fields = processDefectChanges(old, item, [...materialUpdateFields, 'verification', 'verificationNotes'] as const);
      if (item.position !== old.position) appendProcessChanges(detail, { materialOrder: old.position + 1 }, { materialOrder: item.position + 1 }, ['materialOrder'], title);
      if (!fields.length) continue;
      const shown = new Set(fields.map(field => field === 'supplierOrganizationId' ? 'supplierProfileId' : field));
      appendProcessChanges(detail, display(old), display(item), [...shown], title);
      if (detail.fromAnalysis) continue;
      const patch: SharedMaterialPatch = {};
      for (const field of shown) {
        switch (field) {
          case 'verification': case 'verificationNotes': break;
          case 'supplierProfileId': patch.supplierId = item.supplierProfileId ?? supplier(item)?.id ?? null; break;
          case 'sqeUserId': patch.responsibleSqeId = item.sqeUserId; break;
          case 'failureLocation': patch.failurePosition = item.failureLocation; break;
          case 'failureQuantity': patch.failureQuantity = item.failureQuantity; break;
          case 'pcbaConfirmed': patch.pcbaConfirmed = item.pcbaConfirmed; break;
          default: patch[field] = item[field] ?? null;
        }
      }
      if (Object.keys(patch).length) detail.analysisNumbers.push(...await materialSync(tx, actor, 'PROCESS', id, item.id, patch, traceId, confirmed));
    }
  }

  async authorizeMaterialAnalysisConfirmation(tx: AdminTransaction, actor: AdminActor) {
    const organizationId = this.scope(actor);
    await this.workflowConfiguration.assertCanMaintain(tx, actor, organizationId, 'ANALYSIS');
  }

  async prepareSupplierCopyProjection(tx: AdminTransaction, actor: AdminActor, defectIds: string[]): Promise<void> {
    if (!defectIds.length) return;
    const organizationId = this.scope(actor);
    const ids = [...new Set(defectIds.map(uuid))];
    await assertActiveAuthentication(tx, actor, 'SHARE');
    await assertAdminAccess(tx, actor, organizationId, ['process-quality:defects:read', 'supplier-quality:issues:copy']);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM process_defects WHERE organization_id = ${organizationId}::uuid
      AND id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR UPDATE`);
  }

  async supplierCollaborationPredicate(tx: AdminTransaction, actualActor: AdminActor, sourceIdSql: Prisma.Sql): Promise<Prisma.Sql> {
    const organizationId = this.scope(actualActor);
    await assertActiveAuthentication(tx, actualActor, 'SHARE');
    return Prisma.sql`(
      ${featurePredicate(Prisma.sql`${actualActor.id}::uuid`, Prisma.sql`${organizationId}::uuid`, Prisma.sql`'process-quality:defects:read'`)}
      AND ${featurePredicate(Prisma.sql`${actualActor.id}::uuid`, Prisma.sql`${organizationId}::uuid`, Prisma.sql`'process-quality:materials:review'`)}
      AND EXISTS (SELECT 1 FROM process_defects collaboration_defect
        JOIN process_defect_material_items collaboration_material ON collaboration_material.organization_id = collaboration_defect.organization_id
          AND collaboration_material.defect_id = collaboration_defect.id
        WHERE collaboration_defect.organization_id = ${organizationId}::uuid AND collaboration_defect.id = ${sourceIdSql}
          AND collaboration_defect.archived_at IS NULL AND collaboration_defect.ledger_status <> 'CLOSED'
          AND collaboration_material.sqe_user_id = ${actualActor.id}::uuid AND collaboration_material.removed_at IS NULL)
      AND EXISTS (SELECT 1 FROM user_positions collaboration_assignment
        JOIN positions collaboration_position ON collaboration_position.id = collaboration_assignment.position_id AND collaboration_position.organization_id = collaboration_assignment.organization_id
        JOIN departments collaboration_department ON collaboration_department.id = collaboration_position.department_id AND collaboration_department.organization_id = collaboration_position.organization_id
        JOIN organizations collaboration_organization ON collaboration_organization.id = collaboration_assignment.organization_id
        WHERE collaboration_assignment.organization_id = ${organizationId}::uuid AND collaboration_assignment.user_id = ${actualActor.id}::uuid
          AND collaboration_assignment.started_at <= statement_timestamp() AND (collaboration_assignment.ended_at IS NULL OR collaboration_assignment.ended_at > statement_timestamp())
          AND collaboration_position.status = 'ACTIVE' AND collaboration_department.status = 'ACTIVE' AND collaboration_organization.status = 'ACTIVE')
    )`;
  }

  async supplierCollaborationProjection(tx: AdminTransaction, actualActor: AdminActor, sourceId: string): Promise<SupplierCollaborationProjection[]> {
    const organizationId = this.scope(actualActor);
    uuid(sourceId);
    await assertActiveAuthentication(tx, actualActor, 'SHARE');
    await assertAdminAccess(tx, actualActor, organizationId, ['process-quality:defects:read', 'process-quality:materials:review']);
    const current = await this.find(tx, organizationId, sourceId);
    if (current.archivedAt || current.ledgerStatus === 'CLOSED') return [];
    const assignment = await tx.userPosition.findFirst({ where: { userId: actualActor.id, organizationId,
      ...effectivePositionAssignmentWhere() }, select: { id: true } });
    if (!assignment) return [];
    const materials = await tx.$queryRaw<Array<{ id: string; verification: SupplierCollaborationProjection['verification'] }>>`
      SELECT id, verification FROM process_defect_material_items WHERE organization_id = ${organizationId}::uuid
        AND defect_id = ${sourceId}::uuid AND sqe_user_id = ${actualActor.id}::uuid AND removed_at IS NULL ORDER BY position, id`;
    return materials.map(item => ({ sourceKind: 'PROCESS_LEDGER', sourceId, canonicalFactKey: `PROCESS_LEDGER:${sourceId}`,
      materialItemId: item.id, verification: item.verification, progress: null, result: null }));
  }

  async supplierCopyProjection(tx: AdminTransaction, actor: AdminActor, source: SupplierCopySource): Promise<SupplierCopyProjection> {
    const organizationId = this.scope(actor);
    uuid(source.sourceId);
    if (source.kind !== 'PROCESS_LEDGER' || !Number.isSafeInteger(source.sourceVersion) || source.sourceVersion < 1) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
    await assertActiveAuthentication(tx, actor, 'SHARE');
    await assertAdminAccess(tx, actor, organizationId, ['process-quality:defects:read', 'supplier-quality:issues:copy']);
    await this.lock(tx, organizationId, source.sourceId);
    const record = await this.find(tx, organizationId, source.sourceId);
    if (record.archivedAt) reject('PROCESS_DEFECT_ARCHIVED', 409);
    if (record.version !== source.sourceVersion) reject('CONCURRENCY_CONFLICT', 409);
    const materials = await tx.$queryRaw<Array<{ id: string; materialCode: string | null; materialName: string | null; materialBatch: string | null;
      supplierProfileId: string | null; supplierOrganizationId: string | null }>>`SELECT id, material_code AS "materialCode", material_name AS "materialName",
      material_batch AS "materialBatch", supplier_profile_id AS "supplierProfileId", supplier_organization_id AS "supplierOrganizationId"
      FROM process_defect_material_items WHERE organization_id = ${organizationId}::uuid AND defect_id = ${record.id}::uuid AND removed_at IS NULL ORDER BY position, id`;
    return { organizationId, source, facts: [{ factKey: `PROCESS_LEDGER:${record.id}`, defectDescription: record.description,
      defectQuantity: record.defectQuantity, materials }] };
  }

  async sourceReference(actor: AdminActor, id: string): Promise<DomainSourceReference> {
    const organizationId = this.scope(actor);
    return this.prisma.$transaction(async (tx) => {
      await assertActiveAuthentication(tx, actor);
      await assertAdminAccess(tx, actor, organizationId, 'process-quality:defects:read');
      const record = await this.find(tx, organizationId, id);
      return {
        sourceDomain: 'process-quality', sourceType: 'process-defect', sourceId: record.id,
        sourceVersion: record.version, sourceSnapshot: await this.snapshot(tx, record), createdBy: record.createdById,
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  async lockAndResolve(tx: AdminTransaction, source: DomainSourceReference): Promise<DomainSourceRecord | null> {
    if (source.sourceDomain !== 'process-quality' || source.sourceType !== 'process-defect') return null;
    await tx.$queryRaw`SELECT id FROM process_defects WHERE id = ${source.sourceId}::uuid FOR UPDATE`;
    const record = await tx.processDefect.findUnique({ where: { id: source.sourceId } });
    if (!record) return null;
    return { organizationId: record.organizationId, createdBy: record.createdById, sourceVersion: record.version, sourceSnapshot: await this.snapshot(tx, record), archivedAt: record.archivedAt };
  }

  private async snapshot(tx: AdminTransaction, record: ProcessDefect): Promise<Prisma.InputJsonObject> {
    const view = await this.view(tx, record);
    // Live mapping/duplicate hints can change without a source edit; they are not source-owned facts.
    return JSON.parse(JSON.stringify({ ...record, materialCode: view.materialCode, supplierOrganizationId: view.supplierOrganizationId, materials: view.materials,
      materialVerificationHistory: view.materialVerificationHistory, ledgerHistory: view.ledgerHistory, classificationHistory: view.classificationHistory })) as Prisma.InputJsonObject;
  }

  private async find(tx: AdminTransaction, organizationId: string, id: string) {
    const record = await tx.processDefect.findFirst({ where: { id, organizationId } });
    if (!record) reject('PROCESS_DEFECT_NOT_FOUND', 404);
    return record;
  }

  private async lock(tx: AdminTransaction, organizationId: string, id: string) {
    uuid(id);
    await tx.$queryRaw`SELECT id FROM process_defects WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  }

  private validateInputFields(input: Partial<ProcessDefectInput>) {
    const allowed = ['organizationId', 'expectedVersion', 'confirmMaterialSync', 'factoryCode', 'defectTypeCode', 'description', 'defectQuantity', 'occurredAt', 'batchCode', 'workOrderCode', 'operationCode', 'lineCode', 'lineName', 'operationName', 'projectCode', 'productCode', 'materialCode', 'supplierOrganizationId', 'responsibilityCategory', 'traceCode', 'analysisProgress', 'materials', 'externalSourceSystem', 'externalRecordKey', 'sourceObservedAt'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(field => !allowed.includes(field))) reject('PROCESS_DEFECT_INPUT_INVALID', 400);
    if (input.projectCode !== undefined) reject('PROCESS_DEFECT_DERIVED_FIELD_READ_ONLY', 400);
  }

  private editableMaterial(item: ProcessDefectMaterial): ProcessDefectMaterialInput {
    return { id: item.id, materialCode: item.materialCode, materialName: item.materialName, supplierOrganizationId: item.supplierOrganizationId,
      failureLocation: item.failureLocation, failureQuantity: item.failureQuantity, pcbaNumber: item.pcbaNumber, pcbaConfirmed: item.pcbaConfirmed,
      supplierProfileId: item.supplierProfileId, manufacturer: item.manufacturer, materialBatch: item.materialBatch, sqeUserId: item.sqeUserId, notes: item.notes };
  }

  private materialInput(input: Partial<ProcessDefectInput>, previous: ProcessDefectMaterial[]) {
    const legacy = input.materialCode !== undefined || input.supplierOrganizationId !== undefined;
    if (input.materials !== undefined) {
      if (legacy) reject('PROCESS_DEFECT_MATERIAL_OWNERSHIP_CONFLICT', 400);
      if (!Array.isArray(input.materials)) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
      const materials = normalizeProcessDefectMaterials(input.materials.map(item => {
        if (!item || typeof item !== 'object') return item;
        const changes = Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined));
        for (const field of ['id', 'supplierOrganizationId', 'supplierProfileId', 'sqeUserId'] as const) {
          if (changes[field] != null) changes[field] = uuid(changes[field] as string);
        }
        const old = changes.id ? previous.find(row => row.id === changes.id) : undefined;
        if (item.id !== undefined && !old) reject('PROCESS_DEFECT_MATERIAL_NOT_FOUND', 404);
        return { ...(old ? this.editableMaterial(old) : {}),
          ...(old && changes.pcbaNumber !== undefined && optional(item.pcbaNumber, 200) !== old.pcbaNumber ? { pcbaConfirmed: false } : {}),
          ...(old && changes.materialCode !== undefined && optional(changes.materialCode as string | null, 100) !== old.materialCode ? { materialName: null } : {}),
          ...(old && changes.supplierProfileId !== undefined && changes.supplierProfileId !== old.supplierProfileId && changes.supplierOrganizationId === undefined ? { supplierOrganizationId: null } : {}),
          ...(old && changes.supplierOrganizationId !== undefined && changes.supplierOrganizationId !== old.supplierOrganizationId && changes.supplierProfileId === undefined ? { supplierProfileId: null } : {}),
          ...changes };
      }), true);
      if (materials.length !== input.materials.length) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
      return materials;
    }
    if (!legacy) return undefined;
    const [first, ...rest] = previous.map(item => this.editableMaterial(item));
    const supplierOrganizationId = input.supplierOrganizationId == null ? input.supplierOrganizationId : uuid(input.supplierOrganizationId);
    return normalizeProcessDefectMaterials([{ ...first, ...(input.materialCode === undefined ? {} : { materialCode: input.materialCode,
      ...(optional(input.materialCode, 100) !== first?.materialCode ? { materialName: null } : {}) }),
      ...(supplierOrganizationId === undefined ? {} : { supplierOrganizationId,
        ...(supplierOrganizationId !== first?.supplierOrganizationId ? { supplierProfileId: null } : {}) }) }, ...rest], true);
  }

  private async validSqe(tx: AdminTransaction, organizationId: string, id: string) {
    return !!await businessPerson(tx, organizationId, 'SQE', id) && (await adminPermissions(tx, id, organizationId)).includes('process-quality:defects:read');
  }

  private async materials(tx: AdminTransaction, organizationId: string, defectId: string): Promise<ProcessDefectMaterial[]> {
    const scope = Prisma.sql`organization_id = ${organizationId}::uuid AND defect_id = ${defectId}::uuid`;
    const items = await this.materialRows(tx, scope);
    const entries = groupByDefect(await this.materialVerificationHistory(tx, scope)).get(defectId) ?? [];
    return items.map(item => ({ ...item, verificationHistory: entries.filter(entry => entry.materialItemId === item.id) }));
  }

  private async materialRows(tx: AdminTransaction, scope: Prisma.Sql): Promise<Omit<ProcessDefectMaterial, 'verificationHistory'>[]> {
    const rows = await tx.$queryRaw<(Omit<ProcessDefectMaterial, 'verificationHistory' | 'manufacturer'> & { storedManufacturer: string | null })[]>`SELECT ${materialColumns} FROM process_defect_material_items
      WHERE ${scope} AND removed_at IS NULL ORDER BY position, id`;
    return rows.map(({ storedManufacturer, ...item }) => storedManufacturer === null ? item : { ...item, manufacturer: storedManufacturer || null });
  }

  private materialVerificationHistory(tx: AdminTransaction, scope: Prisma.Sql) {
    return tx.$queryRaw<(ProcessMaterialVerificationHistory & { defectId: string })[]>`SELECT id, defect_id AS "defectId", material_item_id AS "materialItemId", verification,
      verification_notes AS "verificationNotes", actor_user_id AS "actorUserId", recorded_at AS "recordedAt", defect_version AS "defectVersion", material_snapshot AS "materialSnapshot"
      FROM process_defect_material_verifications WHERE ${scope} ORDER BY defect_version, id`;
  }

  private async saveMaterials(tx: AdminTransaction, actor: AdminActor, record: ProcessDefect, items: ReturnType<typeof normalizeProcessDefectMaterials>, previous: ProcessDefectMaterial[], patch = false) {
    for (const item of items) {
      const old = item.id ? previous.find(row => row.id === item.id) : undefined;
      if (item.id && !old) reject('PROCESS_DEFECT_MATERIAL_NOT_FOUND', 404);
      if (item.sqeUserId && item.sqeUserId !== old?.sqeUserId && !(await this.validSqe(tx, record.organizationId, item.sqeUserId))) reject('PROCESS_DEFECT_SQE_INVALID', 400);
      if (item.supplierProfileId && (item.supplierProfileId !== old?.supplierProfileId || item.supplierOrganizationId !== old?.supplierOrganizationId)) {
        if (!this.suppliers) reject('PROCESS_DEFECT_SUPPLIER_SERVICE_REQUIRED', 503);
        const profile = await this.suppliers.performanceProfile(tx, record.organizationId, item.supplierProfileId);
        if (item.supplierOrganizationId && profile.supplierOrganizationId !== item.supplierOrganizationId) reject('PROCESS_DEFECT_SUPPLIER_INVALID', 400);
      }
      if (item.supplierOrganizationId && item.supplierOrganizationId !== old?.supplierOrganizationId) {
        const supplier = await tx.organization.findFirst({ where: { id: item.supplierOrganizationId, type: 'SUPPLIER', status: 'ACTIVE' }, select: { id: true } });
        if (!supplier) reject('PROCESS_DEFECT_SUPPLIER_INVALID', 400);
      }
      if ((!old || old.materialCode) && !item.materialCode) reject('PROCESS_DEFECT_MATERIALS_INVALID', 400);
    }
    // Soft removal keeps each SQE conclusion attached to its historical material identity.
    const removed = patch ? [] : previous.filter(old => !items.some(item => item.id === old.id)).map(old => old.id);
    if (removed.length) {
      await this.removeMaterials(tx, actor, record, removed);
    }
    let nextPosition = Math.max(-1, ...previous.map(item => item.position)) + 1;
    let canReadMaterialMaster: boolean | undefined;
    for (const [index, item] of items.entries()) {
      const old = item.id ? previous.find(row => row.id === item.id) : undefined;
      if (item.pcbaNumber === undefined) item.pcbaNumber = record.operationSector === 'PCBA' || record.operationSector === '装配' ? record.traceCode : null;
      if (!item.pcbaNumber || !record.traceCode || !(record.operationSector === 'PCBA' && item.pcbaNumber !== record.traceCode
        || record.operationSector === '装配' && item.pcbaNumber === record.traceCode)) item.pcbaConfirmed = false;
      const storedManufacturer = item.manufacturer === undefined ? null : item.manufacturer ?? '';
      if (this.materialMaster && item.materialCode && item.materialCode !== old?.materialCode && !item.materialName) {
        canReadMaterialMaster ??= (await adminPermissions(tx, actor.id, record.organizationId)).includes('material-master:read');
        if (canReadMaterialMaster) {
          const master = await this.materialMaster.findByCode(tx, actor, item.materialCode);
          item.materialName = master?.materialName ?? null;
        }
      }
      if (item.id) {
        const position = patch ? old!.position : index;
        // A conclusion describes the reviewed facts, not a reusable material row id; its history stays immutable.
        const resetReview = processMaterialIdentityChanged(old!, item)
          ? Prisma.sql`verification = 'UNREVIEWED', verification_notes = NULL, verified_by_id = NULL, verified_at = NULL,` : Prisma.empty;
        await tx.$executeRaw(Prisma.sql`UPDATE process_defect_material_items SET position = ${position}, material_code = ${item.materialCode}, material_name = ${item.materialName},
          supplier_organization_id = ${item.supplierOrganizationId}::uuid, supplier_profile_id = ${item.supplierProfileId}::uuid, manufacturer = ${storedManufacturer}, material_batch = ${item.materialBatch},
          failure_location = ${item.failureLocation}, failure_quantity = ${item.failureQuantity}, pcba_number = ${item.pcbaNumber}, pcba_confirmed = ${item.pcbaConfirmed},
          sqe_user_id = ${item.sqeUserId}::uuid, notes = ${item.notes}, ${resetReview} updated_by_id = ${actor.id}::uuid, updated_at = CURRENT_TIMESTAMP
          WHERE id = ${item.id}::uuid AND organization_id = ${record.organizationId}::uuid AND defect_id = ${record.id}::uuid AND removed_at IS NULL`);
      } else {
        const position = patch ? nextPosition++ : index;
        await tx.$executeRaw`INSERT INTO process_defect_material_items (id, organization_id, defect_id, position, material_code, material_name, supplier_organization_id, supplier_profile_id, manufacturer, material_batch, sqe_user_id, notes, failure_location, failure_quantity, pcba_number, pcba_confirmed, created_by_id, updated_by_id)
          VALUES (${randomUUID()}::uuid, ${record.organizationId}::uuid, ${record.id}::uuid, ${position}, ${item.materialCode}, ${item.materialName}, ${item.supplierOrganizationId}::uuid,
            ${item.supplierProfileId}::uuid, ${storedManufacturer}, ${item.materialBatch}, ${item.sqeUserId}::uuid, ${item.notes}, ${item.failureLocation}, ${item.failureQuantity}, ${item.pcbaNumber}, ${item.pcbaConfirmed}, ${actor.id}::uuid, ${actor.id}::uuid)`;
      }
    }
  }

  private async removeMaterials(tx: AdminTransaction, actor: AdminActor, record: ProcessDefect, ids: string[]) {
    if (!ids.length) return;
    await tx.$executeRaw(Prisma.sql`UPDATE process_defect_material_items SET removed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP, updated_by_id = ${actor.id}::uuid
      WHERE organization_id = ${record.organizationId}::uuid AND defect_id = ${record.id}::uuid AND removed_at IS NULL AND id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})`);
  }

  private async classificationHistory(tx: AdminTransaction, actor: AdminActor, previous: ProcessDefect, record: ProcessDefect) {
    if (previous.responsibilityCategory === record.responsibilityCategory) return;
    await tx.$executeRaw`INSERT INTO process_defect_classification_history (id, organization_id, defect_id, previous_category, category, actor_user_id, defect_version)
      VALUES (${randomUUID()}::uuid, ${record.organizationId}::uuid, ${record.id}::uuid, ${previous.responsibilityCategory}, ${record.responsibilityCategory}, ${actor.id}::uuid, ${record.version})`;
  }

  private async view(tx: AdminTransaction, record: ProcessDefect) {
    const [item] = await this.views(tx, record.organizationId, [record]);
    return item!;
  }

  private async views(tx: AdminTransaction, organizationId: string, records: ProcessDefect[], summary = false) {
    if (records.length === 0) return [];
    const ids = Prisma.join(records.map(record => Prisma.sql`${record.id}::uuid`));
    const scope = Prisma.sql`organization_id = ${organizationId}::uuid AND defect_id IN (${ids})`;
    const registrantIds = [...new Set(records.filter(record => record.sourceKind !== 'IMS').map(record => record.createdById))];
    const [materialRows, verificationRows, ledgerRows, classificationRows, duplicateRows, registrants, dispositionRows] = await Promise.all([
      this.materialRows(tx, scope),
      summary ? [] : this.materialVerificationHistory(tx, scope),
      summary ? [] : tx.$queryRaw<(ProcessLedgerHistory & { defectId: string })[]>`SELECT id, defect_id AS "defectId", from_status AS "fromStatus", to_status AS "toStatus", actor_user_id AS "actorUserId", reason,
        recorded_at AS "recordedAt", defect_version AS "defectVersion" FROM process_defect_ledger_history WHERE ${scope} ORDER BY defect_version, id`,
      summary ? [] : tx.$queryRaw<(ProcessClassificationHistory & { defectId: string })[]>`SELECT id, defect_id AS "defectId", previous_category AS "previousCategory", category,
        actor_user_id AS "actorUserId", recorded_at AS "recordedAt", defect_version AS "defectVersion"
        FROM process_defect_classification_history WHERE ${scope} ORDER BY defect_version, id`,
      records.some(record => record.traceCode && record.operationCode) ? tx.$queryRaw<{ id: string; duplicateCount: bigint }[]>`WITH selected AS (
          SELECT id, operation_code, trace_code FROM process_defects WHERE organization_id = ${organizationId}::uuid AND id IN (${ids})
          AND operation_code <> '' AND trace_code <> ''
        ), counts AS (
          SELECT operation_code, trace_code, count(*) AS total FROM process_defects
          JOIN (SELECT DISTINCT operation_code, trace_code FROM selected) AS selected_pairs USING (operation_code, trace_code)
          WHERE organization_id = ${organizationId}::uuid AND archived_at IS NULL GROUP BY operation_code, trace_code
        ) SELECT selected.id, counts.total AS "duplicateCount" FROM selected JOIN counts USING (operation_code, trace_code)` : [],
      registrantIds.length ? tx.user.findMany({ where: { id: { in: registrantIds } }, select: { id: true, fullName: true, username: true } }) : [],
      summary ? [] : tx.processDefectDispositionHistory.findMany({ where: { organizationId, defectId: { in: records.map(record => record.id) } },
        select: { id: true, defectId: true, dispositionPlan: true, dispositionProgress: true, dispositionCompletedAt: true, actorUserId: true, defectVersion: true, recordedAt: true },
        orderBy: { defectVersion: 'asc' } }),
    ]);
    const verificationsByDefect = groupByDefect(verificationRows);
    const verificationsByMaterial = new Map<string, ProcessMaterialVerificationHistory[]>();
    for (const history of verificationsByDefect.values()) {
      for (const entry of history) appendToGroup(verificationsByMaterial, entry.materialItemId, entry);
    }
    const materialsByDefect = new Map<string, ProcessDefectMaterial[]>();
    for (const item of materialRows) appendToGroup(materialsByDefect, item.defectId, { ...item, verificationHistory: verificationsByMaterial.get(item.id) ?? [] });
    const ledgerByDefect = groupByDefect(ledgerRows);
    const classificationsByDefect = groupByDefect(classificationRows);
    const dispositionsByDefect = groupByDefect(dispositionRows);
    const countsByDefect = new Map(duplicateRows.map(row => [row.id, Number(row.duplicateCount)]));
    const registrantsById = new Map(registrants.map(user => [user.id, user.fullName ?? employeeNumberMask]));
    return records.map(record => {
      const materials = materialsByDefect.get(record.id) ?? [];
      const saved = processProjectSnapshot(record.projectSnapshot);
      const componentProject = saved ? { outcome: 'matched' as const, componentCode: saved.componentCode,
        mapping: { ...saved.mapping, productCategory: record.productCategory, productSubcategory: record.productSubcategory }, project: saved.project,
        issues: [] } : null;
      const matchingCount = countsByDefect.get(record.id) ?? 0;
      const duplicateCount = matchingCount && !record.archivedAt ? matchingCount - 1 : matchingCount;
      const issues = [
        ...(!record.description.trim() ? ['DESCRIPTION_EMPTY'] : []), ...(record.defectTypeCode === null ? ['DEFECT_TYPE_UNKNOWN'] : []),
        ...(record.defectQuantity === null ? ['DEFECT_QUANTITY_UNKNOWN'] : []), ...(record.occurredAt === null ? ['OCCURRED_AT_UNKNOWN'] : []),
        ...(duplicateCount ? ['SAME_OPERATION_TRACE_DUPLICATE'] : []), ...(componentProject?.issues ?? []),
        ...(record.projectCode && componentProject?.project && record.projectCode !== componentProject.project.code ? ['MANUAL_PROJECT_DIFFERS'] : []),
        ...record.registrationIssues,
        ...(record.registrationVersion === null ? ['HISTORICAL_ASSOCIATION_UNCONFIRMED'] : [
          ...(!saved ? ['PROJECT_MAPPING_PENDING'] : []), ...(!record.productSubcategory ? ['PRODUCT_SUBCATEGORY_PENDING'] : []),
          ...(!record.operationSector ? ['OPERATION_SECTOR_PENDING'] : []),
          ...(record.sourceKind === 'IMS' && !record.externalRecordKey ? ['SOURCE_IDENTITY_INCOMPLETE'] : []),
        ]),
      ];
      return { ...record, projectStage: saved?.project.stage ?? null, projectName: saved?.project.name ?? null,
        registeredByName: record.sourceKind === 'IMS' ? '自动' : registrantsById.get(record.createdById) ?? null,
        materialCode: materials[0]?.materialCode ?? null, supplierOrganizationId: materials[0]?.supplierOrganizationId ?? null,
        materials, materialVerificationHistory: verificationsByDefect.get(record.id) ?? [], ledgerHistory: ledgerByDefect.get(record.id) ?? [],
        classificationHistory: classificationsByDefect.get(record.id) ?? [], dispositionHistory: dispositionsByDefect.get(record.id) ?? [], componentProject, duplicateCount, issues };
    });
  }

  private completionFor(tx: AdminTransaction, organizationId: string, facts: ReturnType<typeof normalizeProcessDefectFacts>, previous?: ProcessDefect, correctedFields: readonly string[] = []) {
    return (this.completion ?? new ProcessDefectCompletionService(this.prisma, this.audit, this.projects)).derive(tx, organizationId, facts, previous, correctedFields);
  }

  private async validateReferences(tx: AdminTransaction, organizationId: string, facts: ReturnType<typeof normalizeProcessDefectFacts>) {
    if (facts.defectTypeCode) {
      const type = await tx.processDefectType.findUnique({ where: { organizationId_code: { organizationId, code: facts.defectTypeCode } } });
      if (!type?.active) reject('PROCESS_DEFECT_TYPE_NOT_FOUND', 400);
    }
  }
}
