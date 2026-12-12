import { GetBucketLifecycleConfigurationCommand, ListObjectVersionsCommand, type LifecycleRule, type S3Client } from '@aws-sdk/client-s3';
import { snapshotPattern } from './backup-monitoring-evidence.js';
import { timestamp, type BackupPublication } from './backup-monitoring-status.js';

const dailyPrefix = 'qms-production/postgres/daily/';
const snapshotPrefix = `${dailyPrefix}qms-postgres-`;
const dayMs = 86_400_000;
const beijingOffsetMs = dayMs / 3;
const retentionDays = 5;
const pageSize = 250;
const pageLimit = 20;
const versionPattern = /^[A-Za-z0-9_+=/-]{1,256}$/;

type UnknownReason = 'INVALID_PLAN_DATE' | 'INVENTORY_DENIED' | 'INVENTORY_UNAVAILABLE' | 'INVENTORY_INCOMPLETE' |
  'INVENTORY_LIMIT' | 'LIFECYCLE_UNVERIFIED' | 'NONCURRENT_AGE_UNVERIFIED';
type VersionStatus = 'WITHIN_WINDOW' | 'AWAITING_LIFECYCLE' | 'OVERDUE' | 'UNKNOWN';

interface Identity { snapshot: string; versionId: string }
interface InventoryEntry extends Identity { isLatest: boolean; modified: number; marker: boolean }
interface RetainedVersion extends Identity {
  isLatest: boolean;
  lastModified: string;
  eligibleAt: string | null;
  estimatedEligibleAt?: string;
  status: VersionStatus;
}

export interface BackupRetention {
  sampledAt: string | null;
  coverage: { requiredDays: number; coveredDays: number | null; days: { planDate: string; versionCount: number | null }[] };
  versions: RetainedVersion[];
  outstandingOldVersions: RetainedVersion[];
  confirmedAbsentVersions: (Identity & { status: 'CONFIRMED_ABSENT' })[];
  protectedRecovery: 'UNVERIFIED' | 'POTENTIALLY_AFFECTED';
  unknownReason: UnknownReason | null;
}

function iso(instant: number): string { return new Date(instant).toISOString(); }

function exactSnapshot(snapshot: string): boolean {
  if (snapshotPattern.exec(snapshot)?.[0] !== snapshot) return false;
  const compact = snapshot.slice('qms-postgres-'.length, 'qms-postgres-'.length + 16);
  const expanded = compact.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z');
  return Number.isFinite(timestamp(expanded));
}

function identity(key: string, versionId: string): string { return JSON.stringify([key, versionId]); }

async function inventory(client: S3Client, bucket: string, sampledAt: number, abortSignal: AbortSignal) {
  const entries = new Map<string, InventoryEntry>();
  const seen = new Set<string>();
  const cursors = new Set<string>();
  let keyMarker: string | undefined;
  let versionIdMarker: string | undefined;
  for (let pageIndex = 0; pageIndex < pageLimit; pageIndex++) {
    const page = await client.send(new ListObjectVersionsCommand({
      Bucket: bucket, Prefix: snapshotPrefix, MaxKeys: pageSize,
      ...(keyMarker === undefined ? {} : { KeyMarker: keyMarker, VersionIdMarker: versionIdMarker }),
    }), { abortSignal });
    abortSignal.throwIfAborted();
    const rows = [...(page.Versions ?? []).map(row => ({ row, marker: false })),
      ...(page.DeleteMarkers ?? []).map(row => ({ row, marker: true }))];
    if (typeof page.IsTruncated !== 'boolean' || page.CommonPrefixes?.length || rows.length > pageSize ||
        (page.KeyMarker || undefined) !== keyMarker || (page.VersionIdMarker || undefined) !== versionIdMarker ||
        (page.Prefix !== undefined && page.Prefix !== snapshotPrefix) || (page.Name !== undefined && page.Name !== bucket)) {
      return 'INVENTORY_INCOMPLETE' as const;
    }
    const pageIds = new Set<string>();
    let lastKey: string | undefined;
    for (const { row, marker } of rows) {
      const { Key: key, VersionId: versionId, IsLatest: isLatest } = row;
      if (!key?.startsWith(snapshotPrefix) || !versionId || (keyMarker !== undefined && compareKeys(key, keyMarker) < 0)) {
        return 'INVENTORY_INCOMPLETE' as const;
      }
      const id = identity(key, versionId);
      if (seen.has(id)) return 'INVENTORY_INCOMPLETE' as const;
      seen.add(id);
      pageIds.add(id);
      if (lastKey === undefined || compareKeys(key, lastKey) > 0) lastKey = key;
      const snapshot = key.slice(dailyPrefix.length);
      if (!exactSnapshot(snapshot)) continue;
      const modified = row.LastModified?.getTime() ?? Number.NaN;
      if (!versionPattern.test(versionId) || typeof isLatest !== 'boolean' || !Number.isFinite(modified) || modified > sampledAt) {
        return 'INVENTORY_INCOMPLETE' as const;
      }
      entries.set(identity(snapshot, versionId), { snapshot, versionId, isLatest, modified, marker });
    }
    if (!page.IsTruncated) return entries;
    const { NextKeyMarker: nextKey, NextVersionIdMarker: nextVersion } = page;
    if (!nextKey || !nextVersion || nextKey !== lastKey) return 'INVENTORY_INCOMPLETE' as const;
    const cursor = identity(nextKey, nextVersion);
    if (!pageIds.has(cursor) || cursors.has(cursor)) return 'INVENTORY_INCOMPLETE' as const;
    cursors.add(cursor);
    keyMarker = nextKey;
    versionIdMarker = nextVersion;
  }
  return 'INVENTORY_LIMIT' as const;
}

function compareKeys(left: string, right: string): number { return Buffer.compare(Buffer.from(left), Buffer.from(right)); }

function eligibleAt(modified: number): number {
  return (Math.floor((modified + beijingOffsetMs) / dayMs) + retentionDays + 1) * dayMs - beijingOffsetMs;
}

function statusAt(eligible: number, now: number): VersionStatus {
  if (now < eligible) return 'WITHIN_WINDOW';
  return now < eligible + dayMs ? 'AWAITING_LIFECYCLE' : 'OVERDUE';
}

function rulePrefix(rule: LifecycleRule): string { return rule.Filter?.Prefix ?? rule.Filter?.And?.Prefix ?? rule.Prefix ?? ''; }

function hasFiveDayRule(rules: LifecycleRule[], key: string, isLatest: boolean): boolean {
  const applicable = rules.filter(rule => rule.Status !== 'Disabled' &&
    (isLatest ? rule.Expiration?.Days !== undefined || rule.Expiration?.Date !== undefined : !!rule.NoncurrentVersionExpiration) &&
    key.startsWith(rulePrefix(rule)));
  if (applicable.length !== 1) return false;
  const [rule] = applicable;
  const filter = rule.Filter;
  if (rule.Status !== 'Enabled' || filter && (filter.And || filter.Tag || filter.ObjectSizeGreaterThan !== undefined ||
      filter.ObjectSizeLessThan !== undefined || (rule.Prefix !== undefined && rule.Prefix !== (filter.Prefix ?? '')))) return false;
  return isLatest
    ? rule.Expiration?.Days === retentionDays && rule.Expiration.Date === undefined && !rule.Expiration.ExpiredObjectDeleteMarker
    : rule.NoncurrentVersionExpiration?.NoncurrentDays === retentionDays && rule.NoncurrentVersionExpiration.NewerNoncurrentVersions === undefined;
}

function mightAffectRecovery(rule: LifecycleRule): boolean {
  if (rule.Status === 'Disabled' || !(rule.Expiration || rule.NoncurrentVersionExpiration ||
    rule.Transitions?.length || rule.NoncurrentVersionTransitions?.length)) return false;
  if (!rule.Filter) return !rulePrefix(rule).startsWith(snapshotPrefix);
  const prefixes = [rule.Prefix, rule.Filter.Prefix, rule.Filter.And?.Prefix].filter(prefix => prefix !== undefined);
  return (rule.Filter.Prefix === undefined && rule.Filter.And?.Prefix === undefined) ||
    prefixes.some(prefix => !prefix.startsWith(snapshotPrefix));
}

function versionAges(entries: Iterable<InventoryEntry>): Map<InventoryEntry, number | undefined> | undefined {
  const groups = new Map<string, InventoryEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.snapshot) ?? [];
    group.push(entry);
    groups.set(entry.snapshot, group);
  }
  const latestNoncurrentStart = new Map<InventoryEntry, number | undefined>();
  for (const group of groups.values()) {
    group.sort((left, right) => right.modified - left.modified || Number(right.isLatest) - Number(left.isLatest));
    if (!group[0].isLatest || group.slice(1).some(entry => entry.isLatest)) return undefined;
    let next: number | undefined;
    for (const entry of group) {
      latestNoncurrentStart.set(entry, entry.isLatest ? entry.modified : next);
      next = entry.modified;
    }
  }
  return latestNoncurrentStart;
}

export async function readBackupRetention(client: S3Client, bucket: string, publications: readonly BackupPublication[],
  planDate: string, now: Date): Promise<BackupRetention> {
  const sampledAt = now.getTime();
  const result: BackupRetention = {
    sampledAt: Number.isFinite(sampledAt) ? iso(sampledAt) : null,
    coverage: { requiredDays: retentionDays, coveredDays: null, days: [] },
    versions: [], outstandingOldVersions: [], confirmedAbsentVersions: [],
    protectedRecovery: 'UNVERIFIED', unknownReason: 'INVALID_PLAN_DATE',
  };
  if (!result.sampledAt || iso(sampledAt + 5 * 3_600_000).slice(0, 10) !== planDate) return result;
  const midnight = Date.parse(`${planDate}T00:00:00Z`);
  const latestDue = sampledAt < Date.parse(`${planDate}T05:15:00+08:00`) ? midnight - dayMs : midnight;
  result.coverage.days = Array.from({ length: retentionDays }, (_, index) => ({
    planDate: iso(latestDue - index * dayMs).slice(0, 10), versionCount: null,
  }));

  const abortSignal = AbortSignal.timeout(6000);
  let entries: Awaited<ReturnType<typeof inventory>>;
  try {
    entries = await inventory(client, bucket, sampledAt, abortSignal);
  } catch (error) {
    const failure = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
    result.unknownReason = failure?.name === 'AccessDenied' || failure?.$metadata?.httpStatusCode === 403
      ? 'INVENTORY_DENIED' : 'INVENTORY_UNAVAILABLE';
    return result;
  }
  if (typeof entries === 'string') {
    result.unknownReason = entries;
    return result;
  }
  const ages = versionAges(entries.values());
  if (!ages) {
    result.unknownReason = 'INVENTORY_INCOMPLETE';
    return result;
  }

  const prior = new Map<string, { publication: BackupPublication; observed: number }>();
  const originalDates = new Map<string, string>();
  for (const publication of publications) {
    const { snapshot, versionId, publishedAt } = publication;
    const observed = timestamp(publishedAt);
    const roundStart = timestamp(`${publication.planDate}T00:00:00Z`) - 5 * 3_600_000;
    if (!exactSnapshot(snapshot) || !versionPattern.test(versionId) || versionId === 'null' ||
        !Number.isFinite(roundStart) || !Number.isFinite(observed) || observed < roundStart || observed >= sampledAt) continue;
    const id = identity(snapshot, versionId);
    const present = entries.get(id);
    if (present && (present.marker || observed < present.modified)) continue;
    const originalDate = originalDates.get(snapshot);
    if (!originalDate || publication.planDate < originalDate) originalDates.set(snapshot, publication.planDate);
    const existing = prior.get(id);
    if (!existing || observed < existing.observed || observed === existing.observed && publication.planDate < existing.publication.planDate) {
      prior.set(id, { publication, observed });
    }
  }
  const counts = new Map(result.coverage.days.map(day => [day.planDate, 0]));
  for (const [id, { publication }] of prior) {
    const { snapshot, versionId, planDate: publishedDate } = publication;
    if (!entries.has(id)) result.confirmedAbsentVersions.push({ snapshot, versionId, status: 'CONFIRMED_ABSENT' });
    else if (publishedDate === originalDates.get(snapshot) && counts.has(publishedDate)) {
      counts.set(publishedDate, (counts.get(publishedDate) ?? 0) + 1);
    }
  }
  result.coverage.days = result.coverage.days.map(day => ({ ...day, versionCount: counts.get(day.planDate) ?? 0 }));
  result.coverage.coveredDays = result.coverage.days.filter(day => day.versionCount).length;

  let rules: LifecycleRule[] | undefined;
  try {
    const response = await client.send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }), { abortSignal });
    abortSignal.throwIfAborted();
    if (Array.isArray(response.Rules)) rules = response.Rules;
  } catch {
    rules = undefined;
  }
  result.unknownReason = rules && hasFiveDayRule(rules, snapshotPrefix, true) && hasFiveDayRule(rules, snapshotPrefix, false)
    ? null : 'LIFECYCLE_UNVERIFIED';
  if (rules?.some(mightAffectRecovery)) result.protectedRecovery = 'POTENTIALLY_AFFECTED';
  for (const [entry, latestStart] of ages) {
    if (entry.marker) continue;
    const { snapshot, versionId, isLatest, modified } = entry;
    const earliest = eligibleAt(modified);
    const latest = latestStart === undefined ? null : eligibleAt(latestStart);
    let status: VersionStatus = 'UNKNOWN';
    const ruleVerified = versionId !== 'null' && rules && hasFiveDayRule(rules, dailyPrefix + snapshot, isLatest);
    if (!ruleVerified) result.unknownReason = 'LIFECYCLE_UNVERIFIED';
    else if (statusAt(earliest, sampledAt) === 'WITHIN_WINDOW') status = 'WITHIN_WINDOW';
    else if (latest !== null && statusAt(earliest, sampledAt) === statusAt(latest, sampledAt)) status = statusAt(latest, sampledAt);
    else result.unknownReason ??= 'NONCURRENT_AGE_UNVERIFIED';
    const version = { snapshot, versionId, isLatest, lastModified: iso(modified),
      eligibleAt: latest === earliest && status !== 'UNKNOWN' ? iso(latest) : null,
      estimatedEligibleAt: ruleVerified && !isLatest && latest !== null && latest !== earliest ? iso(latest) : undefined,
      status };
    result.versions.push(version);
    if (sampledAt >= modified + retentionDays * dayMs && status !== 'WITHIN_WINDOW') result.outstandingOldVersions.push(version);
  }
  return result;
}
