import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import { PROCESS_FOLLOWUP_STAGES, type ProcessFollowupStage } from '../problem-index/problem-index.dto.js';
import { PROBLEM_STATUSES, type ProblemStatus } from '../problem-index/problem.types.js';
import { IncomingPageQueryDto, IncomingVersionDto } from './incoming-defect.dto.js';

export class ManualIncomingIssueDto extends IncomingVersionDto {
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) issueTitle?: string;
  @ApiProperty({ enum: ['RECURRENCE', 'NOT_RECURRENCE'] }) @IsIn(['RECURRENCE', 'NOT_RECURRENCE']) recurrence!: 'RECURRENCE' | 'NOT_RECURRENCE';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) reason?: string;
}

export class IncomingIssueResultDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) problemIndexId!: string;
  @ApiProperty() reportNumber!: string;
}

export class IncomingIssueStatusDto {
  @ApiProperty({ enum: ['NOT_APPLICABLE', 'PENDING', 'BLOCKED', 'ISSUED', 'LEGACY'] }) status!: 'NOT_APPLICABLE' | 'PENDING' | 'BLOCKED' | 'ISSUED' | 'LEGACY';
  @ApiPropertyOptional() reason?: string;
}

export class IncomingIssueConfigurationDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) professionalUserId!: string | null;
  @ApiProperty({ minimum: 0 }) version!: number;
}

export class UpdateIncomingIssueConfigurationDto {
  @ApiProperty() @IsBoolean() enabled!: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) @IsOptional() @IsUUID() professionalUserId!: string | null;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) expectedVersion!: number;
}

export class IncomingFollowupQueryDto extends IncomingPageQueryDto {
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) search?: string;
  @ApiPropertyOptional({ enum: PROBLEM_STATUSES }) @IsOptional() @IsIn(PROBLEM_STATUSES) status?: ProblemStatus;
  @ApiPropertyOptional({ enum: PROCESS_FOLLOWUP_STAGES }) @IsOptional() @IsIn(PROCESS_FOLLOWUP_STAGES) stage?: ProcessFollowupStage;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() responsibleSqeId?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsISO8601({ strict: true }) dueFrom?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @IsISO8601({ strict: true }) dueTo?: string;
}

export class IncomingProfessionalOptionsQueryDto extends IncomingPageQueryDto {
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) search?: string;
}

export class IncomingReferenceQueryDto extends IncomingProfessionalOptionsQueryDto {
  @ApiProperty({ enum: ['profiles', 'sqes', 'reviewers'] }) @IsIn(['profiles', 'sqes', 'reviewers']) kind!: 'profiles' | 'sqes' | 'reviewers';
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() selectedId?: string;
  @ApiPropertyOptional({ maxLength: 100, description: 'Exact supplier business code for kind=profiles' }) @IsOptional() @IsString() @MaxLength(100) businessCode?: string;
}

export class IncomingProfessionalOptionDto {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() username!: string;
  @ApiProperty({ type: String, nullable: true }) department!: string | null;
}

export class IncomingProfessionalOptionsDto {
  @ApiProperty({ type: [IncomingProfessionalOptionDto] }) items!: IncomingProfessionalOptionDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}

export class IncomingFollowupItemDto extends IncomingIssueResultDto {
  @ApiProperty({ minimum: 1 }) version!: number;
  @ApiProperty() title!: string;
  @ApiProperty() supplierName!: string;
  @ApiProperty() materialCode!: string;
  @ApiProperty() phase!: string;
  @ApiProperty({ enum: PROCESS_FOLLOWUP_STAGES }) stage!: ProcessFollowupStage;
  @ApiProperty({ format: 'uuid' }) ownerId!: string;
  @ApiProperty({ type: String, nullable: true }) ownerName!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) analysisDueAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) analysisCompletedAt!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) effectiveDueAt!: string | null;
}

export class IncomingFollowupPageDto {
  @ApiProperty({ type: [IncomingFollowupItemDto] }) items!: IncomingFollowupItemDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}
