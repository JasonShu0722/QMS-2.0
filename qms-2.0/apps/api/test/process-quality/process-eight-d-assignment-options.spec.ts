import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ProcessEightDService } from '../../src/modules/process-quality/process-eight-d.service.js';

describe('8D owner eligibility diagnostics', () => {
  const actor = { id: randomUUID(), organizationId: randomUUID(), accountType: 'INTERNAL' as const, sessionId: randomUUID() };
  const sectionDepartmentId = randomUUID();
  const grants = ['account:users:read', 'organization:structure:read'];

  function options(access: string[], hasAssignments: boolean, search?: string, userTotal = 0, section: string | null = sectionDepartmentId) {
    const service = Object.assign(Object.create(ProcessEightDService.prototype), {
      transaction: async (work: (tx: unknown) => unknown) => work({ $queryRaw: async () => [{ users: [], userTotal, hasAssignments }] }),
      feature: async (_tx: unknown, _org: string, _user: string, permission: string) => access.includes(permission),
      authorize: async () => {},
      responsibilities: { workflowDepartmentOptions: async () => ({ items: [], total: 0 }) },
    }) as ProcessEightDService;
    return service.assignmentOptions(actor, { action: 'ISSUE', sectionDepartmentId: section ?? undefined, page: 1, pageSize: 20, search });
  }

  it.each([[true, 'MISSING_BUSINESS_PERMISSIONS'], [false, 'NO_ACTIVE_ASSIGNMENT']] as const)(
    'returns only a section-level reason when active assignments exist = %s', async (hasAssignments, emptyReason) => {
      expect(await options(grants, hasAssignments)).toEqual({ departments: [], departmentTotal: 0, users: [], userTotal: 0, page: 1, pageSize: 20, emptyReason });
    },
  );

  it('omits staff information for restricted, filtered, unscoped and nonempty queries', async () => {
    for (const result of [await options([], true), await options([grants[0]!], false), await options([grants[1]!], true),
      await options(grants, true, '张'), await options(grants, true, '', 0, null), await options(grants, true, '', 5)]) {
      expect(result).not.toHaveProperty('emptyReason');
      expect(result).not.toHaveProperty('hasAssignments');
    }
  });
});
