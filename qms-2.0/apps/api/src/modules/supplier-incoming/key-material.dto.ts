import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { IncomingEvidenceDto, IncomingPageQueryDto, IncomingVersionDto } from './incoming-defect.dto.js';

export const requirementKinds = ['APPEARANCE', 'DYNE', 'ROUGHNESS', 'MATING_FIT', 'FILM_CAPACITOR_FIT'] as const;
export type RequirementKind = typeof requirementKinds[number];
export const checkStatuses = ['DRAFT', 'AWAITING_ASSIGNMENT', 'PENDING_REVIEW', 'SUPPLEMENT_REQUIRED', 'CONFIRMED'] as const;

export class KeyMaterialRequirementItemDto {
  @ApiProperty({ enum: requirementKinds }) @IsIn(requirementKinds) kind!: RequirementKind;
  @ApiProperty({ maxLength: 4000 }) @IsString() @MaxLength(4000) parameters!: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsUUID('all', { each: true }) guidanceFileIds?: string[];
}

export class CreateKeyMaterialRequirementDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiProperty({ maxLength: 100 }) @IsString() @MaxLength(100) materialCode!: string;
  @ApiProperty({ type: [KeyMaterialRequirementItemDto] }) @IsArray() @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => KeyMaterialRequirementItemDto) requirements!: KeyMaterialRequirementItemDto[];
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() responsibleSqeId?: string | null;
}

export class UpdateKeyMaterialRequirementDto extends CreateKeyMaterialRequirementDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
}

export class BulkKeyMaterialTargetDto {
  @ApiProperty({ maxLength: 100 }) @IsString() @MaxLength(100) materialCode!: string;
  @ApiPropertyOptional({ minimum: 1 }) @ValidateIf((_, value) => value !== undefined) @IsInt() @Min(1) expectedVersion?: number;
  @ApiPropertyOptional({ format: 'uuid' }) @ValidateIf((_, value) => value !== undefined) @IsUUID() expectedId?: string;
}

export class BulkConfigureKeyMaterialRequirementsDto extends OmitType(CreateKeyMaterialRequirementDto, ['materialCode'] as const) {
  @ApiProperty({ type: [BulkKeyMaterialTargetDto], minItems: 1, maxItems: 100 })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique((item: BulkKeyMaterialTargetDto) => typeof item?.materialCode === 'string' ? item.materialCode.trim() : item)
  @ValidateNested({ each: true }) @Type(() => BulkKeyMaterialTargetDto) materials!: BulkKeyMaterialTargetDto[];
}

export class KeyMaterialRequirementDto extends CreateKeyMaterialRequirementDto {
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class KeyMaterialEvidenceDto {
  @ApiProperty({ enum: requirementKinds }) @IsIn(requirementKinds) kind!: RequirementKind;
  @ApiPropertyOptional({ maxLength: 4000 }) @IsOptional() @IsString() @MaxLength(4000) observation?: string;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(20) @ArrayUnique() @IsUUID('all', { each: true }) fileIds!: string[];
}

export class CreateKeyMaterialCheckDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiProperty({ maxLength: 100 }) @IsString() @MaxLength(100) materialCode!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() inspectionId?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() profileId?: string | null;
}

export class UpdateKeyMaterialCheckDto extends IncomingVersionDto {
  @ApiPropertyOptional({ minimum: 1, description: 'Explicitly confirm the latest requirement version for an unsubmitted draft.' })
  @ValidateIf((_object, value) => value !== undefined) @IsInt() @Min(1) confirmRequirementVersion?: number;
  @ApiPropertyOptional({ type: String, format: 'date', nullable: true }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) inspectedOn?: string | null;
  @ApiPropertyOptional({ type: String, maxLength: 160, nullable: true }) @IsOptional() @IsString() @MaxLength(160) mesInspectionCode?: string | null;
  @ApiPropertyOptional({ type: String, maxLength: 160, nullable: true }) @IsOptional() @IsString() @MaxLength(160) barcode?: string | null;
  @ApiPropertyOptional({ type: String, maxLength: 160, nullable: true }) @IsOptional() @IsString() @MaxLength(160) expectedBarcode?: string | null;
  @ApiPropertyOptional({ enum: ['PASS', 'NG'], nullable: true }) @IsOptional() @IsIn(['PASS', 'NG']) conclusion?: 'PASS' | 'NG' | null;
  @ApiPropertyOptional({ type: [KeyMaterialEvidenceDto] }) @IsOptional() @IsArray() @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => KeyMaterialEvidenceDto) evidence?: KeyMaterialEvidenceDto[];
}

export class AssignKeyMaterialCheckDto extends IncomingVersionDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() responsibleSqeId!: string;
}

export class ReviewKeyMaterialCheckDto extends IncomingVersionDto {
  @ApiProperty({ enum: ['CONFIRM', 'SUPPLEMENT'] }) @IsIn(['CONFIRM', 'SUPPLEMENT']) decision!: 'CONFIRM' | 'SUPPLEMENT';
  @ApiPropertyOptional({ maxLength: 4000 }) @IsOptional() @IsString() @MaxLength(4000) note?: string;
}

export class KeyMaterialCheckDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty() materialCode!: string;
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ type: String, nullable: true }) inspectionId!: string | null;
  @ApiProperty({ type: String, nullable: true }) profileId!: string | null;
  @ApiProperty({ format: 'uuid' }) requirementId!: string;
  @ApiProperty() requirementVersion!: number;
  @ApiProperty({ type: [KeyMaterialRequirementItemDto] }) requirements!: KeyMaterialRequirementItemDto[];
  @ApiProperty({ type: String, nullable: true }) inspectedOn!: string | null;
  @ApiProperty({ type: String, nullable: true }) mesInspectionCode!: string | null;
  @ApiProperty({ type: String, nullable: true }) barcode!: string | null;
  @ApiProperty({ type: String, nullable: true }) expectedBarcode!: string | null;
  @ApiProperty({ enum: ['MATCH', 'MISMATCH', 'UNVERIFIED'] }) barcodeStatus!: string;
  @ApiProperty({ enum: ['PASS', 'NG'], nullable: true }) conclusion!: 'PASS' | 'NG' | null;
  @ApiProperty({ type: [KeyMaterialEvidenceDto] }) evidence!: KeyMaterialEvidenceDto[];
  @ApiProperty({ enum: requirementKinds, isArray: true }) missingEvidence!: RequirementKind[];
  @ApiProperty({ enum: checkStatuses }) status!: typeof checkStatuses[number];
  @ApiProperty({ type: String, nullable: true }) responsibleSqeId!: string | null;
  @ApiProperty({ type: String, nullable: true }) reviewNote!: string | null;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class KeyMaterialQueryDto extends IncomingPageQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) materialCode?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) materialName?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) inspectedOn?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) testedOn?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) mesInspectionCode?: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) batch?: string;
  @ApiPropertyOptional({ enum: ['PASS', 'NG'] }) @IsOptional() @IsIn(['PASS', 'NG']) conclusion?: 'PASS' | 'NG';
  @ApiPropertyOptional({ enum: checkStatuses }) @IsOptional() @IsIn(checkStatuses) status?: typeof checkStatuses[number];
}

export class CreateSolderabilityRecordDto extends IncomingEvidenceDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
  @ApiProperty({ maxLength: 100 }) @IsString() @MaxLength(100) materialCode!: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() profileId?: string;
  @ApiProperty({ format: 'date' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) testedOn!: string;
  @ApiPropertyOptional({ maxLength: 160 }) @IsOptional() @IsString() @MaxLength(160) batch?: string;
  @ApiProperty({ enum: ['PASS', 'NG'] }) @IsIn(['PASS', 'NG']) conclusion!: 'PASS' | 'NG';
  @ApiPropertyOptional({ maxLength: 4000 }) @IsOptional() @IsString() @MaxLength(4000) observation?: string;
}

export class UpdateSolderabilityRecordDto extends CreateSolderabilityRecordDto {
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) expectedVersion!: number;
}

export class SolderabilityRecordDto extends CreateSolderabilityRecordDto {
  @ApiProperty({ type: String, nullable: true }) materialName!: string | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class KeyMaterialRequirementPageDto {
  @ApiProperty({ type: [KeyMaterialRequirementDto] }) items!: KeyMaterialRequirementDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}
export class KeyMaterialCheckPageDto {
  @ApiProperty({ type: [KeyMaterialCheckDto] }) items!: KeyMaterialCheckDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}
export class SolderabilityRecordPageDto {
  @ApiProperty({ type: [SolderabilityRecordDto] }) items!: SolderabilityRecordDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}
