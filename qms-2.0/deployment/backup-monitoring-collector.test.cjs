const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempDisposableSync, writeFileSync, utimesSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const {
  collectPrimary, collectStandby, parseJournal, putReport, readPointer, readLocalJson,
} = require('./backup-monitoring-collector.cjs');

const snapshot = 'qms-postgres-20261204T190000Z-21b98f6b-7386-460d-931c-770e36ff3251.pgdump.gpg';
const manifest = {
  Bucket: 'qms-db-backups-1342681680', Key: `qms-production/postgres/daily/${snapshot}`,
  sourceDatabase: 'qms_cutover_692391a7f720463a98bc41c8663562be',
  VersionId: 'abc+/=', bytes: 4, parts: 1, sha256: 'a'.repeat(64), recordedAt: '2026-12-04T19:00:15.123Z',
  recoveryKeyFingerprint: 'BEED604CA9AEA46ED65DCCE40A4BFCC4680F700A',
};
const approved = { ...manifest, sourceDatabase: undefined };
const now = Date.parse('2026-12-04T20:35:00Z');
const publishedAt = '2026-12-04T20:05:01.000Z';
const publication = { planDate: '2026-12-05', snapshot, versionId: manifest.VersionId, publishedAt };
const invocation = '0123456789abcdef'.repeat(2);
const at = time => Date.parse(`2026-12-04T${time}Z`);
const row = (time, message, id = invocation) => ({ at: at(time), message, invocation: id });
const backup = (state = 'inactive', result = 'success') => ({
  LoadState: 'loaded', ActiveState: state, Result: result,
  ExecMainStartTimestamp: 'Fri 2026-12-04 19:00:00.100000 UTC', InvocationID: invocation,
});
const timer = { LoadState: 'loaded', LastTriggerUSec: 'Fri 2026-12-04 19:00:00.000000 UTC' };
const manifestMarker = (suffix, kind) => `qms_daily_${kind}_manifest=/opt/qms2/qms-pg-backup-manifests/${snapshot}.${suffix}.json`;
const backupPass = 'qms_daily_production_backup=PASS database=qms_cutover_692391a7f720463a98bc41c8663562be fixed_version_sha256=PASS sse_cos_aes256=PASS writer_read_denied=PASS verifier_write_denied=PASS retry_revision=part-v1';
const primary = (overrides = {}) => collectPrimary({
  now, backup: backup(), timer,
  backupRows: [row('19:00:29', backupPass), row('19:00:29.010', manifestMarker('cos', 'backup'))],
  publishRows: [row('20:05:01.567', `qms_standby_manifest_publish=PASS snapshot=${snapshot}`)],
  pointer: { manifest, publishedAt }, readApproved: name => { assert.equal(name, snapshot); return approved; },
  ...overrides,
});

test('primary correlates the scheduled run, verified manifest, and actual pointer publication', () => {
  assert.deepEqual(primary(), {
    schemaVersion: 1, role: 'primary', sampledAt: new Date(now).toISOString(), observedFromPlanDate: '2026-12-05', published: publication, publications: [publication],
  });
  const sameSecond = '2026-12-04T19:00:29.000Z';
  assert.equal(primary({ pointer: { manifest: { ...manifest, recordedAt: '2026-12-04T19:00:29.005Z' }, publishedAt: sameSecond },
    readApproved: () => ({ ...approved, recordedAt: '2026-12-04T19:00:29.005Z' }),
    publishRows: [row('19:00:29.999', `qms_standby_manifest_publish=PASS snapshot=${snapshot}`)],
  }).published?.publishedAt, sameSecond);
});

test('repeated publish never changes first known publication time; known history survives a subsequent round', () => {
  const prior = primary();
  assert.deepEqual(primary({ prior, pointer: { manifest, publishedAt: '2026-12-04T20:30:00.000Z' },
    publishRows: [row('20:30:00.895', `qms_standby_manifest_publish=PASS snapshot=${snapshot}`)] }), prior);
  const nextSample = primary({ prior, now: now + 86400000, backup: {
    ...backup('activating'), ExecMainStartTimestamp: 'Sat 2026-12-05 19:00:00.200000 UTC',
  }, timer: { ...timer, LastTriggerUSec: 'Sat 2026-12-05 19:00:00.000000 UTC' }, backupRows: [], publishRows: [] });
  assert.deepEqual(nextSample.published, publication);
  assert.deepEqual(nextSample.attempt, { planDate: '2026-12-06', state: 'RUNNING' });
});

test('historical coverage does not mask a missing or uncorroborated current version', () => {
  const prior = primary();
  for (const pointer of [undefined, { manifest: { ...manifest, VersionId: 'different-version' }, publishedAt }]) {
    const result = primary({ prior, pointer });
    assert.equal(result.published, undefined);
    assert.deepEqual(result.publications, [publication]);
  }
});

test('manual Dec05 completion keeps the original failure and credits the original scheduled round', () => {
  const result = primary({ backup: backup('failed', 'exit-code'), backupRows: [
    row('19:00:20', 'qms_daily_cos_operation=FAIL stage=verifier_fixed_get name=TimeoutError'),
    row('19:00:20.050', 'qms_daily_production_backup=FAIL stage=cos_operation'),
    row('19:00:20.100', manifestMarker('pending', 'pending')),
  ] });
  assert.deepEqual(result.attempt, { planDate: '2026-12-05', state: 'FAILED', stage: 'verifier_fixed_get' });
  assert.deepEqual(result.published, publication);
  const afterUnitReload = primary({ prior: result, timer: { ...timer, LastTriggerUSec: '' }, backupRows: [], publishRows: [] });
  assert.deepEqual(afterUnitReload.attempt, result.attempt);
  assert.deepEqual(afterUnitReload.published, publication);
});

test('pending verifier failure advertises only the current invocation manifest that actually exists', () => {
  const failure = row('19:00:20', 'qms_daily_cos_operation=FAIL stage=verifier_fixed_get name=TimeoutError');
  const pending = row('19:00:21', manifestMarker('pending', 'pending'));
  const failedOptions = { pointer: undefined, backup: backup('failed', 'exit-code'), backupRows: [failure, pending],
    readPending: name => { assert.equal(name, snapshot); return approved; } };
  assert.deepEqual(primary(failedOptions).attempt, { planDate: '2026-12-05', state: 'FAILED', stage: 'verifier_fixed_get', snapshot });
  for (const overrides of [
    { readPending: () => undefined }, { readPending: () => ({ ...approved, Key: `${manifest.Key}.extra` }) },
    { readPending: () => ({ ...approved, parts: 2 }) },
    { backupRows: [failure, { ...pending, invocation: 'b'.repeat(32) }] },
    { backupRows: [failure, row('19:00:21', `qms_daily_unverified_object_key=${manifest.Key}`)] },
    { now: now + 86400000 }, { now: now + 2 * 86400000 },
  ]) assert.equal(primary({ ...failedOptions, ...overrides }).attempt?.snapshot, undefined);
  const prior = primary(failedOptions);
  assert.equal(primary({ ...failedOptions, prior, backupRows: [], timer: { ...timer, LastTriggerUSec: '' } }).attempt.snapshot, undefined);
});

test('source mismatches cannot fill coverage: stale unit, manual trigger, unapproved or unrelated version', () => {
  for (const overrides of [
    { backup: { ...backup(), InvocationID: '1'.repeat(32) } },
    { timer: { ...timer, LastTriggerUSec: 'Fri 2026-12-04 19:19:00.000000 UTC' } },
    { readApproved: () => undefined },
    { readApproved: () => ({ ...approved, VersionId: 'different-version' }) },
    { publishRows: [] },
    { publishRows: [row('19:00:30', `qms_standby_manifest_publish=PASS snapshot=${snapshot}`)] },
    { backupRows: [row('19:00:29', manifestMarker('cos', 'backup'))] },
    { backupRows: [row('19:00:00.050', 'qms_daily_production_backup=FAIL stage=encrypted_export', 'b'.repeat(32)),
      row('19:00:29', backupPass), row('19:00:29.010', manifestMarker('cos', 'backup'))] },
    { pointer: { manifest, publishedAt: '2026-12-04T18:59:59.000Z' } },
  ]) assert.equal(primary(overrides).published, undefined);
});

test('publishing errors use allowlisted stages and only count after the scheduled verified backup', () => {
  const failure = row('20:15:00', 'qms_standby_publish=FAIL stage=readback_pointer http=403');
  assert.deepEqual(primary({ pointer: undefined, publishRows: [failure] }).attempt,
    { planDate: '2026-12-05', state: 'FAILED', stage: 'publish', snapshot });
  assert.deepEqual(primary({ pointer: undefined, publishRows: [failure], readApproved: () => undefined }).attempt,
    { planDate: '2026-12-05', state: 'FAILED', stage: 'readback_pointer' });
  assert.deepEqual(primary({ pointer: undefined, publishRows: [row('20:15:00', 'qms_standby_publish=FAIL stage=secret-token')], readApproved: () => undefined }).attempt,
    { planDate: '2026-12-05', state: 'FAILED' });
  assert.equal(primary({ publishRows: [failure] }).attempt.snapshot, undefined);
  assert.equal(primary({ pointer: undefined, publishRows: [failure], backupRows: [] }).attempt, undefined);
  assert.deepEqual(primary({ now: at('21:15:00'), pointer: undefined, publishRows: [] }).attempt,
    { planDate: '2026-12-05', state: 'FAILED', stage: 'publish', snapshot });
  assert.equal(primary({ pointer: undefined, publishRows: [] }).attempt, undefined);
});

test('a trusted manual recovery receipt and verification proof close the original failed round', () => {
  const options = { backup: backup('failed', 'exit-code'), backupRows: [
    row('19:00:20', 'qms_daily_cos_operation=FAIL stage=verifier_fixed_get name=TimeoutError'),
    row('19:00:21', manifestMarker('pending', 'pending')),
  ], publishRows: [], recoveryRows: [row('20:06:00', `qms_backup_recovery=PASS mode=reverify-publish snapshot=${snapshot}`)],
    readApproved: () => undefined, readPending: () => approved, readProof: () => manifest };
  assert.deepEqual(primary(options).published, publication);
  assert.equal(primary(options).attempt.snapshot, undefined);
  assert.equal(primary({ ...options, readProof: () => undefined }).published, undefined);
  assert.equal(primary({ ...options, readPending: () => ({ ...approved, VersionId: 'other' }) }).published, undefined);
  assert.equal(primary({ ...options, recoveryRows: [] }).published, undefined);
});

test('different same-day publishes survive, with bounded history favoring coverage across days', () => {
  const sameDay = Array.from({ length: 14 }, (_, index) => {
    const oldSnapshot = snapshot.replace('21b98f6b', (index + 1).toString(16).padStart(8, '0'));
    return { ...publication, snapshot: oldSnapshot, versionId: `v${index}` };
  });
  const olderDay = { ...publication, planDate: '2026-12-04', snapshot: snapshot.replace('20261204T', '20261203T'),
    publishedAt: '2026-12-03T20:05:01.000Z' };
  const result = primary({ prior: { ...primary(), publications: [...sameDay, olderDay] } });
  assert.deepEqual(result.published, publication);
  assert.equal(result.publications.length, 15);
  assert.ok(result.publications.some(entry => entry.planDate === olderDay.planDate));
  assert.ok(result.publications.filter(entry => entry.planDate === publication.planDate).length > 1);
  const largeHistory = primary({ prior: { ...primary(), publications: [...sameDay, olderDay].map(entry => ({ ...entry, versionId: 'x'.repeat(256) })) } });
  assert.ok(Buffer.byteLength(JSON.stringify(largeHistory)) <= 4096);
  assert.ok(largeHistory.publications.some(entry => entry.planDate === olderDay.planDate));
  const later = { ...sameDay[0], publishedAt: '2026-12-04T20:30:01.000Z' };
  const regressed = primary({ prior: { ...primary(), publications: [publication, later] } });
  assert.equal(regressed.published, undefined);
  assert.equal(regressed.publications.length, 2);
});

test('observation begins with the partial sampling day and older receipts survive a missed sampling window', () => {
  const prior = { ...primary(), observedFromPlanDate: '2026-11-29', publications: [publication, {
    ...publication, planDate: '2026-11-24', snapshot: snapshot.replace('20261204T', '20261123T'),
    publishedAt: '2026-11-23T20:05:01.000Z',
  }, {
    ...publication, planDate: '2026-11-23', snapshot: snapshot.replace('20261204T', '20261122T'),
    publishedAt: '2026-11-22T20:05:01.000Z',
  }] };
  const report = primary({ prior, now: now + 15 * 60000 });
  assert.equal(report.observedFromPlanDate, '2026-11-29');
  assert.deepEqual(report.publications.map(item => item.planDate), ['2026-12-05', '2026-11-24']);
  const gapped = primary({ prior, now: now + 86400000 });
  assert.equal(gapped.observedFromPlanDate, '2026-12-06');
  assert.ok(gapped.publications.some(item => item.planDate === '2026-12-05'));
});

test('if the byte limit evicts the last receipt for a day, that day cannot become MISSING', () => {
  const records = Array.from({ length: 12 }, (_, index) => {
    const instant = new Date(at('19:00:00') - index * 86400000);
    const stamp = instant.toISOString().slice(0, 10).replaceAll('-', '');
    return { ...publication, snapshot: snapshot.replace('20261204T', `${stamp}T`), versionId: 'v'.repeat(256),
      planDate: new Date(instant.getTime() + 86400000).toISOString().slice(0, 10), publishedAt: instant.toISOString() };
  });
  const result = primary({ pointer: undefined, prior: { ...primary(), observedFromPlanDate: '2026-11-01', publications: records } });
  const evicted = records.filter(item => !result.publications.some(kept => kept.planDate === item.planDate));
  assert.ok(evicted.length > 0);
  assert.ok(evicted.every(item => item.planDate <= result.observedFromPlanDate));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
});

test('primary reports an in-flight publisher only after verified backup evidence', () => {
  const publisher = { LoadState: 'loaded', ActiveState: 'activating', ExecMainStartTimestamp: 'Fri 2026-12-04 20:25:00 UTC' };
  assert.deepEqual(primary({ pointer: undefined, publisher }).attempt, { planDate: '2026-12-05', state: 'RUNNING' });
  assert.equal(primary({ pointer: undefined, publisher, backupRows: [] }).attempt, undefined);
  assert.equal(primary({ publisher }).attempt, undefined);
});

const standby = (overrides = {}) => collectStandby({
  now, syncRows: [row('20:24:00', `qms_standby_backup_sync=PASS snapshot=${snapshot} action=unchanged`)],
  cache: { slot: 'slot-0', manifest }, cacheChangedAt: at('20:14:00'), slotChangedAt: at('20:14:00'), slotBytes: 4,
  ...overrides,
});

test('standby uses real hash receipt time, not heartbeat or cache mtime', () => {
  const check = { snapshot, versionId: manifest.VersionId, checkedAt: '2026-12-04T20:24:00.000Z', result: 'VERIFIED' };
  assert.deepEqual(standby().check, check);
  assert.deepEqual(standby({ now: now + 900000 }).check, check);
  assert.equal(standby({ syncRows: [] }).check, undefined);
  assert.equal(standby({ cacheChangedAt: at('20:25:00') }).check, undefined);
  assert.equal(standby({ slotChangedAt: at('20:25:00') }).check, undefined);
  assert.equal(standby({ syncRows: [row('20:36:00', `qms_standby_backup_sync=PASS snapshot=${snapshot} action=unchanged`)] }).check, undefined);
});

test('standby uses download proof, detects a broken slot, and does not assign anonymous failures to old versions', () => {
  assert.equal(standby({ syncRows: [row('20:24:00', `qms_standby_backup_sync=PASS snapshot=${snapshot} action=downloaded fixed_version_sha256=PASS`)] }).check.result, 'VERIFIED');
  assert.equal(standby({ syncRows: [row('20:24:00', `qms_standby_backup_sync=PASS snapshot=${snapshot} action=downloaded`)] }).check, undefined);
  assert.equal(standby({ slotBytes: 3 }).check.result, 'FAILED');
  assert.equal(standby({ slotBytes: undefined }).check.result, 'FAILED');
  assert.throws(() => standby({ cache: { slot: '../other', manifest } }));
  assert.throws(() => standby({ cache: { slot: 'slot-0', manifest: { ...manifest, VersionId: 'null' } } }));
  assert.equal(standby({ syncRows: [row('20:26:00', 'qms_standby_pull=FAIL stage=fixed_version_get')] }).check, undefined);
  const afterFailure = standby({ syncRows: [row('20:24:00', `qms_standby_backup_sync=PASS snapshot=${snapshot} action=unchanged`),
    row('20:26:00', 'qms_standby_pull=FAIL stage=fixed_version_get', '1'.repeat(32))] });
  assert.equal(afterFailure.pullFailed, true);
  assert.equal(afterFailure.check.checkedAt, '2026-12-04T20:24:00.000Z');
});

test('standby reports only the most recent completed pull outcome independently of the cache', () => {
  const failed = row('20:22:00', 'qms_standby_pull=FAIL stage=fixed_version_get');
  const success = row('20:24:00', `qms_standby_backup_sync=PASS snapshot=${snapshot} action=unchanged`, '1'.repeat(32));
  const input = { cache: undefined, syncRows: [failed, success] };
  assert.equal(standby({ cache: undefined, syncRows: [failed] }).pullFailed, true);
  assert.equal(standby(input).pullFailed, false);
  assert.equal(standby({ ...input, sync: { ActiveState: 'activating', InvocationID: success.invocation } }).pullFailed, true);
  assert.equal(standby({ cache: undefined, syncRows: [] }).pullFailed, undefined);
  assert.equal(standby({ cache: undefined, syncRows: [failed], sync: { ActiveState: 'deactivating', InvocationID: failed.invocation } }).pullFailed, undefined);
});

const pullService = (result, start = '20:25:00', end = '20:30:00') => ({
  ActiveState: result === 'success' ? 'inactive' : 'failed', Result: result, InvocationID: '1'.repeat(32),
  ExecMainStartTimestamp: `Fri 2026-12-04 ${start} UTC`, ExecMainExitTimestamp: `Fri 2026-12-04 ${end} UTC`,
});

test('a newer completed systemd timeout or kill overrides an old successful hash receipt without assigning a version', () => {
  for (const result of ['timeout', 'signal', 'oom-kill']) {
    const report = standby({ sync: pullService(result) });
    assert.equal(report.pullFailed, true);
    assert.deepEqual(report.check, standby().check);
    assert.equal(standby({ sync: pullService(result), cache: undefined }).pullFailed, true);
  }
});

test('systemd failure belongs to the completed invocation, not a stale, active or future one', () => {
  const timedOut = pullService('timeout');
  for (const sync of [
    { ...timedOut, ActiveState: 'activating' },
    { ...timedOut, ActiveState: 'deactivating' },
    { ...timedOut, ExecMainExitTimestamp: '' },
    pullService('timeout', '20:25:00', '20:36:00'),
    pullService('timeout', '20:25:00', '20:24:00'),
    pullService('timeout', '20:15:00', '20:23:00'),
  ]) assert.equal(standby({ sync }).pullFailed, false);
  const active = { ...timedOut, ActiveState: 'activating' };
  assert.equal(standby({ sync: active, syncRows: [row('20:26:00', 'qms_standby_pull=FAIL stage=fixed_version_get', active.InvocationID)] }).pullFailed, undefined);
});

test('a failed invocation cannot supply a successful hash check; a later real check clears the failure', () => {
  const success = time => row(time, `qms_standby_backup_sync=PASS snapshot=${snapshot} action=unchanged`, '1'.repeat(32));
  assert.equal(standby({ sync: pullService('signal'), syncRows: [success('20:29:00')] }).check, undefined);
  assert.equal(standby({ sync: pullService('signal'), syncRows: [success('20:29:00')] }).pullFailed, true);
  const healthy = standby({ sync: pullService('success', '20:31:00', '20:32:00'), syncRows: [
    row('20:28:00', 'qms_standby_pull=FAIL stage=fixed_version_get'), success('20:31:30'),
  ] });
  assert.equal(healthy.pullFailed, false);
  assert.equal(healthy.check.checkedAt, '2026-12-04T20:31:30.000Z');
  assert.equal(standby({ sync: pullService('success') }).check, undefined);
});

test('trusted systemd journal preserves a completed timeout while the next invocation is active', () => {
  const service = 'qms-pg-standby-sync.service';
  const failedInvocation = '1'.repeat(32);
  const record = { UNIT: service, _PID: '1', _UID: '0', MESSAGE_ID: 'd9b373ed55a64feb8242e02dbe79a49c',
    UNIT_RESULT: 'timeout', INVOCATION_ID: failedInvocation, __REALTIME_TIMESTAMP: String(at('20:30:00') * 1000) };
  const parse = raw => parseJournal(JSON.stringify(raw), service, true);
  const failures = parse(record);
  assert.deepEqual(failures, [{ at: at('20:30:00'), invocation: failedInvocation }]);
  for (const mismatch of [{ _PID: '192' }, { _UID: '7' }, { UNIT: 'unrelated.service' }, { MESSAGE_ID: 'other' }, { UNIT_RESULT: 'success' }]) {
    assert.deepEqual(parse({ ...record, ...mismatch }), []);
  }
  const active = { ...pullService('timeout', '20:31:00', '20:30:00'), ActiveState: 'activating', InvocationID: '2'.repeat(32) };
  const report = standby({ sync: active, systemdFailures: failures });
  assert.equal(report.pullFailed, true);
  assert.deepEqual(report.check, standby().check);
  const success = row('20:32:00', `qms_standby_backup_sync=PASS snapshot=${snapshot} action=unchanged`, active.InvocationID);
  assert.equal(standby({ syncRows: [success], systemdFailures: failures }).pullFailed, false);
});

test('journal and manifest inputs are bounded and journal parsing preserves source timestamps', () => {
  const record = JSON.stringify({ _SYSTEMD_UNIT: 'qms-pg-backup.service', _SYSTEMD_INVOCATION_ID: invocation,
    __REALTIME_TIMESTAMP: String(at('19:00:29') * 1000 + 999), MESSAGE: backupPass });
  assert.deepEqual(parseJournal(record + '\n', 'qms-pg-backup.service'), [row('19:00:29', backupPass)]);
  assert.throws(() => parseJournal((record + '\n').repeat(513), 'qms-pg-backup.service'));
  assert.throws(() => parseJournal('{"__REALTIME_TIMESTAMP":"123"}', 'qms-pg-backup.service'));
  assert.deepEqual(parseJournal(record, 'qms-pg-standby-sync.service'), []);
  const manual = (uid, identifier) => JSON.stringify({ _UID: uid, SYSLOG_IDENTIFIER: identifier, MESSAGE: 'manual report',
    __REALTIME_TIMESTAMP: String(at('20:06:00') * 1000) });
  assert.equal(parseJournal(manual('0', 'qms-backup-recovery'), null).length, 1);
  assert.deepEqual(parseJournal(manual('1000', 'qms-backup-recovery'), null), []);
  assert.deepEqual(parseJournal(manual('0', 'other'), null), []);
  using directory = mkdtempDisposableSync(join(tmpdir(), 'qms-backup-monitoring-'));
  const path = join(directory.path, 'current.json');
  writeFileSync(path, JSON.stringify({ slot: 'slot-0', manifest }));
  utimesSync(path, new Date(0), new Date(0));
  assert.deepEqual(readLocalJson(path).value, { slot: 'slot-0', manifest });
  writeFileSync(path, ' '.repeat(4097));
  assert.throws(() => readLocalJson(path));
});

test('transport reads only the known pointer, writes only fixed scoped keys, and validates COS metadata', async () => {
  const { Readable } = require('node:stream');
  const commands = [];
  const bytes = Buffer.from(JSON.stringify(manifest));
  let answer = { Body: Readable.from([bytes]), ContentLength: bytes.length,
    LastModified: new Date(publishedAt), ServerSideEncryption: 'AES256', VersionId: 'pointer-version' };
  const client = { send: async (command, options) => {
    assert.ok(options.abortSignal);
    commands.push(command.input);
    return answer;
  } };
  assert.deepEqual(await readPointer(client), { manifest, publishedAt });
  assert.equal(commands[0].Key, 'qms-production/postgres/daily/_standby/jason-latest.json');
  answer = { ...answer, ContentLength: 4097, Body: Readable.from([bytes]) };
  await assert.rejects(() => readPointer(client));
  await putReport(client, primary());
  await putReport(client, standby());
  assert.deepEqual(commands.slice(-2).map(command => command.Key), [
    'qms-production/postgres/daily/_monitor/primary.json', 'qms-production/postgres/daily/_monitor/standby.json',
  ]);
  for (const command of commands.slice(-2)) {
    assert.equal(command.ContentType, 'application/json');
    assert.equal(command.ServerSideEncryption, 'AES256');
    assert.doesNotMatch(command.Body, /recoveryKeyFingerprint|sha256|sourceDatabase/);
  }
  await assert.rejects(() => putReport(client, { ...standby(), role: '../unsafe' }));
});
