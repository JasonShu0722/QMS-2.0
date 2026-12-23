import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { materialDefectSources, materialDefectStatuses } from './material-defects.dto.js';

const textOperators = ['EQ', 'NE', 'CONTAINS', 'NOT_CONTAINS', 'EMPTY', 'NOT_EMPTY'];
const orderedOperators = ['EQ', 'NE', 'GTE', 'LTE', 'AFTER', 'BEFORE', 'EMPTY', 'NOT_EMPTY'];
const enumOperators = ['EQ', 'NE', 'EMPTY', 'NOT_EMPTY'];

type FilterOperator = 'EQ' | 'NE' | 'CONTAINS' | 'NOT_CONTAINS' | 'EMPTY' | 'NOT_EMPTY' | 'GTE' | 'LTE' | 'AFTER' | 'BEFORE';
const sharedFields = {
  source: 'enum', sourceNumber: 'text', materialCode: 'text', materialName: 'text', materialBatch: 'text',
  supplierName: 'text', supplierCode: 'text', sqeName: 'text', verification: 'text',
} as const;
const ledgerFields = { ...sharedFields, problemDate: 'date', description: 'text', defectQuantity: 'number', status: 'enum', severity: 'text', traceCode: 'text', analysisCompletedOn: 'date' } as const;
const eightDFields = { ...sharedFields, reportNumber: 'text', title: 'text', severity: 'text', stage: 'text', ownerName: 'text', dueAt: 'date', eightDStatus: 'text' } as const;
export type MaterialDefectFilterField = keyof typeof ledgerFields | keyof typeof eightDFields;
export interface LedgerFilter { field: MaterialDefectFilterField; operator: FilterOperator; value?: string }
export interface LedgerFilterGroup { logic: 'ALL' | 'ANY'; items: LedgerFilter[] }

function invalid(): never { throw new BadRequestException('Invalid material defect filters'); }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isDay(value: string) {
  const date = new Date(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value && !value.startsWith('0000');
}

export function parseMaterialDefectFilters(raw: string | undefined, view: 'ledger' | 'eight-d'): LedgerFilterGroup | undefined {
  if (raw === undefined) return undefined;
  if (raw.length > 4096) invalid();
  let group: unknown;
  try { group = JSON.parse(raw); } catch { invalid(); }
  if (!isRecord(group) || (group.logic !== 'ALL' && group.logic !== 'ANY') || !Array.isArray(group.items) || group.items.length > 12) invalid();
  const fields: Readonly<Record<string, 'enum' | 'text' | 'date' | 'number'>> = view === 'ledger' ? ledgerFields : eightDFields;
  const items = group.items.map((item: unknown): LedgerFilter => {
    if (!isRecord(item) || typeof item.field !== 'string' || !Object.hasOwn(fields, item.field) || typeof item.operator !== 'string') invalid();
    const field = item.field as MaterialDefectFilterField;
    const kind = fields[field];
    const operators = kind === 'text' ? textOperators : kind === 'enum' ? enumOperators : orderedOperators;
    if (!operators.includes(item.operator)) invalid();
    const operator = item.operator as FilterOperator;
    if (operator === 'EMPTY' || operator === 'NOT_EMPTY') return { field, operator };
    if (typeof item.value !== 'string' || !item.value.trim() || item.value.length > 200) invalid();
    const value = item.value.trim();
    if (kind === 'date' && !isDay(value)) invalid();
    if (kind === 'number' && (!/^\d{1,10}$/.test(value) || Number(value) > 2147483647)) invalid();
    if (field === 'source' && !materialDefectSources.some(source => source === value)) invalid();
    if (field === 'status' && !materialDefectStatuses.some(status => status === value)) invalid();
    return { field, operator, value };
  });
  return items.length ? { logic: group.logic, items } : undefined;
}

const materialFields = new Set<MaterialDefectFilterField>(['materialCode', 'materialName', 'materialBatch', 'supplierName', 'supplierCode', 'sqeName', 'verification']);
const sourceFields = new Set<MaterialDefectFilterField>(['source', 'sourceNumber', ...materialFields]);
export const isMaterialFilter = (filter: LedgerFilter) => materialFields.has(filter.field);
export const isSourceFilter = (filter: LedgerFilter) => sourceFields.has(filter.field);

export function materialDefectFilterCondition(column: Prisma.Sql, filter: LedgerFilter): Prisma.Sql {
  const normalized = Prisma.sql`NULLIF(BTRIM(${column}::text), '')`;
  if (filter.operator === 'EMPTY') return Prisma.sql`${normalized} IS NULL`;
  if (filter.operator === 'NOT_EMPTY') return Prisma.sql`${normalized} IS NOT NULL`;
  const operand = filter.value!;
  const numeric = filter.field === 'defectQuantity';
  const left = numeric ? column : Prisma.sql`LOWER(${normalized})`;
  const right = numeric ? Prisma.sql`${Number(operand)}` : Prisma.sql`${operand.toLowerCase()}`;
  switch (filter.operator) {
    case 'EQ': return Prisma.sql`${left} = ${right}`;
    case 'NE': return Prisma.sql`${left} <> ${right}`;
    case 'CONTAINS': return Prisma.sql`strpos(${left}, ${right}) > 0`;
    case 'NOT_CONTAINS': return Prisma.sql`strpos(${left}, ${right}) = 0`;
    case 'GTE': return Prisma.sql`${left} >= ${right}`;
    case 'LTE': return Prisma.sql`${left} <= ${right}`;
    case 'AFTER': return Prisma.sql`${left} > ${right}`;
    case 'BEFORE': return Prisma.sql`${left} < ${right}`;
  }
}
