import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import type { AdminTransaction } from './admin-mutation.service.js';
import { effectivePositionAssignmentWhere } from './effective-role-grants.js';
import { PROBLEM_WORKFLOW_SCOPES, lockProblemWorkflow, readProblemWorkflowRevision } from '../problem-workflow/problem-workflow-access.js';

const roles = PROBLEM_WORKFLOW_SCOPES.BUSINESS_PEOPLE;
export type BusinessRole = typeof roles[number];
export class BusinessPersonQueryDto {
  @ApiProperty({ enum: roles }) @IsIn(roles) role!: BusinessRole;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiPropertyOptional() @IsOptional() @MaxLength(100) @IsString() search?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() userId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000000) offset?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
}
export class BusinessPersonDto {
  @ApiProperty() userId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: [String] }) departments!: string[];
  @ApiPropertyOptional({ type: String, nullable: true }) assignmentId?: string | null;
}
export class BusinessPersonPageDto {
  @ApiProperty({ type: [BusinessPersonDto] }) items!: BusinessPersonDto[];
  @ApiProperty() total!: number;
}

type Position = { id: string; positionId: string; position: { department: { name: string } | null } };
export function personOption(user: {id: string; fullName: string | null; positions: Position[]}, allowed: string[]): BusinessPersonDto {
  return { userId: user.id, name: user.fullName?.trim() || '姓名未填写',
    departments: [...new Set(user.positions.flatMap(p => p.position.department?.name ? [p.position.department.name] : []))],
    assignmentId: user.positions.find(p => !allowed.length || allowed.includes(p.positionId))?.id ?? null };
}

export async function businessPeople(tx: AdminTransaction, organizationId: string, role: BusinessRole,
  query: Pick<BusinessPersonQueryDto, 'search' | 'userId' | 'offset' | 'limit'> = {}): Promise<BusinessPersonPageDto> {
  await lockProblemWorkflow(tx, organizationId, 'BUSINESS_PEOPLE', true);
  const allowed = (await readProblemWorkflowRevision(tx, organizationId, 'BUSINESS_PEOPLE')).stages[role] ?? [];
  const effective = { ...effectivePositionAssignmentWhere(), organizationId,
    ...(role === 'QUALITY_ENGINEER' ? { AND: { position: { departmentId: { not: null } } } } : {}) };
  const requiredPosition = allowed.length || role === 'QUALITY_ENGINEER';
  const term = query.search?.trim();
  const match = { contains: term?.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const };
  const where = { organizationId, id: query.userId, accountType: 'INTERNAL' as const, status: 'ACTIVE' as const,
    deletedAt: null, configurationRequired: false, mustChangePassword: false,
    ...(requiredPosition ? { positions: { some: { ...effective, ...(allowed.length ? { positionId: { in: allowed } } : {}) } } } : {}),
    ...(term ? { OR: [{ fullName: match }, { positions: { some: { AND: [effective, { position: { department: { name: match } } }] } } }] } : {}) };
  const people = await tx.user.findMany({ where, orderBy: [{ fullName: 'asc' }, { id: 'asc' }], skip: query.offset ?? 0, take: query.limit ?? 20,
    select: { id: true, fullName: true, positions: { where: effective, orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
      select: { id: true, positionId: true, position: { select: { department: { select: { name: true } } } } } } } });
  return { items: people.map(p => personOption(p, allowed)), total: query.userId ? people.length : await tx.user.count({ where }) };
}
export async function businessPerson(tx: AdminTransaction, organizationId: string, role: BusinessRole, userId: string) {
  return (await businessPeople(tx, organizationId, role, { userId, limit: 1 })).items[0] ?? null;
}
