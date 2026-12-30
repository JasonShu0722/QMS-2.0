import { Module } from '@nestjs/common';
import { AdminMutationModule } from '../../common/security/admin-mutation.service.js';
import { DatabaseModule } from '../../database/database.module.js';
import { AuditLogModule } from '../audit-log/audit-log.module.js';
import { CustomerQualityModule } from '../customer-quality/customer-quality.module.js';
import { FileManagementModule } from '../file-management/file-management.module.js';
import { ProblemIndexModule } from '../problem-index/problem-index.module.js';
import { ProcessQualityModule } from '../process-quality/process-quality.module.js';
import { SupplierQualityModule } from '../supplier-quality/supplier-quality.module.js';
import { SupplierIncomingModule } from '../supplier-incoming/supplier-incoming.module.js';
import { MaterialAnalysisController } from './material-analysis.controller.js';
import { MaterialAnalysisFileAdapter } from './material-analysis-file.adapter.js';
import { MaterialAnalysisSourceAccessService } from './material-analysis-source-access.service.js';
import { MATERIAL_ANALYSIS_SOURCE_ACCESS } from './material-analysis-source.js';
import { MaterialAnalysisService } from './material-analysis.service.js';

@Module({
  imports: [DatabaseModule, AdminMutationModule, AuditLogModule, CustomerQualityModule, FileManagementModule, ProblemIndexModule, ProcessQualityModule, SupplierIncomingModule, SupplierQualityModule],
  controllers: [MaterialAnalysisController],
  providers: [MaterialAnalysisService, MaterialAnalysisFileAdapter, MaterialAnalysisSourceAccessService,
    { provide: MATERIAL_ANALYSIS_SOURCE_ACCESS, useExisting: MaterialAnalysisSourceAccessService }],
  exports: [MaterialAnalysisService],
})
export class MaterialAnalysisModule {}
