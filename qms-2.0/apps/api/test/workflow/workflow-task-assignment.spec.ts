import * as assignment from '../../src/modules/workflow/workflow-task-assignment.js';

describe.each([
  ['process-quality', 'process-defect', 'PROCESS_BRIEF', 'process-quality:defects:write'],
  ['customer-quality', 'customer-complaint', 'CUSTOMER_BRIEF', 'customer-quality:complaints:write'],
  ['new-product-quality', 'new-product-issue', 'NEW_PRODUCT_BRIEF', 'new-product-quality:projects:write'],
])('%s assigned brief permission', (domain, source, code, write) => {
  it('accepts only an explicit matching business action for this exact brief', () => {
    const permission = (value: unknown) => assignment.briefActionPermission(domain, source, code, value);
    expect(permission({ permission: write })).toBe(write);
    const work = domain + ':issues:work';
    expect(permission({ roleCode: 'HANDLER', permission: work })).toBe(work);
    for (const value of [null, 'HANDLER', { roleCode: 'HANDLER' }, { permission: 'workflow:act' },
      { permission: write.replace(':write', ':read') }, { permission: 'audit-management:write' }]) {
      expect(permission(value)).toBeUndefined();
    }
    expect(assignment.briefActionPermission(domain, 'other', code, { permission: write })).toBeUndefined();
    expect(assignment.briefActionPermission(domain, source, 'other', { permission: write })).toBeUndefined();
    expect(assignment.briefActionPermission('other', source, code, { permission: write })).toBeUndefined();
  });
});
