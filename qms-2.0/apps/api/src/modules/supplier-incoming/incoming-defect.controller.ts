import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiProperty, ApiQuery, ApiResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { requestTraceId } from '../../common/contracts/request-trace.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { RequireAccess } from '../authorization/access.decorator.js';
import { IncomingDefectService } from './incoming-defect.service.js';
import { CreateIncomingDefectDto, IncomingBulkDispositionDto, IncomingDefectDto, IncomingDefectPageDto, IncomingDefectQueryDto, IncomingSourceRefreshDto, IncomingVersionDto, UpdateIncomingDefectDto } from './incoming-defect.dto.js';
import { IncomingBulkDeleteDto, IncomingBulkDeleteResultDto } from './supplier-incoming.dto.js';
import { DEFECT_READ, DEFECT_WRITE } from './incoming-facts.store.js';

export function incomingActor(request: Request) { const authorized = request as AuthorizedRequest; const session = authorized[AUTHENTICATED_SESSION]!; return { ...session.user, sessionId: session.id, scopeOrganizationId: authorized.authorizedOrganizationId }; }
export const queryScope = { source: 'query', field: 'organizationId', optional: true } as const;
export const bodyScope = { source: 'body', field: 'organizationId', optional: true } as const;

export class IncomingDefectCapabilitiesDto {
  @ApiProperty() canRegister!: boolean;
  @ApiProperty() canIssue!: boolean;
  @ApiProperty() canDelete!: boolean;
  @ApiProperty() canBulkDisposition!: boolean;
}

@Controller('api/v1/supplier-incoming/defects')
@ApiCookieAuth('qms_session') @ApiResponse({ status: 'default', type: ErrorResponse })
export class IncomingDefectController {
  constructor(private readonly service: IncomingDefectService) {}
  @Get() @ApiOkResponse({ type: IncomingDefectPageDto }) @RequireAccess({ featurePermission: DEFECT_READ, organizationScope: queryScope })
  list(@Req() request: Request, @Query() query: IncomingDefectQueryDto) { return this.service.list(incomingActor(request), query); }
  @Get('capabilities') @ApiOkResponse({ type: IncomingDefectCapabilitiesDto }) @RequireAccess({ featurePermission: DEFECT_READ, organizationScope: queryScope })
  @ApiQuery({ name: 'organizationId', required: false, schema: { type: 'string', format: 'uuid' } })
  capabilities(@Req() request: Request) { return this.service.capabilities(incomingActor(request)); }
  @Get(':id') @ApiOkResponse({ type: IncomingDefectDto }) @RequireAccess({ featurePermission: DEFECT_READ, organizationScope: queryScope })
  detail(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string) { return this.service.detail(incomingActor(request), id); }
  @Post() @ApiCreatedResponse({ type: IncomingDefectDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: DEFECT_WRITE, organizationScope: bodyScope })
  create(@Req() request: Request, @Body() input: CreateIncomingDefectDto) { return this.service.create(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Post('bulk-delete') @ApiCreatedResponse({ type: IncomingBulkDeleteResultDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: DEFECT_WRITE, organizationScope: bodyScope })
  bulkDelete(@Req() request: Request, @Body() input: IncomingBulkDeleteDto) { return this.service.bulkDelete(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Post('bulk-disposition') @ApiCreatedResponse({ type: [IncomingDefectDto] }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: DEFECT_WRITE, organizationScope: bodyScope })
  bulkDisposition(@Req() request: Request, @Body() input: IncomingBulkDispositionDto) { return this.service.bulkDisposition(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Put(':id') @ApiOkResponse({ type: IncomingDefectDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: DEFECT_WRITE, organizationScope: queryScope })
  update(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateIncomingDefectDto) { return this.service.update(incomingActor(request), id, input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Put(':id/submit') @ApiOkResponse({ type: IncomingDefectDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: DEFECT_WRITE, organizationScope: queryScope })
  submit(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: IncomingVersionDto) { return this.service.submit(incomingActor(request), id, input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Put(':id/source-refresh') @ApiOkResponse({ type: IncomingDefectDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: DEFECT_WRITE, organizationScope: queryScope })
  refreshSource(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: IncomingSourceRefreshDto) { return this.service.refreshSource(incomingActor(request), id, input, requestTraceId(request), request.get('Idempotency-Key')); }
}
