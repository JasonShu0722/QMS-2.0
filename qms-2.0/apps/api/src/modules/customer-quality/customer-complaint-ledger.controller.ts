import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { requestTraceId } from '../../common/contracts/request-trace.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { RequireAccess } from '../authorization/access.decorator.js';
import { CustomerComplaintLedgerService } from './customer-complaint-ledger.service.js';
import { CustomerFailureAnalysisListDto, CustomerLedgerBulkDeleteDto, CustomerLedgerDeleteDto, CustomerLedgerDeleteResultDto, CustomerLedgerCandidatesDto, CustomerLedgerCandidatesQueryDto, CustomerLedgerCreateDto, CustomerLedgerDetailDto, CustomerLedgerImportDto,
  CustomerLedgerImportResultDto, CustomerLedgerItemDto, CustomerLedgerListDto, CustomerLedgerNoteDto,
  CustomerLedgerMasterOptionsDto, CustomerLedgerMasterOptionsQueryDto, CustomerLedgerPageDto, CustomerLedgerProductCategoriesDto, CustomerLedgerReceivingDto, CustomerLedgerReassignDto, CustomerLedgerScopeDto, CustomerLedgerUpdateDto } from './customer-complaint-ledger.dto.js';
import { LEDGER_PERMISSIONS } from './customer-complaint-ledger.types.js';
import { FileLifecycleService } from '../file-management/file-lifecycle.service.js';
import { FileDto } from '../file-management/file.dto.js';
import { CustomerFailureAnalysisLifecycleDto, CustomerLedgerBulkMaintenanceDto, CustomerLedgerBulkMaintenanceResultDto, CustomerLedgerCapabilitiesDto, CustomerLedgerMaintenanceOptionsQueryDto, CustomerLedgerMaintenanceUpdateDto, failureAnalysisResource } from './customer-ledger-maintenance.dto.js';
import { SupplierReferenceOptionsDto } from '../supplier-quality/supplier-quality.dto.js';

function actor(request: Request) {
  const authorized = request as AuthorizedRequest;
  const session = authorized[AUTHENTICATED_SESSION]!;
  return { ...session.user, sessionId: session.id, scopeOrganizationId: authorized.authorizedOrganizationId };
}
const queryScope = { source: 'query', field: 'organizationId', optional: true } as const;
const bodyScope = { source: 'body', field: 'organizationId', optional: true } as const;

@Controller('api/v1/customer-quality/ledger')
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class CustomerComplaintLedgerController {
  constructor(private readonly service: CustomerComplaintLedgerService, private readonly files: FileLifecycleService) {}

  @Get('') @ApiOkResponse({ type: CustomerLedgerPageDto })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  list(@Req() request: Request, @Query() dto: CustomerLedgerListDto) { return this.service.list(actor(request), dto); }

  @Get('failure-analyses') @ApiOkResponse({ type: CustomerLedgerPageDto })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  failureAnalyses(@Req() request: Request, @Query() dto: CustomerFailureAnalysisListDto) { return this.service.list(actor(request), dto, true); }

  @Get('product-categories') @ApiOkResponse({ type: CustomerLedgerProductCategoriesDto })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  productCategories(@Req() request: Request, @Query() _query: CustomerLedgerScopeDto) { return this.service.productCategories(actor(request)); }

  @Post(':id/failure-analysis') @ApiCreatedResponse({ type: CustomerLedgerItemDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.write, organizationScope: bodyScope })
  failureAnalysisLifecycle(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerFailureAnalysisLifecycleDto) {
    return this.service.failureAnalysisLifecycle(actor(request), id, dto, requestTraceId(request), request.get('Idempotency-Key'));
  }

  @Get('capabilities') @ApiOkResponse({ type: CustomerLedgerCapabilitiesDto })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  capabilities(@Req() request: Request, @Query() _query: CustomerLedgerScopeDto) { return this.service.capabilities(actor(request)); }

  @Get('maintenance-options') @ApiOkResponse({ type: SupplierReferenceOptionsDto })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.write, organizationScope: queryScope })
  maintenanceOptions(@Req() request: Request, @Query() query: CustomerLedgerMaintenanceOptionsQueryDto) { return this.service.maintenanceOptions(actor(request), query); }

  @Get('candidates') @ApiOkResponse({ type: CustomerLedgerCandidatesDto })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  candidates(@Req() request: Request, @Query() dto: CustomerLedgerCandidatesQueryDto) { return this.service.candidates(actor(request), dto); }

  @Get('component-options') @ApiOkResponse({ type: CustomerLedgerMasterOptionsDto })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  componentOptions(@Req() request: Request, @Query() dto: CustomerLedgerMasterOptionsQueryDto) { return this.service.masterOptions(actor(request), dto, 'component'); }

  @Get('project-options') @ApiOkResponse({ type: CustomerLedgerMasterOptionsDto })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  projectOptions(@Req() request: Request, @Query() dto: CustomerLedgerMasterOptionsQueryDto) { return this.service.masterOptions(actor(request), dto, 'project'); }

  @Post('import/preview') @ApiCreatedResponse({ type: CustomerLedgerImportResultDto }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.write, organizationScope: bodyScope })
  preview(@Req() request: Request, @Body() dto: CustomerLedgerImportDto) { return this.service.preview(actor(request), dto); }

  @Post('import/commit') @ApiCreatedResponse({ type: CustomerLedgerImportResultDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.write, organizationScope: bodyScope })
  commit(@Req() request: Request, @Body() dto: CustomerLedgerImportDto) { return this.service.commit(actor(request), dto, requestTraceId(request), request.get('Idempotency-Key')); }

  @Get(':id') @ApiOkResponse({ type: CustomerLedgerDetailDto })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  detail(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Query() _query: CustomerLedgerScopeDto) { return this.service.detail(actor(request), id); }

  @Get(':id/attachments') @ApiOkResponse({ type: [FileDto] })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  async attachments(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Query() _query: CustomerLedgerScopeDto) {
    const currentActor = actor(request);
    await this.service.detail(currentActor, id);
    return this.files.listResource(currentActor, { resourceType: 'CustomerComplaint', resourceId: id });
  }

  @Get(':id/analysis-attachments') @ApiOkResponse({ type: [FileDto] })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.read, organizationScope: queryScope })
  analysisAttachments(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Query() _query: CustomerLedgerScopeDto) {
    return this.files.listResource(actor(request), { resourceType: failureAnalysisResource, resourceId: id });
  }

  @Put(':id/maintenance') @ApiOkResponse({ type: CustomerLedgerItemDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.write, organizationScope: bodyScope })
  maintain(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerLedgerMaintenanceUpdateDto) {
    return this.service.maintain(actor(request), id, dto, requestTraceId(request), request.get('Idempotency-Key'));
  }

  @Patch('bulk-maintenance') @ApiOkResponse({ type: CustomerLedgerBulkMaintenanceResultDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.write, organizationScope: bodyScope })
  bulkMaintain(@Req() request: Request, @Body() dto: CustomerLedgerBulkMaintenanceDto) {
    return this.service.bulkMaintain(actor(request), dto, requestTraceId(request), request.get('Idempotency-Key'));
  }

  @Post('bulk-delete') @ApiCreatedResponse({ type: CustomerLedgerDeleteResultDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.delete, organizationScope: bodyScope })
  bulkDelete(@Req() request: Request, @Body() dto: CustomerLedgerBulkDeleteDto) {
    return this.service.bulkDelete(actor(request), dto, requestTraceId(request), request.get('Idempotency-Key'));
  }

  @Delete(':id') @ApiOkResponse({ type: CustomerLedgerDeleteResultDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.delete, organizationScope: bodyScope })
  delete(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerLedgerDeleteDto) {
    return this.service.delete(actor(request), id, dto, requestTraceId(request), request.get('Idempotency-Key'));
  }

  @Post('') @ApiCreatedResponse({ type: CustomerLedgerItemDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.write, organizationScope: bodyScope })
  create(@Req() request: Request, @Body() dto: CustomerLedgerCreateDto) { return this.service.create(actor(request), dto, requestTraceId(request), request.get('Idempotency-Key')); }

  @Put(':id') @ApiOkResponse({ type: CustomerLedgerItemDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.write, organizationScope: bodyScope })
  update(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerLedgerUpdateDto) { return this.service.update(actor(request), id, dto, requestTraceId(request), request.get('Idempotency-Key')); }

  @Post(':id/reassign') @ApiCreatedResponse({ type: CustomerLedgerItemDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.reassign, organizationScope: bodyScope })
  reassign(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerLedgerReassignDto) { return this.service.reassign(actor(request), id, dto, requestTraceId(request), request.get('Idempotency-Key')); }

  @Put(':id/receiving') @ApiOkResponse({ type: CustomerLedgerItemDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.write, organizationScope: bodyScope })
  receiving(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerLedgerReceivingDto) { return this.service.receiving(actor(request), id, dto, requestTraceId(request), request.get('Idempotency-Key')); }

  @Post(':id/close') @ApiCreatedResponse({ type: CustomerLedgerItemDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.close, organizationScope: bodyScope })
  close(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerLedgerNoteDto) { return this.service.close(actor(request), id, dto, requestTraceId(request), request.get('Idempotency-Key')); }

  @Post(':id/reopen') @ApiCreatedResponse({ type: CustomerLedgerItemDto }) @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: LEDGER_PERMISSIONS.close, organizationScope: bodyScope })
  reopen(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerLedgerNoteDto) { return this.service.reopen(actor(request), id, dto, requestTraceId(request), request.get('Idempotency-Key')); }
}
