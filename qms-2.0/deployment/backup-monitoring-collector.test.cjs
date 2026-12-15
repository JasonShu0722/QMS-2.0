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
  LoadState: 'loaded', ActiveState: state, Result: result, RefuseManualStart: 'yes', TriggeredBy: 'qms-pg-backup.timer',
  ExecMainStartTimestamp: 'Fri 2026-12-04 19:00:00.100000 UTC', InvocationID: invocation,
});
const timer = { LoadState: 'loaded', Unit: 'qms-pg-backup.service', LastTriggerUSec: 'Fri 2026-12-04 19:00:00.000000 UTC' };
const manifestMarker = (suffix, kind) => `qms_daily_${kind}_manifest=/opt/qms2/qms-pg-backup-manifests/${snapshot}.${suffix}.json`;
const backupPass = 'qms_daily_production_backup=PASS database=qms_cutover_692391a7f720463a98bc41c8663562be fixed_version_sha256=PASS sse_cos_aes256=PASS writer_read_denied=PASS verifier_write_denied=PASS retry_revision=part-v1';
const triggerReceipt = (offset = 0) => ({ at: at('19:00:00.150') + offset, invocation,
  message: 'qms_daily_backup_entry=scheduled-v1' });
const primary = ({ triggerRows = [triggerReceipt()], backupRows = [row('19:00:29', backupPass),
  row('19:00:29.010', manifestMarker('cos', 'backup'))], ...overrides } = {}) => collectPrimary({
  now, backup: backup(), timer,
  backupRows: [...triggerRows, ...backupRows].sort((left, right) => left.at - right.at),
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
  }, timer: { ...timer, LastTriggerUSec: 'Sat 2026-12-05 19:00:00.000000 UTC' }, triggerRows: [triggerReceipt(86400000)],
  backupRows: [], publishRows: [] });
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

test('manual completion keeps the original failure and credits only its original fixed version', () => {
  const input = { backup: backup('failed', 'exit-code'), readPending: () => approved, backupRows: [
    row('19:00:20', 'qms_daily_cos_operation=FAIL stage=verifier_fixed_get name=TimeoutError'),
    row('19:00:20.050', 'qms_daily_production_backup=FAIL stage=cos_operation'),
    row('19:00:20.100', manifestMarker('pending', 'pending')),
  ] };
  const result = primary(input);
  assert.deepEqual(result.attempt, { planDate: '2026-12-05', state: 'FAILED', stage: 'verifier_fixed_get' });
  assert.deepEqual(result.published, publication);
  assert.equal(primary({ ...input, readPending: () => undefined }).published, undefined);
  assert.equal(primary({ ...input, readPending: () => ({ ...approved, VersionId: 'not-the-published-version' }) }).published, undefined);
  const afterUnitReload = primary({ prior: result, timer: { ...timer, LastTriggerUSec: '' }, backupRows: [], publishRows: [] });
  assert.deepEqual(afterUnitReload.attempt, result.attempt);
  assert.deepEqual(afterUnitReload.published, publication);
});

test('later manual invocations cannot hide or overwrite a recovered scheduled backup', () => {
  const manual = 'b'.repeat(32);
  const launch = { at: at('19:00:00.250'), invocation, state: 'STARTED' };
  const pending = { ...approved, recordedAt: '2026-12-04T19:00:00.155Z' };
  const pointer = { manifest: { ...pending, sourceDatabase: manifest.sourceDatabase }, publishedAt };
  const finish = { at: at('19:00:21'), invocation, state: 'FAILED' };
  const manualLaunch = { at: at('20:10:00.020'), invocation: manual, state: 'STARTED' };
  const backupRuns = [launch, finish, manualLaunch];
  const backupRows = [row('19:00:00.190', 'qms_daily_cos_operation=FAIL stage=verifier_fixed_get name=TimeoutError'),
    row('19:00:20.100', manifestMarker('pending', 'pending')),
    row('20:10:10', 'qms_daily_cos_operation=FAIL stage=writer_part_2', manual)];
  const evidence = { backupRuns, backupRows, pointer, readPending: () => pending, readApproved: () => pending };
  for (const [state, result] of [['failed', 'exit-code'], ['activating', 'success'], ['inactive', 'success']]) {
    const report = primary({ ...evidence, backup: { ...backup(state, result), InvocationID: manual,
      ExecMainStartTimestamp: 'Fri 2026-12-04 20:10:00.000000 UTC' } });
    assert.deepEqual(report.attempt, { planDate: '2026-12-05', state: 'FAILED', stage: 'verifier_fixed_get' });
    assert.deepEqual(report.published, publication);
  }
  const latest = { ...backup('failed', 'exit-code'), InvocationID: manual,
    ExecMainStartTimestamp: 'Fri 2026-12-04 20:10:00.000000 UTC' };
  assert.deepEqual(primary({ ...evidence, backup: latest,
    backupRows: [backupRows[0], { ...backupRows[1], at: at('19:00:22') }, backupRows[2]],
  }).published, publication);
  for (const changes of [
    { triggerRows: [] },
    { triggerRows: [triggerReceipt(-1000)] },
    { triggerRows: [{ ...triggerReceipt(), invocation: manual }] },
    { backupRuns: [finish, manualLaunch] },
    { backupRuns: [launch, manualLaunch] },
    { backupRuns: [launch, { ...finish, invocation: manual }, manualLaunch] },
    { backupRuns: [launch, finish, { ...manualLaunch, at: at('19:00:45') }] },
    { backupRows: [...backupRows, row('19:00:45', 'qms_daily_production_backup=FAIL stage=encrypted_export', manual)] },
    { backupRows: [backupRows[0], { ...backupRows[1], invocation: manual, at: at('20:10:09') }, backupRows[2]] },
    { backupRows: [backupRows[0], { ...backupRows[1], at: at('20:05:02') }, backupRows[2]] },
    { readApproved: () => ({ ...approved, VersionId: 'wrong-version' }) },
  ]) assert.equal(primary({ ...evidence, backup: latest, ...changes }).published, undefined);
});

test('a start job near the timer with no timer-origin receipt cannot be credited', () => {
  const backupRuns = [{ at: at('19:00:00.105'), invocation, state: 'STARTED' },
    { at: at('19:00:30'), invocation, state: 'SUCCEEDED' }];
  assert.equal(primary({ backupRuns, triggerRows: [] }).published, undefined);
  assert.equal(primary({ backupRuns: [], triggerRows: [] }).published, undefined);
});

test('a scheduled startup failure before the service marker is visible but cannot credit a snapshot', () => {
  const launch = { at: at('19:00:00.105'), invocation, state: 'STARTED' };
  const finish = { at: at('19:00:00.210'), invocation, state: 'FAILED' };
  const evidence = { triggerRows: [], backupRows: [], backupRuns: [launch, finish],
    backup: { ...backup('failed', 'resources'), ExecMainStartTimestamp: '' } };
  const result = primary(evidence);
  assert.deepEqual(result.attempt, { planDate: '2026-12-05', state: 'FAILED' });
  assert.equal(result.published, undefined);
  assert.deepEqual(primary({ ...evidence, backupRuns: [finish] }).attempt, result.attempt);
  assert.equal(primary({ ...evidence, backupRuns: [{ ...finish, at: at('19:01:01') }] }).attempt, undefined);
  assert.equal(primary({ ...evidence, backupRuns: [{ ...finish, invocation: 'b'.repeat(32) }] }).attempt, undefined);
  assert.equal(primary({ ...evidence, backupRuns: [finish, { ...launch, invocation: 'b'.repeat(32) }] }).attempt, undefined);
  assert.equal(primary({ ...evidence, backupRuns: [launch, { ...finish, invocation: 'b'.repeat(32) }] }).attempt, undefined);
  assert.equal(primary({ ...evidence, backup: { ...evidence.backup, RefuseManualStart: 'no' } }).attempt, undefined);
});

test('a scheduled marker needs the isolated service and its exact timer target', () => {
  assert.equal(primary({ backup: { ...backup(), RefuseManualStart: 'no' } }).published, undefined);
  assert.equal(primary({ backup: { ...backup(), TriggeredBy: 'other.timer qms-pg-backup.timer' } }).published, undefined);
  assert.equal(primary({ timer: { ...timer, Unit: 'qms-pg-backup-manual.service' } }).published, undefined);
});

test('a scheduled fixed-version recovery can finish after the next timer trigger', () => {
  const nextInvocation = 'b'.repeat(32);
  const repairedAt = '2026-12-05T19:05:00.000Z';
  const nextTimer = { ...timer, LastTriggerUSec: 'Sat 2026-12-05 19:00:00.000000 UTC' };
  const report = primary({ now: Date.parse('2026-12-05T19:07:00Z'), timer: nextTimer,
    backup: { ...backup('activating'), InvocationID: nextInvocation, ExecMainStartTimestamp: 'Sat 2026-12-05 19:00:00.120000 UTC' },
    triggerRows: [triggerReceipt(), { ...triggerReceipt(86400000), invocation: nextInvocation }],
    backupRuns: [{ at: at('19:00:00.200'), invocation, state: 'STARTED' }, { at: at('19:00:22'), invocation, state: 'FAILED' }],
    backupRows: [row('19:00:20', 'qms_daily_cos_operation=FAIL stage=verifier_fixed_get name=TimeoutError'),
      row('19:00:21', manifestMarker('pending', 'pending'))],
    publishRows: [{ ...row('19:05:00.501', `qms_standby_manifest_publish=PASS snapshot=${snapshot}`), at: Date.parse(repairedAt) + 501 }],
    pointer: { manifest, publishedAt: repairedAt }, readPending: () => approved,
  });
  assert.deepEqual(report.publications, [{ ...publication, publishedAt: repairedAt }]);
  assert.deepEqual(report.attempt, { planDate: '2026-12-06', state: 'RUNNING' });
});

test('a snapshot taken after the trigger remains recoverable until its own 48 hour expiry', () => {
  const laterSnapshot = snapshot.replace('T190000Z', 'T190010Z');
  const laterManifest = { ...manifest, Key: manifest.Key.replace(snapshot, laterSnapshot) };
  const timerNow = { ...timer, LastTriggerUSec: 'Sun 2026-12-06 19:00:00.000000 UTC' };
  const recoveredAt = '2026-12-06T19:00:04.000Z';
  const input = { timer: timerNow, now: Date.parse(recoveredAt) + 1000,
    backupRuns: [{ at: at('19:00:00.200'), invocation, state: 'STARTED' }, { at: at('19:00:22'), invocation, state: 'FAILED' }],
    backupRows: [row('19:00:20', 'qms_daily_cos_operation=FAIL stage=verifier_fixed_get name=TimeoutError'),
      row('19:00:21', manifestMarker('pending', 'pending').replace(snapshot, laterSnapshot))],
    publishRows: [{ ...row('19:00:04', `qms_standby_manifest_publish=PASS snapshot=${laterSnapshot}`), at: Date.parse(recoveredAt) + 500 }],
    pointer: { manifest: laterManifest, publishedAt: recoveredAt }, readPending: () => laterManifest, readApproved: () => laterManifest,
  };
  assert.deepEqual(primary(input).publications, [{ ...publication, snapshot: laterSnapshot, publishedAt: recoveredAt }]);
  assert.equal(primary({ ...input, now: Date.parse('2026-12-06T19:00:10Z') }).published, undefined);
});

test('an operator-confirmed legacy recovery credits only the original pending version, even after timer rollover', () => {
  const manual = 'b'.repeat(32);
  const backupRuns = [{ at: at('19:00:00.200'), invocation, state: 'STARTED' },
    { at: at('19:00:22'), invocation, state: 'FAILED' },
    { at: at('20:10:00'), invocation: manual, state: 'STARTED' }];
  const backupRows = [row('19:00:20', 'qms_daily_cos_operation=FAIL stage=verifier_fixed_get name=TimeoutError'),
    row('19:00:21', manifestMarker('pending', 'pending')),
    row('20:10:05', 'qms_daily_cos_operation=FAIL stage=writer_part_1', manual)];
  const confirmation = row('20:20:00', `qms_backup_recovery=CONFIRMED origin=scheduled snapshot=${snapshot}`);
  const input = { triggerRows: [], backupRows, backupRuns, recoveryRows: [confirmation], readPending: () => approved,
    backup: { ...backup('failed', 'exit-code'), RefuseManualStart: 'no', InvocationID: manual,
      ExecMainStartTimestamp: 'Fri 2026-12-04 20:10:00.000000 UTC' } };
  const current = primary(input);
  assert.deepEqual(current.published, publication);
  assert.deepEqual(current.attempt, { planDate: '2026-12-05', state: 'FAILED', stage: 'verifier_fixed_get' });
  assert.deepEqual(primary({ ...input, now: now + 86400000, timer: {
    ...timer, LastTriggerUSec: 'Sat 2026-12-05 19:00:00.000000 UTC',
  } }).publications, [publication]);
  for (const changes of [
    { recoveryRows: [] }, { recoveryRows: [{ ...confirmation, message: `${confirmation.message}.other` }] },
    { publishRows: [] }, { readPending: () => ({ ...approved, VersionId: 'other' }) },
    { readApproved: () => ({ ...approved, sha256: 'b'.repeat(64) }) },
    { backupRuns: backupRuns.slice(1) },
    { backupRuns: [...backupRuns, { at: at('19:00:45'), invocation: manual, state: 'STARTED' }] },
    { backupRows: [backupRows[0], { ...backupRows[1], invocation: manual }, backupRows[2]] },
  ]) assert.equal(primary({ ...input, ...changes }).published, undefined);
});

test('a later manual failure does not taint an automatically verified scheduled backup', () => {
  const manual = 'b'.repeat(32);
  const backupRuns = [{ at: at('19:00:00.105'), invocation, state: 'STARTED' },
    { at: at('19:00:30'), invocation, state: 'SUCCEEDED' },
    { at: at('20:10:00.020'), invocation: manual, state: 'STARTED' }];
  const report = primary({ backup: { ...backup('failed', 'exit-code'), InvocationID: manual,
    ExecMainStartTimestamp: 'Fri 2026-12-04 20:10:00.000000 UTC' }, backupRuns,
    backupRows: [row('19:00:29', backupPass), row('19:00:29.010', manifestMarker('cos', 'backup')),
      row('20:10:10', 'qms_daily_cos_operation=FAIL stage=writer_part_2', manual)] });
  assert.deepEqual(report.published, publication);
  assert.equal(report.attempt, undefined);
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
    { backupRuns: [{ at: at('19:00:07'), invocation: '1'.repeat(32), state: 'FAILED' }] },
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
  assert.deepEqual(failures, [{ at: at('20:30:00'), invocation: failedInvocation, state: 'FAILED' }]);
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

test('historical backup lifecycle requires trusted PID 1 records with a valid invocation', () => {
  const service = 'qms-pg-backup.service';
  const record = { UNIT: service, _PID: '1', _UID: '0', INVOCATION_ID: invocation,
    JOB_TYPE: 'start', MESSAGE_ID: '7d4958e842da4a758f6c1cdc7b36dcc5', __REALTIME_TIMESTAMP: String(at('19:00:00.101') * 1000) };
  const parse = raw => parseJournal(JSON.stringify(raw), service, true);
  assert.deepEqual(parse(record), [{ at: at('19:00:00.101'), invocation, state: 'STARTED' }]);
  assert.deepEqual(parse({ ...record, JOB_TYPE: undefined, MESSAGE_ID: '7ad2d189f7e94e70a38c781354912448' }),
    [{ at: at('19:00:00.101'), invocation, state: 'SUCCEEDED' }]);
  for (const mismatch of [{ _PID: '192' }, { _UID: '7' }, { UNIT: 'unrelated.service' }, { JOB_TYPE: 'restart' },
    { INVOCATION_ID: '0'.repeat(32) }, { INVOCATION_ID: [invocation] }, { INVOCATION_ID: undefined, _SYSTEMD_INVOCATION_ID: invocation }]) {
    assert.deepEqual(parse({ ...record, ...mismatch }), []);
  }
});

const syncUnit = 'qms-pg-standby-sync.service';
const journalLine = (time, message, id, unit = syncUnit) => JSON.stringify({
  _SYSTEMD_UNIT: unit, _SYSTEMD_INVOCATION_ID: id, __REALTIME_TIMESTAMP: String(at(time) * 1000), MESSAGE: message,
});

test('one unattributed repeat publication cannot interrupt a verified publication or credit its own PASS', t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const pass = `qms_standby_manifest_publish=PASS snapshot=${snapshot}`;
  const missing = journalLine('20:12:58', pass);
  const valid = journalLine('20:05:02', pass, invocation);
  const parse = (...lines) => parseJournal(lines.join('\n'), syncUnit);
  assert.deepEqual(primary({ publishRows: parse(missing, valid) }), primary());
  const isolated = parse(missing);
  assert.equal(primary({ publishRows: isolated }).published, undefined);
  const failed = journalLine('20:08:00', 'qms_standby_publish=FAIL stage=compare_pointer', invocation);
  const prior = primary({ publishRows: parse(failed, missing) });
  assert.equal(prior.attempt?.state, 'FAILED');
  const next = primary({ now: now + 900000, prior, publishRows: isolated });
  assert.deepEqual(next.attempt, prior.attempt);
  assert.equal(next.published, undefined);
  const invalid = [null, '', '0'.repeat(32), 'private-value', [invocation]];
  assert.deepEqual(parse(...invalid.map(id => journalLine('20:12:58', pass, id))), []);
  assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [1, 1, 1, 5].map(count =>
    [`qms_backup_monitoring_journal=IGNORED source=sync reason=invalid_invocation count=${count}`]));
});

test('unattributed service messages cannot prove scheduled execution or standby verification', () => {
  const unit = 'qms-pg-backup.service';
  const entry = journalLine('19:00:00.150', 'qms_daily_backup_entry=scheduled-v1', undefined, unit);
  assert.equal(primary({ triggerRows: parseJournal(entry, unit) }).published, undefined);
  const success = journalLine('20:24:00', `qms_standby_backup_sync=PASS snapshot=${snapshot} action=unchanged`);
  const failed = journalLine('20:22:00', 'qms_standby_pull=FAIL stage=fixed_version_get', invocation);
  const report = standby({ syncRows: parseJournal(failed + '\n' + success, syncUnit) });
  assert.equal(report.check, undefined);
  assert.equal(report.pullFailed, true);
  const clean = standby({ sync: pullService('success', '20:23:00'), syncRows: parseJournal(success, syncUnit) });
  assert.equal(clean.pullFailed, false);
  assert.equal(clean.check, undefined);
});

test('collector exit reports a controlled failure stage without echoing input', () => {
  const { status, stderr } = require('node:child_process').spawnSync(process.execPath,
    [require.resolve('./backup-monitoring-collector.cjs'), 'private-input'], { encoding: 'utf8' });
  assert.equal(status, 1);
  assert.equal(stderr.trim(), 'qms_backup_monitoring=FAIL stage=preflight reason=validation');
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
