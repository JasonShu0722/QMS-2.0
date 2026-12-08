import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsDefined, IsIn, IsInt, IsUUID, Max, Min, ValidateNested } from 'class-validator';
import { PROBLEM_WORKFLOW_STAGES, type ProblemWorkflowStage } from './problem-workflow-access.js';

class ProblemWorkflowStagePositionsDto {
  @ApiProperty({ enum: PROBLEM_WORKFLOW_STAGES }) @IsIn(PROBLEM_WORKFLOW_STAGES) stage!: ProblemWorkflowStage;
  @ApiProperty({ type: [String], format: 'uuid', uniqueItems: true })
  @IsArray() @ArrayUnique() @IsUUID('all', { each: true }) positionIds!: string[];
}

class ProblemWorkflowPositionDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

export class ProblemWorkflowConfigurationDto {
  @ApiProperty({ type: Number, minimum: 0 }) version!: number;
  @ApiProperty({ type: [ProblemWorkflowStagePositionsDto] }) stages!: ProblemWorkflowStagePositionsDto[];
  @ApiProperty({ type: [ProblemWorkflowPositionDto] }) positions!: ProblemWorkflowPositionDto[];
}

export class UpdateProblemWorkflowConfigurationDto {
  @ApiProperty({ type: Number, minimum: 0, maximum: 2147483646 }) @IsInt() @Min(0) @Max(2147483646) expectedVersion!: number;
  @ApiProperty({ type: [ProblemWorkflowStagePositionsDto], maxItems: PROBLEM_WORKFLOW_STAGES.length })
  @IsArray() @ArrayMaxSize(PROBLEM_WORKFLOW_STAGES.length) @ArrayUnique((item: ProblemWorkflowStagePositionsDto | null) => item?.stage)
  @IsDefined({ each: true }) @ValidateNested({ each: true }) @Type(() => ProblemWorkflowStagePositionsDto)
  stages!: ProblemWorkflowStagePositionsDto[];
}
