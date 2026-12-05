const { createHash, randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');

const Bucket = 'qms-db-backups-1342681680';
const prefix = 'qms-production/postgres/daily/';
const database = 'qms_cutover_692391a7f720463a98bc41c8663562be';
const directory = '/opt/qms2/qms-pg-backup-manifests';
const fingerprint = 'BEED604CA9AEA46ED65DCCE40A4BFCC4680F700A';
const partBytes = 16 * 1024 * 1024;
const maxRunTime = 2 * 60 * 60 * 1000;
const freshFor = 48 * 60 * 60 * 1000;

class RecoveryFailure extends Error {}

function requireCheck(condition, stage) {
  if (!condition) throw new RecoveryFailure(stage);
}

function checkOriginalRun(journal, snapshot, approved) {
  const stage = 'original_evidence';
  requireCheck(Buffer.byteLength(journal) <= 131072, stage);
  const rows = journal.trim().split('\n').map(line => JSON.parse(line));
  requireCheck(rows.length < 128, stage);
  const marker = approved ? `qms_daily_backup_manifest=${directory}/${snapshot}.cos.json`
    : `qms_daily_pending_manifest=${directory}/${snapshot}.pending.json`;
  const markers = rows.filter(row => row?.MESSAGE === marker);
  const id = markers[0]?._SYSTEMD_INVOCATION_ID;
  requireCheck(markers.length === 1 && typeof id === 'string' && /^[a-f0-9]{32}$/.test(id), stage);
  const messages = rows.filter(row => row?._SYSTEMD_INVOCATION_ID === id && typeof row.MESSAGE === 'string');
  const successes = messages.filter(row => row.MESSAGE.startsWith('qms_daily_production_backup=PASS'));
  const failures = messages.filter(row => row.MESSAGE.startsWith('qms_daily_cos_operation=FAIL '));
  if (approved) {
    const proof = `qms_daily_production_backup=PASS database=${database} fixed_version_sha256=PASS sse_cos_aes256=PASS writer_read_denied=PASS verifier_write_denied=PASS`;
    requireCheck(failures.length === 0 && successes.length === 1 &&
      (successes[0].MESSAGE === proof || successes[0].MESSAGE.startsWith(`${proof} `)) &&
      rows.indexOf(successes[0]) < rows.indexOf(markers[0]), stage);
  } else {
    requireCheck(successes.length === 0 && failures.length === 1 &&
      /^qms_daily_cos_operation=FAIL stage=(verifier_fixed_get|writer_get_denied|verifier_put_denied)( |$)/.test(failures[0].MESSAGE) &&
      rows.indexOf(failures[0]) < rows.indexOf(markers[0]), stage);
  }
}

function prepare({ mode, snapshot, manifest, journal, proof, now = Date.now() }) {
  const stage = 'manifest';
  const match = /^qms-postgres-([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.pgdump\.gpg$/.exec(snapshot);
  requireCheck(match && ['reverify-publish', 'publish-only', 'publish-approved'].includes(mode), stage);
  const [, year, month, day, hour, minute, second] = match;
  const iso = `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
  const started = Date.parse(iso);
  const recorded = Date.parse(manifest?.recordedAt);
  requireCheck(Number.isFinite(started) && new Date(started).toISOString() === iso &&
    started <= now && now - started < freshFor && recorded >= started && recorded < started + maxRunTime &&
    recorded <= now && new Date(recorded).toISOString() === manifest.recordedAt, stage);
  const { Key, VersionId, bytes, sha256, recoveryKeyFingerprint, recordedAt, parts, sourceDatabase } = manifest;
  requireCheck(manifest.Bucket === Bucket && Key === prefix + snapshot &&
    (sourceDatabase === undefined || sourceDatabase === database) && recoveryKeyFingerprint === fingerprint &&
    typeof VersionId === 'string' && /^[A-Za-z0-9_+=/-]{1,256}$/.test(VersionId) && VersionId !== 'null' &&
    Number.isSafeInteger(bytes) && bytes > 0 && bytes <= partBytes * 10000 && parts === Math.ceil(bytes / partBytes) &&
    typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256), stage);
  const candidate = { Bucket, Key, VersionId, bytes, sha256, recoveryKeyFingerprint, recordedAt, parts, sourceDatabase: database };
  checkOriginalRun(journal, snapshot, mode === 'publish-approved');
  if (mode === 'publish-only') requireCheck(JSON.stringify(proof) === JSON.stringify(candidate), 'local_proof');
  return candidate;
}

async function expectDenied(operation, stage) {
  try { await operation(); } catch (error) {
    if (error?.$metadata?.httpStatusCode === 403 && error?.name === 'AccessDenied') return;
  }
  throw new RecoveryFailure(stage);
}

async function verifyFixed({ Key, VersionId, bytes, sha256 }, { get, putProbe }) {
  const fixed = { Bucket, Key, VersionId };
  const signal = AbortSignal.timeout(20 * 60 * 1000);
  const stage = 'verifier_fixed_get';
  try {
    const reply = await get('verifier', fixed, signal);
    const stop = () => reply.Body?.destroy();
    signal.addEventListener('abort', stop, { once: true });
    try {
      requireCheck(!signal.aborted && reply.VersionId === VersionId && reply.ServerSideEncryption === 'AES256' &&
        reply.ContentLength === bytes, stage);
      const hash = createHash('sha256');
      let received = 0;
      for await (const chunk of reply.Body) {
        received += chunk.length;
        requireCheck(received <= bytes, stage);
        hash.update(chunk);
      }
      requireCheck(!signal.aborted && received === bytes && hash.digest('hex') === sha256, stage);
    } finally { signal.removeEventListener('abort', stop); stop(); }
  } catch { throw new RecoveryFailure(stage); }

  await expectDenied(async () => {
    const reply = await get('writer', fixed, AbortSignal.timeout(60000));
    reply.Body?.destroy();
  }, 'writer_get_denied');
  const Body = Buffer.from('QMS synthetic permission probe\n');
  await expectDenied(() => putProbe({ Bucket, Key: `${prefix}_probe/${randomUUID()}.unexpected-write`,
    Body, ContentLength: Body.length }, AbortSignal.timeout(60000)), 'verifier_put_denied');
}

function normalizeHeaders(response) {
  if (response?.statusCode !== 200 || !response.headers) return;
  for (const field of ['version-id', 'server-side-encryption']) {
    const native = response.headers[`x-cos-${field}`]?.trim();
    const compatible = response.headers[`x-amz-${field}`]?.trim();
    if (native && native !== 'null') {
      if (compatible && compatible !== 'null' && compatible !== native) {
        response.body?.destroy?.();
        throw new RecoveryFailure('cos_headers');
      }
      response.headers[`x-amz-${field}`] = native;
    }
  }
}

function client(S3Client, accessKeyId, secretAccessKey) {
  const instance = new S3Client({ region: 'ap-shanghai', endpoint: 'https://cos.ap-shanghai.myqcloud.com',
    maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId, secretAccessKey } });
  instance.middlewareStack.addRelativeTo(next => async args => {
    const result = await next(args);
    normalizeHeaders(result.response);
    return result;
  }, { name: 'qmsRecoveryCosHeaders', relation: 'after', toMiddleware: 'deserializerMiddleware' });
  return instance;
}

async function main() {
  const [mode, snapshot] = process.argv.slice(2);
  const candidate = prepare({ mode, snapshot, manifest: JSON.parse(readFileSync('/manifest.json', 'utf8')),
    journal: readFileSync('/original.jsonl', 'utf8'),
    proof: mode === 'publish-only' ? JSON.parse(readFileSync('/proof.json', 'utf8')) : undefined });
  if (mode === 'reverify-publish') {
    const { S3Client, GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');
    const credentials = readFileSync(0, 'utf8').split('\n');
    if (credentials.at(-1) === '') credentials.pop();
    const [writerId, writerKey, verifierId, verifierKey] = credentials;
    requireCheck(credentials.length === 4 && credentials.every(line => /^[!-~]{1,256}$/.test(line)) &&
      writerId !== verifierId, 'credentials');
    const writer = client(S3Client, writerId, writerKey);
    const verifier = client(S3Client, verifierId, verifierKey);
    try {
      await verifyFixed(candidate, {
        get: (actor, args, signal) => (actor === 'writer' ? writer : verifier).send(new GetObjectCommand(args), { abortSignal: signal }),
        putProbe: (args, signal) => verifier.send(new PutObjectCommand(args), { abortSignal: signal }),
      });
    } finally { writer.destroy(); verifier.destroy(); }
  }
  process.stdout.write(JSON.stringify(candidate) + '\n');
}

if (require.main === module) main().catch(error => {
  process.stdout.write(error instanceof RecoveryFailure ? error.message : 'validation');
  process.exitCode = 1;
});

module.exports = { prepare, verifyFixed, normalizeHeaders };
