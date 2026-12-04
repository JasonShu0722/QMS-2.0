import { Body, Controller, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOkResponse, ApiResponse } from '@nestjs/swagger';
import { ErrorResponse } from '../../common/contracts/error-response.js';
import { requestTraceId } from '../../common/contracts/request-trace.js';
import { AUTHENTICATED_SESSION, type AuthorizedRequest } from '../../common/guards/authenticated.guard.js';
import { RequireAuthenticated } from '../authorization/access.decorator.js';
import { AssignedWorkflowActionDto, AssignedWorkflowTaskDto, MyAssignedEightDTaskDto, MyAssignedTaskPageDto, MyAssignedTaskQueryDto } from './my-inbox.dto.js';
import { MyInboxService } from './my-inbox.service.js';
import { AssignedWorkflowService } from './assigned-workflow.service.js';

@Controller('api/v1/my-inbox')
@RequireAuthenticated()
@ApiCookieAuth('qms_session')
@ApiResponse({ status: 'default', type: ErrorResponse })
export class MyInboxController {
  constructor(private readonly inbox: MyInboxService, private readonly workflow: AssignedWorkflowService) {}

  @Get('tasks')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: MyAssignedTaskPageDto })
  list(@Query() query: MyAssignedTaskQueryDto, @Req() request: AuthorizedRequest) {
    const session = request[AUTHENTICATED_SESSION]!;
    return this.inbox.list({ ...session.user, sessionId: session.id }, query);
  }

  @Get('tasks/eight-d/:key')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: MyAssignedEightDTaskDto })
  readEightD(@Param('key') key: string, @Query('problemId', ParseUUIDPipe) problemId: string, @Req() request: AuthorizedRequest) {
    const session = request[AUTHENTICATED_SESSION]!;
    return this.inbox.readEightD({ ...session.user, sessionId: session.id }, key, problemId);
  }

  @Get('tasks/workflow/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ type: AssignedWorkflowTaskDto })
  readWorkflow(@Param('id', ParseUUIDPipe) id: string, @Req() request: AuthorizedRequest) {
    const session = request[AUTHENTICATED_SESSION]!;
    return this.workflow.read({ ...session.user, sessionId: session.id }, id);
  }

  @Post('tasks/workflow/:id/action')
  @HttpCode(200)
  @ApiOkResponse()
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'x-csrf-token', required: true })
  async actWorkflow(@Param('id', ParseUUIDPipe) id: string, @Body() input: AssignedWorkflowActionDto, @Headers('idempotency-key') key: string, @Req() request: AuthorizedRequest) {
    const session = request[AUTHENTICATED_SESSION]!;
    await this.workflow.act({ ...session.user, sessionId: session.id }, id, input, key, requestTraceId(request));
  }
}
