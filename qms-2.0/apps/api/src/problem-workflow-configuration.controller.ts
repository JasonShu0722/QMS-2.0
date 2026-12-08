import { BadRequestException, Body, Controller, Get, Headers, Param, Put, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiParam, ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from './common/contracts/error-response.js';
import { requestTraceId } from './common/contracts/request-trace.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from './common/guards/authenticated.guard.js';
import { PROBLEM_WORKFLOW_SCOPES, assertProblemWorkflowScope, lockProblemWorkflow, readProblemWorkflowRevision, type ProblemWorkflowRevision, type ProblemWorkflowScope } from './common/problem-workflow/problem-workflow-access.js';
import { ProblemWorkflowConfigurationDto, UpdateProblemWorkflowConfigurationDto } from './common/problem-workflow/problem-workflow-configuration.dto.js';
import { AdminMutationService, adminError, assertAdminAccess, type AdminTransaction } from './common/security/admin-mutation.service.js';
import { assertActiveAuthentication } from './common/security/session-security.js';
import { PrismaService } from './database/prisma.service.js';
import { AuditLogService } from './modules/audit-log/audit-log.service.js';
import { RequireAccess } from './modules/authorization/access.decorator.js';
import { listEffectiveOrganizationPositions } from './modules/organization/organization-runtime.read-model.js';

const manage = 'workflow:manage';
const sessionScope = { source: 'session' } as const;
const scopes = { 'customer-ledger': 'CUSTOMER_LEDGER', 'customer-eight-d': 'CUSTOMER_EIGHT_D', 'incoming-ledger': 'INCOMING_LEDGER', 'incoming-eight-d': 'INCOMING_EIGHT_D' } as const;

function workflowScope(slug: string): ProblemWorkflowScope {
  if (!Object.hasOwn(scopes, slug)) throw new BadRequestException();
  return scopes[slug as keyof typeof scopes];
}

function actorOf(request: AuthorizedRequest) {
  const { id, user } = request[AUTHENTICATED_SESSION]!;
  return { ...user, sessionId: id, scopeOrganizationId: request.authorizedOrganizationId };
}

function configuration(scope: ProblemWorkflowScope, revision: ProblemWorkflowRevision, positions: ProblemWorkflowConfigurationDto['positions']): ProblemWorkflowConfigurationDto {
  return { version: revision.version, positions, stages: PROBLEM_WORKFLOW_SCOPES[scope].map(stage => ({ stage, positionIds: revision.stages[stage] ?? [] })) };
}

@Controller('api/v1/problem-workflow-configurations/:scope')
@ApiParam({ name: 'scope', enum: Object.keys(scopes) })
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class ProblemWorkflowConfigurationController {
  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService, private readonly audit: AuditLogService) {}

  @Get()
  @RequireAccess({ featurePermission: manage, organizationScope: sessionScope })
  @ApiOkResponse({ type: ProblemWorkflowConfigurationDto })
  get(@Req() request: AuthorizedRequest, @Param('scope') slug: string) {
    const scope = workflowScope(slug);
    const actor = actorOf(request);
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor);
      await assertAdminAccess(tx, actor, actor.organizationId, manage);
      await assertProblemWorkflowScope(tx, actor, actor.organizationId);
      return configuration(scope, await readProblemWorkflowRevision(tx, actor.organizationId, scope), await listEffectiveOrganizationPositions(tx, actor.organizationId));
    });
  }

  @Put()
  @RequireAccess({ featurePermission: manage, organizationScope: sessionScope })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'x-csrf-token', required: true })
  @ApiOkResponse({ type: ProblemWorkflowConfigurationDto })
  update(@Req() request: AuthorizedRequest, @Param('scope') slug: string, @Body() input: UpdateProblemWorkflowConfigurationDto, @Headers('idempotency-key') key?: string) {
    const scope = workflowScope(slug);
    const actor = actorOf(request);
    const { organizationId } = actor;
    const traceId = requestTraceId(request);
    const allowed: readonly string[] = PROBLEM_WORKFLOW_SCOPES[scope];
    if (input.stages.some(item => !item || !allowed.includes(item.stage))) throw new BadRequestException();
    const stages: ProblemWorkflowRevision['stages'] = Object.fromEntries(input.stages.map(({ stage, positionIds }) => [stage, [...new Set(positionIds.map(id => id.toLowerCase()))].sort()]));
    const authorize = async (tx: AdminTransaction) => {
      await lockProblemWorkflow(tx, organizationId, scope, false);
      await assertProblemWorkflowScope(tx, actor, organizationId);
    };
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'PROBLEM_WORKFLOW_CONFIGURATION_UPDATED', permission: manage, isolationLevel: 'ReadCommitted',
      payload: { scope, expectedVersion: input.expectedVersion, stages } }, async tx => {
      const current = await readProblemWorkflowRevision(tx, organizationId, scope);
      if (current.version !== input.expectedVersion) adminError('CONCURRENCY_CONFLICT', 409);
      const positions = await listEffectiveOrganizationPositions(tx, organizationId);
      const available = new Set(positions.map(position => position.id));
      if (Object.values(stages).some(ids => ids.some(id => !available.has(id)))) throw new BadRequestException();
      const version = current.version + 1;
      await tx.$executeRaw`INSERT INTO problem_workflow_configuration_revisions (organization_id, scope, version, stages, updated_by_id)
        VALUES (${organizationId}::uuid, ${scope}, ${version}, ${JSON.stringify(stages)}::jsonb, ${actor.id}::uuid)`;
      await this.audit.record({ organizationId, actorUserId: actor.id, action: 'PROBLEM_WORKFLOW_CONFIGURATION_UPDATED', resourceType: scope,
        resourceId: organizationId, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: version } }, tx);
      return configuration(scope, { version, stages }, positions);
    }, authorize);
  }
}
