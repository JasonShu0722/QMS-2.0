import { Body, Controller, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { requestTraceId } from '../../common/contracts/request-trace.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { RequireAccess } from '../authorization/access.decorator.js';
import { EightDTeamOptionsDto, EightDTeamOptionsQueryDto } from '../process-quality/process-eight-d-document-team.dto.js';
import { ProcessEightDSubmissionIssueDto } from '../process-quality/process-eight-d-document.dto.js';
import { ProcessEightDClosureCheckDto, ProcessEightDFlowRecordDto } from '../process-quality/process-eight-d.dto.js';
import { WorkflowClosureRoundDto } from '../workflow/workflow-closure-round.dto.js';
import { IssueSupplierEightDDto, SaveSupplierEightDDto, SupplierEightDAnalysisCompleteDto, SupplierEightDCollaboratorsDto, SupplierEightDDeadlinesDto, SupplierEightDReportDto, SupplierEightDVersionDto, SupplierPortalEightDApprovalRoundDto } from './supplier-eight-d.dto.js';
import { SupplierEightDService } from './supplier-eight-d.service.js';
import { SupplierEightDReadScopeDto, supplierEightDReadScope } from './supplier-eight-d.dto.js';

function actor(request: AuthorizedRequest) {
  const session = request[AUTHENTICATED_SESSION]!;
  return { ...session.user, sessionId: session.id, scopeOrganizationId: request.authorizedOrganizationId };
}

@Controller('api/v1/supplier-quality/eight-d')
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class SupplierEightDController {
  constructor(private readonly service: SupplierEightDService) {}

  @Post('drafts/:id/issue') @ApiCreatedResponse({ type: SupplierEightDReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:issues:issue', organizationScope: { source: 'session', optional: true } })
  issue(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: IssueSupplierEightDDto, @Headers('idempotency-key') key: string) {
    return this.service.issueDraft(actor(request), id, body, requestTraceId(request), key);
  }

  @Get(':id') @ApiOkResponse({ type: SupplierEightDReportDto })
  @RequireAccess({ featurePermission: 'supplier-quality:issues:read', organizationScope: supplierEightDReadScope })
  read(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() _query: SupplierEightDReadScopeDto) { return this.service.read(actor(request), id); }

  @Get(':id/flow-records') @Header('Cache-Control', 'no-store') @ApiOkResponse({ type: [ProcessEightDFlowRecordDto] })
  @RequireAccess({ featurePermission: 'supplier-quality:issues:read', organizationScope: supplierEightDReadScope })
  flowRecords(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() _query: SupplierEightDReadScopeDto) {
    return this.service.flowRecords(actor(request), id, 'INTERNAL');
  }

  @Get(':id/approval-history') @Header('Cache-Control', 'no-store') @ApiOkResponse({ type: [WorkflowClosureRoundDto] })
  @RequireAccess({ featurePermission: 'workflow:act', organizationScope: supplierEightDReadScope })
  approvalHistory(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() _query: SupplierEightDReadScopeDto) {
    return this.service.approvalHistory(actor(request), id);
  }

  @Get(':id/team-options') @ApiOkResponse({ type: EightDTeamOptionsDto })
  @RequireAccess({ featurePermission: 'supplier-quality:issues:read', organizationScope: { source: 'session', optional: true } })
  teamOptions(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: EightDTeamOptionsQueryDto) { return this.service.teamOptions(actor(request), id, query); }

  @Put(':id') @ApiOkResponse({ type: SupplierEightDReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:issues:read', organizationScope: { source: 'session', optional: true } })
  save(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: SaveSupplierEightDDto, @Headers('idempotency-key') key: string) {
    return this.service.save(actor(request), id, body, requestTraceId(request), key);
  }

  @Put(':id/collaborators') @ApiOkResponse({ type: SupplierEightDReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:issues:work', organizationScope: { source: 'session', optional: true } })
  collaborators(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: SupplierEightDCollaboratorsDto, @Headers('idempotency-key') key: string) {
    return this.service.collaborators(actor(request), id, body, requestTraceId(request), key);
  }

  @Post(':id/closure-check') @HttpCode(200) @ApiOkResponse({ type: [ProcessEightDSubmissionIssueDto] })
  @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:issues:read', organizationScope: { source: 'session', optional: true } })
  closureCheck(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: ProcessEightDClosureCheckDto) {
    return this.service.closureCheck(actor(request), id, body.document);
  }

  @Post(':id/analysis-complete') @ApiCreatedResponse({ type: SupplierEightDReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:write', organizationScope: { source: 'session', optional: true } })
  analysisComplete(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: SupplierEightDAnalysisCompleteDto, @Headers('idempotency-key') key: string) {
    return this.service.analysisComplete(actor(request), id, body, requestTraceId(request), key);
  }

  @Post(':id/submit') @ApiCreatedResponse({ type: SupplierEightDReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:write', organizationScope: { source: 'session', optional: true } })
  submit(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: SupplierEightDVersionDto, @Headers('idempotency-key') key: string) {
    return this.service.submit(actor(request), id, body, requestTraceId(request), key);
  }

  @Put(':id/deadlines') @ApiOkResponse({ type: SupplierEightDReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:issues:deadlines', organizationScope: { source: 'session', optional: true } })
  deadlines(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: SupplierEightDDeadlinesDto, @Headers('idempotency-key') key: string) {
    return this.service.deadlines(actor(request), id, body, requestTraceId(request), key);
  }
}

@Controller('api/v1/supplier-portal/eight-d')
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class SupplierPortalEightDController {
  constructor(private readonly service: SupplierEightDService) {}

  @Get(':id') @ApiOkResponse({ type: SupplierEightDReportDto })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:read', organizationScope: { source: 'session', optional: true } })
  read(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string) { return this.service.read(actor(request), id); }

  @Get(':id/flow-records') @Header('Cache-Control', 'no-store') @ApiOkResponse({ type: [ProcessEightDFlowRecordDto] })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:read', organizationScope: { source: 'session', optional: true } })
  flowRecords(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.flowRecords(actor(request), id, 'SUPPLIER');
  }

  @Get(':id/approval-history') @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: [SupplierPortalEightDApprovalRoundDto] })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:read', organizationScope: { source: 'session', optional: true } })
  approvalHistory(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.portalApprovalHistory(actor(request), id);
  }

  @Get(':id/team-options') @ApiOkResponse({ type: EightDTeamOptionsDto })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:read', organizationScope: { source: 'session', optional: true } })
  teamOptions(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Query() query: EightDTeamOptionsQueryDto) { return this.service.teamOptions(actor(request), id, query); }

  @Put(':id') @ApiOkResponse({ type: SupplierEightDReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:write', organizationScope: { source: 'session', optional: true } })
  save(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: SaveSupplierEightDDto, @Headers('idempotency-key') key: string) {
    return this.service.save(actor(request), id, body, requestTraceId(request), key);
  }

  @Post(':id/closure-check') @HttpCode(200) @ApiOkResponse({ type: [ProcessEightDSubmissionIssueDto] })
  @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:write', organizationScope: { source: 'session', optional: true } })
  closureCheck(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: ProcessEightDClosureCheckDto) {
    return this.service.closureCheck(actor(request), id, body.document);
  }

  @Post(':id/analysis-complete') @ApiCreatedResponse({ type: SupplierEightDReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:write', organizationScope: { source: 'session', optional: true } })
  analysisComplete(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: SupplierEightDAnalysisCompleteDto, @Headers('idempotency-key') key: string) {
    return this.service.analysisComplete(actor(request), id, body, requestTraceId(request), key);
  }

  @Post(':id/submit') @ApiCreatedResponse({ type: SupplierEightDReportDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:write', organizationScope: { source: 'session', optional: true } })
  submit(@Req() request: AuthorizedRequest, @Param('id', ParseUUIDPipe) id: string, @Body() body: SupplierEightDVersionDto, @Headers('idempotency-key') key: string) {
    return this.service.submit(actor(request), id, body, requestTraceId(request), key);
  }
}
