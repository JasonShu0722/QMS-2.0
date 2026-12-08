import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { PROBLEM_WORKFLOW_SCOPES, type ProblemWorkflowStage } from '../../common/problem-workflow/problem-workflow-access.js';
import { PROCESS_RESPONSIBILITY_CATEGORIES, type ProcessResponsibilityCategory } from '../process-quality/process-defect-ledger.service.js';

export const customerMaintenanceStages = ['ANALYSIS', 'RESPONSIBILITY', 'DISPOSITION'] as const;
export const failureAnalysisResource = 'CustomerComplaintFailureAnalysis';

export class CustomerLedgerCapabilitiesDto {
  @ApiProperty({ enum: PROBLEM_WORKFLOW_SCOPES.CUSTOMER_LEDGER, isArray: true }) stages!: ProblemWorkflowStage[];
  @ApiProperty() canIssue!: boolean;
}

export class CustomerLedgerMaintenanceOptionsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiProperty({ enum: ['personnel', 'materials', 'suppliers'] }) @IsIn(['personnel', 'materials', 'suppliers']) kind!: 'personnel' | 'materials' | 'suppliers';
  @ApiPropertyOptional({ default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(10001) page = 1;
  @ApiPropertyOptional({ default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) search?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) selectedId?: string;
}

export class CustomerLedgerMaintenanceDto {
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) analysisUserId!: string | null;
  @ApiProperty({ type: String, nullable: true }) analysisUserName!: string | null;
  @ApiProperty({ type: String, nullable: true }) analysisNotes!: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) analysisCompletedOn!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) supplierProfileId!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierName!: string | null;
  @ApiProperty({ type: String, nullable: true }) dispositionNote!: string | null;
}

export class CustomerLedgerMaintenanceUpdateDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiProperty({ minimum: 1, maximum: 2147483646 }) @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
  @ApiProperty({ enum: customerMaintenanceStages }) @IsIn(customerMaintenanceStages) stage!: (typeof customerMaintenanceStages)[number];
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() analysisUserId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(10000) analysisNotes?: string | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) analysisCompletedOn?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(100) materialCode?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() supplierProfileId?: string | null;
  @ApiPropertyOptional({ type: String, enum: PROCESS_RESPONSIBILITY_CATEGORIES, nullable: true }) @IsOptional() @IsIn(PROCESS_RESPONSIBILITY_CATEGORIES) responsibilityCategory?: ProcessResponsibilityCategory | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(10000) dispositionNote?: string | null;
}

export const emptyCustomerLedgerMaintenance: CustomerLedgerMaintenanceDto = {
  analysisUserId: null, analysisUserName: null, analysisNotes: null, analysisCompletedOn: null,
  materialCode: null, materialName: null, supplierProfileId: null, supplierName: null, dispositionNote: null,
};
