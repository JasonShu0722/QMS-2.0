import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiExtraModels, ApiHeader, ApiOkResponse, ApiResponse, getSchemaPath } from '@nestjs/swagger';
import type { Request } from 'express';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { requestTraceId } from '../../common/contracts/request-trace.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { RequireAccess } from '../authorization/access.decorator.js';
import { ProcessDefectLedgerService, processLedgerBoardPermission } from './process-defect-ledger.service.js';
import { ProcessIssueService } from './process-issue.service.js';
import { ProcessProductionService } from './process-production.service.js';
import { ProcessShipmentReportService } from './process-shipment-report.service.js';
import { ProcessDefectSummaryPageDto } from './process-quality.dto.js';
import { DeleteProcessDefectsDto, DeleteLegacyProcessDefectDto, PreviewProcessDefectDeletionDto, ProcessDefectDeletionPreviewDto, ProcessDefectDeletionResultDto, ProcessDefectDetailDto } from './process-quality.dto.js';
import { BulkMaintainProcessDefectsDto, BulkMaintainProcessDefectsResultDto, ClassifyProcessDefectDto, ClassifyProcessDefectsDto, CloseProcessDefectDto, ReopenProcessDefectDto, VerifyProcessDefectMaterialDto, ProcessDefectClassificationResultDto, ProcessMaterialSqePageDto, ProcessMaterialSqeQueryDto } from './process-quality.dto.js';
import { ArchiveProcessShipmentReportDto, AssociateProcessShipmentReportCustomerDto, CorrectProcessProductionDto, CreateProcessDefectDto, CreateProcessDefectTypeDto, CreateProcessProductionDto, CreateProcessShipmentReportDto, IssueProcessDefectsDto, LinkProcessShipmentReportIssueDto, ProcessDefectDto, ProcessDefectFiltersDto, ProcessDefectFilterDto, ProcessDefectPageDto, ProcessDefectQueryDto, ProcessDefectTypeDto, ProcessIssueProblemDto, ProcessIssueResultDto, ProcessProductionDetailDto, ProcessProductionDto, ProcessProductionPageDto, ProcessProductionPeriodQueryDto, ProcessProductionQueryDto, ProcessProductionSummaryDto, ProcessScopeDto, ProcessShipmentReportDto, ProcessShipmentReportPageDto, ProcessShipmentReportQueryDto, UpdateProcessDefectDto, UpdateProcessDefectTypeDto, UpdateProcessShipmentReportEvidenceDto } from './process-quality.dto.js';

function actor(request: Request) {
  const authorized = request as AuthorizedRequest;
  const session = authorized[AUTHENTICATED_SESSION]!;
  return { ...session.user, sessionId: session.id, scopeOrganizationId: authorized.authorizedOrganizationId };
}

const queryScope = { source: 'query', field: 'organizationId', optional: true } as const;
const bodyScope = { source: 'body', field: 'organizationId', optional: true } as const;

@Controller('api/v1/process-quality')
@ApiExtraModels(ProcessDefectFiltersDto, ProcessDefectFilterDto, ProcessDefectPageDto, ProcessDefectSummaryPageDto)
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class ProcessQualityController {
  constructor(private readonly service: ProcessDefectLedgerService, private readonly issues: ProcessIssueService, private readonly production: ProcessProductionService, private readonly shipmentReports: ProcessShipmentReportService) {}

  @Post('production-batches') @ApiCreatedResponse({ type: ProcessProductionDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  createProduction(@Req() request: Request, @Body() body: CreateProcessProductionDto, @Headers('idempotency-key') key?: string) {
    return this.production.create(actor(request), body, requestTraceId(request), key);
  }

  @Get('production-batches') @ApiOkResponse({ type: ProcessProductionPageDto })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  productionBatches(@Req() request: Request, @Query() query: ProcessProductionQueryDto) { return this.production.list(actor(request), query); }

  @Get('production-batches/summary') @ApiOkResponse({ type: ProcessProductionSummaryDto })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  productionSummary(@Req() request: Request, @Query() query: ProcessProductionPeriodQueryDto) { return this.production.summary(actor(request), query); }

  @Get('production-batches/:id') @ApiOkResponse({ type: ProcessProductionDetailDto })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  productionDetail(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Query() _query: ProcessScopeDto) { return this.production.detail(actor(request), id); }

  @Put('production-batches/:id/correct') @ApiOkResponse({ type: ProcessProductionDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  correctProduction(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: CorrectProcessProductionDto, @Headers('idempotency-key') key?: string) {
    return this.production.correct(actor(request), id, body, requestTraceId(request), key);
  }

  @Post('shipment-reports') @ApiCreatedResponse({ type: ProcessShipmentReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  createShipmentReport(@Req() request: Request, @Body() body: CreateProcessShipmentReportDto, @Headers('idempotency-key') key?: string) {
    return this.shipmentReports.create(actor(request), body, requestTraceId(request), key);
  }

  @Get('shipment-reports') @ApiOkResponse({ type: ProcessShipmentReportPageDto })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  shipmentReportList(@Req() request: Request, @Query() query: ProcessShipmentReportQueryDto) {
    return this.shipmentReports.list(actor(request), query);
  }

  @Get('shipment-reports/:id') @ApiOkResponse({ type: ProcessShipmentReportDto })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  shipmentReportDetail(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Query() _query: ProcessScopeDto) {
    return this.shipmentReports.detail(actor(request), id);
  }

  @Put('shipment-reports/:id/archive') @ApiOkResponse({ type: ProcessShipmentReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  archiveShipmentReport(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: ArchiveProcessShipmentReportDto, @Headers('idempotency-key') key?: string) {
    return this.shipmentReports.archive(actor(request), id, body.expectedVersion, requestTraceId(request), key);
  }

  @Put('shipment-reports/:id/evidence') @ApiOkResponse({ type: ProcessShipmentReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  updateShipmentReportEvidence(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateProcessShipmentReportEvidenceDto, @Headers('idempotency-key') key?: string) {
    return this.shipmentReports.updateEvidence(actor(request), id, body, requestTraceId(request), key);
  }

  @Put('shipment-reports/:id/customer') @ApiOkResponse({ type: ProcessShipmentReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  associateShipmentReportCustomer(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: AssociateProcessShipmentReportCustomerDto, @Headers('idempotency-key') key?: string) {
    return this.shipmentReports.associateCustomer(actor(request), id, body, requestTraceId(request), key);
  }

  @Post('shipment-reports/:id/issues') @ApiCreatedResponse({ type: ProcessShipmentReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  linkShipmentReportIssue(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: LinkProcessShipmentReportIssueDto, @Headers('idempotency-key') key?: string) {
    return this.shipmentReports.linkIssue(actor(request), id, body, requestTraceId(request), key);
  }

  @Post('defect-types') @ApiCreatedResponse({ type: ProcessDefectTypeDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  createType(@Req() request: Request, @Body() body: CreateProcessDefectTypeDto, @Headers('idempotency-key') key?: string) {
    return this.service.createDefectType(actor(request), body, requestTraceId(request), key);
  }

  @Get('defect-types') @ApiOkResponse({ type: [ProcessDefectTypeDto] })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  types(@Req() request: Request, @Query() _query: ProcessScopeDto) { return this.service.defectTypes(actor(request)); }

  @Put('defect-types/:id') @ApiOkResponse({ type: ProcessDefectTypeDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  updateType(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateProcessDefectTypeDto, @Headers('idempotency-key') key?: string) {
    return this.service.updateDefectType(actor(request), id, body, requestTraceId(request), key);
  }

  @Post('defects') @ApiCreatedResponse({ type: ProcessDefectDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  create(@Req() request: Request, @Body() body: CreateProcessDefectDto, @Headers('idempotency-key') key?: string) {
    return this.service.create(actor(request), body, requestTraceId(request), key);
  }

  @Get('defects') @ApiOkResponse({ schema: { anyOf: [{ $ref: getSchemaPath(ProcessDefectPageDto) }, { $ref: getSchemaPath(ProcessDefectSummaryPageDto) }] } })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  list(@Req() request: Request, @Query() query: ProcessDefectQueryDto) { return this.service.list(actor(request), query); }

  @Get('defects/material-sqes') @ApiOkResponse({ type: ProcessMaterialSqePageDto })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  materialSqes(@Req() request: Request, @Query() query: ProcessMaterialSqeQueryDto) { return this.service.materialSqes(actor(request), query); }

  @Post('defects/deletion-preview') @ApiCreatedResponse({ type: ProcessDefectDeletionPreviewDto })
  @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:delete', organizationScope: bodyScope })
  deletionPreview(@Req() request: Request, @Body() body: PreviewProcessDefectDeletionDto) {
    return this.service.previewDeletion(actor(request), body);
  }

  @Post('defects/deletion') @ApiCreatedResponse({ type: ProcessDefectDeletionResultDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:delete', organizationScope: bodyScope })
  deleteDefects(@Req() request: Request, @Body() body: DeleteProcessDefectsDto, @Headers('idempotency-key') key?: string) {
    return this.service.deleteDefects(actor(request), body, requestTraceId(request), key);
  }

  @Patch('defects/bulk-maintenance') @ApiOkResponse({ type: BulkMaintainProcessDefectsResultDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', featurePermissions: (body) => [processLedgerBoardPermission((body as { board?: unknown }).board)], organizationScope: { ...bodyScope, optional: false } })
  bulkMaintenance(@Req() request: Request, @Body() body: BulkMaintainProcessDefectsDto, @Headers('idempotency-key') key?: string) {
    return this.service.bulkMaintenance(actor(request), body, requestTraceId(request), key);
  }

  @Put('defects/classification') @ApiOkResponse({ type: ProcessDefectClassificationResultDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  classifyMany(@Req() request: Request, @Body() body: ClassifyProcessDefectsDto, @Headers('idempotency-key') key?: string) {
    return this.service.classify(actor(request), body, requestTraceId(request), key);
  }

  @Put('defects/:id/classification') @ApiOkResponse({ type: ProcessDefectClassificationResultDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  classifyOne(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: ClassifyProcessDefectDto, @Headers('idempotency-key') key?: string) {
    return this.service.classify(actor(request), { sources: [{ defectId: id, expectedVersion: body.expectedVersion }], responsibilityCategory: body.responsibilityCategory }, requestTraceId(request), key);
  }

  @Put('defects/:id/close') @ApiOkResponse({ type: ProcessDefectDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:close', organizationScope: bodyScope })
  close(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: CloseProcessDefectDto, @Headers('idempotency-key') key?: string) {
    return this.service.close(actor(request), id, body, requestTraceId(request), key);
  }

  @Put('defects/:id/reopen') @ApiOkResponse({ type: ProcessDefectDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:close', organizationScope: bodyScope })
  reopen(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReopenProcessDefectDto, @Headers('idempotency-key') key?: string) {
    return this.service.reopen(actor(request), id, body, requestTraceId(request), key);
  }

  @Put('defects/:id/materials/:materialId/verification') @ApiOkResponse({ type: ProcessDefectDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:materials:review', organizationScope: bodyScope })
  verifyMaterial(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Param('materialId', ParseUUIDPipe) materialId: string, @Body() body: VerifyProcessDefectMaterialDto, @Headers('idempotency-key') key?: string) {
    return this.service.verifyMaterial(actor(request), id, materialId, body, requestTraceId(request), key);
  }

  @Get('defects/:id') @ApiOkResponse({ type: ProcessDefectDetailDto })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  detail(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Query() _query: ProcessScopeDto) { return this.service.detail(actor(request), id); }

  @Put('defects/:id') @ApiOkResponse({ type: ProcessDefectDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  update(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateProcessDefectDto, @Headers('idempotency-key') key?: string) {
    return this.service.update(actor(request), id, body, requestTraceId(request), key);
  }

  @Put('defects/:id/archive') @ApiOkResponse({ type: ProcessDefectDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:delete', organizationScope: bodyScope })
  archive(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Body() body: DeleteLegacyProcessDefectDto, @Headers('idempotency-key') key?: string) {
    return this.service.archive(actor(request), id, body.expectedVersion, requestTraceId(request), key, body.reason);
  }

  @Post('issues') @ApiCreatedResponse({ type: ProcessIssueResultDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'process-quality:defects:write', organizationScope: bodyScope })
  issue(@Req() request: Request, @Body() body: IssueProcessDefectsDto, @Headers('idempotency-key') key?: string) {
    return this.issues.issue(actor(request), body, requestTraceId(request), key);
  }

  @Get('defects/:id/issues') @ApiOkResponse({ type: [ProcessIssueProblemDto] })
  @RequireAccess({ featurePermission: 'process-quality:defects:read', organizationScope: queryScope })
  linkedIssues(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Query() _query: ProcessScopeDto) {
    return this.issues.problemsForDefect(actor(request), id);
  }
}
