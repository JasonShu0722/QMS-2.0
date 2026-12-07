import { HttpException } from '@nestjs/common';
import { assertQuantities, normalizeItems, text } from '../../src/modules/supplier-incoming/supplier-incoming.rules.js';
import * as rules from '../../src/modules/supplier-incoming/supplier-incoming.rules.js';

const domain = rules as typeof rules & {
  assertDefectQuantities(received: number | null, sampled: number | null, defect: number | null): void;
  incomingCalendarDate(value: string): string;
  checkReadiness(input: { barcode: string | null; expectedBarcode: string | null; conclusion: string | null; requirements: { kind: string }[]; evidence: { kind: string; fileIds: string[] }[] }): unknown;
  canonicalUuid(value: string): string;
};

function thrown(callback: () => unknown) { try { callback(); return null; } catch (error) { return (error as HttpException).getResponse() as { code: string }; } }

describe('supplier incoming rules', () => {
  it('requires positive quantities and bounded samples', () => {
    expect(() => assertQuantities(10, 11)).toThrow(HttpException);
    expect(() => assertQuantities(0, 1)).toThrow(HttpException);
    expect(() => assertQuantities(10, 11)).toThrow(expect.objectContaining({ response: expect.objectContaining({ code: 'SUPPLIER_INCOMING_SAMPLE_EXCEEDS_RECEIPT' }) }));
  });

  it('normalizes and rejects duplicate item order', () => {
    expect(normalizeItems([{ order: 1, name: '外观', result: 'PASS' }])).toEqual([{ order: 1, name: '外观', measuredValue: null, result: 'PASS' }]);
    expect(() => normalizeItems([{ order: 1, name: '外观', result: 'PASS' }, { order: 1, name: '尺寸', result: 'NG' }])).toThrow(HttpException);
  });

  it('rejects blank text', () => {
    expect(() => text('  ', 100)).toThrow(HttpException);
    expect(thrown(() => text('  ', 100))).toEqual({ code: 'SUPPLIER_INCOMING_INPUT_INVALID', message: 'SUPPLIER_INCOMING_INPUT_INVALID' });
  });

  it('allows unknown defect quantities and keeps the sample bound independent', () => {
    expect(() => domain.assertDefectQuantities(100, 10, null)).not.toThrow();
    expect(() => domain.assertDefectQuantities(100, 10, 15)).not.toThrow();
    expect(() => domain.assertDefectQuantities(100, 101, null)).toThrow(HttpException);
    expect(() => domain.assertDefectQuantities(100, 10, 101)).toThrow(HttpException);
  });

  it('preserves the original local calendar date and rejects impossible dates', () => {
    expect(domain.incomingCalendarDate('2026-12-07')).toBe('2026-12-07');
    expect(() => domain.incomingCalendarDate('2026-02-30')).toThrow(HttpException);
    expect(() => domain.incomingCalendarDate('2026-12-07T00:00:00Z')).toThrow(HttpException);
  });

  it('reports barcode mismatch, missing evidence and NG conclusion independently', () => {
    expect(domain.checkReadiness({
      barcode: 'REEL-2', expectedBarcode: 'REEL-1', conclusion: 'NG',
      requirements: [{ kind: 'APPEARANCE' }, { kind: 'DYNE' }, { kind: 'ROUGHNESS' }, { kind: 'MATING_FIT' }, { kind: 'FILM_CAPACITOR_FIT' }],
      evidence: [{ kind: 'APPEARANCE', fileIds: ['photo'] }, { kind: 'DYNE', fileIds: [] }],
    })).toEqual({ barcodeStatus: 'MISMATCH', missingEvidence: ['DYNE', 'ROUGHNESS', 'MATING_FIT', 'FILM_CAPACITOR_FIT'] });
  });

  it('canonicalizes valid UUIDs while rejecting malformed values', () => {
    expect(domain.canonicalUuid('A8098C1A-F86E-11DA-BD1A-00112444BE1E')).toBe('a8098c1a-f86e-11da-bd1a-00112444be1e');
    expect(() => domain.canonicalUuid('A8098C1A-F86E-11DA-BD1A-00112444BE1X')).toThrow(HttpException);
  });
});
