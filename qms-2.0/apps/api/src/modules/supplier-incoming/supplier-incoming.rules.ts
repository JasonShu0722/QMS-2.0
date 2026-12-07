import { HttpException } from '@nestjs/common';
import { isUUID } from 'class-validator';

export const READ_PERMISSION = 'supplier-incoming:inspections:read';
export const WRITE_PERMISSION = 'supplier-incoming:inspections:write';

export type IncomingConclusion = 'PENDING' | 'PASS' | 'NG';
export type IncomingStatus = 'DRAFT' | 'COMPLETED' | 'CORRECTED';

export function fail(code: string, status = 400): never {
  throw new HttpException({ code, message: code }, status);
}

export function canonicalUuid(value: string) {
  if (!isUUID(value)) fail('SUPPLIER_INCOMING_INPUT_INVALID');
  return value.toLowerCase();
}

export function text(value: string | undefined | null, max: number, code = 'SUPPLIER_INCOMING_INPUT_INVALID'): string {
  const result = value?.trim();
  if (!result || result.length > max) fail(code);
  return result;
}

export function positive(value: number, code = 'SUPPLIER_INCOMING_INPUT_INVALID'): number {
  if (!Number.isSafeInteger(value) || value <= 0) fail(code);
  return value;
}

export function normalizeItems(items: { order: number; name: string; measuredValue?: string; result: string }[]) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 200) fail('SUPPLIER_INCOMING_ITEMS_INVALID');
  const orders = new Set<number>();
  return items.map((item) => {
    const order = positive(item.order);
    if (orders.has(order)) fail('SUPPLIER_INCOMING_ITEMS_INVALID');
    orders.add(order);
    if (!['PASS', 'NG', 'NA'].includes(item.result)) fail('SUPPLIER_INCOMING_ITEMS_INVALID');
    return { order, name: text(item.name, 200), measuredValue: item.measuredValue?.trim() || null, result: item.result };
  });
}

export function assertQuantities(received: number, sampled: number) {
  positive(received); positive(sampled);
  if (sampled > received) fail('SUPPLIER_INCOMING_SAMPLE_EXCEEDS_RECEIPT');
}

export function assertDefectQuantities(received: number | null, sampled: number | null, defect: number | null) {
  for (const quantity of [received, sampled, defect]) {
    if (quantity !== null && (!Number.isInteger(quantity) || quantity <= 0 || quantity > 2147483647)) fail('SUPPLIER_INCOMING_INPUT_INVALID');
  }
  if (received !== null && sampled !== null && sampled > received) fail('SUPPLIER_INCOMING_SAMPLE_EXCEEDS_RECEIPT');
  if (received !== null && defect !== null && defect > received) fail('SUPPLIER_INCOMING_DEFECT_EXCEEDS_RECEIPT');
}

export function incomingCalendarDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) {
    fail('SUPPLIER_INCOMING_DATE_INVALID');
  }
  return value;
}

export function checkReadiness<Kind extends string>(input: {
  barcode: string | null;
  expectedBarcode: string | null;
  conclusion: string | null;
  requirements: { kind: Kind }[];
  evidence: { kind: Kind; fileIds: string[] }[];
}) {
  return {
    barcodeStatus: !input.barcode || !input.expectedBarcode ? 'UNVERIFIED' as const
      : input.barcode === input.expectedBarcode ? 'MATCH' as const : 'MISMATCH' as const,
    missingEvidence: input.requirements.filter(({ kind }) => !input.evidence.some(item => item.kind === kind && item.fileIds.length > 0)).map(({ kind }) => kind),
  };
}
