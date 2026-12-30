import { BadRequestException, Injectable } from '@nestjs/common';
import { PROBLEM_WORKFLOW_SCOPES, assertProblemWorkflowScope, lockProblemWorkflow, readProblemWorkflowRevision, type ProblemWorkflowRevision, type ProblemWorkflowScope } from './common/problem-workflow/problem-workflow-access.js';
import type { ProblemWorkflowConfigurationDto, UpdateProblemWorkflowConfigurationDto } from './common/problem-workflow/problem-workflow-configuration.dto.js';
import { businessPeople, type BusinessPersonQueryDto } from './common/security/business-person.js';
import { adminPermissions, AdminMutationService, adminError, assertAdminAccess, type AdminActor, type AdminTransaction } from './common/security/admin-mutation.service.js';
import { assertActiveAuthentication } from './common/security/session-security.js';
import { PrismaService } from './database/prisma.service.js';
import { AuditLogService } from './modules/audit-log/audit-log.service.js';
import { listEffectiveOrganizationPositions } from './modules/organization/organization-runtime.read-model.js';

const manage = 'workflow:manage';
const action = 'PROBLEM_WORKFLOW_CONFIGURATION_UPDATED';

function configuration(scope: ProblemWorkflowScope, revision: ProblemWorkflowRevision, positions: ProblemWorkflowConfigurationDto['positions']): ProblemWorkflowConfigurationDto {
  return { version: revision.version, positions, stages: PROBLEM_WORKFLOW_SCOPES[scope].map(stage => ({ stage, positionIds: revision.stages[stage] ?? [] })) };
}

@Injectable()
export class ProblemWorkflowConfigurationService {
  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService, private readonly audit: AuditLogService) {}

  candidates(actor: AdminActor, query: BusinessPersonQueryDto) {
    const organizationId = query.organizationId ?? actor.organizationId;
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor);
      if (actor.accountType !== 'INTERNAL') adminError('FEATURE_PERMISSION_DENIED', 403);
      const allowed = await adminPermissions(tx, actor.id, organizationId);
      const required = query.role === 'SQE' ? ['customer-quality:complaints:write', 'process-quality:defects:write', 'material-analysis:requests:assign', 'material-analysis:requests:create']
        : ['customer-quality:complaints:write', ...(query.role === 'FOLLOWER' ? ['customer-quality:complaints:read'] : []), ...(query.role === 'QUALITY_ENGINEER' ? ['customer-quality:complaints:reassign'] : [])];
      const grant = required.find(p => allowed.includes(p));
      if (!grant) adminError('FEATURE_PERMISSION_DENIED', 403);
      await assertAdminAccess(tx, actor, organizationId, grant);
      await assertProblemWorkflowScope(tx, { ...actor, scopeOrganizationId: organizationId }, organizationId);
      return businessPeople(tx, organizationId, query.role, query);
    });
  }

  get(actor: AdminActor, scope: ProblemWorkflowScope) {
    const { organizationId } = actor;
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor);
      await assertAdminAccess(tx, actor, organizationId, manage);
      await assertProblemWorkflowScope(tx, actor, organizationId);
      return configuration(scope, await readProblemWorkflowRevision(tx, organizationId, scope), await listEffectiveOrganizationPositions(tx, organizationId));
    });
  }

  update(actor: AdminActor, scope: ProblemWorkflowScope, input: UpdateProblemWorkflowConfigurationDto, traceId: string, key?: string) {
    const { organizationId } = actor;
    const allowed: readonly string[] = PROBLEM_WORKFLOW_SCOPES[scope];
    if (input.stages.some(item => !item || !allowed.includes(item.stage))) throw new BadRequestException();
    const stages: ProblemWorkflowRevision['stages'] = Object.fromEntries(input.stages.map(({ stage, positionIds }) => [stage, [...new Set(positionIds.map(id => id.toLowerCase()))].sort()]));
    const authorize = async (tx: AdminTransaction) => {
      await lockProblemWorkflow(tx, organizationId, scope, false);
      await assertProblemWorkflowScope(tx, actor, organizationId);
    };
    return this.mutations.run({ actor, organizationId, key, traceId, action, permission: manage, isolationLevel: 'ReadCommitted',
      payload: { scope, expectedVersion: input.expectedVersion, stages } }, async tx => {
      const current = await readProblemWorkflowRevision(tx, organizationId, scope);
      if (current.version !== input.expectedVersion) adminError('CONCURRENCY_CONFLICT', 409);
      const positions = await listEffectiveOrganizationPositions(tx, organizationId);
      const available = new Set(positions.map(position => position.id));
      if (Object.values(stages).some(ids => ids.some(id => !available.has(id)))) throw new BadRequestException();
      const version = current.version + 1;
      await tx.$executeRaw`INSERT INTO problem_workflow_configuration_revisions (organization_id, scope, version, stages, updated_by_id)
        VALUES (${organizationId}::uuid, ${scope}, ${version}, ${JSON.stringify(stages)}::jsonb, ${actor.id}::uuid)`;
      await this.audit.record({ organizationId, actorUserId: actor.id, action, resourceType: scope,
        resourceId: organizationId, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: version } }, tx);
      return configuration(scope, { version, stages }, positions);
    }, authorize);
  }
}
