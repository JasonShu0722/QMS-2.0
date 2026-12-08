import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsInt, IsNotEmpty, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export const FOLLOWUP_DELETE_PERMISSION = 'problem-index:followup:delete';
const blockers = ['NOT_AVAILABLE', 'VERSION_CHANGED', 'PENDING_APPROVAL'] as const;

export class FollowupDeletionItemDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id!: string;
  @ApiProperty({ minimum: 1, maximum: 2147483646 }) @IsInt() @Min(1) @Max(2147483646) expectedVersion!: number;
}

export class FollowupDeletionSelectionDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() organizationId!: string;
  @ApiProperty({ type: [FollowupDeletionItemDto], minItems: 1, maxItems: 100 })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique(value => typeof value?.id === 'string' ? value.id.toLowerCase() : undefined)
  @ValidateNested({ each: true }) @Type(() => FollowupDeletionItemDto) items!: FollowupDeletionItemDto[];
}

export class FollowupDeletionCommandDto extends FollowupDeletionSelectionDto {
  @ApiProperty({ minLength: 1, maxLength: 300 })
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value) @IsString() @IsNotEmpty() @MaxLength(300) reason!: string;
}

export class FollowupDeletionCapabilityDto {
  @ApiProperty({ format: 'uuid' }) organizationId!: string;
  @ApiProperty() allowed!: boolean;
}

export class FollowupDeletionPreviewItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiPropertyOptional() reportNumber?: string;
  @ApiPropertyOptional({ enum: blockers }) blocker?: typeof blockers[number];
}

export class FollowupDeletionPreviewDto {
  @ApiProperty({ type: [FollowupDeletionPreviewItemDto] }) items!: FollowupDeletionPreviewItemDto[];
  @ApiProperty() allowed!: boolean;
}

export class FollowupDeletionResultDto {
  @ApiProperty({ type: [String] }) deletedIds!: string[];
}
