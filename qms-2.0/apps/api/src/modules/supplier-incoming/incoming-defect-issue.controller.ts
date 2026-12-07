import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { requestTraceId } from '../../common/contracts/request-trace.js';
import { RequireAccess, RequireAuthenticated } from '../authorization/access.decorator.js';
import { MaterialMasterListQueryDto, MaterialMasterPageDto } from '../material-master/material-master.dto.js';
import { SupplierReferenceOptionsDto } from '../supplier-quality/supplier-quality.dto.js';
import { incomingActor, queryScope } from './incoming-defect.controller.js';
import { IncomingFollowupPageDto, IncomingFollowupQueryDto, IncomingIssueConfigurationDto, IncomingIssueResultDto, IncomingIssueStatusDto, IncomingProfessionalOptionsDto, IncomingProfessionalOptionsQueryDto, IncomingReferenceQueryDto, UpdateIncomingIssueConfigurationDto } from './incoming-defect-issue.dto.js';
import { IncomingDefectIssueService, INCOMING_ISSUE_PERMISSION } from './incoming-defect-issue.service.js';
import { IncomingVersionDto } from './incoming-defect.dto.js';
import { IncomingScopeDto } from './supplier-incoming.dto.js';
import { DEFECT_READ } from './incoming-facts.store.js';

@Controller('api/v1/supplier-incoming')
@ApiCookieAuth('qms_session') @ApiResponse({ status: 'default', type: ErrorResponse })
export class IncomingDefectIssueController {
  constructor(private readonly issueService: IncomingDefectIssueService) {}

  @Get('reference-options') @ApiOkResponse({ type: SupplierReferenceOptionsDto }) @RequireAuthenticated()
  references(@Req() request: Request, @Query() query: IncomingReferenceQueryDto) {
    return this.issueService.references(incomingActor(request), query);
  }

  @Get('material-options') @ApiOkResponse({ type: MaterialMasterPageDto }) @RequireAuthenticated()
  materials(@Req() request: Request, @Query() query: MaterialMasterListQueryDto) {
    return this.issueService.materials(incomingActor(request), query);
  }

  @Get('problems') @ApiOkResponse({ type: IncomingFollowupPageDto })
  @RequireAccess({ featurePermission: 'supplier-quality:issues:read', organizationScope: queryScope })
  followup(@Req() request: Request, @Query() query: IncomingFollowupQueryDto) {
    return this.issueService.followup(incomingActor(request), query);
  }

  @Post('defects/:id/issue') @ApiCreatedResponse({ type: IncomingIssueResultDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: INCOMING_ISSUE_PERMISSION, organizationScope: queryScope })
  issue(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Query() _query: IncomingScopeDto, @Body() input: IncomingVersionDto) {
    return this.issueService.issue(incomingActor(request), id, input, requestTraceId(request), request.get('Idempotency-Key'));
  }

  @Get('defects/:id/issue-status') @ApiOkResponse({ type: IncomingIssueStatusDto })
  @RequireAccess({ featurePermission: DEFECT_READ, organizationScope: queryScope })
  status(@Req() request: Request, @Param('id', ParseUUIDPipe) id: string, @Query() _query: IncomingScopeDto) {
    return this.issueService.status(incomingActor(request), id);
  }

  @Get('issue-configuration') @ApiOkResponse({ type: IncomingIssueConfigurationDto })
  @RequireAccess({ featurePermission: 'workflow:manage', organizationScope: queryScope })
  configuration(@Req() request: Request, @Query() _query: IncomingScopeDto) {
    return this.issueService.configuration(incomingActor(request));
  }

  @Get('issue-configuration/professionals') @ApiOkResponse({ type: IncomingProfessionalOptionsDto })
  @RequireAccess({ featurePermission: 'workflow:manage', organizationScope: queryScope })
  professionals(@Req() request: Request, @Query() query: IncomingProfessionalOptionsQueryDto) {
    return this.issueService.professionalOptions(incomingActor(request), query);
  }

  @Put('issue-configuration') @ApiOkResponse({ type: IncomingIssueConfigurationDto })
  @ApiHeader({ name: 'Idempotency-Key', required: true }) @ApiHeader({ name: 'x-csrf-token', required: true })
  @RequireAccess({ featurePermission: 'workflow:manage', organizationScope: queryScope })
  configure(@Req() request: Request, @Query() _query: IncomingScopeDto, @Body() input: UpdateIncomingIssueConfigurationDto) {
    return this.issueService.configure(incomingActor(request), input, requestTraceId(request), request.get('Idempotency-Key'));
  }
}
