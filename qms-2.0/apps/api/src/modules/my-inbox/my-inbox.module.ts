import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { CustomerQualityModule } from '../customer-quality/customer-quality.module.js';
import { MaterialAnalysisModule } from '../material-analysis/material-analysis.module.js';
import { NewProductQualityModule } from '../new-product-quality/new-product-quality.module.js';
import { ProcessQualityModule } from '../process-quality/process-quality.module.js';
import { SupplierQualityModule } from '../supplier-quality/supplier-quality.module.js';
import { SupplierIncomingModule } from '../supplier-incoming/supplier-incoming.module.js';
import { TaskNotificationModule } from '../task-notification/task-notification.module.js';
import { WorkflowModule } from '../workflow/workflow.module.js';
import { MyInboxController } from './my-inbox.controller.js';
import { MyInboxIdentity, MyInboxService } from './my-inbox.service.js';
import { AssignedWorkflowService } from './assigned-workflow.service.js';

@Module({
  imports: [DatabaseModule, CustomerQualityModule, MaterialAnalysisModule, NewProductQualityModule, ProcessQualityModule, SupplierQualityModule, SupplierIncomingModule, TaskNotificationModule, WorkflowModule],
  controllers: [MyInboxController],
  providers: [MyInboxIdentity, MyInboxService, AssignedWorkflowService],
})
export class MyInboxModule {}
