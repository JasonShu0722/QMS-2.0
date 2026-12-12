import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { backupActionCodes } from './backup-monitoring-evidence.js';
import type { evaluateBackupMonitoring } from './backup-monitoring-status.js';

type Status = ReturnType<typeof evaluateBackupMonitoring>;
export const backupSourceStates = ['AVAILABLE', 'MISSING', 'DENIED', 'UNAVAILABLE', 'INVALID', 'STALE', 'DISABLED'] as const;

export class BackupMonitoringActionDto {
  @ApiProperty({ enum: ['PRIMARY', 'STANDBY'] })
  host!: 'PRIMARY' | 'STANDBY';
  @ApiProperty({ enum: backupActionCodes })
  code!: (typeof backupActionCodes)[number];
  @ApiProperty()
  command!: string;
  @ApiPropertyOptional()
  expected?: string;
}

export class BackupMonitoringDayDto {
  @ApiProperty({ format: 'date' })
  planDate!: string;
  @ApiProperty({ enum: ['COVERED', 'MISSING', 'UNKNOWN'] })
  status!: 'COVERED' | 'MISSING' | 'UNKNOWN';
}

export class BackupMonitoringRetentionDto {
  @ApiProperty({ enum: ['VERIFIED', 'UNKNOWN'] })
  status!: 'VERIFIED' | 'UNKNOWN';
  @ApiPropertyOptional({ format: 'date-time' })
  sampledAt?: string;
  @ApiPropertyOptional()
  unknownReason?: string;
  @ApiProperty({ enum: ['UNVERIFIED', 'POTENTIALLY_AFFECTED'] })
  recoveryPoint!: 'UNVERIFIED' | 'POTENTIALLY_AFFECTED';
  @ApiProperty({ type: () => [BackupMonitoringVersionDto] })
  versions!: BackupMonitoringVersionDto[];
  @ApiProperty()
  versionsTruncated!: boolean;
  @ApiProperty({ type: [BackupMonitoringDayDto] })
  days!: BackupMonitoringDayDto[];
  @ApiProperty()
  overdueVersions!: number;
  @ApiProperty()
  awaitingVersions!: number;
  @ApiProperty()
  clearedVersions!: number;
}

export class BackupMonitoringVersionDto {
  @ApiProperty()
  snapshot!: string;
  @ApiProperty()
  versionId!: string;
  @ApiProperty({ enum: ['AWAITING_LIFECYCLE', 'OVERDUE', 'UNKNOWN', 'CONFIRMED_ABSENT'] })
  status!: 'AWAITING_LIFECYCLE' | 'OVERDUE' | 'UNKNOWN' | 'CONFIRMED_ABSENT';
  @ApiPropertyOptional()
  isLatest?: boolean;
  @ApiPropertyOptional({ format: 'date-time' })
  lastModified?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  eligibleAt?: string;
  @ApiPropertyOptional({ format: 'date-time', description: '按同一对象的下一条可见版本或删除标记推算的清理资格时间' })
  estimatedEligibleAt?: string;
}

export class BackupMonitoringPageDto {
  @ApiProperty({ format: 'date-time' })
  asOf!: string;
  @ApiProperty({ format: 'date' })
  planDate!: string;
  @ApiProperty()
  configured!: boolean;
  @ApiProperty()
  deadlinePassed!: boolean;
  @ApiProperty()
  complete!: boolean;
  @ApiProperty({ enum: ['UNKNOWN', 'WAITING', 'OVERDUE', 'RUNNING', 'FAILED', 'PUBLISHED'] })
  primaryStatus!: Status['primary'];
  @ApiProperty({ enum: ['UNKNOWN', 'WAITING', 'FAILED', 'BEHIND', 'SYNCED'] })
  standbyStatus!: Status['standby'];
  @ApiProperty({ enum: backupSourceStates })
  primarySource!: (typeof backupSourceStates)[number];
  @ApiProperty({ enum: backupSourceStates })
  standbySource!: (typeof backupSourceStates)[number];
  @ApiPropertyOptional({ format: 'date-time' })
  primarySampledAt?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  standbySampledAt?: string;
  @ApiPropertyOptional()
  primarySnapshot?: string;
  @ApiPropertyOptional()
  standbySnapshot?: string;
  @ApiPropertyOptional()
  primaryVersionId?: string;
  @ApiPropertyOptional()
  standbyVersionId?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  primaryPublishedAt?: string;
  @ApiPropertyOptional({ format: 'date-time' })
  standbyCheckedAt?: string;
  @ApiPropertyOptional({ enum: ['RUNNING', 'FAILED'] })
  attemptState?: NonNullable<Status['attemptState']>;
  @ApiPropertyOptional()
  stage?: string;
  @ApiProperty({ type: [BackupMonitoringActionDto] })
  actions!: BackupMonitoringActionDto[];
  @ApiPropertyOptional({ type: BackupMonitoringRetentionDto })
  retention?: BackupMonitoringRetentionDto;
}
