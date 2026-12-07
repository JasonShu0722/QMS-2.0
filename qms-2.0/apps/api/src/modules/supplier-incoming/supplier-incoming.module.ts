import { Module } from '@nestjs/common';
import { AdminMutationModule } from '../../common/security/admin-mutation.service.js';
import { AuditLogModule } from '../audit-log/audit-log.module.js';
import { FileManagementModule } from '../file-management/file-management.module.js';
import { MaterialMasterModule } from '../material-master/material-master.module.js';
import { SupplierQualityModule } from '../supplier-quality/supplier-quality.module.js';
import { TaskNotificationModule } from '../task-notification/task-notification.module.js';
import { WorkflowModule } from '../workflow/workflow.module.js';
import { SupplierIncomingController } from './supplier-incoming.controller.js';
import { IncomingFactsFileResourceRegistry, SupplierIncomingFileResourceAdapter } from './supplier-incoming-file-resource.adapter.js';
import { SupplierIncomingService } from './supplier-incoming.service.js';
import { IncomingDefectController } from './incoming-defect.controller.js';
import { IncomingDefectService } from './incoming-defect.service.js';
import { IncomingDefectIssueController } from './incoming-defect-issue.controller.js';
import { IncomingDefectIssueService } from './incoming-defect-issue.service.js';
import { KeyMaterialController } from './key-material.controller.js';
import { KeyMaterialService } from './key-material.service.js';

@Module({
  imports: [AdminMutationModule, AuditLogModule, FileManagementModule, MaterialMasterModule, SupplierQualityModule, TaskNotificationModule, WorkflowModule],
  controllers: [SupplierIncomingController, IncomingDefectController, IncomingDefectIssueController, KeyMaterialController],
  providers: [SupplierIncomingService, IncomingDefectService, IncomingDefectIssueService, KeyMaterialService, SupplierIncomingFileResourceAdapter, IncomingFactsFileResourceRegistry],
  exports: [SupplierIncomingService, IncomingDefectService, IncomingDefectIssueService, KeyMaterialService],
})
export class SupplierIncomingModule {}
