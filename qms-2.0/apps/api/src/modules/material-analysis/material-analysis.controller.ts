import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { requestTraceId } from '../../common/contracts/request-trace.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { RequireAccess } from '../authorization/access.decorator.js';
import { MaterialBasicEditDto, ConfirmMaterialAnalysisSourceDto, CreateMaterialAnalysisDto, MaterialAnalysisAssigneeDto, MaterialAnalysisAssigneeQueryDto, MaterialAnalysisDetailDto, MaterialAnalysisMutationDto, MaterialAnalysisPageDto, MaterialAnalysisQueryDto, MaterialAnalysisScopeDto, MaterialAnalysisSourceQueryDto, MaterialAnalysisSourceStateDto } from './material-analysis.dto.js';
import { MATERIAL_ANALYSIS_PERMISSIONS } from './material-analysis-policy.js';
import { MATERIAL_ANALYSIS_PATH } from './material-analysis-source.js';
import { MaterialAnalysisService } from './material-analysis.service.js';

const read = MATERIAL_ANALYSIS_PERMISSIONS.read;
const create = MATERIAL_ANALYSIS_PERMISSIONS.create;
const queryScope = { source: 'query', field: 'organizationId', optional: true } as const;
const bodyScope = { source: 'body', field: 'organizationId', optional: true } as const;

function actor(request: AuthorizedRequest) {
  const session = request[AUTHENTICATED_SESSION]!;
  return { ...session.user, sessionId: session.id, scopeOrganizationId: request.authorizedOrganizationId };
}

@Controller(MATERIAL_ANALYSIS_PATH)
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class MaterialAnalysisController {
  constructor(private readonly service: MaterialAnalysisService) {}

  @Get() @RequireAccess({ featurePermission: read, organizationScope: queryScope }) @ApiOkResponse({ type: MaterialAnalysisPageDto })
  list(@Req() request: AuthorizedRequest, @Query() query: MaterialAnalysisQueryDto) {
    return this.service.list(actor(request), query);
  }

  @Get('source') @RequireAccess({ featurePermission: read, organizationScope: queryScope }) @ApiOkResponse({ type: MaterialAnalysisSourceStateDto })
  source(@Req() request: AuthorizedRequest, @Query() query: MaterialAnalysisSourceQueryDto) {
    return this.service.state(actor(request), query);
  }

  @Get('assignees') @RequireAccess({ featurePermission: read, organizationScope: queryScope }) @ApiOkResponse({ type: MaterialAnalysisAssigneeDto, isArray: true })
  assignees(@Req() request: AuthorizedRequest, @Query() query: MaterialAnalysisAssigneeQueryDto) {
    return this.service.assignees(actor(request), query);
  }

  @Post('source/confirm') @RequireAccess({ featurePermission: create, organizationScope: bodyScope }) @ApiCreatedResponse({ type: MaterialAnalysisSourceStateDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  confirm(@Req() request: AuthorizedRequest, @Body() body: ConfirmMaterialAnalysisSourceDto, @Headers('idempotency-key') key?: string) {
    return this.service.confirm(actor(request), body, requestTraceId(request), key);
  }

  @Post() @RequireAccess({ featurePermission: create, organizationScope: bodyScope }) @ApiCreatedResponse({ type: MaterialAnalysisDetailDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  create(@Req() request: AuthorizedRequest, @Body() body: CreateMaterialAnalysisDto, @Headers('idempotency-key') key?: string) {
    return this.service.create(actor(request), body, requestTraceId(request), key);
  }

  @Get(':id') @RequireAccess({ featurePermission: read, organizationScope: queryScope }) @ApiOkResponse({ type: MaterialAnalysisDetailDto })
  detail(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() scope: MaterialAnalysisScopeDto) {
    return this.service.detail(actor(request), id, scope.organizationId);
  }

  @Patch(':id/basic') @RequireAccess({ featurePermission: read, organizationScope: bodyScope }) @ApiOkResponse({ type: MaterialAnalysisDetailDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  basic(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: MaterialBasicEditDto, @Headers('idempotency-key') key?: string) {
    return this.service.basic(actor(request), id, body, requestTraceId(request), key);
  }

  @Patch(':id') @RequireAccess({ featurePermission: read, organizationScope: bodyScope }) @ApiOkResponse({ type: MaterialAnalysisDetailDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  mutate(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: MaterialAnalysisMutationDto, @Headers('idempotency-key') key?: string) {
    return this.service.mutate(actor(request), id, body, requestTraceId(request), key);
  }
}
