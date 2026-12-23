import { parseMaterialDefectFilters } from '../../src/modules/material-defects/material-defects-filters.js';

describe('material defect filters', () => {
  it('accepts intersecting material and supplier conditions', () => {
    const group = { logic: 'ALL', items: [{ field: 'materialCode', operator: 'EQ', value: 'M-01' }, { field: 'supplierName', operator: 'CONTAINS', value: '电器' }] };
    expect(parseMaterialDefectFilters(JSON.stringify(group), 'ledger')).toEqual(group);
  });

  it.each([
    [{ field: 'secret', operator: 'EQ', value: 'x' }],
    [{ field: 'source', operator: 'EQ', value: 'INVALID' }],
    [{ field: 'problemDate', operator: 'EQ', value: '2026-02-31' }],
    [{ field: 'defectQuantity', operator: 'LTE', value: 'NaN' }],
    [{ field: 'eightDStatus', operator: 'EQ', value: 'OPEN' }],
  ])('rejects unsupported fields, values and query views (%o)', (item) => {
    expect(() => parseMaterialDefectFilters(JSON.stringify({ logic: 'ALL', items: [item] }), 'ledger')).toThrow();
  });
});
