'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');

const runner = join(__dirname, 'backup-monitoring-alerts.cjs');
const afterDeadline = new Date('2026-12-04T21:20:00Z');
const beforeDeadline = new Date('2026-12-04T21:14:59Z');
const planDate = '2026-12-05';
const snapshot = 'qms-postgres-20261204T190100Z-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.pgdump.gpg';
const publication = { planDate, snapshot, versionId: 'fixed-v1', publishedAt: '2026-12-04T20:50:00Z' };
const check = { snapshot, versionId: 'fixed-v1', checkedAt: '2026-12-04T21:10:00Z', result: 'VERIFIED' };
const available = (role, fields, sampledAt = '2026-12-04T21:12:00Z') => ({ source: 'AVAILABLE',
  raw: { schemaVersion: 1, role, sampledAt, ...fields } });
const primary = fields => available('primary', fields);
const standby = fields => available('standby', fields);
const failed = available('primary', { attempt: { planDate, state: 'FAILED', stage: 'verifier_fixed_get' } }, '2026-12-04T20:46:00Z');
const published = primary({ published: publication });
const verified = standby({ check });
const reasons = result => result.alerts.map(alert => [alert.site, alert.reason]);

test('uses Beijing plan rounds and separately alerts explicit failures and the deadline', async () => {
  const { observe } = require(runner);
  assert.deepEqual(reasons(await observe(failed, standby({}), beforeDeadline)), [['primary', 'PRIMARY_FAILED']]);
  assert.deepEqual(reasons(await observe(failed, standby({}), afterDeadline)), [
    ['primary', 'PRIMARY_FAILED'], ['primary', 'PRIMARY_OVERDUE'],
  ]);
  const atRollover = new Date('2026-12-05T19:00:00Z');
  assert.equal((await observe(failed, verified, atRollover)).planDate, '2026-12-06');
  assert.equal((await observe(failed, verified, new Date(atRollover - 1))).planDate, planDate);
});

test('distinguishes unavailable evidence from operational failure on each site', async () => {
  const { observe } = require(runner);
  for (const source of ['MISSING', 'DENIED', 'UNAVAILABLE', 'INVALID']) {
    const result = await observe({ source }, { source }, afterDeadline);
    assert.deepEqual(result.sites, {
      primary: { source, status: 'UNKNOWN' }, standby: { source, status: 'UNKNOWN' },
    });
    assert.deepEqual(reasons(result), [['primary', `REPORT_${source}`], ['standby', `REPORT_${source}`]]);
  }
  const result = await observe(failed, available('standby', { check }, '2026-12-04T20:40:00Z'), afterDeadline);
  assert.equal(result.sites.standby.source, 'INVALID');
  const stale = await observe(published, available('standby', {}, '2026-12-04T20:44:59Z'), afterDeadline);
  assert.equal(stale.sites.standby.source, 'STALE');
  assert.ok(!reasons(stale).some(([, reason]) => reason === 'STANDBY_OVERDUE'));
  const exact = await observe(published, available('standby', {}, '2026-12-04T20:45:00Z'), afterDeadline);
  assert.equal(exact.sites.standby.source, 'AVAILABLE');
  assert.deepEqual(reasons(exact), [['standby', 'STANDBY_OVERDUE']]);
  const future = await observe(available('primary', {}, '2026-12-04T21:20:01Z'), verified, afterDeadline);
  assert.equal(future.sites.primary.source, 'INVALID');
});

test('requires a fresh exact fixed-version receipt at or after publication', async () => {
  const { observe } = require(runner);
  const wrongVersion = standby({ check: { ...check, versionId: 'other' } });
  assert.deepEqual(reasons(await observe(published, wrongVersion, afterDeadline)), [['standby', 'STANDBY_BEHIND']]);
  const earlyReceipt = standby({ check: { ...check, checkedAt: '2026-12-04T20:49:59Z' } });
  assert.deepEqual(reasons(await observe(published, earlyReceipt, afterDeadline)), [['standby', 'STANDBY_OVERDUE']]);
  const staleReceipt = standby({ check: { ...check, checkedAt: '2026-12-04T20:44:59Z' } });
  assert.deepEqual(reasons(await observe(published, staleReceipt, afterDeadline)), [['standby', 'CHECK_STALE']]);
  const invalidReceipt = standby({ check: { ...check, versionId: 'null' } });
  assert.deepEqual(reasons(await observe(published, invalidReceipt, afterDeadline)), [['standby', 'REPORT_INVALID']]);
  const wrongDate = primary({ published: { ...publication, snapshot: snapshot.replace('20261204', '20261203') } });
  assert.deepEqual(reasons(await observe(wrongDate, verified, afterDeadline)), [['primary', 'REPORT_INVALID']]);
  const slotFailure = standby({ check: { ...check, result: 'FAILED' } });
  assert.deepEqual(reasons(await observe(failed, slotFailure, beforeDeadline)), [
    ['primary', 'PRIMARY_FAILED'], ['standby', 'STANDBY_CHECK_FAILED'],
  ]);
  const healthy = await observe(published, verified, afterDeadline);
  assert.equal(healthy.complete, true);
  assert.deepEqual(healthy.alerts, []);
  assert.doesNotMatch(JSON.stringify(healthy), /fixed-v1|pgdump|verifier_fixed_get/);
});

test('accepts collector retention coverage and distinguishes explicit pull failure from missing evidence', async () => {
  const { observe } = require(runner);
  const coverage = primary({ published: publication, observedFromPlanDate: planDate });
  const pullFailed = standby({ pullFailed: true });
  assert.deepEqual(reasons(await observe(coverage, pullFailed, beforeDeadline)), [['standby', 'STANDBY_PULL_FAILED']]);
  assert.deepEqual(reasons(await observe({ source: 'UNAVAILABLE' }, pullFailed, beforeDeadline)), [
    ['primary', 'REPORT_UNAVAILABLE'], ['standby', 'STANDBY_PULL_FAILED'],
  ]);
  for (const raw of [standby({ pullFailed: 'true' }), available('standby', { pullFailed: true }, '2026-12-04T20:44:59Z')]) {
    const result = await observe(coverage, raw, afterDeadline);
    assert.equal(result.sites.standby.status, 'UNKNOWN');
    assert.equal(result.complete, false);
    assert.ok(!reasons(result).some(([, reason]) => reason === 'STANDBY_PULL_FAILED'));
  }
  assert.equal((await observe(coverage, standby({ check, pullFailed: true }), afterDeadline)).complete, false);
  assert.equal((await observe(coverage, standby({ check, pullFailed: false }), afterDeadline)).complete, true);
});

test('retries unacknowledged offers, dedupes durable receipts, and only recovers delivered alerts', async () => {
  const { observe, offers, acknowledge } = require(runner);
  const directory = mkdtempSync(join(tmpdir(), 'qms-backup-alerts-'));
  const path = join(directory, 'receipts.sqlite');
  try {
    const failure = await observe(failed, standby({}), afterDeadline);
    const healthy = await observe(published, verified, afterDeadline);
    const first = offers(path, failure);
    assert.deepEqual(first.map(event => event.id), [
      `primary:${planDate}:ALERT:PRIMARY_FAILED`, `primary:${planDate}:ALERT:PRIMARY_OVERDUE`,
    ]);
    assert.deepEqual(offers(path, failure), first);
    assert.deepEqual(offers(path, healthy), []);
    assert.throws(() => acknowledge(path, `standby:${planDate}:ALERT:REPORT_INVALID`));
    const ack = spawnSync(process.execPath, [runner, 'ack', first[0].id], {
      env: { ...process.env, STATE_DIRECTORY: directory }, encoding: 'utf8',
    });
    assert.equal(ack.status, 0, ack.stderr);
    assert.deepEqual(JSON.parse(ack.stdout), { schemaVersion: 1, acknowledged: first[0].id });
    acknowledge(path, first[0].id);
    assert.deepEqual(offers(path, failure), [first[1]]);
    const unknown = await observe({ source: 'DENIED' }, verified, afterDeadline);
    assert.ok(offers(path, unknown).every(event => event.kind === 'ALERT'));
    const standbyLost = await observe(published, { source: 'UNAVAILABLE' }, afterDeadline);
    assert.equal(standbyLost.complete, false);
    assert.ok(offers(path, standbyLost).every(event => event.kind === 'ALERT'));
    const mismatch = await observe(published, standby({ check: { ...check, versionId: 'other' } }), afterDeadline);
    assert.ok(offers(path, mismatch).every(event => event.kind === 'ALERT'));
    const recovery = offers(path, healthy);
    assert.deepEqual(recovery, [{ id: `primary:${planDate}:RECOVERY:PRIMARY_FAILED`, kind: 'RECOVERY',
      site: 'primary', planDate, reason: 'PRIMARY_FAILED' }]);
    assert.deepEqual(offers(path, healthy), recovery);
    acknowledge(path, recovery[0].id);
    assert.deepEqual(offers(path, healthy), []);
    const tomorrow = { ...healthy, planDate: '2026-12-06' };
    assert.deepEqual(offers(path, tomorrow), []);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('does not recover with a receipt older than the last observed standby failure', async () => {
  const { observe, offers, acknowledge } = require(runner);
  const directory = mkdtempSync(join(tmpdir(), 'qms-backup-alerts-'));
  const path = join(directory, 'receipts.sqlite');
  try {
    const slotFailure = standby({ check: { ...check, checkedAt: '2026-12-04T21:11:00Z', result: 'FAILED' } });
    const [event] = offers(path, await observe(published, slotFailure, afterDeadline));
    acknowledge(path, event.id);
    assert.deepEqual(offers(path, await observe(published, verified, afterDeadline)), []);
    const later = standby({ check: { ...check, checkedAt: '2026-12-04T21:12:00Z' } });
    assert.equal(offers(path, await observe(published, later, afterDeadline))[0].kind, 'RECOVERY');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('GET is fixed-key, bounded, UTF-8 strict and classifies COS failures without exposing errors', async () => {
  const { readReport } = require(runner);
  const payload = Buffer.from(JSON.stringify(published.raw));
  const client = { send: async (command, options) => {
    assert.deepEqual(command.input, { Bucket: 'disposable', Key: 'qms-production/postgres/daily/_monitor/primary.json' });
    assert.ok(options.abortSignal instanceof AbortSignal);
    return { Body: Readable.from([payload]), ContentLength: payload.length };
  } };
  assert.deepEqual(await readReport(client, 'disposable', 'primary'), published);
  for (const [status, name, source] of [[404, 'NoSuchKey', 'MISSING'], [404, 'NoSuchBucket', 'UNAVAILABLE'],
    [403, 'AccessDenied', 'DENIED'], [500, 'InternalError', 'UNAVAILABLE']]) {
    const bad = { send: async () => { throw Object.assign(new Error('do not print'), { name, $metadata: { httpStatusCode: status } }); } };
    assert.deepEqual(await readReport(bad, 'disposable', 'standby'), { source });
  }
  for (const [body, length, source] of [[Buffer.alloc(4097), 4097, 'INVALID'], [payload, 1, 'INVALID'],
    [payload, payload.length + 1, 'UNAVAILABLE'], [Buffer.from([0xff]), 1, 'INVALID']]) {
    const stream = Readable.from([body]);
    const bad = { send: async () => ({ Body: stream, ContentLength: length }) };
    assert.deepEqual(await readReport(bad, 'disposable', 'standby'), { source });
    assert.ok(stream.destroyed);
  }
  const stall = new Readable({ read() {} });
  const alive = setTimeout(() => {}, 2000);
  try {
    const slow = { send: async () => ({ Body: stall, ContentLength: 50 }) };
    assert.deepEqual(await readReport(slow, 'disposable', 'standby', 15), { source: 'UNAVAILABLE' });
    assert.ok(stall.destroyed);
  } finally { clearTimeout(alive); }
});
