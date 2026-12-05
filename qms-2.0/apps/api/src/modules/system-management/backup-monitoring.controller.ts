import { Controller, Get, Header, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { adminError } from '../../common/security/admin-mutation.service.js';
import { RequireAuthenticated } from '../authorization/access.decorator.js';
import { BackupMonitoringPageDto } from './backup-monitoring.dto.js';
import { BackupMonitoringService } from './backup-monitoring.service.js';

@Controller('api/v1/admin/console/backup-monitoring')
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class BackupMonitoringController {
  constructor(private readonly monitoring: BackupMonitoringService) {}

  @Get() @RequireAuthenticated() @Header('Cache-Control', 'no-store') @ApiOkResponse({ type: BackupMonitoringPageDto })
  read(@Req() request: AuthorizedRequest): Promise<BackupMonitoringPageDto> {
    const session = request[AUTHENTICATED_SESSION];
    if (!session) adminError('AUTH_SESSION_REQUIRED', 401);
    return this.monitoring.read({ ...session.user, sessionId: session.id });
  }
}
