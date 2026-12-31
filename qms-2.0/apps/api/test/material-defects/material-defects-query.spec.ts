import { parseMaterialDefectFilters } from '../../src/modules/material-defects/material-defects-filters.js';
import { sourceReadModel } from '../../src/modules/material-defects/material-defect-source.read-model.js';

describe('material defect filters', () => {
  it('projects batch and SQE from each customer material even without supplier profile access', () => {
    const sql = sourceReadModel('org', ['CUSTOMER'], false).sql;
    expect(sql).toContain("entry.value ->> 'materialBatch'");
    expect(sql).toContain("entry.value ->> 'responsibleSqeId'");
    expect(sql).toContain('sqe.organization_id = complaint.organization_id');
    expect(sql).not.toContain('supplier_business_profiles');
  });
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
