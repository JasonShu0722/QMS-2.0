import { ACTIVE_PERMISSION_CODES, ADMIN_PERMISSIONS, INTERNAL_PLATFORM_PERMISSION_CODES, PERMISSION_CATALOG } from '../../src/modules/authorization/permission-catalog.js';

it('registers material analysis assignment as a guarded operation with the platform administrator projection', () => {
  const assignment = 'material-analysis:requests:assign';
  const module = PERMISSION_CATALOG.flatMap(group => group.modules).find(entry => entry.key === 'material-analysis');
  expect(module?.operations).toContainEqual({ code: assignment, name: '配置物料解析责任 SQE', enforcement: 'guarded' });
  expect(ACTIVE_PERMISSION_CODES.filter(code => code === assignment)).toHaveLength(1);
  expect(INTERNAL_PLATFORM_PERMISSION_CODES).toContain(assignment);
  expect(ADMIN_PERMISSIONS).not.toContain(assignment);
});

it('registers analysis deletion separately with default platform administrator access', () => {
  const deletion = 'material-analysis:requests:delete';
  const module = PERMISSION_CATALOG.flatMap(group => group.modules).find(entry => entry.key === 'material-analysis');
  expect(module?.operations).toContainEqual({ code: deletion, name: '删除物料解析单', enforcement: 'guarded' });
  expect(ACTIVE_PERMISSION_CODES.filter(code => code === deletion)).toHaveLength(1);
  expect(INTERNAL_PLATFORM_PERMISSION_CODES).toContain(deletion);
  expect(ADMIN_PERMISSIONS).not.toContain(deletion);
});
