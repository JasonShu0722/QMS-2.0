import { Body, Controller, Get, Headers, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { requestTraceId } from '../../common/contracts/request-trace.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { RequireAccess, RequireAuthenticated } from '../authorization/access.decorator.js';
import { ProblemScopeQueryDto } from './problem-index.dto.js';
import { FOLLOWUP_DELETE_PERMISSION, FollowupDeletionCapabilityDto, FollowupDeletionCommandDto, FollowupDeletionPreviewDto,
  FollowupDeletionResultDto, FollowupDeletionSelectionDto } from './followup-deletion.dto.js';
import { FollowupDeletionService } from './followup-deletion.service.js';

const access = { featurePermission: FOLLOWUP_DELETE_PERMISSION, organizationScope: { source: 'body', field: 'organizationId' } } as const;
function actor(request: AuthorizedRequest) {
  const session = request[AUTHENTICATED_SESSION]!;
  return { ...session.user, sessionId: session.id };
}

@Controller('api/v1/problem-index')
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class FollowupDeletionController {
  constructor(private readonly deletion: FollowupDeletionService) {}

  @Get('followup-deletion-capability')
  @RequireAuthenticated()
  @ApiOkResponse({ type: FollowupDeletionCapabilityDto })
  capability(@Query() query: ProblemScopeQueryDto, @Req() request: AuthorizedRequest) {
    const current = actor(request);
    return this.deletion.capability(current, query.organizationId ?? current.organizationId);
  }

  @Post('followup-deletions/preview')
  @RequireAccess(access)
  @ApiHeader({ name: 'x-csrf-token', required: true })
  @ApiCreatedResponse({ type: FollowupDeletionPreviewDto })
  preview(@Body() selection: FollowupDeletionSelectionDto, @Req() request: AuthorizedRequest) {
    return this.deletion.preview(actor(request), selection);
  }

  @Post('followup-deletions')
  @RequireAccess(access)
  @ApiHeader({ name: 'x-csrf-token', required: true })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiCreatedResponse({ type: FollowupDeletionResultDto })
  commit(@Body() command: FollowupDeletionCommandDto, @Headers('idempotency-key') key: string | undefined, @Req() request: AuthorizedRequest) {
    return this.deletion.commit(actor(request), command, key, requestTraceId(request));
  }
}
