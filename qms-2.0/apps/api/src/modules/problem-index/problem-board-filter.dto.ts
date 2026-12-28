import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { plainToInstance, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsObject, isISO8601, Validate, ValidateNested, validateSync, ValidatorConstraint, type ValidationArguments, type ValidatorConstraintInterface } from 'class-validator';
import { PROBLEM_STATUSES } from './problem.types.js';

const equality = ['EQ', 'NE', 'EMPTY', 'NOT_EMPTY'] as const;
const names = ['CONTAINS', 'NOT_CONTAINS', ...equality] as const;
const dates = ['GTE', 'LTE', 'AFTER', 'BEFORE', ...equality] as const;
const operators = { reportNumber: names, title: names, domainCode: equality, problemType: equality, status: equality, severity: equality, responsibleSectionName: names, ownerName: names, dueAt: dates };
const fields = Object.keys(operators);
const logic = ['ALL', 'ANY'] as const;
const severities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'MINOR', 'MAJOR'] as const;

@ValidatorConstraint({ name: 'problemBoardFilterValue' })
class ProblemBoardFilterValue implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments) {
    const { field, operator } = args.object as ProblemBoardFilterDto;
    if (!Object.hasOwn(operators, field) || !(operators[field] as readonly string[]).includes(operator)) return false;
    if (operator === 'EMPTY' || operator === 'NOT_EMPTY') return value === undefined;
    if (typeof value !== 'string' || value.length > 100 || !value.trim()) return false;
    if (field === 'dueAt') return isISO8601(value, { strict: true }) && /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
    if (field === 'status') return (PROBLEM_STATUSES as readonly string[]).includes(value);
    if (field === 'severity') return (severities as readonly string[]).includes(value);
    return true;
  }
}

export class ProblemBoardFilterDto {
  @ApiProperty({ enum: fields }) @IsIn(fields) field!: keyof typeof operators;
  @ApiProperty({ enum: [...new Set([...names, ...dates])] }) @IsIn([...names, ...dates]) operator!: typeof names[number] | typeof dates[number];
  @ApiPropertyOptional({ type: String, maxLength: 100 }) @Validate(ProblemBoardFilterValue) value?: string;
}

export class ProblemBoardFiltersDto {
  @ApiProperty({ enum: logic }) @IsIn(logic) logic!: typeof logic[number];
  @ApiProperty({ type: [ProblemBoardFilterDto], minItems: 1, maxItems: 10 })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => ProblemBoardFilterDto)
  items!: ProblemBoardFilterDto[];
}

export function parseProblemBoardFilters(query?: string) {
  if (query === undefined) return undefined;
  let value: unknown;
  try { value = JSON.parse(query); } catch { throw new BadRequestException(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BadRequestException();
  const group = plainToInstance(ProblemBoardFiltersDto, value);
  if (validateSync(group, { whitelist: true, forbidNonWhitelisted: true }).length) throw new BadRequestException();
  return group;
}
