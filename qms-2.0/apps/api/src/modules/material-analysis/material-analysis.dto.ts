import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsBoolean, IsDefined, IsObject, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { MATERIAL_ANALYSIS_ACTIONS, MATERIAL_ANALYSIS_CONCLUSIONS, MATERIAL_ANALYSIS_STATUSES, type MaterialAnalysisAction, type MaterialAnalysisConclusion, type MaterialAnalysisStatus } from './material-analysis-policy.js';
import { MATERIAL_ANALYSIS_SOURCES, type MaterialAnalysisSourceDomain } from './material-analysis-source.js';

const dateFormat = /^\d{4}-\d{2}-\d{2}$/;
const views = ['MINE', 'OVERDUE', 'ENDED'] as const;
const logistics = ['NOT_SHIPPED', 'SHIPPED', 'RECEIVED'] as const;

export class MaterialAnalysisScopeDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
}

export class MaterialAnalysisSourceQueryDto extends MaterialAnalysisScopeDto {
  @ApiProperty({ enum: MATERIAL_ANALYSIS_SOURCES }) @IsIn(MATERIAL_ANALYSIS_SOURCES) sourceDomain!: MaterialAnalysisSourceDomain;
  @ApiProperty({ format: 'uuid' }) @IsUUID() sourceId!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() materialId?: string;
}

export class MaterialAnalysisQueryDto extends MaterialAnalysisScopeDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10001) page?: number;
  @ApiPropertyOptional({ default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize?: number;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) search?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) number?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) sourceLabel?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) materialCode?: string;
  @ApiPropertyOptional({ maxLength: 240 }) @IsOptional() @IsString() @MaxLength(240) materialName?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) materialBatch?: string;
  @ApiPropertyOptional({ maxLength: 240 }) @IsOptional() @IsString() @MaxLength(240) supplierName?: string;
  @ApiPropertyOptional({ maxLength: 240 }) @IsOptional() @IsString() @MaxLength(240) manufacturer?: string;
  @ApiPropertyOptional({ enum: ['EMPTY'] }) @IsOptional() @IsIn(['EMPTY']) manufacturerPresence?: 'EMPTY';
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() supplierId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() assigneeUserId?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) assigneeName?: string;
  @ApiPropertyOptional({ enum: MATERIAL_ANALYSIS_SOURCES }) @IsOptional() @IsIn(MATERIAL_ANALYSIS_SOURCES) sourceDomain?: MaterialAnalysisSourceDomain;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() sourceId?: string;
  @ApiPropertyOptional({ enum: MATERIAL_ANALYSIS_STATUSES }) @IsOptional() @IsIn(MATERIAL_ANALYSIS_STATUSES) status?: MaterialAnalysisStatus;
  @ApiPropertyOptional({ enum: views }) @IsOptional() @IsIn(views) view?: (typeof views)[number];
  @ApiPropertyOptional({ enum: logistics }) @IsOptional() @IsIn(logistics) logistics?: (typeof logistics)[number];
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(dateFormat) dueFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(dateFormat) dueTo?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(dateFormat) completedFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(dateFormat) completedTo?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(dateFormat) updatedFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(dateFormat) updatedTo?: string;
}

export class ConfirmMaterialAnalysisSourceDto extends MaterialAnalysisSourceQueryDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2147483647) expectedVersion!: number;
  @ApiPropertyOptional({ maxLength: 10000 }) @IsOptional() @IsString() @MaxLength(10000) conclusion?: string;
}

export class AnalysisSharedFieldsDto {
  @ApiPropertyOptional({ type: String }) @IsOptional() @IsString() @MaxLength(100) materialCode?: string;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(240) materialName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsUUID() supplierId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(200) materialBatch?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(200) pcbaNumber?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(240) manufacturer?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(200) failurePosition?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(2147483647) failureQuantity?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() pcbaConfirmed?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
}
export class MaterialBasicEditDto extends MaterialAnalysisScopeDto {
  @ApiProperty() @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty() @IsInt() @Min(1) sourceVersion!: number;
  @ApiProperty() @IsBoolean() confirmMaterialSync!: boolean;
  @ApiProperty({ type: AnalysisSharedFieldsDto }) @IsDefined() @IsObject() @ValidateNested() @Type(() => AnalysisSharedFieldsDto) fields!: AnalysisSharedFieldsDto;
}
export class CreateMaterialAnalysisDto extends MaterialAnalysisSourceQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() confirmMaterialSync?: boolean;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2147483647) sourceVersion!: number;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(dateFormat) dueOn?: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() assigneeUserId?: string | null;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() previousId?: string;
  @ApiPropertyOptional({ maxLength: 2000 }) @IsOptional() @IsString() @MaxLength(2000) reason?: string;
  @ApiPropertyOptional({ minimum: 1 }) @IsOptional() @IsInt() @Min(1) @Max(2147483647) sampleQuantity?: number;
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @IsString() @MaxLength(1000) operatingCondition?: string;
  @ApiPropertyOptional({ maxLength: 240 }) @IsOptional() @IsString() @MaxLength(240) manufacturer?: string;
}

export class MaterialAnalysisMutationDto extends MaterialAnalysisScopeDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) sourceVersion?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() confirmMaterialSync?: boolean;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2147483647) expectedVersion!: number;
  @ApiProperty({ enum: MATERIAL_ANALYSIS_ACTIONS }) @IsIn(MATERIAL_ANALYSIS_ACTIONS) action!: MaterialAnalysisAction;
  @ApiPropertyOptional({ maxLength: 2000 }) @IsOptional() @IsString() @MaxLength(2000) reason?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(dateFormat) dueOn?: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() assigneeUserId?: string | null;
  @ApiPropertyOptional({ minimum: 1, maximum: 2147483647, type: Number, nullable: true }) @IsOptional() @IsInt() @Min(1) @Max(2147483647) sampleQuantity?: number | null;
  @ApiPropertyOptional({ maxLength: 2000, type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(2000) operatingCondition?: string | null;
  @ApiPropertyOptional({ maxLength: 240, type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(240) manufacturer?: string | null;
  @ApiPropertyOptional({ maxLength: 10000, nullable: true }) @IsOptional() @IsString() @MaxLength(10000) plan?: string | null;
  @ApiPropertyOptional({ format: 'date', type: String, nullable: true }) @IsOptional() @Matches(dateFormat) shippedOn?: string | null;
  @ApiPropertyOptional({ maxLength: 160, nullable: true }) @IsOptional() @IsString() @MaxLength(160) trackingNumber?: string | null;
  @ApiPropertyOptional({ format: 'date', type: String, nullable: true }) @IsOptional() @Matches(dateFormat) receivedOn?: string | null;
  @ApiPropertyOptional({ format: 'date', type: String, nullable: true }) @IsOptional() @Matches(dateFormat) expectedResponseOn?: string | null;
  @ApiPropertyOptional({ maxLength: 10000, nullable: true }) @IsOptional() @IsString() @MaxLength(10000) interimSummary?: string | null;
  @ApiPropertyOptional({ enum: MATERIAL_ANALYSIS_CONCLUSIONS }) @IsOptional() @IsIn(MATERIAL_ANALYSIS_CONCLUSIONS) conclusion?: MaterialAnalysisConclusion;
  @ApiPropertyOptional({ maxLength: 10000 }) @IsOptional() @IsString() @MaxLength(10000) conclusionSummary?: string;
  @ApiPropertyOptional({ maxLength: 2000 }) @IsOptional() @IsString() @MaxLength(2000) noReportReason?: string;
  @ApiPropertyOptional({ type: [String], maxItems: 10 }) @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(10) @IsUUID('all', { each: true }) photoFileIds?: string[];
  @ApiPropertyOptional({ type: [String], maxItems: 10 }) @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(10) @IsUUID('all', { each: true }) recordFileIds?: string[];
  @ApiPropertyOptional({ type: [String], maxItems: 10 }) @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(10) @IsUUID('all', { each: true }) reportFileIds?: string[];
}

export class MaterialAnalysisSourceStateDto {
  @ApiPropertyOptional() canAssign?: boolean;
  @ApiPropertyOptional({ type: Number, nullable: true }) failureQuantity?: number | null;
  @ApiProperty() sourceVersion!: number;
  @ApiProperty() eligible!: boolean;
  @ApiProperty() analysisCompleted!: boolean;
  @ApiProperty() canConfirm!: boolean;
  @ApiProperty() canCreate!: boolean;
  @ApiProperty() sourceComplete!: boolean;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) responsibleSqeId?: string | null;
  @ApiProperty({ type: String, nullable: true }) responsibleSqeName!: string | null;
  @ApiProperty() sourceLabel!: string;
  @ApiProperty({ type: String, nullable: true }) defectDescription!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierName!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) supplierId!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialBatch!: string | null;
  @ApiProperty({ type: String, nullable: true }) traceCode!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) latestRequestId!: string | null;
  @ApiProperty({ type: String, nullable: true }) latestRequestNumber!: string | null;
  @ApiProperty({ enum: MATERIAL_ANALYSIS_STATUSES, nullable: true }) latestRequestStatus!: MaterialAnalysisStatus | null;
}

export class MaterialAnalysisAssigneeQueryDto extends MaterialAnalysisScopeDto {
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) search?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() selectedId?: string;
}

export class MaterialAnalysisAssigneeDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

export class MaterialAnalysisItemDto {
  @ApiPropertyOptional({ type: String, nullable: true }) analysisUserName?: string | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty() number!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: MATERIAL_ANALYSIS_SOURCES }) sourceDomain!: MaterialAnalysisSourceDomain;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) sourceId!: string | null;
  @ApiProperty({ type: String, nullable: true }) sourceLabel!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) materialId!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ type: String, nullable: true }) materialBatch!: string | null;
  @ApiProperty({ type: String, nullable: true }) supplierName!: string | null;
  @ApiProperty({ type: String, nullable: true }) manufacturer!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) assigneeUserId!: string | null;
  @ApiProperty({ type: String, nullable: true }) assigneeName!: string | null;
  @ApiProperty({ enum: MATERIAL_ANALYSIS_STATUSES }) status!: MaterialAnalysisStatus;
  @ApiProperty({ type: String, format: 'date', nullable: true }) dueOn!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) completedAt!: string | null;
  @ApiProperty() overdue!: boolean;
  @ApiProperty({ type: [String], enum: MATERIAL_ANALYSIS_ACTIONS }) allowedActions!: MaterialAnalysisAction[];
}

export class MaterialAnalysisPageDto {
  @ApiProperty({ type: [MaterialAnalysisItemDto] }) items!: MaterialAnalysisItemDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}

export class AnalysisHistoryFileDto {
  @ApiProperty() label!: string;
  @ApiProperty() fileName!: string;
  @ApiPropertyOptional() fileId?: string;
  @ApiProperty() resourceType!: string;
}

export class MaterialAnalysisEventDto {
  @ApiPropertyOptional({ type: [AnalysisHistoryFileDto] }) files?: AnalysisHistoryFileDto[];
  @ApiPropertyOptional() synchronized?: boolean;
  @ApiPropertyOptional({ type: [String] }) details?: string[];
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) actorUserId!: string;
  @ApiProperty({ type: String, nullable: true }) actorName!: string | null;
  @ApiProperty() action!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional() reason?: string;
  @ApiPropertyOptional({ enum: MATERIAL_ANALYSIS_STATUSES }) previousStatus?: MaterialAnalysisStatus;
  @ApiPropertyOptional({ enum: MATERIAL_ANALYSIS_STATUSES }) status?: MaterialAnalysisStatus;
}

export class MaterialAnalysisDetailDto extends MaterialAnalysisItemDto {
  @ApiPropertyOptional() sourceVersion?: number;
  @ApiPropertyOptional() canEditBasic?: boolean;
  @ApiPropertyOptional() canEditSupplier?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true }) supplierId?: string | null;
  @ApiPropertyOptional({ type: [String] }) pcbaNumbers?: string[];
  @ApiPropertyOptional({ type: [String] }) affectedNumbers?: string[];
  @ApiPropertyOptional({ type: [String] }) affectedMaterials?: string[];
  @ApiPropertyOptional({ type: String, nullable: true }) pcbaNumber?: string | null;
  @ApiPropertyOptional() pcbaConfirmed?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true }) operationSector?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) failurePosition?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true }) failureQuantity?: number | null;
  @ApiProperty({ format: 'uuid' }) submittedById!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() manufacturerFromSource!: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) acceptedAt!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) previousId!: string | null;
  @ApiProperty({ type: String, nullable: true }) previousNumber!: string | null;
  @ApiProperty() sourceChanged!: boolean;
  @ApiProperty() defectDescription!: string;
  @ApiProperty({ type: String, nullable: true }) traceCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) productCode!: string | null;
  @ApiProperty({ type: Number, nullable: true }) sampleQuantity!: number | null;
  @ApiProperty({ type: String, nullable: true }) operatingCondition!: string | null;
  @ApiProperty({ type: String, nullable: true }) plan!: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) shippedOn!: string | null;
  @ApiProperty({ type: String, nullable: true }) trackingNumber!: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) receivedOn!: string | null;
  @ApiProperty({ type: String, format: 'date', nullable: true }) expectedResponseOn!: string | null;
  @ApiProperty({ type: String, nullable: true }) interimSummary!: string | null;
  @ApiProperty({ enum: MATERIAL_ANALYSIS_CONCLUSIONS, nullable: true }) conclusion!: MaterialAnalysisConclusion | null;
  @ApiProperty({ type: String, nullable: true }) conclusionSummary!: string | null;
  @ApiProperty({ type: String, nullable: true }) noReportReason!: string | null;
  @ApiProperty({ type: [String] }) photoFileIds!: string[];
  @ApiProperty({ type: [String] }) recordFileIds!: string[];
  @ApiProperty({ type: [String] }) reportFileIds!: string[];
  @ApiProperty({ type: [MaterialAnalysisEventDto] }) events!: MaterialAnalysisEventDto[];
}
