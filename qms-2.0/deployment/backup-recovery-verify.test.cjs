const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const { prepare, verifyFixed, normalizeHeaders } = require('./backup-recovery-verify.cjs');

const snapshot = 'qms-postgres-20261204T190000Z-21b98f6b-7386-460d-931c-770e36ff3251.pgdump.gpg';
const directory = '/opt/qms2/qms-pg-backup-manifests';
const database = 'qms_cutover_692391a7f720463a98bc41c8663562be';
const now = Date.parse('2026-12-05T01:00:00Z');
const ciphertext = Buffer.from('synthetic ciphertext');
const pending = {
  Bucket: 'qms-db-backups-1342681680',
  Key: `qms-production/postgres/daily/${snapshot}`,
  VersionId: 'exact/version+1=',
  bytes: ciphertext.length,
  sha256: createHash('sha256').update(ciphertext).digest('hex'),
  recoveryKeyFingerprint: 'BEED604CA9AEA46ED65DCCE40A4BFCC4680F700A',
  recordedAt: '2026-12-04T19:01:00.000Z',
  parts: 1,
};
const invocation = 'a'.repeat(32);
const message = (MESSAGE, id = invocation) => ({ MESSAGE, _SYSTEMD_INVOCATION_ID: id });
const pendingMarker = message(`qms_daily_pending_manifest=${directory}/${snapshot}.pending.json`);
const failure = message('qms_daily_cos_operation=FAIL stage=verifier_fixed_get name=TimeoutError code=none');
const success = message(`qms_daily_production_backup=PASS database=${database} fixed_version_sha256=PASS sse_cos_aes256=PASS writer_read_denied=PASS verifier_write_denied=PASS retry_revision=part-v1`);
const approvedMarker = message(`qms_daily_backup_manifest=${directory}/${snapshot}.cos.json`);
const journal = [failure, pendingMarker].map(entry => JSON.stringify(entry)).join('\n');
const input = { snapshot, now, journal, manifest: pending, mode: 'reverify-publish' };

test('selects only the original pending object after a recoverable failure in its invocation', () => {
  assert.deepEqual(prepare(input), { ...pending, sourceDatabase: database });
  for (const entries of [
    [message(failure.MESSAGE, 'b'.repeat(32)), pendingMarker],
    [message('qms_daily_cos_operation=FAIL stage=writer_complete'), pendingMarker],
    [failure, pendingMarker, pendingMarker],
    [failure, pendingMarker, success],
  ]) assert.throws(() => prepare({ ...input, journal: entries.map(entry => JSON.stringify(entry)).join('\n') }));
});

test('rejects out-of-scope, stale, unsafe or structurally invalid snapshot inputs', () => {
  for (const manifest of [
    { ...pending, Bucket: 'other' }, { ...pending, VersionId: 'null' }, { ...pending, VersionId: 123 },
    { ...pending, Key: 'qms-production/postgres/daily/other' }, { ...pending, bytes: 1e13 },
    { ...pending, recoveryKeyFingerprint: 'wrong' }, { ...pending, sourceDatabase: 'other' },
    { ...pending, recordedAt: '2026-12-04T18:00:00.000Z' }, { ...pending, sha256: 'bad' },
  ]) assert.throws(() => prepare({ ...input, manifest }));
  assert.throws(() => prepare({ ...input, now: now + 48 * 60 * 60 * 1000 }));
  assert.throws(() => prepare({ ...input, snapshot: '../' + snapshot }));
  assert.throws(() => prepare({ ...input, snapshot: snapshot.replace('1204', '1131') }));
});

test('publish-only requires matching private proof or original service verification, never a bare approved file', () => {
  const proof = prepare(input);
  assert.deepEqual(prepare({ ...input, mode: 'publish-only', proof }), proof);
  assert.throws(() => prepare({ ...input, mode: 'publish-only' }));
  assert.throws(() => prepare({ ...input, mode: 'publish-only', proof: { ...proof, VersionId: 'different' } }));
  const approved = { ...input, mode: 'publish-approved' };
  assert.throws(() => prepare(approved));
  assert.deepEqual(prepare({ ...approved, journal: [success, approvedMarker].map(entry => JSON.stringify(entry)).join('\n') }), proof);
});

const accessDenied = () => Object.assign(new Error('private detail'), { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } });
const replyFor = (overrides = {}) => ({
  VersionId: pending.VersionId, ContentLength: pending.bytes, ServerSideEncryption: 'AES256',
  Body: Readable.from([ciphertext.subarray(0, 3), ciphertext.subarray(3)]), ...overrides,
});

test('streams exact version and does both existing CAM checks only after ciphertext passes', async () => {
  const calls = [];
  await verifyFixed(pending, {
    get: async (actor, args, signal) => {
      assert.ok(signal instanceof AbortSignal);
      calls.push(actor);
      assert.deepEqual(args, { Bucket: pending.Bucket, Key: pending.Key, VersionId: pending.VersionId });
      if (actor === 'writer') throw accessDenied();
      return replyFor();
    },
    putProbe: async (args, signal) => {
      assert.ok(signal instanceof AbortSignal);
      calls.push('verifier-put');
      assert.equal(args.Bucket, pending.Bucket);
      assert.match(args.Key, /^qms-production\/postgres\/daily\/_probe\/[a-f0-9-]{36}\.unexpected-write$/);
      assert.equal(args.Body.toString(), 'QMS synthetic permission probe\n');
      throw accessDenied();
    },
  });
  assert.deepEqual(calls, ['verifier', 'writer', 'verifier-put']);
});

test('rejects wrong version, SSE, length, streamed size and digest before CAM checks', async () => {
  for (const overrides of [
    { VersionId: 'latest' }, { ServerSideEncryption: 'aws:kms' }, { ContentLength: pending.bytes + 1 },
    { Body: Readable.from([Buffer.alloc(pending.bytes + 1)]) }, { Body: Readable.from([Buffer.alloc(1)]) },
    { Body: Readable.from([Buffer.alloc(pending.bytes)]) },
  ]) {
    const reply = replyFor(overrides);
    const actors = [];
    await assert.rejects(verifyFixed(pending, {
      get: async actor => { actors.push(actor); return reply; },
      putProbe: async () => { actors.push('put'); },
    }));
    assert.deepEqual(actors, ['verifier']);
    assert.equal(reply.Body.destroyed, true);
  }
});

test('requires explicit COS AccessDenied, not unexpected success or unrelated errors', async () => {
  const get = async actor => { if (actor === 'writer') throw accessDenied(); return replyFor(); };
  for (const putProbe of [async () => ({}), async () => { throw Object.assign(accessDenied(), { name: 'SignatureDoesNotMatch' }); }]) {
    await assert.rejects(verifyFixed(pending, { get, putProbe }), { message: 'verifier_put_denied' });
  }
  const unexpected = replyFor();
  await assert.rejects(verifyFixed(pending, {
    get: async actor => actor === 'writer' ? unexpected : replyFor(), putProbe: assert.fail,
  }), { message: 'writer_get_denied' });
  assert.equal(unexpected.Body.destroyed, true);
});

test('maps COS headers and fails closed on conflicting compatible headers', () => {
  const response = { statusCode: 200, headers: { 'x-cos-version-id': 'xyz', 'x-cos-server-side-encryption': 'AES256' } };
  normalizeHeaders(response);
  assert.equal(response.headers['x-amz-version-id'], 'xyz');
  assert.equal(response.headers['x-amz-server-side-encryption'], 'AES256');
  response.headers['x-amz-version-id'] = 'other';
  response.body = Readable.from([]);
  assert.throws(() => normalizeHeaders(response));
  assert.equal(response.body.destroyed, true);
});
