import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsDate, IsInt, IsOptional, IsUUID, Max, Min, ValidateNested } from 'class-validator';
import { ProcessEightDDocumentDto, ProcessEightDSubmissionIssueDto } from '../process-quality/process-eight-d-document.dto.js';
import { WorkflowClosureDutyRecordDto, WorkflowClosureRoundDto } from '../workflow/workflow-closure-round.dto.js';

import { ProcessEightDReportSourceDto } from '../process-quality/process-eight-d-report.dto.js';

export class SupplierPortalEightDApprovalDutyDto extends PickType(WorkflowClosureDutyRecordDto, ['id', 'duty', 'status', 'decidedAt']) {}

export class SupplierPortalEightDApprovalRoundDto extends PickType(WorkflowClosureRoundDto, ['id', 'contentVersion', 'roundNumber', 'status', 'createdAt', 'updatedAt']) {
  @ApiProperty({ type: [SupplierPortalEightDApprovalDutyDto] }) duties!: SupplierPortalEightDApprovalDutyDto[];
}

export class SupplierEightDReadScopeDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
}

export const supplierEightDReadScope = { source: 'query', field: 'organizationId', optional: true } as const;

export class IssueSupplierEightDDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2147483647) expectedVersion!: number;
  @ApiProperty({ format: 'uuid' }) @IsUUID() sqeAssignmentId!: string;
  @ApiPropertyOptional({ type: String, format: 'date-time' }) @IsOptional() @Type(() => Date) @IsDate() analysisDueAt?: Date;
  @ApiPropertyOptional({ type: String, format: 'date-time' }) @IsOptional() @Type(() => Date) @IsDate() closureDueAt?: Date;
}
export class SupplierEightDVersionDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2147483647) expectedRowVersion!: number;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2147483647) expectedInstanceVersion!: number;
}
export class SaveSupplierEightDDto extends SupplierEightDVersionDto {
  @ApiProperty({ type: ProcessEightDDocumentDto }) @ValidateNested() @Type(() => ProcessEightDDocumentDto) document!: ProcessEightDDocumentDto;
}
export class SupplierEightDCollaboratorsDto extends SupplierEightDVersionDto {
  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray() @ArrayMaxSize(100) @ArrayUnique() @IsUUID('all', { each: true }) userIds!: string[];
}
export class SupplierEightDAnalysisCompleteDto extends SupplierEightDVersionDto {
  @ApiProperty({ type: String, format: 'date-time' }) @Type(() => Date) @IsDate() submissionDueAt!: Date;
}
export class SupplierEightDDeadlinesDto extends SupplierEightDVersionDto {
  @ApiPropertyOptional({ type: String, format: 'date-time' }) @IsOptional() @Type(() => Date) @IsDate() analysisDueAt?: Date;
  @ApiPropertyOptional({ type: String, format: 'date-time' }) @IsOptional() @Type(() => Date) @IsDate() closureDueAt?: Date;
}
export class SupplierEightDAnalysisSourceDto extends PickType(ProcessEightDReportSourceDto, ['sourceDomain', 'sourceType', 'sourceId']) {}

export class SupplierEightDReportDto {
  @ApiProperty({ format: 'uuid' }) supplierProblemId!: string;
  @ApiProperty({ format: 'uuid' }) problemId!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty({ format: 'uuid' }) instanceId!: string;
  @ApiProperty({ format: 'uuid' }) workflowVersionId!: string;
  @ApiProperty() reportNumber!: string;
  @ApiProperty() title!: string;
  @ApiProperty() severity!: string;
  @ApiProperty() status!: string;
  @ApiProperty() rowVersion!: number;
  @ApiProperty() contentVersion!: number;
  @ApiProperty() instanceVersion!: number;
  @ApiProperty({ format: 'uuid' }) sqeUserId!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) sqeName?: string | null;
  @ApiProperty({ format: 'uuid' }) sqeAssignmentId!: string;
  @ApiPropertyOptional({ type: [ProcessEightDReportSourceDto] }) incomingSources?: ProcessEightDReportSourceDto[];
  @ApiPropertyOptional({ type: [SupplierEightDAnalysisSourceDto] }) analysisSources?: SupplierEightDAnalysisSourceDto[];
  @ApiPropertyOptional({ type: [String] }) collaboratorUserIds?: string[];
  @ApiPropertyOptional({ type: [String] }) collaboratorNames?: string[];
  @ApiPropertyOptional({ format: 'uuid' }) professionalUserId?: string;
  @ApiPropertyOptional({ type: String, nullable: true }) professionalReviewerName?: string | null;
  @ApiProperty({ format: 'uuid' }) responsibleSectionDepartmentId!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) responsibleSectionName?: string | null;
  @ApiProperty({ type: ProcessEightDDocumentDto }) document!: ProcessEightDDocumentDto;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) submittedRevisionId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) approvedRevisionId!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) analysisDueAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) analysisCompletedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) submissionDueAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) submittedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) closureDueAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) closedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) releasedToSupplierAt!: string | null;
  @ApiProperty({ type: [String] }) allowedActions!: string[];
  @ApiPropertyOptional({ type: [ProcessEightDSubmissionIssueDto] }) submissionIssues?: ProcessEightDSubmissionIssueDto[];
  @ApiProperty({ type: WorkflowClosureRoundDto, nullable: true }) closure!: WorkflowClosureRoundDto | null;
}
