import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export const MATERIAL_DEFECT_READ = 'material-defects:ledger:read';
export const materialDefectSources = ['PROCESS', 'CUSTOMER', 'INCOMING'] as const;
export const materialDefectStatuses = ['DRAFT', 'FOLLOWING', 'CLOSED'] as const;
export type MaterialDefectSource = typeof materialDefectSources[number];
export type MaterialDefectStatus = typeof materialDefectStatuses[number];

export class MaterialDefectQueryDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiPropertyOptional({ default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(10001) page = 1;
  @ApiPropertyOptional({ default: 20 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) search?: string;
  @ApiPropertyOptional({ enum: materialDefectSources }) @IsOptional() @IsIn(materialDefectSources) source?: MaterialDefectSource;
  @ApiPropertyOptional({ enum: ['asc', 'desc'] }) @IsOptional() @IsIn(['asc', 'desc']) sortDirection?: 'asc' | 'desc';
  @ApiPropertyOptional({ maxLength: 4096, description: 'JSON serialized shared ledger filter group' })
  @IsOptional() @IsString() @MaxLength(4096) filters?: string;
}

export class MaterialDefectMaterialDto {
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) id!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialBatch!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierName!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierCode!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) sqeUserId!: string | null;
  @ApiProperty({ type: String, nullable: true }) sqeName!: string | null;
  @ApiProperty({ type: String, nullable: true }) verification!: string | null;
}

export class MaterialDefectSourceReferenceDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: materialDefectSources }) source!: MaterialDefectSource;
  @ApiProperty({ type: String, nullable: true }) sourceNumber!: string | null;
}

export class MaterialDefectEightDReferenceDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() reportNumber!: string;
  @ApiProperty() domainCode!: string;
  @ApiProperty() sourceType!: string;
  @ApiProperty({ format: 'uuid' }) sourceId!: string;
  @ApiProperty() status!: string;
}

export class MaterialDefectLedgerItemDto extends MaterialDefectSourceReferenceDto {
  @ApiProperty() version!: number;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) problemDate!: string | null;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ type: Number, nullable: true }) defectQuantity!: number | null;
  @ApiProperty({ enum: materialDefectStatuses }) status!: MaterialDefectStatus;
  @ApiProperty({ type: String, nullable: true }) severity!: string | null;
  @ApiProperty({ type: String, nullable: true }) traceCode!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) analysisCompletedOn!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: [MaterialDefectMaterialDto] }) materials!: MaterialDefectMaterialDto[];
  @ApiProperty({ type: [MaterialDefectEightDReferenceDto] }) eightDs!: MaterialDefectEightDReferenceDto[];
}

export class MaterialDefectEightDItemDto extends MaterialDefectEightDReferenceDto {
  @ApiProperty() version!: number;
  @ApiProperty() deletionEligible!: boolean;
  @ApiProperty() title!: string;
  @ApiProperty() severity!: string;
  @ApiProperty({ type: String, nullable: true }) stage!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) ownerId!: string | null;
  @ApiProperty({ type: String, nullable: true }) ownerName!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) dueAt!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: [MaterialDefectSourceReferenceDto] }) sources!: MaterialDefectSourceReferenceDto[];
  @ApiProperty({ type: [MaterialDefectMaterialDto] }) materials!: MaterialDefectMaterialDto[];
}

export class MaterialDefectLedgerPageDto {
  @ApiProperty({ type: [MaterialDefectLedgerItemDto] }) items!: MaterialDefectLedgerItemDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}

export class MaterialDefectEightDPageDto {
  @ApiProperty({ type: [MaterialDefectEightDItemDto] }) items!: MaterialDefectEightDItemDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}
