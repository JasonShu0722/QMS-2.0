import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { AdminMutationModule } from '../../common/security/admin-mutation.service.js';
import { AuditLogModule } from '../audit-log/audit-log.module.js';
import { TaskNotificationModule } from '../task-notification/task-notification.module.js';
import { NumberingService } from './numbering.service.js';
import { ProblemIndexController } from './problem-index.controller.js';
import { ProblemIndexService } from './problem-index.service.js';
import { ProblemReadModule } from './problem-read.module.js';
import { DomainSourceIssueService } from './domain-source-issue.service.js';
import { DomainSourceLinkService } from './domain-source-link.service.js';
import { FollowupDeletionController } from './followup-deletion.controller.js';
import { FollowupDeletionService } from './followup-deletion.service.js';

@Module({
  imports: [DatabaseModule, AdminMutationModule, AuditLogModule, TaskNotificationModule, ProblemReadModule],
  controllers: [FollowupDeletionController, ProblemIndexController],
  providers: [NumberingService, ProblemIndexService, DomainSourceIssueService, DomainSourceLinkService, FollowupDeletionService],
  exports: [NumberingService, ProblemIndexService, DomainSourceIssueService, DomainSourceLinkService],
})
export class ProblemIndexModule {}
