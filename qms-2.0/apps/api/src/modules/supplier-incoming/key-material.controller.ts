import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { requestTraceId } from '../../common/contracts/request-trace.js';
import { RequireAccess } from '../authorization/access.decorator.js';
import { bodyScope, incomingActor, queryScope } from './incoming-defect.controller.js';
import { IncomingVersionDto } from './incoming-defect.dto.js';
import { IncomingBulkDeleteDto, IncomingBulkDeleteResultDto } from './supplier-incoming.dto.js';
import { KEY_CONFIGURE, KEY_INSPECT, KEY_READ, KEY_REVIEW } from './incoming-facts.store.js';
import { AssignKeyMaterialCheckDto, BulkConfigureKeyMaterialRequirementsDto, CreateKeyMaterialCheckDto, CreateKeyMaterialRequirementDto, CreateSolderabilityRecordDto, KeyMaterialCheckDto, KeyMaterialCheckPageDto, KeyMaterialQueryDto, KeyMaterialRequirementDto, KeyMaterialRequirementPageDto, ReviewKeyMaterialCheckDto, SolderabilityRecordDto, SolderabilityRecordPageDto, UpdateKeyMaterialCheckDto, UpdateKeyMaterialRequirementDto, UpdateSolderabilityRecordDto } from './key-material.dto.js';
import { KeyMaterialService } from './key-material.service.js';

@Controller('api/v1/supplier-incoming')
@ApiCookieAuth('qms_session') @ApiResponse({ status: 'default', type: ErrorResponse })
export class KeyMaterialController {
  constructor(private readonly service: KeyMaterialService) {}

  @Get('key-material-requirements') @ApiOkResponse({ type: KeyMaterialRequirementPageDto }) @RequireAccess({ featurePermission: KEY_READ, organizationScope: queryScope })
  listRequirements(@Req() request: Request, @Query() query: KeyMaterialQueryDto) { return this.service.list(incomingActor(request), 'supplier-key-material-requirement', query); }
  @Get('key-material-requirements/:id') @ApiOkResponse({ type: KeyMaterialRequirementDto }) @RequireAccess({ featurePermission: KEY_READ, organizationScope: queryScope })
  requirement(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string) { return this.service.detail(incomingActor(request), 'supplier-key-material-requirement', id); }
  @Post('key-material-requirements') @ApiCreatedResponse({ type: KeyMaterialRequirementDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_CONFIGURE, organizationScope: bodyScope })
  createRequirement(@Req() request: Request, @Body() input: CreateKeyMaterialRequirementDto) { return this.service.saveRequirement(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Put('key-material-requirements/:id') @ApiOkResponse({ type: KeyMaterialRequirementDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_CONFIGURE, organizationScope: bodyScope })
  updateRequirement(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateKeyMaterialRequirementDto) { return this.service.saveRequirement(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key'), id); }
  @Post('key-material-requirements/bulk-delete') @ApiCreatedResponse({ type: IncomingBulkDeleteResultDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_CONFIGURE, organizationScope: bodyScope })
  bulkDeleteRequirements(@Req() request: Request, @Body() input: IncomingBulkDeleteDto) { return this.service.bulkDelete(incomingActor(request), 'supplier-key-material-requirement', input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Post('key-material-requirements/bulk-configure') @ApiCreatedResponse({ type: [KeyMaterialRequirementDto] }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_CONFIGURE, organizationScope: bodyScope })
  bulkConfigureRequirements(@Req() request: Request, @Body() input: BulkConfigureKeyMaterialRequirementsDto) { return this.service.bulkConfigureRequirements(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key')); }

  @Get('key-material-checks') @ApiOkResponse({ type: KeyMaterialCheckPageDto }) @RequireAccess({ featurePermission: KEY_READ, organizationScope: queryScope })
  listChecks(@Req() request: Request, @Query() query: KeyMaterialQueryDto) { return this.service.list(incomingActor(request), 'supplier-key-material-check', query); }
  @Get('key-material-checks/:id') @ApiOkResponse({ type: KeyMaterialCheckDto }) @RequireAccess({ featurePermission: KEY_READ, organizationScope: queryScope })
  check(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string) { return this.service.detail(incomingActor(request), 'supplier-key-material-check', id); }
  @Post('key-material-checks') @ApiCreatedResponse({ type: KeyMaterialCheckDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_INSPECT, organizationScope: bodyScope })
  createCheck(@Req() request: Request, @Body() input: CreateKeyMaterialCheckDto) { return this.service.createCheck(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Post('key-material-checks/bulk-delete') @ApiCreatedResponse({ type: IncomingBulkDeleteResultDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_INSPECT, organizationScope: bodyScope })
  bulkDeleteChecks(@Req() request: Request, @Body() input: IncomingBulkDeleteDto) { return this.service.bulkDelete(incomingActor(request), 'supplier-key-material-check', input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Put('key-material-checks/:id') @ApiOkResponse({ type: KeyMaterialCheckDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_INSPECT, organizationScope: queryScope })
  updateCheck(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateKeyMaterialCheckDto) { return this.service.updateCheck(incomingActor(request), id, input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Put('key-material-checks/:id/submit') @ApiOkResponse({ type: KeyMaterialCheckDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_INSPECT, organizationScope: queryScope })
  submitCheck(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: IncomingVersionDto) { return this.service.submitCheck(incomingActor(request), id, input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Put('key-material-checks/:id/assign') @ApiOkResponse({ type: KeyMaterialCheckDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_CONFIGURE, organizationScope: queryScope })
  assignCheck(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: AssignKeyMaterialCheckDto) { return this.service.assignCheck(incomingActor(request), id, input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Put('key-material-checks/:id/review') @ApiOkResponse({ type: KeyMaterialCheckDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_REVIEW, organizationScope: queryScope })
  reviewCheck(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: ReviewKeyMaterialCheckDto) { return this.service.reviewCheck(incomingActor(request), id, input, requestTraceId(request), request.get('Idempotency-Key')); }

  @Get('solderability-records') @ApiOkResponse({ type: SolderabilityRecordPageDto }) @RequireAccess({ featurePermission: KEY_READ, organizationScope: queryScope })
  listSolderability(@Req() request: Request, @Query() query: KeyMaterialQueryDto) { return this.service.list(incomingActor(request), 'supplier-solderability', query); }
  @Get('solderability-records/:id') @ApiOkResponse({ type: SolderabilityRecordDto }) @RequireAccess({ featurePermission: KEY_READ, organizationScope: queryScope })
  solderability(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string) { return this.service.detail(incomingActor(request), 'supplier-solderability', id); }
  @Post('solderability-records') @ApiCreatedResponse({ type: SolderabilityRecordDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_INSPECT, organizationScope: bodyScope })
  createSolderability(@Req() request: Request, @Body() input: CreateSolderabilityRecordDto) { return this.service.saveSolderability(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Post('solderability-records/bulk-delete') @ApiCreatedResponse({ type: IncomingBulkDeleteResultDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_INSPECT, organizationScope: bodyScope })
  bulkDeleteSolderability(@Req() request: Request, @Body() input: IncomingBulkDeleteDto) { return this.service.bulkDelete(incomingActor(request), 'supplier-solderability', input, requestTraceId(request), request.get('Idempotency-Key')); }
  @Put('solderability-records/:id') @ApiOkResponse({ type: SolderabilityRecordDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true }) @RequireAccess({ featurePermission: KEY_INSPECT, organizationScope: bodyScope })
  updateSolderability(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() input: UpdateSolderabilityRecordDto) { return this.service.saveSolderability(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key'), id); }
}
