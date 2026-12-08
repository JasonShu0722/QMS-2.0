import { BadRequestException, Body, Controller, Get, Headers, Param, Put, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiParam, ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from './common/contracts/error-response.js';
import { requestTraceId } from './common/contracts/request-trace.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from './common/guards/authenticated.guard.js';
import type { ProblemWorkflowScope } from './common/problem-workflow/problem-workflow-access.js';
import { ProblemWorkflowConfigurationDto, UpdateProblemWorkflowConfigurationDto } from './common/problem-workflow/problem-workflow-configuration.dto.js';
import { RequireAccess } from './modules/authorization/access.decorator.js';
import { ProblemWorkflowConfigurationService } from './problem-workflow-configuration.service.js';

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

@Controller('api/v1/problem-workflow-configurations/:scope')
@ApiParam({ name: 'scope', enum: Object.keys(scopes) })
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class ProblemWorkflowConfigurationController {
  constructor(private readonly service: ProblemWorkflowConfigurationService) {}

  @Get()
  @RequireAccess({ featurePermission: manage, organizationScope: sessionScope })
  @ApiOkResponse({ type: ProblemWorkflowConfigurationDto })
  get(@Req() request: AuthorizedRequest, @Param('scope') slug: string) {
    const scope = workflowScope(slug);
    return this.service.get(actorOf(request), scope);
  }

  @Put()
  @RequireAccess({ featurePermission: manage, organizationScope: sessionScope })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'x-csrf-token', required: true })
  @ApiOkResponse({ type: ProblemWorkflowConfigurationDto })
  update(@Req() request: AuthorizedRequest, @Param('scope') slug: string, @Body() input: UpdateProblemWorkflowConfigurationDto, @Headers('idempotency-key') key?: string) {
    const scope = workflowScope(slug);
    return this.service.update(actorOf(request), scope, input, requestTraceId(request), key);
  }
}
