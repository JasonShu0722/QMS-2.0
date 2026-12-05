type BackupAttemptState = 'RUNNING' | 'FAILED';
type PrimaryState = 'UNKNOWN' | 'WAITING' | 'OVERDUE' | BackupAttemptState | 'PUBLISHED';
type StandbyState = 'UNKNOWN' | 'WAITING' | 'FAILED' | 'BEHIND' | 'SYNCED';

interface SnapshotIdentity {
  snapshot: string;
  versionId: string;
}

export interface BackupPublication extends SnapshotIdentity {
  planDate: string;
  publishedAt: string;
}

interface StandbyCheck extends SnapshotIdentity {
  checkedAt: string;
  result: 'VERIFIED' | 'FAILED';
}

export interface BackupAttempt {
  planDate: string;
  state: BackupAttemptState;
  stage?: string;
  snapshot?: string;
}

export interface BackupMonitoringEvidence {
  primary?: {
    sampledAt: string;
    attempt?: BackupAttempt;
    published?: BackupPublication;
  };
  standby?: { sampledAt: string; check?: StandbyCheck; pullFailed?: boolean };
}

const hourMs = 60 * 60 * 1000;
const freshnessMs = 35 * 60 * 1000;

export function timestamp(value: string): number {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return Number.NaN;
  const normalized = `${match[1]}.${(match[2] ?? '').padEnd(3, '0')}Z`;
  const instant = Date.parse(normalized);
  return Number.isFinite(instant) && new Date(instant).toISOString() === normalized ? instant : Number.NaN;
}

function fresh(instant: number, now: number): boolean {
  return instant <= now && now - instant <= freshnessMs;
}

function validIdentity(value: SnapshotIdentity): boolean {
  return Boolean(value.snapshot.trim() && value.versionId.trim() && value.versionId.trim() !== 'null');
}

function evaluateStandby(evidence: BackupMonitoringEvidence['standby'], published: BackupPublication | undefined, now: number): StandbyState {
  if (!evidence || !fresh(timestamp(evidence.sampledAt), now)) return 'UNKNOWN';
  if (evidence.pullFailed) return 'FAILED';
  if (!evidence.check) return 'WAITING';
  const { check } = evidence;
  const checkedAt = timestamp(check.checkedAt);
  if (!validIdentity(check) || !fresh(checkedAt, now) || checkedAt > timestamp(evidence.sampledAt)) return 'UNKNOWN';
  if (check.result === 'FAILED') return 'FAILED';
  if (!published) return 'WAITING';
  if (check.snapshot !== published.snapshot || check.versionId !== published.versionId) return 'BEHIND';
  return checkedAt >= timestamp(published.publishedAt) ? 'SYNCED' : 'WAITING';
}

export function evaluateBackupMonitoring(evidence: BackupMonitoringEvidence, at: Date) {
  const now = at.getTime();
  const planDate = new Date(now + (8 - 3) * hourMs).toISOString().slice(0, 10);
  const roundStart = Date.parse(`${planDate}T03:00:00+08:00`);
  const deadlinePassed = now >= Date.parse(`${planDate}T05:15:00+08:00`);
  let primary: PrimaryState = 'UNKNOWN';
  let standby = evaluateStandby(evidence.standby, undefined, now);
  let attemptState: BackupAttemptState | null = null;

  const report = evidence.primary;
  if (report && fresh(timestamp(report.sampledAt), now)) {
    const published = report.published;
    const publishedAt = published ? timestamp(published.publishedAt) : Number.NaN;
    if (report.attempt?.planDate === planDate) attemptState = report.attempt.state;
    if (!published || published.planDate < planDate) {
      primary = attemptState ?? (deadlinePassed ? 'OVERDUE' : 'WAITING');
    } else if (published.planDate === planDate && validIdentity(published) &&
      publishedAt >= roundStart && publishedAt <= timestamp(report.sampledAt)) {
      primary = 'PUBLISHED';
      standby = evaluateStandby(evidence.standby, published, now);
    }
  }

  return { planDate, deadlinePassed, primary, standby, attemptState, complete: primary === 'PUBLISHED' && standby === 'SYNCED' };
}
