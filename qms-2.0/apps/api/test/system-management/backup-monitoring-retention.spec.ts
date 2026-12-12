import { jest } from '@jest/globals';
import { GetBucketLifecycleConfigurationCommand, ListObjectVersionsCommand, type ListObjectVersionsCommandOutput, type S3Client } from '@aws-sdk/client-s3';
import { readBackupRetention } from '../../src/modules/system-management/backup-monitoring-retention.js';

const prefix = 'qms-production/postgres/daily/';
const bucket = 'backup-fixture';
const now = new Date('2026-12-05T00:00:00Z');
const planDate = '2026-12-05';
const snapshot = (day: string, sequence = 1) => `qms-postgres-202612${day}T190000Z-21b98f6b-7386-460d-931c-${String(sequence).padStart(12, '0')}.pgdump.gpg`;
const version = (name: string, VersionId: string, modified = '2026-12-04T19:30:00Z', IsLatest = true) => ({
  Key: prefix + name, VersionId, LastModified: new Date(modified), IsLatest,
});
const publication = (name: string, versionId: string, date = planDate, publishedAt = '2026-12-04T19:45:00Z') => ({
  snapshot: name, versionId, planDate: date, publishedAt,
});
const rules = [{ Status: 'Enabled', Filter: { Prefix: `${prefix}qms-postgres-` }, Expiration: { Days: 5 }, NoncurrentVersionExpiration: { NoncurrentDays: 5 } }];

type Page = Omit<ListObjectVersionsCommandOutput, '$metadata'>;

function fixture(pages: Array<Page | Error>, lifecycle: object | Error = { Rules: rules }) {
  const remaining = [...pages];
  const send = jest.fn(async (command: ListObjectVersionsCommand | GetBucketLifecycleConfigurationCommand) => {
    if (!(command instanceof ListObjectVersionsCommand) && !(command instanceof GetBucketLifecycleConfigurationCommand)) {
      throw new Error('Unexpected COS operation');
    }
    const response = command instanceof ListObjectVersionsCommand ? remaining.shift() : lifecycle;
    if (response instanceof Error) throw response;
    if (!response) throw new Error('No fixture response');
    return response;
  });
  return { client: { send } as unknown as S3Client, send };
}

describe('readBackupRetention', () => {
  it('paginates through both markers and counts distinct due dates with exact published versions, regardless of age', async () => {
    const old = version(snapshot('01'), 'original', '2026-11-27T19:00:00Z', false);
    const marker = version(snapshot('01'), 'marker', '2026-12-04T19:55:00Z');
    const duplicate = version(snapshot('01', 2), 'duplicate', '2026-12-01T19:00:00Z');
    const later = version(snapshot('04'), 'later');
    const { client, send } = fixture([
      { IsTruncated: true, NextKeyMarker: marker.Key, NextVersionIdMarker: marker.VersionId, DeleteMarkers: [marker] },
      { IsTruncated: false, KeyMarker: marker.Key, VersionIdMarker: marker.VersionId,
        Versions: [old, duplicate, later, version(snapshot('03'), 'unpublished')] },
    ]);
    const result = await readBackupRetention(client, bucket, [
      publication(snapshot('01'), 'original', '2026-12-02', '2026-12-01T19:30:00Z'),
      publication(snapshot('01', 2), 'duplicate', '2026-12-02', '2026-12-01T19:40:00Z'),
      publication(snapshot('01'), 'original', '2026-12-03', '2026-12-02T19:40:00Z'),
      publication(snapshot('04'), 'later'),
    ], planDate, now);
    expect(result.unknownReason).toBe('NONCURRENT_AGE_UNVERIFIED');
    expect(result.coverage).toEqual({ coveredDays: 2, requiredDays: 5, days: [
      { planDate: '2026-12-05', versionCount: 1 }, { planDate: '2026-12-04', versionCount: 0 },
      { planDate: '2026-12-03', versionCount: 0 }, { planDate: '2026-12-02', versionCount: 2 },
      { planDate: '2026-12-01', versionCount: 0 },
    ] });
    const list = send.mock.calls.map(([command]) => command).filter(command => command instanceof ListObjectVersionsCommand);
    expect(list.map(command => command.input)).toEqual([
      { Bucket: bucket, Prefix: `${prefix}qms-postgres-`, MaxKeys: 250 },
      { Bucket: bucket, Prefix: `${prefix}qms-postgres-`, MaxKeys: 250, KeyMarker: marker.Key, VersionIdMarker: marker.VersionId },
    ]);
    expect(result.sampledAt).toBe(now.toISOString());
  });

  it.each([
    ['2026-12-04T18:59:59Z', '2026-12-04', '2026-12-04'],
    ['2026-12-04T21:14:59Z', '2026-12-05', '2026-12-04'],
    ['2026-12-04T21:15:00Z', '2026-12-05', '2026-12-05'],
    ['2026-11-30T21:15:00Z', '2026-12-01', '2026-12-01'],
  ])('ends the five due dates at the Beijing 05:15 deadline (%s)', async (instant, round, latestDue) => {
    const { client } = fixture([{ IsTruncated: false }]);
    const result = await readBackupRetention(client, bucket, [], round, new Date(instant));
    expect(result.coverage.days).toHaveLength(5);
    expect(result.coverage.days[0]).toEqual({ planDate: latestDue, versionCount: 0 });
  });

  it('excludes nested, protected, manifest, unrelated, and invalid timestamp keys', async () => {
    const unrelated = [
      `${snapshot('01')}/nested`, `${snapshot('01')}.cos.json`,
      `${snapshot('01')}\n`, snapshot('32'),
    ];
    const { client } = fixture([{ IsTruncated: false, Versions: unrelated.map(name => version(name, 'extra', '2026-11-20T01:00:00Z')) }]);
    const result = await readBackupRetention(client, bucket, unrelated.map(name => publication(name, 'extra')), planDate, now);
    expect(result.versions).toEqual([]);
    expect(result.outstandingOldVersions).toEqual([]);
    expect(result.coverage.coveredDays).toBe(0);
  });

  it('reports an incomplete inventory if a supposedly scoped response includes monitoring or control objects', async () => {
    const { client } = fixture([{ IsTruncated: false, Versions: [version('_monitor/primary.json', 'receipt')] }]);
    const result = await readBackupRetention(client, bucket, [publication(snapshot('04'), 'original')], planDate, now);
    expect(result.unknownReason).toBe('INVENTORY_INCOMPLETE');
    expect(result.confirmedAbsentVersions).toEqual([]);
  });

  it('uses the COS clocks rather than filename age and distinguishes awaiting from overdue', async () => {
    const current = version(snapshot('01', 3), 'current', '2026-12-04T01:00:00Z');
    const awaiting = version(snapshot('01', 4), 'awaiting', '2026-11-29T01:00:00Z');
    const overdue = version(snapshot('01', 5), 'overdue', '2026-11-28T01:00:00Z');
    const { client } = fixture([{ IsTruncated: false, Versions: [current, awaiting, overdue] }]);
    const result = await readBackupRetention(client, bucket, [], planDate, now);
    expect(result.versions).toEqual(expect.arrayContaining([
      expect.objectContaining({ versionId: 'current', status: 'WITHIN_WINDOW' }),
      expect.objectContaining({ versionId: 'awaiting', status: 'AWAITING_LIFECYCLE', eligibleAt: '2026-12-04T16:00:00.000Z' }),
      expect.objectContaining({ versionId: 'overdue', status: 'OVERDUE' }),
    ]));
    expect(result.outstandingOldVersions.map(entry => entry.versionId).sort()).toEqual(['awaiting', 'overdue']);
  });

  it('does not use a noncurrent version upload date as its lifecycle clock', async () => {
    const old = version(snapshot('01'), 'old', '2026-11-20T01:00:00Z', false);
    const marker = version(snapshot('01'), 'marker', '2026-12-04T01:00:00Z');
    const { client } = fixture([{ IsTruncated: false, Versions: [old], DeleteMarkers: [marker] }]);
    const result = await readBackupRetention(client, bucket, [], planDate, now);
    expect(result.versions).toEqual([expect.objectContaining({ versionId: 'old', isLatest: false, status: 'UNKNOWN' })]);
    expect(result.versions[0].estimatedEligibleAt).toBe('2026-12-09T16:00:00.000Z');
    expect(result.versions[0].eligibleAt).toBeNull();
    expect(result.unknownReason).toBe('NONCURRENT_AGE_UNVERIFIED');
  });

  it('uses the nearest newer visible version for the estimate even when a later delete marker exists', async () => {
    const name = snapshot('01');
    const first = version(name, 'first', '2026-12-01T19:00:00Z', false);
    const second = version(name, 'second', '2026-12-07T19:00:00Z', false);
    const marker = version(name, 'marker', '2026-12-09T16:05:00Z');
    const { client } = fixture([{ IsTruncated: false, Versions: [first, second], DeleteMarkers: [marker] }]);
    const result = await readBackupRetention(client, bucket, [], '2026-12-12', new Date('2026-12-12T05:58:06Z'));
    expect(result.outstandingOldVersions).toEqual(expect.arrayContaining([
      expect.objectContaining({ versionId: 'first', isLatest: false, status: 'UNKNOWN', eligibleAt: null, estimatedEligibleAt: '2026-12-13T16:00:00.000Z' }),
    ]));
    expect(result.versions.find(row => row.versionId === 'second')).toMatchObject({ status: 'WITHIN_WINDOW' });
    expect(result.confirmedAbsentVersions).toEqual([]);
  });

  it('does not estimate historical expiry without a matching rule', async () => {
    const old = version(snapshot('01'), 'old', '2026-11-20T01:00:00Z', false);
    const marker = version(snapshot('01'), 'marker');
    const { client } = fixture([{ IsTruncated: false, Versions: [old], DeleteMarkers: [marker] }], { Rules: [] });
    const result = await readBackupRetention(client, bucket, [], planDate, now);
    expect(result.versions[0].estimatedEligibleAt).toBeUndefined();
    expect(result.unknownReason).toBe('LIFECYCLE_UNVERIFIED');
  });

  it('confirms absence only for exact, previously published versions after a complete scan', async () => {
    const name = snapshot('02');
    const marker = version(name, 'marker');
    const { client } = fixture([{ IsTruncated: false, DeleteMarkers: [marker], Versions: [version(name, 'still-present', '2026-12-03T19:30:00Z', false)] }]);
    const result = await readBackupRetention(client, bucket, [
      publication(name, 'still-present', '2026-12-04', '2026-12-03T20:00:00Z'),
      publication(name, 'gone', '2026-12-04', '2026-12-03T20:10:00Z'),
      publication(name, 'marker', '2026-12-03', '2026-12-02T20:00:00Z'),
      publication(snapshot('03'), 'future-evidence', planDate, '2026-12-05T01:00:00Z'),
    ], planDate, now);
    expect(result.coverage.coveredDays).toBe(1);
    expect(result.confirmedAbsentVersions).toEqual([{ snapshot: name, versionId: 'gone', status: 'CONFIRMED_ABSENT' }]);
  });

  it('cannot use another uploaded version of the same snapshot to backfill another plan date', async () => {
    const name = snapshot('02');
    const original = version(name, 'original', '2026-12-02T19:30:00Z', false);
    const reupload = version(name, 'reupload', '2026-12-04T19:30:00Z');
    const { client } = fixture([{ IsTruncated: false, Versions: [reupload, original] }]);
    const result = await readBackupRetention(client, bucket, [publication(name, 'reupload'),
      publication(name, 'original', '2026-12-03', '2026-12-02T20:00:00Z'),
    ], planDate, now);
    expect(result.coverage.coveredDays).toBe(1);
    expect(result.coverage.days[0].versionCount).toBe(0);
    expect(result.confirmedAbsentVersions).toEqual([]);
  });

  it('keeps complete presence evidence but does not invent a lifecycle rule', async () => {
    const { client } = fixture([{ IsTruncated: false, Versions: [version(snapshot('01'), 'old', '2026-11-20T01:00:00Z')] }],
      { Rules: [{ ...rules[0], Status: 'Disabled' }] });
    const result = await readBackupRetention(client, bucket, [], planDate, now);
    expect(result.coverage.coveredDays).toBe(0);
    expect(result.unknownReason).toBe('LIFECYCLE_UNVERIFIED');
    expect(result.outstandingOldVersions).toEqual([expect.objectContaining({ versionId: 'old', status: 'UNKNOWN' })]);
  });

  it('does not approve an unidentified recovery point even with a correctly scoped five-day rule', async () => {
    const { client } = fixture([{ IsTruncated: false }]);
    const result = await readBackupRetention(client, bucket, [], planDate, now);
    expect(result.unknownReason).toBeNull();
    expect(result.protectedRecovery).toBe('UNVERIFIED');
  });

  it.each(['', 'qms-production/postgres/', 'independent-recovery/'])('flags lifecycle scope outside daily (%s)', async (outsidePrefix) => {
    const { client } = fixture([{ IsTruncated: false }], { Rules: [{ ...rules[0], Filter: { Prefix: outsidePrefix } }] });
    const result = await readBackupRetention(client, bucket, [], planDate, now);
    expect(result.protectedRecovery).toBe('POTENTIALLY_AFFECTED');
  });

  it('does not report a verified daily lifecycle from unrelated rules on an empty inventory', async () => {
    const { client } = fixture([{ IsTruncated: false }], { Rules: [{ ...rules[0], Filter: { Prefix: 'other/' } }] });
    const result = await readBackupRetention(client, bucket, [], planDate, now);
    expect(result.coverage.coveredDays).toBe(0);
    expect(result.unknownReason).toBe('LIFECYCLE_UNVERIFIED');
  });

  it('requires the version age to exceed five days at the Beijing midnight scan', async () => {
    const { client } = fixture([{ IsTruncated: false, Versions: [version(snapshot('01'), 'midnight', '2026-11-29T16:00:00Z')] }]);
    const result = await readBackupRetention(client, bucket, [], planDate, now);
    expect(result.versions).toEqual([expect.objectContaining({ status: 'WITHIN_WINDOW', eligibleAt: '2026-12-05T16:00:00.000Z' })]);
  });

  const cursorVersion = version(snapshot('02'), 'cursor');
  const truncated = { IsTruncated: true, Versions: [cursorVersion], NextKeyMarker: cursorVersion.Key, NextVersionIdMarker: cursorVersion.VersionId };

  it.each([
    [[truncated, Object.assign(new Error('do not expose this'), { name: 'AccessDenied' })], 'INVENTORY_DENIED'],
    [[truncated, new Error('transport details')], 'INVENTORY_UNAVAILABLE'],
    [[{ ...truncated, NextVersionIdMarker: undefined }], 'INVENTORY_INCOMPLETE'],
    [[truncated, { ...truncated, KeyMarker: cursorVersion.Key, VersionIdMarker: cursorVersion.VersionId }], 'INVENTORY_INCOMPLETE'],
    [[{ ...truncated, KeyMarker: prefix + snapshot('01') }], 'INVENTORY_INCOMPLETE'],
    [[truncated, { IsTruncated: false, KeyMarker: prefix + snapshot('03'), VersionIdMarker: cursorVersion.VersionId }], 'INVENTORY_INCOMPLETE'],
    [[truncated, { IsTruncated: false, KeyMarker: cursorVersion.Key, VersionIdMarker: 'other-version' }], 'INVENTORY_INCOMPLETE'],
    [[truncated, { IsTruncated: false, KeyMarker: cursorVersion.Key }], 'INVENTORY_INCOMPLETE'],
    [[{ Versions: [] }], 'INVENTORY_INCOMPLETE'],
    [[{ IsTruncated: false, Versions: [{ ...cursorVersion, VersionId: undefined }] }], 'INVENTORY_INCOMPLETE'],
  ] as Array<[Array<Page | Error>, string]>)('fails closed on partial, denied, or malformed inventory (%#)', async (pages, reason) => {
    const { client } = fixture(pages);
    const result = await readBackupRetention(client, bucket, [publication(snapshot('04'), 'formerly-present')], planDate, now);
    expect(result.unknownReason).toBe(reason);
    expect(result.coverage.coveredDays).toBeNull();
    expect(result.coverage.days.every(day => day.versionCount === null)).toBe(true);
    expect(result.versions).toEqual([]);
    expect(result.confirmedAbsentVersions).toEqual([]);
  });

  it('stops at the page limit and publishes no partial result', async () => {
    const pages = Array.from({ length: 21 }, (_, index) => {
      const row = version(snapshot('01', index), `version-${index}`);
      return { IsTruncated: true, Versions: [row], NextKeyMarker: row.Key, NextVersionIdMarker: row.VersionId,
        ...(index === 0 ? {} : { KeyMarker: prefix + snapshot('01', index - 1), VersionIdMarker: `version-${index - 1}` }) };
    });
    const { client, send } = fixture(pages);
    const result = await readBackupRetention(client, bucket, [], planDate, now);
    expect(result.unknownReason).toBe('INVENTORY_LIMIT');
    expect(result.coverage.coveredDays).toBeNull();
    expect(send.mock.calls.filter(([command]) => command instanceof ListObjectVersionsCommand)).toHaveLength(20);
  });
});
