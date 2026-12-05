'use strict';

const assert = require('node:assert/strict');
const { closeSync, constants, fstatSync, openSync, readSync } = require('node:fs');
const { isAbsolute, join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const bucket = 'qms-db-backups-1342681680';
const prefix = 'qms-production/postgres/daily/_monitor/';
const sites = ['primary', 'standby'];
const freshMs = 35 * 60_000;
const maxReportBytes = 4096;

async function readReport(client, reportBucket, site, timeoutMs = 6000) {
  assert.ok(sites.includes(site));
  const { GetObjectCommand } = require('@aws-sdk/client-s3');
  const abortSignal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await client.send(new GetObjectCommand({ Bucket: reportBucket, Key: `${prefix}${site}.json` }), { abortSignal });
  } catch (error) {
    const status = error?.$metadata?.httpStatusCode;
    return { source: status === 404 && error.name === 'NoSuchKey' ? 'MISSING' :
      status === 401 || status === 403 ? 'DENIED' : 'UNAVAILABLE' };
  }
  const { Body, ContentLength } = response;
  const stop = () => Body?.destroy();
  abortSignal.addEventListener('abort', stop, { once: true });
  try {
    if (abortSignal.aborted) return { source: 'UNAVAILABLE' };
    if (!Body || !Number.isSafeInteger(ContentLength) || ContentLength <= 0 || ContentLength > maxReportBytes) {
      return { source: 'INVALID' };
    }
    const bytes = Buffer.alloc(ContentLength);
    let length = 0;
    for await (const chunk of Body) {
      if (length + chunk.length > bytes.length) return { source: 'INVALID' };
      bytes.set(chunk, length);
      length += chunk.length;
    }
    if (abortSignal.aborted || length !== ContentLength) return { source: 'UNAVAILABLE' };
    try { return { source: 'AVAILABLE', raw: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }; }
    catch { return { source: 'INVALID' }; }
  } catch { return { source: 'UNAVAILABLE' }; }
  finally { abortSignal.removeEventListener('abort', stop); stop(); }
}

function parseReport(site, input, now, parseBackupEvidence, timestamp) {
  if (input.source !== 'AVAILABLE') return { source: input.source };
  try {
    const evidence = parseBackupEvidence(site, input.raw);
    const sample = timestamp(evidence.sampledAt);
    assert.ok(sample <= now);
    return now - sample > freshMs ? { source: 'STALE' } : { source: 'AVAILABLE', evidence };
  } catch { return { source: 'INVALID' }; }
}

function observe(primary, standby, at) {
  const { parseBackupEvidence } = require('../apps/api/dist/modules/system-management/backup-monitoring-evidence.js');
  const { evaluateBackupMonitoring, timestamp } = require('../apps/api/dist/modules/system-management/backup-monitoring-status.js');
  const now = at.getTime();
  const main = parseReport('primary', primary, now, parseBackupEvidence, timestamp);
  const replica = parseReport('standby', standby, now, parseBackupEvidence, timestamp);
  const status = evaluateBackupMonitoring({ primary: main.evidence, standby: replica.evidence }, at);
  const alerts = [];
  const add = (site, reason) => alerts.push({ site, reason });
  const primarySource = main.source === 'AVAILABLE' && status.primary === 'UNKNOWN' ? 'INVALID' : main.source;
  if (primarySource !== 'AVAILABLE') add('primary', `REPORT_${primarySource}`);
  else {
    if (status.primary === 'FAILED') add('primary', 'PRIMARY_FAILED');
    if (status.deadlinePassed && status.primary !== 'PUBLISHED') add('primary', 'PRIMARY_OVERDUE');
  }

  let standbyStatus = 'UNKNOWN';
  let standbyFailureAt = null;
  const check = replica.evidence?.check;
  const checkedAt = check ? timestamp(check.checkedAt) : null;
  if (replica.source !== 'AVAILABLE') add('standby', `REPORT_${replica.source}`);
  else if (replica.evidence.pullFailed) {
    standbyStatus = 'FAILED';
    standbyFailureAt = timestamp(replica.evidence.sampledAt);
    add('standby', 'STANDBY_PULL_FAILED');
  } else if (check && now - checkedAt > freshMs) add('standby', 'CHECK_STALE');
  else if (check?.result === 'FAILED') {
    standbyStatus = 'FAILED';
    standbyFailureAt = checkedAt;
    add('standby', 'STANDBY_CHECK_FAILED');
  } else if (status.primary !== 'UNKNOWN') {
    standbyStatus = status.standby;
    if (status.deadlinePassed && status.primary === 'PUBLISHED') {
      if (standbyStatus === 'BEHIND') add('standby', 'STANDBY_BEHIND');
      if (standbyStatus === 'WAITING') add('standby', 'STANDBY_OVERDUE');
    }
  }
  const complete = status.primary === 'PUBLISHED' && standbyStatus === 'SYNCED';
  return { schemaVersion: 1, asOf: at.toISOString(), planDate: status.planDate, deadlinePassed: status.deadlinePassed,
    complete, sites: { primary: { source: primarySource, status: status.primary }, standby: { source: replica.source, status: standbyStatus } },
    alerts, primaryFailureAt: status.primary === 'FAILED' ? timestamp(main.evidence.sampledAt) : null,
    standbyFailureAt, verifiedAt: complete ? checkedAt : null };
}

function withReceipts(path, run) {
  const db = new DatabaseSync(path, { timeout: 5000 });
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS receipt (
      id TEXT PRIMARY KEY, site TEXT NOT NULL, plan_date TEXT NOT NULL, kind TEXT NOT NULL, reason TEXT NOT NULL,
      acknowledged INTEGER NOT NULL DEFAULT 0, failure_at INTEGER NOT NULL DEFAULT 0
    ) STRICT; BEGIN IMMEDIATE;`);
    const result = run(db);
    db.exec('COMMIT');
    return result;
  } finally { db.close(); }
}

function offers(path, observation) {
  return withReceipts(path, db => {
    const { planDate, alerts, primaryFailureAt, standbyFailureAt, verifiedAt } = observation;
    const store = db.prepare(`INSERT INTO receipt (id, site, plan_date, kind, reason, failure_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET failure_at = MAX(receipt.failure_at, excluded.failure_at) RETURNING acknowledged`);
    const offer = ({ site, reason }, kind, failureAt = 0) => {
      const id = `${site}:${planDate}:${kind}:${reason}`;
      if (!store.get(id, site, planDate, kind, reason, failureAt).acknowledged) return { id, kind, site, planDate, reason };
    };
    const events = alerts.map(alert => offer(alert, 'ALERT', (alert.site === 'primary' ? primaryFailureAt : standbyFailureAt) ?? 0));
    if (verifiedAt !== null) {
      const previous = db.prepare('SELECT MAX(failure_at) AS latest FROM receipt WHERE plan_date = ?').get(planDate);
      if (verifiedAt > (previous.latest ?? 0)) {
        for (const incident of db.prepare(`SELECT site, reason FROM receipt WHERE plan_date = ? AND kind = 'ALERT'
          AND acknowledged = 1 ORDER BY site, reason`).all(planDate)) events.push(offer(incident, 'RECOVERY'));
      }
    }
    return events.filter(Boolean);
  });
}

function acknowledge(path, id) {
  assert.ok(typeof id === 'string' && /^(primary|standby):\d{4}-\d{2}-\d{2}:(ALERT|RECOVERY):[A-Z_]{1,40}$/.test(id));
  withReceipts(path, db => assert.equal(db.prepare('UPDATE receipt SET acknowledged = 1 WHERE id = ?').run(id).changes, 1));
}

function readerClient(directory) {
  assert.ok(directory && isAbsolute(directory));
  const descriptor = openSync(join(directory, 'monitor-reader-cos'), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  const bytes = Buffer.alloc(515);
  let length;
  try {
    const stat = fstatSync(descriptor);
    assert.ok(stat.isFile() && stat.size > 0 && stat.size < bytes.length);
    length = readSync(descriptor, bytes);
    assert.equal(length, stat.size);
  } finally { closeSync(descriptor); }
  const keys = bytes.toString('latin1', 0, length).replace(/\n$/, '').split('\n');
  assert.ok(keys.length === 2 && keys.every(key => /^[!-~]{1,256}$/.test(key)));
  const [accessKeyId, secretAccessKey] = keys;
  const { S3Client } = require('@aws-sdk/client-s3');
  return new S3Client({ region: 'ap-shanghai', endpoint: 'https://cos.ap-shanghai.myqcloud.com', maxAttempts: 1,
    responseChecksumValidation: 'WHEN_REQUIRED', credentials: { accessKeyId, secretAccessKey } });
}

async function main(args) {
  process.umask(0o077);
  const directory = process.env.STATE_DIRECTORY;
  assert.ok(directory && isAbsolute(directory));
  const path = join(directory, 'receipts.sqlite');
  if (args[0] === 'ack' && args.length === 2) {
    acknowledge(path, args[1]);
    return { schemaVersion: 1, acknowledged: args[1] };
  }
  assert.deepEqual(args, ['poll']);
  const client = readerClient(process.env.CREDENTIALS_DIRECTORY);
  try {
    const [primary, standby] = await Promise.all(sites.map(site => readReport(client, bucket, site)));
    const observation = observe(primary, standby, new Date());
    const { alerts, primaryFailureAt, standbyFailureAt, verifiedAt, ...summary } = observation;
    return { ...summary, events: offers(path, observation) };
  } finally { client.destroy(); }
}

if (require.main === module) main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(() => {
  console.error('QMS_BACKUP_ALERTS_FAILED');
  process.exitCode = 1;
});

module.exports = { readReport, observe, offers, acknowledge };
