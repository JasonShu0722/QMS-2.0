import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { RequireAccess } from '../authorization/access.decorator.js';
import { MATERIAL_DEFECT_READ, MaterialDefectEightDPageDto, MaterialDefectLedgerPageDto, MaterialDefectQueryDto } from './material-defects.dto.js';
import { MaterialDefectsService } from './material-defects.service.js';

const organizationScope = { source: 'query', field: 'organizationId', optional: true } as const;

function actor(request: Request) {
  const authorized = request as AuthorizedRequest;
  const session = authorized[AUTHENTICATED_SESSION]!;
  return { ...session.user, sessionId: session.id, scopeOrganizationId: authorized.authorizedOrganizationId };
}

@Controller('api/v1/material-defects')
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class MaterialDefectsController {
  constructor(private readonly service: MaterialDefectsService) {}

  @Get('ledger')
  @RequireAccess({ featurePermission: MATERIAL_DEFECT_READ, organizationScope })
  @ApiOkResponse({ type: MaterialDefectLedgerPageDto })
  ledger(@Req() request: Request, @Query() query: MaterialDefectQueryDto) {
    return this.service.ledger(actor(request), query);
  }

  @Get('eight-d')
  @RequireAccess({ featurePermission: MATERIAL_DEFECT_READ, organizationScope })
  @ApiOkResponse({ type: MaterialDefectEightDPageDto })
  eightD(@Req() request: Request, @Query() query: MaterialDefectQueryDto) {
    return this.service.eightD(actor(request), query);
  }
}
