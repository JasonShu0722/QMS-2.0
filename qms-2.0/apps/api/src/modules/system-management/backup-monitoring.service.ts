import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Injectable } from '@nestjs/common';
import { adminError, type AdminActor } from '../../common/security/admin-mutation.service.js';
import { ConsoleContextService } from '../identity/console-context.service.js';
import type { BackupMonitoringDayDto, BackupMonitoringPageDto, BackupMonitoringVersionDto } from './backup-monitoring.dto.js';
import { backupMonitoringActions, parseBackupEvidence } from './backup-monitoring-evidence.js';
import { readBackupRetention } from './backup-monitoring-retention.js';
import { evaluateBackupMonitoring, timestamp } from './backup-monitoring-status.js';

const monitorPrefix = 'qms-production/postgres/daily/_monitor/';
const maximumReportSize = 4096;
const freshnessMs = 35 * 60_000;
type Source = BackupMonitoringPageDto['primarySource'];

function storage(accessKeyId: string, secretAccessKey: string): S3Client {
  return new S3Client({ region: process.env.QMS_BACKUP_MONITOR_REGION ?? 'ap-shanghai',
    endpoint: process.env.QMS_BACKUP_MONITOR_ENDPOINT ?? 'https://cos.ap-shanghai.myqcloud.com',
    forcePathStyle: process.env.QMS_BACKUP_MONITOR_PATH_STYLE === 'true', maxAttempts: 1,
    responseChecksumValidation: 'WHEN_REQUIRED', credentials: { accessKeyId, secretAccessKey } });
}

async function report(client: S3Client, bucket: string, role: 'primary' | 'standby'): Promise<{ source: Source; raw?: unknown }> {
  const signal = AbortSignal.timeout(6000);
  try {
    const { Body, ContentLength } = await client.send(new GetObjectCommand({ Bucket: bucket, Key: `${monitorPrefix}${role}.json` }), { abortSignal: signal });
    const stream = Body?.transformToWebStream();
    if (!stream) return { source: 'INVALID' };
    const reader = stream.getReader();
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (signal.aborted || !ContentLength || ContentLength > maximumReportSize) return { source: 'INVALID' };
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        size += part.value.byteLength;
        if (size > ContentLength) return { source: 'INVALID' };
        chunks.push(part.value);
      }
      if (signal.aborted || size !== ContentLength) return { source: 'UNAVAILABLE' };
      try { return { source: 'AVAILABLE', raw: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))) }; }
      catch { return { source: 'INVALID' }; }
    } finally {
      signal.removeEventListener('abort', cancel);
      cancel();
    }
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    return { source: status === 404 ? 'MISSING' : status === 401 || status === 403 ? 'DENIED' : 'UNAVAILABLE' };
  }
}

@Injectable()
export class BackupMonitoringService {
  constructor(private readonly contexts: ConsoleContextService) {}

  async read(actor: AdminActor): Promise<BackupMonitoringPageDto> {
    const context = await this.contexts.context(actor, actor.organizationId);
    if (!context.hasPlatformAdministrator || !context.modules.some(module => module.key === 'backup-monitoring' &&
      module.scope === 'SESSION_HOME' && module.coverage === 'PLATFORM' && module.organizationId === actor.organizationId &&
      module.permissions.includes('platform:admin'))) adminError('FEATURE_PERMISSION_DENIED', 403);

    const bucket = process.env.QMS_BACKUP_MONITOR_BUCKET;
    const accessKeyId = process.env.QMS_BACKUP_MONITOR_READER_ID;
    const secretAccessKey = process.env.QMS_BACKUP_MONITOR_READER_KEY;
    const enabled = Boolean(bucket && accessKeyId && secretAccessKey);
    let primarySource: Source = 'DISABLED';
    let standbySource: Source = 'DISABLED';
    let primary: ReturnType<typeof parsePrimary> | undefined;
    let standby: ReturnType<typeof parseStandby> | undefined;
    if (bucket && accessKeyId && secretAccessKey) {
      const client = storage(accessKeyId, secretAccessKey);
      try {
        const [main, replica] = await Promise.all([report(client, bucket, 'primary'), report(client, bucket, 'standby')]);
        primarySource = main.source;
        standbySource = replica.source;
        if (main.source === 'AVAILABLE') {
          try { primary = parsePrimary(main.raw); } catch { primarySource = 'INVALID'; }
        }
        if (replica.source === 'AVAILABLE') {
          try { standby = parseStandby(replica.raw); } catch { standbySource = 'INVALID'; }
        }
      } finally { client.destroy(); }
    }
    const now = new Date();
    primarySource = checkSource(primarySource, primary?.sampledAt, now);
    standbySource = checkSource(standbySource, standby?.sampledAt, now);
    const status = evaluateBackupMonitoring({ primary, standby }, now);
    const retention = await retentionSummary(bucket, primary, status.planDate, now);
    return { asOf: now.toISOString(), planDate: status.planDate, configured: enabled, deadlinePassed: status.deadlinePassed,
      complete: status.complete, primaryStatus: status.primary, standbyStatus: status.standby, primarySource, standbySource,
      primarySampledAt: primary?.sampledAt, standbySampledAt: standby?.sampledAt, primarySnapshot: primary?.published?.snapshot,
      primaryPublishedAt: primary?.published?.publishedAt, standbySnapshot: standby?.check?.snapshot, standbyCheckedAt: standby?.check?.checkedAt,
      primaryVersionId: primary?.published?.versionId, standbyVersionId: standby?.check?.versionId,
      attemptState: status.attemptState ?? undefined, stage: status.attemptState ? primary?.attempt?.stage : undefined,
      actions: backupMonitoringActions(status.primary, status.standby, primary?.attempt, primary?.published?.snapshot), retention };
  }
}

const parsePrimary = (value: unknown) => parseBackupEvidence('primary', value);
const parseStandby = (value: unknown) => parseBackupEvidence('standby', value);

function checkSource(source: Source, sampledAt: string | undefined, now: Date): Source {
  if (source !== 'AVAILABLE' || sampledAt === undefined) return source;
  const age = now.getTime() - timestamp(sampledAt);
  return age < 0 ? 'INVALID' : age > freshnessMs ? 'STALE' : source;
}

async function retentionSummary(bucket: string | undefined, primary: ReturnType<typeof parsePrimary> | undefined,
  planDate: string, now: Date): Promise<BackupMonitoringPageDto['retention']> {
  const readerId = process.env.QMS_BACKUP_INVENTORY_READER_ID;
  const readerKey = process.env.QMS_BACKUP_INVENTORY_READER_KEY;
  if (!bucket || !readerId || !readerKey) return undefined;
  const sampleTime = primary ? timestamp(primary.sampledAt) : Number.NaN;
  const historyFresh = Number.isFinite(sampleTime) && sampleTime <= now.getTime() && now.getTime() - sampleTime <= freshnessMs;
  const publications = historyFresh && primary ? [...primary.publications, ...(primary.published ? [primary.published] : [])] : [];
  const client = storage(readerId, readerKey);
  try {
    const inventory = await readBackupRetention(client, bucket, publications, planDate, now);
    const days = inventory.coverage.days.map((day): BackupMonitoringDayDto => ({ planDate: day.planDate,
      status: day.versionCount === null || !historyFresh ? 'UNKNOWN' : day.versionCount > 0 ? 'COVERED'
        : primary?.observedFromPlanDate && day.planDate > primary.observedFromPlanDate ? 'MISSING' : 'UNKNOWN' }));
    const unknownReason = inventory.protectedRecovery === 'POTENTIALLY_AFFECTED' ? 'RECOVERY_POINT_AT_RISK'
      : inventory.unknownReason ?? (!historyFresh || days.some(day => day.status === 'UNKNOWN') ? 'PUBLICATIONS_UNAVAILABLE' : undefined);
    const versions: BackupMonitoringVersionDto[] = [
      ...inventory.outstandingOldVersions.flatMap(version => version.status === 'WITHIN_WINDOW' ? [] : [{
        snapshot: version.snapshot, versionId: version.versionId, status: version.status, isLatest: version.isLatest,
        lastModified: version.lastModified, eligibleAt: version.eligibleAt ?? undefined, estimatedEligibleAt: version.estimatedEligibleAt,
      }]),
      ...inventory.confirmedAbsentVersions,
    ];
    return { status: unknownReason ? 'UNKNOWN' : 'VERIFIED', unknownReason, sampledAt: inventory.sampledAt ?? undefined,
      days, recoveryPoint: inventory.protectedRecovery, versions: versions.slice(0, 50), versionsTruncated: versions.length > 50,
      overdueVersions: inventory.versions.filter(version => version.status === 'OVERDUE').length,
      awaitingVersions: inventory.versions.filter(version => version.status === 'AWAITING_LIFECYCLE').length,
      clearedVersions: inventory.confirmedAbsentVersions.length };
  } finally { client.destroy(); }
}
