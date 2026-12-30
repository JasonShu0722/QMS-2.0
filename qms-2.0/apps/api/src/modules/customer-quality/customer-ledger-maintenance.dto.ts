import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { PROBLEM_WORKFLOW_SCOPES, type ProblemWorkflowStage } from '../../common/problem-workflow/problem-workflow-access.js';
import { PROCESS_RESPONSIBILITY_CATEGORIES } from '../process-quality/process-defect-ledger.service.js';

export const customerMaintenanceStages = ['ANALYSIS', 'RESPONSIBILITY', 'DISPOSITION'] as const;
const bulkStages = [...customerMaintenanceStages, 'CLOSURE'] as const;
export const customerResponsibilityCategories = [...PROCESS_RESPONSIBILITY_CATEGORIES.filter(category => category !== 'FALSE_POSITIVE'), 'NTF', 'CUSTOMER', 'OTHER'] as const;
export type CustomerResponsibilityCategory = (typeof customerResponsibilityCategories)[number];
export const customerLedgerBatchMax = 1000;
export const failureAnalysisResource = 'CustomerComplaintFailureAnalysis';
export const customerAnalysisPriorities = ['NORMAL', 'URGENT'] as const;
export const customerAnalysisStatuses = ['PENDING', 'IN_PROGRESS', 'COMPLETED'] as const;
export type CustomerAnalysisStatus = (typeof customerAnalysisStatuses)[number];

export class CustomerFailureMaterialWriteDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() responsibleSqeId?: string | null;
  @ApiPropertyOptional({ type: String, maxLength: 200, nullable: true }) @IsOptional() @IsString() @MaxLength(200) materialBatch?: string | null;
  @ApiPropertyOptional({ type: String, maxLength: 200, nullable: true }) @IsOptional() @IsString() @MaxLength(200) pcbaNumber?: string | null;
  @ApiPropertyOptional({ minimum: 1, maximum: 2147483647 }) @ValidateIf((_o, v) => v !== undefined) @IsInt() @Min(1) @Max(2147483647) failureQuantity?: number;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() id?: string;
  @ApiProperty({ maxLength: 100 }) @IsString() @MinLength(1) @MaxLength(100) materialCode!: string;
  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' }) @IsOptional() @IsUUID() supplierProfileId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 240 }) @IsOptional() @IsString() @MaxLength(240) manufacturer?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) failurePosition?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 }) @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
}

export class CustomerFailureMaterialDto extends CustomerFailureMaterialWriteDto {
  @ApiProperty({ format: 'uuid' }) declare id: string;
  @ApiPropertyOptional({ type: String, nullable: true }) responsibleSqeName?: string | null;
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierName!: string | null;
}

export class CustomerFailureAnalysisLifecycleDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() analysisUserId?: string | null;
  @ApiPropertyOptional({ type: String, maxLength: 10, nullable: true }) @IsOptional() @IsString() @MaxLength(10) analysisDueOn?: string | null;
  @ApiPropertyOptional({ type: Boolean }) @ValidateIf((_o, v) => v !== undefined) @IsBoolean() confirmStop?: boolean;

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiProperty({ enum: ['OPEN', 'CLOSE'] }) @IsIn(['OPEN', 'CLOSE']) action!: 'OPEN' | 'CLOSE';
  @ApiPropertyOptional({ minimum: 1, maximum: 2147483646 }) @ValidateIf((_o, value) => value !== undefined) @IsInt() @Min(1) @Max(2147483646) expectedVersion?: number;
}

export class CustomerLedgerCapabilitiesDto {
  @ApiProperty({ enum: PROBLEM_WORKFLOW_SCOPES.CUSTOMER_LEDGER, isArray: true }) stages!: ProblemWorkflowStage[];
  @ApiProperty() canIssue!: boolean;
  @ApiProperty() canDelete!: boolean;
}

export class CustomerLedgerMaintenanceOptionsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiProperty({ enum: ['personnel', 'materials', 'suppliers', 'departments'] }) @IsIn(['personnel', 'materials', 'suppliers', 'departments']) kind!: 'personnel' | 'materials' | 'suppliers' | 'departments';
  @ApiPropertyOptional({ default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(10001) page = 1;
  @ApiPropertyOptional({ default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) search?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) selectedId?: string;
}

export class CustomerLedgerMaintenanceDto {
  @ApiPropertyOptional({ type: [String] }) pcbaNumbers?: string[];
  @ApiPropertyOptional({ type: String, enum: customerResponsibilityCategories, nullable: true }) responsibilityCategory?: CustomerResponsibilityCategory | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) analysisUserId!: string | null;
  @ApiProperty({ type: String, nullable: true }) analysisUserName!: string | null;
  @ApiProperty({ type: String, nullable: true }) analysisNotes!: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) analysisCompletedOn!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) supplierProfileId!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierName!: string | null;
  @ApiProperty({ type: String, nullable: true }) dispositionNote!: string | null;
  @ApiPropertyOptional({ type: String, enum: customerAnalysisPriorities, nullable: true }) analysisPriority?: (typeof customerAnalysisPriorities)[number] | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true }) analysisDueOn?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) pcbaNumber?: string | null;
  @ApiPropertyOptional({ type: [CustomerFailureMaterialDto] }) materials?: CustomerFailureMaterialDto[];
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) responsibleDepartmentId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) responsibleDepartmentName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) dispositionPlan?: string | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true }) returnedOn?: string | null;
}

class CustomerLedgerMaintenanceFieldsDto {
  @ApiPropertyOptional({ type: String, enum: customerAnalysisPriorities, nullable: true }) @IsOptional() @IsIn(customerAnalysisPriorities) analysisPriority?: (typeof customerAnalysisPriorities)[number] | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) analysisDueOn?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(200) pcbaNumber?: string | null;
  @ApiPropertyOptional({ type: [CustomerFailureMaterialWriteDto], maxItems: 100 }) @IsOptional() @IsArray() @ArrayMaxSize(100)
  @ValidateNested({ each: true }) @Type(() => CustomerFailureMaterialWriteDto) materials?: CustomerFailureMaterialWriteDto[];
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() responsibleDepartmentId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(10000) dispositionPlan?: string | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) returnedOn?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() analysisUserId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(10000) analysisNotes?: string | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) analysisCompletedOn?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(100) materialCode?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() supplierProfileId?: string | null;
  @ApiPropertyOptional({ type: String, enum: customerResponsibilityCategories, nullable: true }) @IsOptional() @IsIn([...customerResponsibilityCategories, 'FALSE_POSITIVE']) responsibilityCategory?: CustomerResponsibilityCategory | 'FALSE_POSITIVE' | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(10000) dispositionNote?: string | null;
}

export class CustomerLedgerMaintenanceUpdateDto extends CustomerLedgerMaintenanceFieldsDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() followerUserId?: string | null;
  @ApiPropertyOptional({ type: Boolean }) @ValidateIf((_o, v) => v !== undefined) @IsBoolean() confirmMaterialSync?: boolean;
  @ApiPropertyOptional({ type: [String], maxItems: 100 }) @ValidateIf((_o, v) => v !== undefined) @IsArray() @ArrayUnique() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(200, { each: true }) pcbaNumbers?: string[];
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiProperty({ minimum: 1, maximum: 2147483646 }) @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
  @ApiProperty({ enum: [...customerMaintenanceStages, 'FOLLOWER'] }) @IsIn([...customerMaintenanceStages, 'FOLLOWER']) stage!: (typeof customerMaintenanceStages)[number] | 'FOLLOWER';
  @ApiPropertyOptional({ enum: ['COMPLETED'] }) @IsIn(['COMPLETED']) @ValidateIf((_o, v) => v !== undefined) analysisStatus?: 'COMPLETED';
}

export class CustomerLedgerVersionedItemDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
  @ApiProperty({ minimum: 1, maximum: 2147483646 }) @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
}

export class CustomerLedgerBulkMaintenanceDto extends CustomerLedgerMaintenanceFieldsDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiProperty({ type: [CustomerLedgerVersionedItemDto], minItems: 1, maxItems: customerLedgerBatchMax })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(customerLedgerBatchMax) @ArrayUnique(item => item?.id?.toLowerCase?.())
  @ValidateNested({ each: true }) @Type(() => CustomerLedgerVersionedItemDto) items!: CustomerLedgerVersionedItemDto[];
  @ApiProperty({ enum: bulkStages }) @IsIn(bulkStages) stage!: (typeof bulkStages)[number];
  @ApiPropertyOptional({ maxLength: 10000 }) @IsOptional() @IsString() @MaxLength(10000) note?: string;
}

export class CustomerLedgerBulkMaintenanceResultDto {
  @ApiProperty({ type: 'array', items: { type: 'string', format: 'uuid' } }) updatedIds!: string[];
}

export const emptyCustomerLedgerMaintenance: CustomerLedgerMaintenanceDto = {
  analysisUserId: null, analysisUserName: null, analysisNotes: null, analysisCompletedOn: null,
  materialCode: null, materialName: null, supplierProfileId: null, supplierName: null, dispositionNote: null,
};
