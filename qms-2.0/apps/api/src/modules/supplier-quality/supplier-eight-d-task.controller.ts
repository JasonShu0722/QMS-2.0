import { Controller, Get, Header, Param, ParseUUIDPipe, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { RequireAccess, RequireAuthenticated } from '../authorization/access.decorator.js';
import { SupplierEightDTaskService } from './supplier-eight-d-task.service.js';
import { AssignedSupplierEightDTaskDto, SupplierEightDTaskPageDto, SupplierEightDNotificationPageDto, SupplierEightDTaskQueryDto } from './supplier-eight-d-task.dto.js';

function actor(request: AuthorizedRequest) {
  const session = request[AUTHENTICATED_SESSION]!;
  return { ...session.user, sessionId: session.id, scopeOrganizationId: request.authorizedOrganizationId };
}

abstract class SupplierEightDTaskInboxController {
  constructor(protected readonly tasks: SupplierEightDTaskService) {}

  @Get('tasks') @ApiOkResponse({ type: SupplierEightDTaskPageDto })
  @RequireAccess({ featurePermission: 'task:read', organizationScope: { source: 'session', optional: true } })
  list(@Req() request: AuthorizedRequest, @Query() query: SupplierEightDTaskQueryDto) { return this.tasks.list(actor(request), query); }

  @Get('notifications') @ApiOkResponse({ type: SupplierEightDNotificationPageDto })
  @RequireAccess({ featurePermission: 'notification:read', organizationScope: { source: 'session', optional: true } })
  notifications(@Req() request: AuthorizedRequest, @Query() query: SupplierEightDTaskQueryDto) { return this.tasks.notifications(actor(request), query); }
}

// Fixed inbox routes precede the existing :id route when the parent registers controllers.
@Controller('api/v1/supplier-quality/eight-d')
@ApiCookieAuth('qms_session') @ApiResponse({ status: 'default', type: ErrorResponse })
export class SupplierEightDTaskController extends SupplierEightDTaskInboxController {
  constructor(tasks: SupplierEightDTaskService) { super(tasks); }

  @Get('tasks/assigned/:taskKey') @Header('Cache-Control', 'no-store')
  @RequireAuthenticated() @ApiOkResponse({ type: AssignedSupplierEightDTaskDto })
  assigned(@Req() request: AuthorizedRequest, @Param('taskKey') taskKey: string, @Query('supplierProblemId', ParseUUIDPipe) supplierProblemId: string) {
    return this.tasks.readAssignedToMe(actor(request), taskKey, supplierProblemId);
  }
}

@Controller('api/v1/supplier-portal/eight-d')
@ApiCookieAuth('qms_session') @ApiResponse({ status: 'default', type: ErrorResponse })
export class SupplierPortalEightDTaskController extends SupplierEightDTaskInboxController {
  constructor(tasks: SupplierEightDTaskService) { super(tasks); }

  @Get('tasks') @ApiOkResponse({ type: SupplierEightDTaskPageDto })
  @RequireAccess({ featurePermission: 'supplier-quality:responses:read', organizationScope: { source: 'session', optional: true } })
  override list(@Req() request: AuthorizedRequest, @Query() query: SupplierEightDTaskQueryDto) { return super.list(request, query); }
}
