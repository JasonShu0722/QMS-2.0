import { ACTIVE_PERMISSION_CODES, ADMIN_PERMISSIONS, INTERNAL_PLATFORM_PERMISSION_CODES, PERMISSION_CATALOG } from '../../src/modules/authorization/permission-catalog.js';

it('registers guarded supplier 8D actions without automatic ordinary-administrator grants', () => {
  const codes = ['read', 'issue', 'work', 'reassign', 'deadlines', 'report', 'copy'].map(action => `supplier-quality:issues:${action}`);
  const entry = PERMISSION_CATALOG.flatMap(group => group.modules).find(module => module.key === 'supplier-eight-d');
  expect(entry?.status).toBe('active');
  expect(entry?.operations.map(operation => operation.code)).toEqual(codes);
  expect(entry?.operations.every(operation => operation.enforcement === 'guarded')).toBe(true);
  for (const code of codes) {
    expect(ACTIVE_PERMISSION_CODES.filter(value => value === code)).toHaveLength(1);
    expect(ADMIN_PERMISSIONS).not.toContain(code);
  }
});

it('registers incoming report maintenance in its own group and grants platform administrator projection', () => {
  const incoming = 'supplier-incoming:issues:maintain';
  const modules = PERMISSION_CATALOG.flatMap(group => group.modules);
  expect(modules.find(module => module.key === 'incoming-issues')?.operations).toContainEqual({
    code: incoming, name: '维护来料问题报告', enforcement: 'guarded',
  });
  expect(ACTIVE_PERMISSION_CODES.filter(code => code === incoming)).toHaveLength(1);
  expect(INTERNAL_PLATFORM_PERMISSION_CODES).toContain(incoming);
  expect(ADMIN_PERMISSIONS).not.toContain(incoming);
});
