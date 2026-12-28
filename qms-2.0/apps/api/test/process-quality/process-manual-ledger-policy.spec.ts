import 'reflect-metadata';
import * as ledger from '../../src/modules/process-quality/process-defect-ledger.service.js';

describe('legacy ledger write board routing', () => {
  it('requires registration on create and skips an empty initial material list', () => {
    const boards = Reflect.get(ledger, 'processDefectWriteBoards');
    expect(typeof boards).toBe('function');
    expect(boards({ factoryCode: 'FACTORY_1', materials: [], analysisProgress: undefined }, 'create')).toEqual(['REGISTRATION']);
    expect(boards({ analysisProgress: 'Investigating', responsibilityCategory: 'MATERIAL' }, 'create')).toEqual(['REGISTRATION', 'ANALYSIS', 'RESPONSIBILITY']);
  });

  it('routes partial patches and explicit clears to the affected boards only', () => {
    const boards = Reflect.get(ledger, 'processDefectWriteBoards');
    expect(typeof boards).toBe('function');
    expect(boards({ expectedVersion: 2, organizationId: 'scope', analysisProgress: null }, 'update')).toEqual(['ANALYSIS']);
    expect(boards({ expectedVersion: 2, materialCode: null, materials: [] }, 'update')).toEqual(['RESPONSIBILITY']);
    expect(boards({ description: 'Registration', analysisProgress: null, supplierOrganizationId: null }, 'update')).toEqual(['REGISTRATION', 'ANALYSIS', 'RESPONSIBILITY']);
  });
});

describe('manual process ledger normalization', () => {
  it('retains unknown facts as null rather than manufacturing quantities, dates or categories', () => {
    expect(typeof ledger.normalizeProcessDefectFacts).toBe('function');
    expect(ledger.normalizeProcessDefectFacts({})).toMatchObject({ description: '', defectTypeCode: null, defectQuantity: null, occurredAt: null, responsibilityCategory: null });
    expect(ledger.normalizeProcessDefectFacts({ responsibilityCategory: 'FALSE_POSITIVE' }).responsibilityCategory).toBe('FALSE_POSITIVE');
  });

  it('rejects malformed facts even for non-HTTP consumers', () => {
    expect(typeof ledger.normalizeProcessDefectFacts).toBe('function');
    for (const body of [{ description: null }, { description: 2 }, { defectQuantity: 0 }, { defectQuantity: -1 }, { defectQuantity: 1.5 }, { defectQuantity: 2147483648 }, { occurredAt: new Date('invalid') }, { occurredAt: '2026-10-25' }, { responsibilityCategory: 'UNKNOWN' }, { operationCode: 2 }]) {
      expect(() => ledger.normalizeProcessDefectFacts(body as never)).toThrow();
    }
  });

  it('does not persist empty UI groups, flatten multiple groups, or accept forged SQE conclusions', () => {
    expect(typeof ledger.normalizeProcessDefectMaterials).toBe('function');
    expect(ledger.normalizeProcessDefectMaterials([{}, { materialCode: '   ', notes: '' }])).toEqual([]);
    const items = ledger.normalizeProcessDefectMaterials([{ materialCode: ' M1 ', materialBatch: ' B1 ' }, { materialName: 'Part two', notes: 'unknown supplier' }]);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ materialCode: 'M1', materialBatch: 'B1', sqeUserId: null });
    for (const input of [[null], [{ verification: 'CONFIRMED_DEFECT' }], [{ materialCode: 123 }], [{ sqeUserId: 'free text' }]]) expect(() => ledger.normalizeProcessDefectMaterials(input as never)).toThrow();
  });

  it('keeps unmaintained manufacturer distinct from a clear on the identified material row', () => {
    const materialId = '12345678-1234-4123-8123-123456789abc';
    const [unmaintained, filled, cleared, blank] = ledger.normalizeProcessDefectMaterials([
      { materialCode: 'A' },
      { id: materialId, materialCode: 'B', manufacturer: ' 原厂甲 ' },
      { materialCode: 'C', manufacturer: null },
      { materialCode: 'D', manufacturer: '   ' },
    ]);
    expect(unmaintained).not.toHaveProperty('manufacturer');
    expect(filled).toMatchObject({ id: materialId, materialCode: 'B', manufacturer: '原厂甲' });
    expect(cleared).toHaveProperty('manufacturer', null);
    expect(blank).toHaveProperty('manufacturer', null);
    expect(ledger.normalizeProcessDefectMaterials([{ manufacturer: null }])).toEqual([]);
  });
});
