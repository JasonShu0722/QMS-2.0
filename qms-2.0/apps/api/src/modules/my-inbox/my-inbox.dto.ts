import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsInt, Max, Min, ValidateIf } from 'class-validator';
import { ProcessEightDTaskDto } from '../process-quality/process-eight-d-task.dto.js';
import type { WorkflowAction } from '../workflow/workflow.types.js';

export const MY_ASSIGNED_TASK_KINDS = ['CUSTOMER_FAE', 'PROCESS_EIGHT_D', 'CUSTOMER_EIGHT_D', 'NEW_PRODUCT_EIGHT_D', 'SUPPLIER_EIGHT_D', 'KEY_MATERIAL_REVIEW', 'PROCESS_MATERIAL_REVIEW', 'MATERIAL_ANALYSIS', 'CLOSURE', 'WORKFLOW'] as const;
const statuses = ['PENDING', 'IN_PROGRESS', 'OVERDUE', 'FAILED'] as const;
export type MyAssignedTaskKind = typeof MY_ASSIGNED_TASK_KINDS[number];
export type MyAssignedTaskStatus = typeof statuses[number];

const defined = (_: unknown, value: unknown) => value !== undefined;
const integer = ({ value }: { value: unknown }) => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;

export class MyAssignedTaskQueryDto {
  @ApiPropertyOptional({ enum: MY_ASSIGNED_TASK_KINDS }) @ValidateIf(defined) @IsIn(MY_ASSIGNED_TASK_KINDS) kind?: MyAssignedTaskKind;
  @ApiPropertyOptional({ enum: statuses }) @ValidateIf(defined) @IsIn(statuses) status?: MyAssignedTaskStatus;
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 }) @ValidateIf(defined) @Transform(integer) @IsInt() @Min(1) @Max(100) pageSize?: number;
  @ApiPropertyOptional({ minimum: 0, default: 0 }) @ValidateIf(defined) @Transform(integer) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) offset?: number;
}

export class MyAssignedTaskDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: MY_ASSIGNED_TASK_KINDS }) kind!: MyAssignedTaskKind;
  @ApiProperty() title!: string;
  @ApiProperty() stage!: string;
  @ApiProperty({ enum: statuses }) status!: MyAssignedTaskStatus;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) dueAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) href!: string | null;
  @ApiPropertyOptional({ minimum: 1 }) retryVersion?: number;
}

export class MyAssignedTaskPageDto {
  @ApiProperty({ type: [MyAssignedTaskDto] }) items!: MyAssignedTaskDto[];
  @ApiProperty({ minimum: 0 }) total!: number;
}

export class MyAssignedEightDTaskDto extends ProcessEightDTaskDto {
  @ApiPropertyOptional() extensionReason?: string;
}

const assignedActions = ['SUBMIT', 'APPROVE', 'VERIFY', 'REJECT', 'RETURN', 'CLOSE'] as const;

export class AssignedWorkflowActionDto {
  @ApiProperty({ enum: assignedActions }) @IsIn(assignedActions) action!: Exclude<WorkflowAction, 'REOPEN'>;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedTaskVersion!: number;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedProblemVersion!: number;
}

export class AssignedWorkflowTaskDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() reportNumber!: string;
  @ApiProperty() nodeName!: string;
  @ApiProperty() expectedTaskVersion!: number;
  @ApiProperty() expectedProblemVersion!: number;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) dueAt!: string | null;
  @ApiProperty({ enum: assignedActions, isArray: true }) actions!: AssignedWorkflowActionDto['action'][];
}
