import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { PROBLEM_STATUSES, type ProblemStatus } from './problem.types.js';
import { DOMAIN_SOURCE_RESPONSE_FORMS, type DomainSourceResponseForm } from './domain-source-issue.service.js';
import { PROCESS_FOLLOWUP_FILTER_MAX_LENGTH, PROCESS_FOLLOWUP_STAGES } from './process-followup-filter.dto.js';

export const PROBLEM_SORT_FIELDS = ['createdAt', 'updatedAt', 'dueAt', 'reportNumber', 'status', 'severity'] as const;
export { PROCESS_FOLLOWUP_STAGES };
export type ProcessFollowupStage = typeof PROCESS_FOLLOWUP_STAGES[number];

export class ProblemScopeQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
}

export class ProblemIndexQueryDto extends ProblemScopeQueryDto {
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value)
  @IsBoolean() excludeArchived?: boolean;
  @ApiPropertyOptional({ minimum: 1, maximum: 10001, default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10001) page?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize?: number;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) domainCode?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) problemType?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(100) sourceType?: string;
  @ApiPropertyOptional({ enum: DOMAIN_SOURCE_RESPONSE_FORMS }) @IsOptional() @IsIn(DOMAIN_SOURCE_RESPONSE_FORMS) responseForm?: DomainSourceResponseForm;
  @ApiPropertyOptional({ enum: PROBLEM_STATUSES }) @IsOptional() @IsIn(PROBLEM_STATUSES) status?: ProblemStatus;
  @ApiPropertyOptional({ maxLength: 32 }) @IsOptional() @IsString() @MaxLength(32) severity?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() ownerId?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ type: String, maxLength: PROCESS_FOLLOWUP_FILTER_MAX_LENGTH, description: 'ProblemBoardFiltersDto 的 JSON 字符串。' })
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(PROCESS_FOLLOWUP_FILTER_MAX_LENGTH) filters?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString({ strict: true }) @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/) dueFrom?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString({ strict: true }) @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/) dueTo?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsDateString({ strict: true }) @Matches(/T.*(?:Z|[+-]\d{2}:\d{2})$/) overdueAt?: string;
  @ApiPropertyOptional({ enum: PROBLEM_SORT_FIELDS, default: 'createdAt' }) @IsOptional() @IsIn(PROBLEM_SORT_FIELDS) sortBy?: typeof PROBLEM_SORT_FIELDS[number];
  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' }) @IsOptional() @IsIn(['asc', 'desc']) sortDirection?: 'asc' | 'desc';
}

export class ProcessFollowupQueryDto extends PickType(ProblemIndexQueryDto, [
  'organizationId', 'page', 'pageSize', 'status', 'severity', 'ownerId', 'search', 'dueFrom', 'dueTo', 'overdueAt', 'sortBy', 'sortDirection',
] as const) {
  @ApiPropertyOptional({ enum: PROCESS_FOLLOWUP_STAGES }) @IsOptional() @IsIn(PROCESS_FOLLOWUP_STAGES) stage?: ProcessFollowupStage;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() responsibleSectionDepartmentId?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) responsibleSectionName?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) ownerName?: string;
  @ApiPropertyOptional({ type: String, maxLength: PROCESS_FOLLOWUP_FILTER_MAX_LENGTH, description: 'ProcessFollowupFiltersDto 的 JSON 字符串。', example: '{"logic":"ALL","items":[{"field":"stage","operator":"EQ","value":"ANALYSIS"}]}' })
  @ValidateIf((_object, value) => value !== undefined) @IsString() @MaxLength(PROCESS_FOLLOWUP_FILTER_MAX_LENGTH) filters?: string;
}

export class ProblemFieldDto {
  @ApiProperty({ maxLength: 100, pattern: '^[A-Za-z][A-Za-z0-9._:-]{0,99}$' }) key!: string;
  @ApiProperty({ maxLength: 200 }) label!: string;
  @ApiProperty({ type: String, nullable: true, maxLength: 20000 }) value!: string | null;
}

export class ProblemDomainSummaryDto {
  @ApiProperty() title!: string;
  @ApiProperty() description!: string;
  @ApiProperty() domainUiKey!: string;
  @ApiPropertyOptional({ type: [ProblemFieldDto], maxItems: 50 }) fields?: ProblemFieldDto[];
}

export class ProblemIndexResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() organizationId!: string;
  @ApiProperty() reportNumber!: string;
  @ApiProperty() domainCode!: string;
  @ApiProperty() problemType!: string;
  @ApiProperty() sourceType!: string;
  @ApiProperty({ format: 'uuid' }) sourceId!: string;
  @ApiProperty({ enum: PROBLEM_STATUSES }) status!: ProblemStatus;
  @ApiProperty() severity!: string;
  @ApiProperty({ type: String, nullable: true }) responsibleParty!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) ownerId!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) dueAt!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ type: ProblemDomainSummaryDto }) summary!: ProblemDomainSummaryDto;
}

export class ProblemStatusCountDto {
  @ApiProperty({ enum: PROBLEM_STATUSES }) status!: ProblemStatus;
  @ApiProperty() count!: number;
}

export class ProblemIndexPageResponseDto {
  @ApiProperty({ type: [ProblemIndexResponseDto] }) items!: ProblemIndexResponseDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
  @ApiProperty({ type: [ProblemStatusCountDto] }) statusCounts!: ProblemStatusCountDto[];
}

export class ProcessFollowupItemDto extends ProblemIndexResponseDto {
  @ApiProperty({ enum: PROCESS_FOLLOWUP_STAGES }) stage!: ProcessFollowupStage;
  @ApiProperty({ format: 'uuid' }) responsibleSectionDepartmentId!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true, description: 'Effective deadline of the current stage, including approved extensions.' }) declare dueAt: string | null;
}

export class ProcessFollowupPageResponseDto extends ProblemIndexPageResponseDto {
  @ApiProperty({ type: [ProcessFollowupItemDto] }) declare items: ProcessFollowupItemDto[];
}

