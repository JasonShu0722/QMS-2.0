import { ApiProperty, ApiPropertyOptional, type ApiPropertyOptions } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Allow, ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateBy, ValidateIf, ValidateNested } from 'class-validator';
import { boundedComplaintRaw, type ComplaintFields, type ComplaintNormalized, type ComplaintWarning, type LedgerStage, type LedgerStatus } from './customer-complaint-ledger.types.js';
import { COMPONENT_PROJECT_STAGES, ComponentProjectResolutionDto } from '../platform-configuration/component-project.dto.js';
import { customerAnalysisStatuses, customerLedgerBatchMax, CustomerLedgerMaintenanceDto, customerResponsibilityCategories, CustomerLedgerVersionedItemDto, type CustomerAnalysisStatus, type CustomerResponsibilityCategory } from './customer-ledger-maintenance.dto.js';

export const customerLedgerSeverities = ['S', 'A', 'B', 'C'] as const;
export type CustomerLedgerSeverity = typeof customerLedgerSeverities[number];

const rawCell = {
  nullable: true,
  description: 'Original JSON cell; max string length 20000, max depth 4, max 500 nodes and 64000 UTF-8 bytes per row.',
  oneOf: [
    { type: 'string', maxLength: 20000 }, { type: 'number' }, { type: 'boolean' },
    { type: 'array', maxItems: 100, items: {} }, { type: 'object', additionalProperties: true },
  ],
} satisfies ApiPropertyOptions;

export class CustomerLedgerScopeDto {
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() organizationId?: string;
}
export class CustomerLedgerDeleteDto extends CustomerLedgerScopeDto {
  @ApiProperty({ minimum: 1, maximum: 2147483646 }) @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
}
export class CustomerLedgerBulkDeleteDto extends CustomerLedgerScopeDto {
  @ApiProperty({ type: [CustomerLedgerVersionedItemDto], minItems: 1, maxItems: customerLedgerBatchMax })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(customerLedgerBatchMax) @ArrayUnique(item => item?.id?.toLowerCase?.())
  @ValidateNested({ each: true }) @Type(() => CustomerLedgerVersionedItemDto) items!: CustomerLedgerVersionedItemDto[];
}
export class CustomerLedgerDeleteResultDto {
  @ApiProperty({ type: 'array', items: { type: 'string', format: 'uuid' } }) deletedIds!: string[];
}
export class CustomerLedgerFieldsDto {
  @ApiPropertyOptional(rawCell) @Allow() complaintType?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() customerName?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() terminalCustomerName?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() componentCode?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() projectCode?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() productModel?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() defectDescription?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() quantity?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() vin?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() barcode?: unknown;
  @ApiPropertyOptional({ type: 'array', maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 200 } }) @Allow() barcodes?: string[];
  @ApiPropertyOptional(rawCell) @Allow() batch?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() mileage?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() occurredOn?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() productionOn?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() purchaseOn?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() vehicleDeliveryOn?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() vehicleOfflineOn?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() onlineOn?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() occurredAtLocation?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() occurredAtRegion?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() serviceMode?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() interceptionStatus?: unknown;
  @ApiPropertyOptional(rawCell) @Allow() investigation?: unknown;
}

class CustomerLedgerWriteDto extends CustomerLedgerScopeDto {
  @ApiProperty({ type: CustomerLedgerFieldsDto, description: 'Bounded raw cells; invalid business values are preserved with null normalized values.' })
  @IsObject() @ValidateBy({ name: 'boundedComplaintRaw', validator: { validate: boundedComplaintRaw } })
  fields!: ComplaintFields;
  @ApiPropertyOptional({ format: 'uuid', type: String, nullable: true }) @ValidateIf((_o, v) => v !== undefined && v !== null) @IsUUID() customerId?: string | null;
  @ApiPropertyOptional({ type: Boolean }) @ValidateIf((_o, v) => v !== undefined) @IsBoolean() registerPendingComponent?: boolean;
}
export const customerProgresses = ['RETURNING', 'FOLLOW_UP', 'ANALYSING', 'COMPLETED', 'CLOSED'] as const;
export type CustomerProgress = (typeof customerProgresses)[number];
class CustomerRegistrationDto extends CustomerLedgerWriteDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() analysisUserId?: string | null;
  @ApiPropertyOptional({ type: String, maxLength: 10, nullable: true }) @IsOptional() @IsString() @MaxLength(10) analysisDueOn?: string | null;
  @ApiPropertyOptional({ type: Boolean }) @ValidateIf((_o, v) => v !== undefined) @IsBoolean() confirmStop?: boolean;
  @ApiPropertyOptional({ type: Boolean }) @ValidateIf((_o, v) => v !== undefined) @IsBoolean() returnRequired?: boolean;
  @ApiPropertyOptional({ type: String, maxLength: 200, nullable: true }) @IsOptional() @IsString() @MaxLength(200) courierNumber?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() followerUserId?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() qualityEngineerId?: string | null;
}
export class CustomerLedgerCreateDto extends CustomerRegistrationDto {
  @ApiPropertyOptional({ enum: customerLedgerSeverities, type: String, nullable: true })
  @IsOptional() @IsIn(customerLedgerSeverities) severity?: CustomerLedgerSeverity | null;
  @ApiPropertyOptional({ type: Boolean }) @ValidateIf((_o, v) => v !== undefined) @IsBoolean() faOpen?: boolean;
  @ApiPropertyOptional({ format: 'uuid', type: String, nullable: true, description: 'Eligible manual assignment. Omit for automatic assignment.' }) @ValidateIf((_o, v) => v !== undefined && v !== null) @IsUUID() qualityEngineerAssignmentId?: string | null;
}
export class CustomerLedgerUpdateDto extends CustomerRegistrationDto {
  @ApiPropertyOptional({ enum: customerLedgerSeverities, type: String, nullable: true })
  @IsOptional() @IsIn(customerLedgerSeverities) severity?: CustomerLedgerSeverity | null;
  @ApiPropertyOptional({ type: Boolean }) @ValidateIf((_o, v) => v !== undefined) @IsBoolean() faOpen?: boolean;
  @ApiProperty({ minimum: 1, maximum: 2147483647 }) @IsInt() @Min(1) @Max(2147483647) expectedVersion!: number;
  @ApiPropertyOptional({ format: 'uuid', type: String, nullable: true, description: 'Explicit owner handoff only, with empty fields and no other edits.' }) @ValidateIf((_o, v) => v !== undefined && v !== null) @IsUUID() qualityEngineerAssignmentId?: string | null;
}
export class CustomerLedgerReassignDto extends CustomerLedgerScopeDto {
  @ApiProperty({ minimum: 1, maximum: 2147483647 }) @IsInt() @Min(1) @Max(2147483647) expectedVersion!: number;
  @ApiPropertyOptional({ format: 'uuid' }) @ValidateIf((o, value) => !o.qualityEngineerId || value !== undefined) @IsUUID() qualityEngineerAssignmentId?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @ValidateIf((o, value) => !o.qualityEngineerAssignmentId || value !== undefined) @IsUUID() qualityEngineerId?: string;
  @ApiProperty({ minLength: 1, maxLength: 10000 }) @IsString() @MaxLength(10000)
  @ValidateBy({ name: 'nonblankReason', validator: { validate: (value: unknown) => typeof value === 'string' && value.trim().length > 0 && !value.includes('\u0000') } }) reason!: string;
}
export class CustomerLedgerImportRowDto extends CustomerLedgerWriteDto {
  @ApiPropertyOptional({ format: 'uuid', type: String, nullable: true, deprecated: true, description: 'Legacy ADD input. Ignored for assignment. Omit for SUPPLEMENT.' }) @ValidateIf((_o, v) => v !== undefined && v !== null) @IsUUID() qualityEngineerAssignmentId?: string | null;
  @ApiProperty({ minimum: 1, maximum: 2147483647 }) @IsInt() @Min(1) @Max(2147483647) rowNumber!: number;
  @ApiProperty({ enum: ['ADD', 'SKIP', 'SUPPLEMENT'] }) @IsIn(['ADD', 'SKIP', 'SUPPLEMENT']) action!: 'ADD' | 'SKIP' | 'SUPPLEMENT';
  @ApiPropertyOptional({ format: 'uuid' }) @ValidateIf((o, v) => o.action === 'SUPPLEMENT' || v !== undefined) @IsUUID() targetId?: string;
  @ApiPropertyOptional({ minimum: 1 }) @ValidateIf((o, v) => o.action === 'SUPPLEMENT' || v !== undefined) @IsInt() @Min(1) @Max(2147483647) expectedVersion?: number;
}
export class CustomerLedgerImportDto extends CustomerLedgerScopeDto {
  @ApiProperty({ enum: ['CANCEL', 'CONTINUE', 'SKIP_ERRORS'] }) @IsIn(['CANCEL', 'CONTINUE', 'SKIP_ERRORS']) mode!: 'CANCEL' | 'CONTINUE' | 'SKIP_ERRORS';
  @ApiProperty({ type: [CustomerLedgerImportRowDto], minItems: 1, maxItems: 100 })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique((row: CustomerLedgerImportRowDto) => row?.rowNumber)
  @IsObject({ each: true }) @ValidateNested({ each: true }) @Type(() => CustomerLedgerImportRowDto) rows!: CustomerLedgerImportRowDto[];
}
export class CustomerLedgerNoteDto extends CustomerLedgerScopeDto {
  @ApiProperty({ minimum: 1, maximum: 2147483647 }) @IsInt() @Min(1) @Max(2147483647) expectedVersion!: number;
  @ApiProperty({ maxLength: 10000 }) @IsString() @MaxLength(10000) note!: string;
}
export class CustomerLedgerReceivingDto extends CustomerLedgerScopeDto {
  @ApiPropertyOptional({ type: String, maxLength: 10, nullable: true }) @IsOptional() @IsString() @MaxLength(10) returnedOn?: string | null;
  @ApiPropertyOptional({ type: Boolean }) @ValidateIf((_o, v) => v !== undefined) @IsBoolean() returnRequired?: boolean;

  @ApiProperty({ minimum: 1, maximum: 2147483647 }) @IsInt() @Min(1) @Max(2147483647) expectedVersion!: number;
  @ApiPropertyOptional({ maxLength: 200, type: String, nullable: true }) @IsOptional() @IsString() @MaxLength(200) courierNumber?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, format: 'date' }) @IsOptional() @IsString() @MaxLength(10) receivedOn?: string | null;
}
export class CustomerLedgerListDto extends CustomerLedgerScopeDto {
  @ApiPropertyOptional({ enum: customerProgresses }) @IsOptional() @IsIn(customerProgresses) progress?: CustomerProgress;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true }) @IsOptional() @IsUUID() followerUserId?: string | null;

  @ApiPropertyOptional({ default: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(2147483647) page = 1;
  @ApiPropertyOptional({ default: 20, maximum: 100 }) @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
  @ApiPropertyOptional({ enum: ['ZERO_KM', 'AFTER_SALES'] }) @IsOptional() @IsIn(['ZERO_KM', 'AFTER_SALES']) complaintType?: string;
  @ApiPropertyOptional({ enum: customerLedgerSeverities }) @IsOptional() @IsIn(customerLedgerSeverities) severity?: CustomerLedgerSeverity;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) productCategory?: string;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) defectDescription?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) complaintNumber?: string;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) trace?: string;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) courierNumber?: string;
  @ApiPropertyOptional({ minimum: 0, maximum: 2147483647 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2147483647) quantity?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 2147483647 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2147483647) mileage?: number;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) receivedFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) receivedTo?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) onlineFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) onlineTo?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) productionFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) productionTo?: string;
  @ApiPropertyOptional({ enum: ['FOLLOWING', 'CLOSED'] }) @IsOptional() @IsIn(['FOLLOWING', 'CLOSED']) status?: LedgerStatus;
  @ApiPropertyOptional({ enum: customerResponsibilityCategories }) @IsOptional() @IsIn(customerResponsibilityCategories) responsibilityCategory?: CustomerResponsibilityCategory;
  @ApiPropertyOptional({ enum: COMPONENT_PROJECT_STAGES }) @IsOptional() @IsIn(COMPONENT_PROJECT_STAGES) stage?: LedgerStage;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) search?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() customerId?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) componentCode?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) projectCode?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() qualityEngineerId?: string;
  @ApiPropertyOptional({ enum: ['true', 'false'] }) @IsOptional() @IsIn(['true', 'false']) mine?: string;
  @ApiPropertyOptional({ enum: ['true', 'false'] }) @IsOptional() @IsIn(['true', 'false']) linked?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) occurredFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) occurredTo?: string;
}
export class CustomerFailureAnalysisListDto extends CustomerLedgerListDto {
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) faNumber?: string;
  @ApiPropertyOptional({ enum: ['NORMAL', 'URGENT'] }) @IsOptional() @IsIn(['NORMAL', 'URGENT']) analysisPriority?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) analysisDueFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) analysisDueTo?: string;
  @ApiPropertyOptional({ minimum: 0, maximum: 2147483647 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2147483647) failureMaterialCount?: number;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() analysisUserId?: string;
  @ApiPropertyOptional({ enum: customerAnalysisStatuses }) @IsOptional() @IsIn(customerAnalysisStatuses) analysisStatus?: CustomerAnalysisStatus;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) analysisFrom?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsString() @MaxLength(10) analysisTo?: string;
}
export class CustomerLedgerWarningDto {
  @ApiProperty() field!: string;
  @ApiProperty() code!: string;
}
export class CustomerLedgerNormalizedDto {
  @ApiProperty({ type: String, nullable: true }) complaintType!: string | null;
  @ApiProperty({ type: String, nullable: true }) customerName!: string | null;
  @ApiProperty({ type: String, nullable: true }) terminalCustomerName!: string | null;
  @ApiProperty({ type: String, nullable: true }) componentCode!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) projectCode?: string | null;
  @ApiProperty({ type: String, nullable: true }) productModel!: string | null;
  @ApiProperty({ type: String, nullable: true }) defectDescription!: string | null;
  @ApiProperty({ type: Number, nullable: true }) quantity!: number | null;
  @ApiProperty({ type: String, nullable: true }) vin!: string | null;
  @ApiProperty({ type: String, nullable: true }) barcode!: string | null;
  @ApiPropertyOptional({ type: [String] }) barcodes?: string[];
  @ApiProperty({ type: String, nullable: true }) batch!: string | null;
  @ApiProperty({ type: Number, nullable: true }) mileage!: number | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) occurredOn!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) productionOn!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) purchaseOn!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) vehicleDeliveryOn!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) vehicleOfflineOn!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) onlineOn!: string | null;
  @ApiProperty({ type: String, nullable: true }) occurredAtLocation!: string | null;
  @ApiProperty({ type: String, nullable: true }) occurredAtRegion!: string | null;
  @ApiProperty({ type: String, nullable: true }) serviceMode!: string | null;
  @ApiProperty({ type: String, nullable: true }) interceptionStatus!: string | null;
  @ApiProperty({ type: String, nullable: true }) investigation!: string | null;
}
export class CustomerLedgerItemDto {
  @ApiPropertyOptional({ enum: customerProgresses }) progress?: CustomerProgress;
  @ApiPropertyOptional({ type: Boolean }) returnRequired?: boolean;
  @ApiPropertyOptional({ type: Boolean }) hasAnalysisContent?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true }) followerUserName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) qualityEngineerName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) closedByName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' }) followerUserId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' }) analysisUserId?: string | null;
  @ApiPropertyOptional({ enum: customerLedgerSeverities, type: String, nullable: true }) severity?: CustomerLedgerSeverity | null;
  @ApiPropertyOptional({ type: String, enum: customerResponsibilityCategories, nullable: true }) responsibilityCategory?: CustomerResponsibilityCategory | null;
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty() complaintNumber!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) faNumber?: string | null;
  @ApiPropertyOptional({ type: Boolean }) faOpen?: boolean;
  @ApiPropertyOptional({ type: String, enum: customerAnalysisStatuses, nullable: true }) analysisStatus?: CustomerAnalysisStatus | null;
  @ApiPropertyOptional({ type: String, nullable: true }) analysisUserName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, format: 'date' }) analysisCompletedOn?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, format: 'date' }) analysisDueOn?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) analysisPriority?: string | null;
  @ApiPropertyOptional({ type: Number }) failureMaterialCount?: number;
  @ApiProperty() version!: number;
  @ApiProperty({ enum: ['FOLLOWING', 'CLOSED'] }) status!: LedgerStatus;
  @ApiProperty() legacyStatus!: string;
  @ApiPropertyOptional({ type: Boolean }) archived?: boolean;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) customerId!: string | null;
  @ApiProperty({ type: CustomerLedgerNormalizedDto }) normalized!: ComplaintNormalized;
  @ApiProperty({ type: CustomerLedgerFieldsDto }) raw!: ComplaintFields;
  @ApiProperty({ type: [CustomerLedgerWarningDto] }) warnings!: ComplaintWarning[];
  @ApiProperty({ format: 'uuid' }) registeredByUserId!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) qualityEngineerId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) qualityEngineerAssignmentId!: string | null;
  @ApiProperty({ type: String, nullable: true, enum: ['MANUAL', 'MAPPING'] }) qualityEngineerSource!: 'MANUAL' | 'MAPPING' | null;
  @ApiProperty({ type: String, nullable: true, enum: COMPONENT_PROJECT_STAGES }) stage!: LedgerStage | null;
  @ApiProperty({ type: ComponentProjectResolutionDto, nullable: true }) mapping!: ComponentProjectResolutionDto | null;
  @ApiProperty({ type: String, nullable: true }) mileageBand!: string | null;
  @ApiProperty({ type: Number, nullable: true }) serviceMonths!: number | null;
  @ApiProperty({ type: String, nullable: true }) misTag!: string | null;
  @ApiProperty({ type: String, nullable: true }) courierNumber!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date' }) receivedOn!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) closedAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) closedByUserId!: string | null;
  @ApiProperty({ type: String, nullable: true }) closureNote!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
export class CustomerLedgerPageDto {
  @ApiProperty({ type: [CustomerLedgerItemDto] }) items!: CustomerLedgerItemDto[];
  @ApiProperty() total!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
}
export class CustomerLedgerProductCategoriesDto {
  @ApiProperty({ type: [String] }) items!: string[];
}
export class CustomerLedgerMasterOptionsQueryDto extends CustomerLedgerScopeDto {
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) search?: string;
}
export class CustomerLedgerMasterOptionDto {
  @ApiProperty() code!: string;
  @ApiProperty({ type: String, nullable: true }) name!: string | null;
  @ApiProperty({ type: String, nullable: true }) projectCode!: string | null;
  @ApiProperty({ type: String, nullable: true, enum: COMPONENT_PROJECT_STAGES }) stage!: LedgerStage | null;
}
export class CustomerLedgerMasterOptionsDto {
  @ApiProperty({ type: [CustomerLedgerMasterOptionDto] }) items!: CustomerLedgerMasterOptionDto[];
  @ApiProperty({ type: Boolean }) exactMatch!: boolean;
}
export class CustomerLedgerImportItemDto {
  @ApiProperty() rowNumber!: number;
  @ApiProperty({ enum: ['CREATED', 'SUPPLEMENTED', 'SKIPPED', 'FAILED', 'CANCELLED', 'PREVIEW'] }) outcome!: string;
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) complaintId!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true, format: 'uuid' }) customerId?: string | null;
  @ApiProperty({ type: String, nullable: true }) errorCode!: string | null;
  @ApiProperty({ type: [CustomerLedgerWarningDto] }) warnings!: ComplaintWarning[];
  @ApiProperty({ type: CustomerLedgerItemDto, nullable: true }) record!: CustomerLedgerItemDto | null;
  @ApiProperty({ type: [CustomerLedgerItemDto] }) similarities!: CustomerLedgerItemDto[];
}
export class CustomerLedgerImportResultDto {
  @ApiProperty({ type: [CustomerLedgerImportItemDto] }) items!: CustomerLedgerImportItemDto[];
  @ApiProperty() created!: number;
  @ApiProperty() supplemented!: number;
  @ApiProperty() skipped!: number;
  @ApiProperty() failed!: number;
  @ApiProperty() pendingCorrection!: number;
}
export class CustomerLedgerCandidateDto {
  @ApiPropertyOptional({ type: Boolean }) projectQualified?: boolean;
  @ApiProperty({ format: 'uuid' }) assignmentId!: string;
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ type: String, nullable: true }) username!: string | null;
  @ApiProperty({ type: String, nullable: true }) fullName!: string | null;
  @ApiProperty({ type: String, nullable: true }) departmentName!: string | null;
  @ApiProperty({ type: String, nullable: true }) positionName!: string | null;
}
export class CustomerLedgerCandidatesQueryDto extends CustomerLedgerListDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 2147483647 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2147483647) offset?: number;
}
export class CustomerLedgerCandidatesDto {
  @ApiProperty({ type: [CustomerLedgerCandidateDto] }) items!: CustomerLedgerCandidateDto[];
  @ApiPropertyOptional({ type: ComponentProjectResolutionDto }) mapping?: ComponentProjectResolutionDto;
  @ApiPropertyOptional() total?: number;
  @ApiPropertyOptional() limit?: number;
  @ApiPropertyOptional() offset?: number;
}
export class CustomerLedgerEventDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() sequence!: number;
  @ApiProperty() eventType!: string;
  @ApiProperty() fromStatus!: string;
  @ApiProperty() toStatus!: string;
  @ApiProperty() note!: string;
  @ApiProperty({ format: 'uuid' }) actorUserId!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiPropertyOptional() content?: string;
  @ApiPropertyOptional() actorName?: string;
}
export class CustomerAnalysisReferenceDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() number!: string;
  @ApiProperty({ format: 'uuid' }) materialId!: string;
}
export class CustomerLedgerDetailDto extends CustomerLedgerItemDto {
  @ApiPropertyOptional({ type: [CustomerAnalysisReferenceDto] }) analysisReferences?: CustomerAnalysisReferenceDto[];
  @ApiPropertyOptional({ type: CustomerLedgerMaintenanceDto }) maintenance?: CustomerLedgerMaintenanceDto;
  @ApiProperty({ type: [CustomerLedgerEventDto] }) history!: CustomerLedgerEventDto[];
}
