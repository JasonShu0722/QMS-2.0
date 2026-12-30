import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsBoolean, IsArray, IsDefined, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { IncomingBulkDeleteDto, IncomingScopeDto, IncomingUpdateRecordDto } from './supplier-incoming.dto.js';

export const incomingSourceTypes = ['IQC', 'KEY_MATERIAL_CHECK'] as const;
export const arrivalCategories = ['MASS_PRODUCTION', 'NEW_PRODUCT'] as const;
export const materialCategories = ['STRUCTURE', 'ELECTRONIC'] as const;
export const defectSeverities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export const defectDispositions = ['OPEN', 'CONCESSION', 'RETURN', 'SORT', 'SCRAP', 'CLOSED'] as const;
export const defectStatuses = ['DRAFT', 'SUBMITTED'] as const;

export class IncomingBulkDispositionDto extends IncomingBulkDeleteDto {
  @ApiProperty({ enum: defectDispositions }) @IsIn(defectDispositions) disposition!: typeof defectDispositions[number];
}

export class IncomingEvidenceDto {
  @ApiPropertyOptional({ type: [String], maxItems: 50 })
  @IsOptional() @IsArray() @ArrayMaxSize(50) @ArrayUnique() @IsUUID('all', { each: true }) evidenceFileIds?: string[];
}

export class IncomingSourceRefDto {
  @ApiProperty({ enum: incomingSourceTypes }) @IsIn(incomingSourceTypes) type!: typeof incomingSourceTypes[number];
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) version!: number;
}

export class IncomingDefectFieldsDto extends IncomingEvidenceDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() profileId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) oaNumber?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) materialCode?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) incomingBatch?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) reelCode?: string | null;
  @ApiPropertyOptional({ enum: arrivalCategories, nullable: true }) @IsOptional() @IsIn(arrivalCategories) arrivalCategory?: typeof arrivalCategories[number] | null;
  @ApiPropertyOptional({ enum: materialCategories, nullable: true }) @IsOptional() @IsIn(materialCategories) materialCategory?: typeof materialCategories[number] | null;
  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 10000 }) @IsOptional() @IsString() @MaxLength(10000) defectDescription?: string | null;
  @ApiPropertyOptional({ enum: defectSeverities, nullable: true }) @IsOptional() @IsIn(defectSeverities) severity?: typeof defectSeverities[number] | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() responsibleSqeId?: string | null;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) reportReplyDueOn?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1 }) @IsOptional() @IsInt() @Min(1) @Max(2147483647) receivedQuantity?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1 }) @IsOptional() @IsInt() @Min(1) @Max(2147483647) sampledQuantity?: number | null;
  @ApiPropertyOptional({ type: Number, nullable: true, minimum: 1 }) @IsOptional() @IsInt() @Min(1) @Max(2147483647) defectQuantity?: number | null;
  @ApiPropertyOptional({ enum: defectDispositions }) @IsOptional() @IsIn(defectDispositions) disposition?: typeof defectDispositions[number];
}

export class CreateIncomingDefectDto extends IncomingDefectFieldsDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiPropertyOptional({ type: IncomingSourceRefDto }) @IsOptional() @ValidateNested() @Type(() => IncomingSourceRefDto) source?: IncomingSourceRefDto;
}

export class UpdateIncomingDefectDto extends IncomingDefectFieldsDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() confirmMaterialSync?: boolean;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
}

export class IncomingVersionDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
}

export class IncomingSourceRefreshRefDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) version!: number;
}

export class IncomingSourceRefreshDto extends IncomingVersionDto {
  @ApiProperty({ type: IncomingSourceRefreshRefDto }) @IsDefined() @IsObject() @ValidateNested() @Type(() => IncomingSourceRefreshRefDto) source!: IncomingSourceRefreshRefDto;
}

export class IncomingPageQueryDto extends IncomingScopeDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 1000000 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
}

export class IncomingDefectQueryDto extends IncomingPageQueryDto {
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) search?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) materialName?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) defectDescription?: string;
  @ApiPropertyOptional({ minimum: 0, maximum: 2147483647 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2147483647) defectQuantity?: number;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() profileId?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) oaNumber?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) materialCode?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) incomingBatch?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) reelCode?: string;
  @ApiPropertyOptional({ enum: arrivalCategories }) @IsOptional() @IsIn(arrivalCategories) arrivalCategory?: typeof arrivalCategories[number];
  @ApiPropertyOptional({ enum: materialCategories }) @IsOptional() @IsIn(materialCategories) materialCategory?: typeof materialCategories[number];
  @ApiPropertyOptional({ enum: defectSeverities }) @IsOptional() @IsIn(defectSeverities) severity?: typeof defectSeverities[number];
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() responsibleSqeId?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) reportReplyDueOn?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) createdOn?: string;
  @ApiPropertyOptional({ enum: defectDispositions }) @IsOptional() @IsIn(defectDispositions) disposition?: typeof defectDispositions[number];
  @ApiPropertyOptional({ enum: defectStatuses }) @IsOptional() @IsIn(defectStatuses) status?: typeof defectStatuses[number];
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() problemId?: string;
}

export class IncomingDefectSourceDto extends IncomingSourceRefDto {
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty({ type: Object, additionalProperties: true }) snapshot!: Record<string, unknown>;
  @ApiProperty({ type: [String] }) evidenceFileIds!: string[];
}

export class IncomingAnalysisReferenceDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) materialId!: string;
  @ApiProperty() number!: string;
}

export class IncomingDefectDto extends PartialType(IncomingDefectFieldsDto) {
  @ApiPropertyOptional({ type: [IncomingUpdateRecordDto] }) updateRecords?: IncomingUpdateRecordDto[];
  @ApiPropertyOptional({ type: [IncomingAnalysisReferenceDto] }) analysisReferences?: IncomingAnalysisReferenceDto[];
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty({ enum: defectStatuses }) status!: typeof defectStatuses[number];
  @ApiProperty({ enum: defectDispositions }) declare disposition: typeof defectDispositions[number];
  @ApiProperty({ type: [String] }) declare evidenceFileIds: string[];
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierName!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierBusinessCode!: string | null;
  @ApiProperty({ type: IncomingDefectSourceDto, nullable: true }) source!: IncomingDefectSourceDto | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) problemId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) legacyProblemId!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) submittedAt!: string | null;
}

export class IncomingDefectPageDto {
  @ApiProperty({ type: [IncomingDefectDto] }) items!: IncomingDefectDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}
