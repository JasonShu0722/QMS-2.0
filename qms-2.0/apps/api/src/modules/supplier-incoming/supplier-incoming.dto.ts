import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsDate, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class IncomingScopeDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
}

export class IncomingBatchTargetDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
}

export class IncomingBulkDeleteDto extends IncomingScopeDto {
  @ApiProperty({ type: [IncomingBatchTargetDto], minItems: 1, maxItems: 100 })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique((item: IncomingBatchTargetDto) => typeof item?.id === 'string' ? item.id.toLowerCase() : item)
  @ValidateNested({ each: true }) @Type(() => IncomingBatchTargetDto) items!: IncomingBatchTargetDto[];
}

export class IncomingBulkDeleteResultDto {
  @ApiProperty({ type: 'array', items: { type: 'string', format: 'uuid' } }) deletedIds!: string[];
}

export class IncomingItemDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) order!: number;
  @ApiProperty({ maxLength: 200 }) @IsString() @MaxLength(200) name!: string;
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) measuredValue?: string;
  @ApiProperty({ enum: ['PASS', 'NG', 'NA'] }) @IsIn(['PASS', 'NG', 'NA']) result!: 'PASS' | 'NG' | 'NA';
}

export class CreateIncomingInspectionDto extends IncomingScopeDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() profileId!: string;
  @ApiProperty({ maxLength: 100 }) @IsString() @MaxLength(100) materialCode!: string;
  @ApiProperty({ maxLength: 160 }) @IsString() @MaxLength(160) incomingBatch!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2147483647) receivedQuantity!: number;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(2147483647) sampledQuantity!: number;
  @ApiPropertyOptional({ enum: ['MANUAL', 'MES'], default: 'MANUAL' }) @IsOptional() @IsIn(['MANUAL', 'MES']) sourceSystem: 'MANUAL' | 'MES' = 'MANUAL';
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) externalRecordKey?: string;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) externalBatchKey?: string;
  @ApiPropertyOptional({ format: 'date-time' }) @IsOptional() @Type(() => Date) @IsDate() observedAt?: Date;
  @ApiPropertyOptional({ type: [IncomingItemDto], maxItems: 200 }) @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => IncomingItemDto) items?: IncomingItemDto[];
}

export class CompleteIncomingInspectionDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty({ enum: ['PASS', 'NG'] }) @IsIn(['PASS', 'NG']) conclusion!: 'PASS' | 'NG';
}

export class CorrectIncomingInspectionDto extends CompleteIncomingInspectionDto {
  @ApiProperty({ minLength: 1, maxLength: 2000 }) @IsString() @MaxLength(2000) reason!: string;
}

export class LinkIncomingProblemDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
  @ApiProperty({ maxLength: 500 }) @IsString() @MaxLength(500) title!: string;
  @ApiProperty({ maxLength: 10000 }) @IsString() @MaxLength(10000) defectDescription!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) defectQuantity!: number;
  @ApiProperty({ enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] }) @IsIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']) severity!: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  @ApiProperty({ enum: ['BRIEF', 'EIGHT_D'] }) @IsIn(['BRIEF', 'EIGHT_D']) responseForm!: 'BRIEF' | 'EIGHT_D';
  @ApiProperty({ enum: ['SUPPLIER', 'INTERNAL'] }) @IsIn(['SUPPLIER', 'INTERNAL']) replyMode!: 'SUPPLIER' | 'INTERNAL';
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() internalResponderId?: string;
}

export class AttachIncomingPhotoDto extends IncomingScopeDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() fileId!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
}

export class IncomingQueryDto extends IncomingScopeDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() profileId?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) materialCode?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) materialName?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) incomingBatch?: string;
  @ApiPropertyOptional({ enum: ['PENDING', 'PASS', 'NG'] }) @IsOptional() @IsIn(['PENDING', 'PASS', 'NG']) conclusion?: string;
  @ApiPropertyOptional({ enum: ['DRAFT', 'COMPLETED', 'CORRECTED'] }) @IsOptional() @IsIn(['DRAFT', 'COMPLETED', 'CORRECTED']) status?: string;
  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 1000000 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page = 1;
  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
}

export class IncomingInspectionItemDto extends IncomingItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
}

export class IncomingInspectionPhotoDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) file_id!: string;
  @ApiProperty() purpose!: string;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ format: 'date-time' }) created_at!: string;
}

export class IncomingInspectionProblemLinkDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) problem_id!: string;
  @ApiProperty({ enum: ['PASS', 'NG'] }) conclusion_snapshot!: 'PASS' | 'NG';
  @ApiProperty({ format: 'date-time' }) created_at!: string;
}

export class IncomingUpdateAttachmentDto {
  @ApiProperty() name!: string;
  @ApiProperty() added!: boolean;
  @ApiPropertyOptional({ format: 'uuid' }) fileId?: string;
}

export class IncomingUpdateRecordDto {
  @ApiProperty() id!: string;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty({ type: String, nullable: true }) actorName!: string | null;
  @ApiProperty() summary!: string;
  @ApiProperty() content!: string;
  @ApiPropertyOptional({ type: [IncomingUpdateAttachmentDto] }) attachments?: IncomingUpdateAttachmentDto[];
  @ApiPropertyOptional({ type: [String] }) syncNumbers?: string[];
}

export class IncomingInspectionDto {
  @ApiPropertyOptional({ type: [IncomingUpdateRecordDto] }) updateRecords?: IncomingUpdateRecordDto[];
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty({ format: 'uuid' }) profileId!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) supplierOrganizationId!: string | null;
  @ApiProperty() supplierBusinessCode!: string;
  @ApiProperty() supplierName!: string;
  @ApiProperty() materialCode!: string;
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty() incomingBatch!: string;
  @ApiProperty() receivedQuantity!: number;
  @ApiProperty() sampledQuantity!: number;
  @ApiProperty({ enum: ['PENDING', 'PASS', 'NG'] }) conclusion!: 'PENDING' | 'PASS' | 'NG';
  @ApiProperty({ enum: ['DRAFT', 'COMPLETED', 'CORRECTED'] }) status!: 'DRAFT' | 'COMPLETED' | 'CORRECTED';
  @ApiProperty({ format: 'uuid' }) inspectorId!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) inspectedAt!: string | null;
  @ApiProperty({ enum: ['MANUAL', 'MES'] }) sourceSystem!: 'MANUAL' | 'MES';
  @ApiProperty({ type: String, nullable: true }) externalRecordKey!: string | null;
  @ApiProperty({ type: String, nullable: true }) externalBatchKey!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) observedAt!: string | null;
  @ApiProperty({ type: Object, additionalProperties: true }) sourceSnapshot!: Record<string, unknown>;
  @ApiProperty({ type: String, nullable: true }) correctionReason!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiPropertyOptional({ type: [IncomingInspectionItemDto] }) items?: IncomingInspectionItemDto[];
  @ApiPropertyOptional({ type: [IncomingInspectionPhotoDto] }) photos?: IncomingInspectionPhotoDto[];
  @ApiPropertyOptional({ type: [IncomingInspectionProblemLinkDto] }) problemLinks?: IncomingInspectionProblemLinkDto[];
}

export class IncomingInspectionPageDto {
  @ApiProperty({ type: [IncomingInspectionDto] }) items!: IncomingInspectionDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}
