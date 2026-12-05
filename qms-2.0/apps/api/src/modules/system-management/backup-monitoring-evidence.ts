import { timestamp, type BackupAttempt, type BackupMonitoringEvidence, type BackupPublication } from './backup-monitoring-status.js';

export const snapshotPattern = /^qms-postgres-\d{8}T\d{6}Z-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.pgdump\.gpg(?![\s\S])/;
const versionPattern = /^(?!null$)[A-Za-z0-9_+=/-]{1,256}(?![\s\S])/;
const invalid = (): never => { throw new Error('Invalid backup evidence'); };

function object(input: unknown, keys: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) return invalid();
  return input as Record<string, unknown>;
}

function iso(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(timestamp(value))) return invalid();
  return value;
}

function planDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return invalid();
  iso(`${value}T00:00:00Z`);
  return value;
}

function identity({ snapshot, versionId }: Record<string, unknown>) {
  if (typeof snapshot !== 'string' || !snapshotPattern.test(snapshot) || typeof versionId !== 'string' || !versionPattern.test(versionId)) return invalid();
  if (!Number.isFinite(snapshotTimestamp(snapshot))) return invalid();
  return { snapshot, versionId };
}

function snapshotTimestamp(snapshot: string): number {
  return timestamp(snapshot.slice('qms-postgres-'.length, 'qms-postgres-'.length + 16)
    .replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'));
}

const roundStart = (date: string) => Date.parse(`${date}T03:00:00+08:00`);

function publication(input: unknown): BackupPublication {
  const value = object(input, ['planDate', 'snapshot', 'versionId', 'publishedAt']);
  const result = { ...identity(value), planDate: planDate(value.planDate), publishedAt: iso(value.publishedAt) };
  const snapshotAt = snapshotTimestamp(result.snapshot);
  const start = roundStart(result.planDate);
  if (snapshotAt < start || snapshotAt >= start + 86_400_000 || snapshotAt > timestamp(result.publishedAt)) return invalid();
  return result;
}

function attempt(input: unknown): BackupAttempt {
  const value = object(input, ['planDate', 'state', 'stage', 'snapshot']);
  const { stage, snapshot, state } = value;
  if ((state !== 'RUNNING' && state !== 'FAILED') ||
      (stage !== undefined && (typeof stage !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(stage))) ||
      (snapshot !== undefined && (typeof snapshot !== 'string' || !snapshotPattern.test(snapshot)))) return invalid();
  const date = planDate(value.planDate);
  if (snapshot !== undefined && !(snapshotTimestamp(snapshot) >= roundStart(date) && snapshotTimestamp(snapshot) < roundStart(date) + 86_400_000)) return invalid();
  return { planDate: date, state, stage, snapshot };
}

type PrimaryEvidence = NonNullable<BackupMonitoringEvidence['primary']> & { publications: BackupPublication[]; observedFromPlanDate?: string };
type StandbyEvidence = NonNullable<BackupMonitoringEvidence['standby']>;

export function parseBackupEvidence(role: 'primary', input: unknown): PrimaryEvidence;
export function parseBackupEvidence(role: 'standby', input: unknown): StandbyEvidence;
export function parseBackupEvidence(role: 'primary' | 'standby', input: unknown): PrimaryEvidence | StandbyEvidence {
  const value = object(input, ['schemaVersion', 'role', 'sampledAt', ...(role === 'primary' ? ['attempt', 'published', 'publications', 'observedFromPlanDate'] : ['check', 'pullFailed'])]);
  if (value.schemaVersion !== 1 || value.role !== role) return invalid();
  const sampledAt = iso(value.sampledAt);
  const sample = timestamp(sampledAt);
  if (role === 'primary') {
    if (value.publications !== undefined && (!Array.isArray(value.publications) || value.publications.length > 64)) return invalid();
    const publications = (value.publications as unknown[] | undefined)?.map(publication) ?? [];
    const published = value.published === undefined ? undefined : publication(value.published);
    const currentAttempt = value.attempt === undefined ? undefined : attempt(value.attempt);
    const observedFromPlanDate = value.observedFromPlanDate === undefined ? undefined : planDate(value.observedFromPlanDate);
    if ([...publications, ...(published ? [published] : [])].some(item => timestamp(item.publishedAt) > sample) ||
        (currentAttempt && roundStart(currentAttempt.planDate) > sample) || (observedFromPlanDate && roundStart(observedFromPlanDate) > sample)) return invalid();
    return { sampledAt, publications, published, attempt: currentAttempt, observedFromPlanDate };
  }
  if (value.pullFailed !== undefined && typeof value.pullFailed !== 'boolean') return invalid();
  const pullFailed = value.pullFailed as boolean | undefined;
  if (value.check === undefined) return { sampledAt, pullFailed };
  const check = object(value.check, ['snapshot', 'versionId', 'checkedAt', 'result']);
  const { result } = check;
  if (result !== 'VERIFIED' && result !== 'FAILED') return invalid();
  const checked: NonNullable<StandbyEvidence['check']> = { ...identity(check), checkedAt: iso(check.checkedAt), result };
  if (timestamp(checked.checkedAt) > sample || timestamp(checked.checkedAt) < snapshotTimestamp(checked.snapshot)) return invalid();
  return { sampledAt, pullFailed, check: checked };
}

export const backupActionCodes = ['INSPECT_PRIMARY', 'VERIFY_PENDING', 'PUBLISH', 'PULL'] as const;

export function backupMonitoringActions(primary: string, standby: string, failure?: BackupAttempt, publishedSnapshot?: string) {
  const actions: { host: 'PRIMARY' | 'STANDBY'; code: (typeof backupActionCodes)[number]; command: string; expected?: string }[] = [];
  if (primary === 'FAILED' && failure?.snapshot && snapshotPattern.test(failure.snapshot) &&
      ['verifier_fixed_get', 'writer_get_denied', 'verifier_put_denied'].includes(failure.stage ?? '')) {
    actions.push({ host: 'PRIMARY', code: 'VERIFY_PENDING', command: `sudo /usr/local/sbin/qms-backup-recovery reverify-publish ${failure.snapshot}`,
      expected: `qms_backup_recovery=PASS mode=reverify-publish snapshot=${failure.snapshot}` });
  } else if (primary === 'FAILED' && failure?.snapshot && snapshotPattern.test(failure.snapshot) && failure.stage === 'publish') {
    actions.push({ host: 'PRIMARY', code: 'PUBLISH', command: `sudo /usr/local/sbin/qms-backup-recovery publish-only ${failure.snapshot}`,
      expected: `qms_backup_recovery=PASS mode=publish-only snapshot=${failure.snapshot}` });
  } else if (primary === 'FAILED' || primary === 'OVERDUE') {
    actions.push({ host: 'PRIMARY', code: 'INSPECT_PRIMARY', command: 'sudo journalctl -u qms-pg-backup.service --since today --no-pager -n 60' });
  }
  if (primary === 'PUBLISHED' && ['WAITING', 'BEHIND', 'FAILED'].includes(standby)) {
    actions.push({ host: 'STANDBY', code: 'PULL',
      command: 'sudo systemctl start qms-pg-standby-sync.service && sudo journalctl -u qms-pg-standby-sync.service --no-pager -n 8',
      expected: publishedSnapshot && snapshotPattern.test(publishedSnapshot)
        ? `qms_standby_backup_sync=PASS snapshot=${publishedSnapshot}` : 'qms_standby_backup_sync=PASS' });
  }
  return actions;
}
