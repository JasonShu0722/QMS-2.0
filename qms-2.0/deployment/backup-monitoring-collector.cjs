'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const { execFileSync } = require('node:child_process');
const { S3Client, GetObjectCommand, PutObjectCommand } = require('@aws-sdk/client-s3');

const bucket = 'qms-db-backups-1342681680';
const prefix = 'qms-production/postgres/daily/';
const sourceDatabase = 'qms_cutover_692391a7f720463a98bc41c8663562be';
const fingerprint = 'BEED604CA9AEA46ED65DCCE40A4BFCC4680F700A';
const manifestsDir = '/opt/qms2/qms-pg-backup-manifests';
const cacheDir = '/opt/qms2/qms-pg-standby-cache';
const backupUnit = 'qms-pg-backup.service';
const syncUnit = 'qms-pg-standby-sync.service';
const recoveryIdentifier = 'qms-backup-recovery';
const recoveryProofDir = '/var/lib/qms-backup-recovery';
const maxJson = 4096;
const maxRows = 512;
const maxPublications = 15;
const partBytes = 16 * 1024 * 1024;
const minute = 60_000;
const day = 1440 * minute;
const historyDays = 12;
const snapshotPattern = /^qms-postgres-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.pgdump\.gpg$/;
const invocationPattern = /^(?!0{32}$)[a-f0-9]{32}$/;
const backupPass = `qms_daily_production_backup=PASS database=${sourceDatabase} fixed_version_sha256=PASS sse_cos_aes256=PASS writer_read_denied=PASS verifier_write_denied=PASS retry_revision=part-v1`;
const backupStages = new Set('preflight database_target backup_lock postgres_preflight public_key_encrypt cam_credentials encrypted_export cos_operation manifest initialize bucket_versioning writer_abort writer_upload writer_complete verifier_fixed_get writer_get_denied verifier_put_denied'.split(' '));
const publishStages = new Set('preflight approved_database source_manifest local_image cos_sync credentials compare_pointer publish_pointer readback_pointer'.split(' '));
const retryableStages = new Set(['verifier_fixed_get', 'writer_get_denied', 'verifier_put_denied']);
const iso = value => new Date(value).toISOString();
const planDate = value => iso(value + 300 * minute).slice(0, 10);
const roundStart = value => Date.parse(`${value}T03:00:00+08:00`);
const versionOk = value => typeof value === 'string' && value !== 'null' && /^[A-Za-z0-9_+=/-]{1,256}$/.test(value);
const present = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function utc(value) {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match) return NaN;
  const normalized = `${match[1]}.${(match[2] ?? '').padEnd(3, '0')}Z`;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) && iso(parsed) === normalized ? parsed : NaN;
}

function systemdTime(value) {
  const match = typeof value === 'string' && /^\w{3} (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))? UTC$/.exec(value);
  return match ? utc(`${match[1]}T${match[2]}.${(match[3] ?? '').padEnd(3, '0').slice(0, 3)}Z`) : NaN;
}

function snapshotTime(value) {
  const match = typeof value === 'string' && snapshotPattern.exec(value);
  return match ? utc(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`) : NaN;
}

function manifestIdentity(value, now, withSource = true) {
  assert.ok(present(value) && value.Bucket === bucket && typeof value.Key === 'string' &&
    value.Key.startsWith(prefix) && (!withSource || value.sourceDatabase === sourceDatabase));
  const snapshot = value.Key.slice(prefix.length);
  const stamp = snapshotTime(snapshot);
  const recorded = utc(value.recordedAt);
  assert.ok(stamp <= recorded && recorded <= now && versionOk(value.VersionId) &&
    Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= partBytes * 10000 &&
    value.parts === Math.ceil(value.bytes / partBytes) && typeof value.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(value.sha256) && value.recoveryKeyFingerprint === fingerprint);
  return { snapshot, versionId: value.VersionId };
}

function scheduledRun(backup, timer, backupRows, now) {
  assert.equal(backup.LoadState, 'loaded');
  assert.equal(timer.LoadState, 'loaded');
  const trigger = systemdTime(timer.LastTriggerUSec);
  if (!Number.isFinite(trigger)) return;
  const date = planDate(trigger);
  const started = systemdTime(backup.ExecMainStartTimestamp);
  if (!(trigger - roundStart(date) <= minute && trigger <= started && started <= now && started - trigger <= minute)) return;
  const observed = backupRows.filter(row => row.at >= trigger && row.at <= now);
  if (new Set(observed.map(row => row.invocation)).size > 1) return;
  const rows = observed.filter(row => row.at >= started &&
    (!invocationPattern.test(backup.InvocationID) || row.invocation === backup.InvocationID));
  return { date, started, rows };
}

function history(prior, now) {
  if (prior === undefined) return [];
  const publications = prior?.publications ?? [];
  assert.ok(present(prior) && prior.schemaVersion === 1 && prior.role === 'primary' &&
    utc(prior.sampledAt) <= now && Array.isArray(publications) && publications.length <= maxPublications);
  const firstDate = planDate(now - (historyDays - 1) * day);
  const identities = new Set();
  return publications.filter(item => {
    assert.ok(present(item) && typeof item.planDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.planDate) &&
      Number.isFinite(snapshotTime(item.snapshot)) && versionOk(item.versionId) && !identities.has(`${item.snapshot}:${item.versionId}`) &&
      roundStart(item.planDate) <= snapshotTime(item.snapshot) && snapshotTime(item.snapshot) < roundStart(item.planDate) + day &&
      snapshotTime(item.snapshot) <= utc(item.publishedAt) && utc(item.publishedAt) <= utc(prior.sampledAt));
    identities.add(`${item.snapshot}:${item.versionId}`);
    return item.planDate >= firstDate;
  }).map(({ planDate, snapshot, versionId, publishedAt }) => ({ planDate, snapshot, versionId, publishedAt }));
}

function manifestFromRun(run, evidence, kind, read, now) {
  if (!evidence || !read) return;
  const marker = kind === 'pending' ? 'pending' : 'backup';
  const prefix = `qms_daily_${marker}_manifest=${manifestsDir}/`;
  const suffix = kind === 'pending' ? '.pending.json' : '.cos.json';
  const receipts = run.rows.filter(row => row.at >= evidence.at && row.message.startsWith(prefix) && row.message.endsWith(suffix));
  if (receipts.length !== 1) return;
  const receipt = receipts[0];
  const snapshot = receipt.message.slice(prefix.length, -suffix.length);
  const started = snapshotTime(snapshot);
  if (!(started >= Math.floor(run.started / 1000) * 1000 && started < roundStart(run.date) + day && now - started < 2 * day)) return;
  const value = read(snapshot);
  if (value === undefined) return;
  try {
    const identity = manifestIdentity(value, now, false);
    if (identity.snapshot === snapshot && utc(value.recordedAt) <= receipt.at) return { value, identity, at: receipt.at };
  } catch (error) {
    if (!(error instanceof assert.AssertionError)) throw error;
  }
}

const sameManifest = (left, right) => left && right &&
  ['Key', 'VersionId', 'bytes', 'parts', 'sha256', 'recordedAt', 'recoveryKeyFingerprint'].every(field => left[field] === right[field]);

function addPublications(report, publications, pointerIdentity) {
  if (!publications.length) return;
  const matchesPointer = item => item.snapshot === pointerIdentity?.snapshot && item.versionId === pointerIdentity.versionId;
  publications.sort((left, right) => right.planDate.localeCompare(left.planDate) || utc(right.publishedAt) - utc(left.publishedAt) ||
    snapshotTime(right.snapshot) - snapshotTime(left.snapshot) || Number(matchesPointer(right)) - Number(matchesPointer(left)));
  const latest = matchesPointer(publications[0]) ? publications[0] : undefined;
  if (latest) report.published = latest;
  report.publications = publications;
  while (publications.length > maxPublications || Buffer.byteLength(JSON.stringify(report)) > maxJson) {
    const redundant = publications.findLastIndex((item, index) => item !== latest && publications.slice(0, index).some(other => other.planDate === item.planDate));
    if (redundant >= 0) publications.splice(redundant, 1);
    else {
      const [removed] = publications.splice(publications.findLastIndex(item => item !== latest), 1);
      if (removed.planDate > report.observedFromPlanDate) report.observedFromPlanDate = removed.planDate;
    }
  }
}

function collectPrimary({ now, backup, timer, backupRows, publisher, publishRows, recoveryRows = [], pointer, readApproved, readPending, readProof, prior }) {
  const currentDate = planDate(now);
  const report = { schemaVersion: 1, role: 'primary', sampledAt: iso(now), observedFromPlanDate: currentDate };
  const publications = history(prior, now);
  const observedFrom = prior?.observedFromPlanDate;
  if (observedFrom !== undefined) {
    assert.ok(typeof observedFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(observedFrom) &&
      Number.isFinite(roundStart(observedFrom)) && planDate(roundStart(observedFrom)) === observedFrom && roundStart(observedFrom) <= utc(prior.sampledAt));
    if (now - utc(prior.sampledAt) <= 35 * minute) report.observedFromPlanDate = observedFrom;
  }
  const previousFailure = prior?.attempt;
  if (previousFailure?.state === 'FAILED') {
    const date = previousFailure.planDate;
    assert.ok(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(roundStart(date)) && planDate(roundStart(date)) === date && roundStart(date) <= utc(prior.sampledAt));
    if (date >= planDate(now - 5 * day)) {
      report.attempt = { planDate: date, state: 'FAILED' };
      if (backupStages.has(previousFailure.stage) || publishStages.has(previousFailure.stage)) report.attempt.stage = previousFailure.stage;
    }
  }
  const run = scheduledRun(backup, timer, backupRows, now);
  const pointerIdentity = pointer && manifestIdentity(pointer.manifest, now);
  if (publisher) assert.equal(publisher.LoadState, 'loaded');
  if (pointer) assert.ok(utc(pointer.publishedAt) <= now);
  if (run) {
    const failure = run.rows.findLast(row => /^qms_daily_production_backup=FAIL(?: |$)/.test(row.message));
    const operationFailure = run.rows.findLast(row => /^qms_daily_cos_operation=FAIL(?: |$)/.test(row.message));
    const attempt = (state, log, stages) => {
      report.attempt = { planDate: run.date, state };
      const stage = /(?:^| )stage=([a-z0-9_]+)(?: |$)/.exec(log?.message ?? '')?.[1];
      if (stages.has(stage)) report.attempt.stage = stage;
      else if (stages === backupStages && /^writer_part_[1-9]\d{0,3}$/.test(stage ?? '')) report.attempt.stage = 'writer_upload';
    };
    const running = ['activating', 'active'].includes(backup.ActiveState);
    const failed = backup.ActiveState === 'failed' || Boolean(failure || operationFailure) ||
      (backup.ActiveState === 'inactive' && ['exit-code', 'signal', 'core-dump', 'timeout', 'resources', 'watchdog', 'oom-kill'].includes(backup.Result));
    if (failed) attempt('FAILED', operationFailure ?? failure, backupStages);
    else if (running) attempt('RUNNING', undefined, backupStages);

    const verified = run.rows.findLast(row => row.message === backupPass);
    const pendingMarker = pointerIdentity && `qms_daily_pending_manifest=${manifestsDir}/${pointerIdentity.snapshot}.pending.json`;
    const automatic = !failed && !running && manifestFromRun(run, verified, 'approved', readApproved, now);
    const recovered = failed && run.rows.find(row => row.message === pendingMarker);
    const pending = failed && retryableStages.has(report.attempt.stage) && manifestFromRun(run, operationFailure, 'pending', readPending, now);
    const observed = target => target && (!pointerIdentity || snapshotTime(pointerIdentity.snapshot) < snapshotTime(target.identity.snapshot)) &&
      !publications.some(item => item.snapshot === target.identity.snapshot && item.versionId === target.identity.versionId);
    const current = run.date === currentDate;
    if (current && observed(pending)) {
      const proof = readProof?.(pending.identity.snapshot);
      if (sameManifest(proof, pending.value) && proof.sourceDatabase === sourceDatabase) report.attempt.stage = 'publish';
      report.attempt.snapshot = pending.identity.snapshot;
    }
    if (!failed && !running && verified) {
      const publishFailure = publishRows.findLast(row => row.at >= verified.at && row.at <= now &&
        /^qms_standby_(?:publish|runner)=FAIL(?: |$)/.test(row.message));
      const publishSuccess = publishRows.findLast(row => row.at >= verified.at && row.at <= now &&
        /^qms_standby_manifest_publish=PASS snapshot=/.test(row.message));
      const started = systemdTime(publisher?.ExecMainStartTimestamp);
      const publishing = publisher?.ActiveState === 'activating' && started >= Math.floor(verified.at / 1000) * 1000 && started <= now;
      if (publishFailure && (!publishSuccess || publishFailure.at > publishSuccess.at) && (!publishing || publishFailure.at >= started)) {
        attempt('FAILED', publishFailure, publishStages);
        if (current && observed(automatic)) report.attempt = { planDate: run.date, state: 'FAILED', stage: 'publish', snapshot: automatic.identity.snapshot };
      } else if (publishing && (!pointerIdentity || snapshotTime(pointerIdentity.snapshot) < roundStart(run.date))) {
        attempt('RUNNING', undefined, publishStages);
      } else if (current && observed(automatic) && now >= roundStart(run.date) + 135 * minute) {
        report.attempt = { planDate: run.date, state: 'FAILED', stage: 'publish', snapshot: automatic.identity.snapshot };
      }
    }
    const automaticMatch = automatic && sameManifest(automatic.value, pointer?.manifest);
    if (pointerIdentity && !running && (automaticMatch || recovered)) {
      const published = utc(pointer.publishedAt);
      const stamp = snapshotTime(pointerIdentity.snapshot);
      const publisherReceipt = publishRows.find(row => row.at >= published && row.at <= now &&
        row.message === `qms_standby_manifest_publish=PASS snapshot=${pointerIdentity.snapshot}`);
      const recoveryReceipt = recoveryRows.find(row => row.at >= published && row.at <= now &&
        ['reverify-publish', 'publish-only'].some(mode => row.message === `qms_backup_recovery=PASS mode=${mode} snapshot=${pointerIdentity.snapshot}`));
      if ((publisherReceipt || recoveryReceipt) && stamp >= Math.floor(run.started / 1000) * 1000 && stamp < roundStart(run.date) + day &&
          utc(pointer.manifest.recordedAt) <= published + 999 && published + 999 >= (automaticMatch ? automatic.at : recovered.at)) {
        const legacyApproved = recovered && publisherReceipt && readApproved(pointerIdentity.snapshot);
        const proof = pending && recoveryReceipt && readProof?.(pointerIdentity.snapshot);
        if (automaticMatch || sameManifest(legacyApproved, pointer.manifest) ||
            (proof?.sourceDatabase === sourceDatabase && sameManifest(proof, pending.value) && sameManifest(proof, pointer.manifest))) {
          const priorIndex = publications.findIndex(item => item.snapshot === pointerIdentity.snapshot && item.versionId === pointerIdentity.versionId);
          const candidate = { planDate: run.date, ...pointerIdentity, publishedAt: iso(published) };
          if (priorIndex < 0) publications.push(candidate);
          else if (published < utc(publications[priorIndex].publishedAt)) publications[priorIndex] = candidate;
        }
      }
    }
  }
  addPublications(report, publications, pointerIdentity);
  return report;
}

const pullFailure = /^qms_standby_(?:pull|runner)=FAIL(?: |$)/;
const unitFailureId = 'd9b373ed55a64feb8242e02dbe79a49c';
const unitFailures = new Set('resources protocol timeout exit-code signal core-dump watchdog start-limit-hit oom-kill'.split(' '));
function pullSuccess(message) {
  const match = /^qms_standby_backup_sync=PASS snapshot=(\S+) action=(?:unchanged|downloaded fixed_version_sha256=PASS)$/.exec(message);
  return match && Number.isFinite(snapshotTime(match[1])) ? match[1] : undefined;
}

function collectStandby({ now, syncRows, sync, systemdFailures = [], cache, cacheChangedAt, slotChangedAt, slotBytes }) {
  const report = { schemaVersion: 1, role: 'standby', sampledAt: iso(now) };
  const isRecent = time => time <= now && now - time < 2 * day;
  const isStopped = sync && ['inactive', 'failed'].includes(sync.ActiveState);
  const runningId = !isStopped && sync?.InvocationID;
  const completed = syncRows.filter(row => row.invocation !== runningId && isRecent(row.at));
  const started = systemdTime(sync?.ExecMainStartTimestamp);
  const ended = systemdTime(sync?.ExecMainExitTimestamp);
  const timedRun = isStopped && started <= ended && isRecent(ended);
  const currentRun = row => timedRun && row.at >= started && (invocationPattern.test(sync.InvocationID) ?
    row.invocation === sync.InvocationID : row.at <= ended + 999);
  const failures = systemdFailures.filter(row => row.invocation !== runningId && isRecent(row.at));
  const failedIds = new Set(failures.map(row => row.invocation));
  const knownFailure = timedRun && unitFailures.has(sync.Result);
  const successes = completed.filter(row => pullSuccess(row.message) && !failedIds.has(row.invocation) && !(knownFailure && currentRun(row)));
  const lastFailure = Math.max(knownFailure ? ended : -Infinity, ...failures.map(row => row.at),
    ...completed.filter(row => pullFailure.test(row.message)).map(row => row.at));
  const lastSuccess = successes.at(-1)?.at ?? -Infinity;
  const cleanExit = timedRun && sync.Result === 'success' && !failures.some(currentRun) &&
    !completed.some(row => currentRun(row) && pullFailure.test(row.message));
  const lastCleanCompletion = Math.max(lastSuccess, cleanExit ? ended : -Infinity);
  if (Number.isFinite(Math.max(lastFailure, lastCleanCompletion))) report.pullFailed = lastFailure >= lastCleanCompletion;
  if (cache === undefined) return report;
  assert.ok(present(cache) && ['slot-0', 'slot-1'].includes(cache.slot));
  const identity = manifestIdentity(cache.manifest, now);
  assert.ok(cacheChangedAt <= now && (slotBytes === undefined || slotChangedAt <= now));
  if (slotBytes !== cache.manifest.bytes) {
    report.check = { ...identity, checkedAt: iso(now), result: 'FAILED' };
    return report;
  }
  const receipt = successes.findLast(row => (!cleanExit || row.at >= ended || currentRun(row)) &&
    row.at >= Math.ceil(Math.max(cacheChangedAt, slotChangedAt, utc(cache.manifest.recordedAt))) &&
    pullSuccess(row.message) === identity.snapshot);
  if (receipt) report.check = { ...identity, checkedAt: iso(receipt.at), result: 'VERIFIED' };
  return report;
}

function readSmall(path) {
  let descriptor;
  try { descriptor = fs.openSync(path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  try {
    const stat = fs.fstatSync(descriptor);
    assert.ok(stat.isFile() && stat.size > 0 && stat.size <= maxJson);
    const buffer = Buffer.alloc(maxJson + 1);
    const length = fs.readSync(descriptor, buffer);
    assert.equal(length, stat.size);
    assertSameFile(stat, fs.fstatSync(descriptor));
    return { text: buffer.toString('utf8', 0, length), stat };
  } finally { fs.closeSync(descriptor); }
}

function assertSameFile(first, second) {
  assert.ok(second && ['dev', 'ino', 'size', 'ctimeMs', 'mtimeMs'].every(key => first[key] === second[key]));
}

function readLocalJson(path) {
  const result = readSmall(path);
  return result && { value: JSON.parse(result.text), stat: result.stat };
}

function parseJournal(input, unit, managerFailure = false) {
  const lines = input.trimEnd().split('\n');
  assert.ok(lines.length <= maxRows);
  return lines.filter(Boolean).flatMap(line => {
    const row = JSON.parse(line);
    assert.ok(present(row) && typeof row.__REALTIME_TIMESTAMP === 'string' && /^\d{13,16}$/.test(row.__REALTIME_TIMESTAMP));
    const at = Math.floor(Number(row.__REALTIME_TIMESTAMP) / 1000);
    if (managerFailure) {
      return row.UNIT === unit && row._PID === '1' && row._UID === '0' && row.MESSAGE_ID === unitFailureId &&
        unitFailures.has(row.UNIT_RESULT) && invocationPattern.test(row.INVOCATION_ID) ? [{ at, invocation: row.INVOCATION_ID }] : [];
    }
    assert.ok(typeof row.MESSAGE === 'string' && row.MESSAGE.length <= 768);
    if (unit ? row._SYSTEMD_UNIT !== unit : (row._UID !== '0' || row.SYSLOG_IDENTIFIER !== recoveryIdentifier)) return [];
    if (unit) assert.ok(invocationPattern.test(row._SYSTEMD_INVOCATION_ID));
    return [{ at, message: row.MESSAGE, invocation: row._SYSTEMD_INVOCATION_ID }];
  }).sort((left, right) => left.at - right.at);
}

function systemCommand(file, args, maxBuffer) {
  return execFileSync(file, args, { encoding: 'utf8', timeout: 8000, maxBuffer, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', TZ: 'UTC', SYSTEMD_COLORS: '0' } });
}

function journal(unit, now, grep) {
  const managerFailure = grep === undefined;
  const fields = managerFailure ? 'UNIT,_PID,_UID,MESSAGE_ID,UNIT_RESULT,INVOCATION_ID' :
    unit ? 'MESSAGE,_SYSTEMD_UNIT,_SYSTEMD_INVOCATION_ID' : 'MESSAGE,_UID,SYSLOG_IDENTIFIER';
  const filter = managerFailure ? [`UNIT=${unit}`, '_PID=1', '_UID=0', `MESSAGE_ID=${unitFailureId}`] :
    ['--grep', grep, ...(unit ? [`_SYSTEMD_UNIT=${unit}`] : ['_UID=0', `SYSLOG_IDENTIFIER=${recoveryIdentifier}`])];
  try {
    return parseJournal(systemCommand('/usr/bin/journalctl', ['--no-pager', '--quiet', '--output=json',
      `--output-fields=${fields}`, '--since', `@${Math.floor((now - 2 * day) / 1000)}`,
      '--lines', String(maxRows + 1), ...filter], 512 * 1024), unit, managerFailure);
  } catch (error) {
    if (error.status === 1 && error.stdout === '' && error.stderr === '') return [];
    throw error;
  }
}

function show(unit, properties) {
  const output = systemCommand('/usr/bin/systemctl', ['show', '--no-pager', '--property', properties.join(','), unit], 4096);
  const parsed = Object.fromEntries(output.trimEnd().split('\n').map(line => line.split('=')));
  assert.ok(properties.every(property => Object.hasOwn(parsed, property)));
  return parsed;
}

async function readPointer(client) {
  const abortSignal = AbortSignal.timeout(12_000);
  let response;
  try {
    response = await client.send(new GetObjectCommand({ Bucket: bucket, Key: `${prefix}_standby/jason-latest.json` }), { abortSignal });
  } catch (error) { if (error?.$metadata?.httpStatusCode === 404 && error.name === 'NoSuchKey') return; throw error; }
  const stop = () => response.Body?.destroy();
  abortSignal.addEventListener('abort', stop, { once: true });
  try {
    assert.ok(!abortSignal.aborted && response.ServerSideEncryption === 'AES256' && versionOk(response.VersionId) &&
      Number.isInteger(response.ContentLength) && response.ContentLength > 0 && response.ContentLength <= maxJson &&
      response.LastModified instanceof Date && Number.isFinite(response.LastModified.getTime()));
    const body = Buffer.alloc(response.ContentLength);
    let length = 0;
    for await (const chunk of response.Body.iterator({ destroyOnReturn: true })) {
      assert.ok(!abortSignal.aborted && length + chunk.length <= body.length);
      body.set(chunk, length);
      length += chunk.length;
    }
    assert.equal(length, body.length);
    return { manifest: JSON.parse(body.toString('utf8')), publishedAt: response.LastModified.toISOString() };
  } finally { abortSignal.removeEventListener('abort', stop); stop(); }
}

async function putReport(client, report) {
  assert.ok(report.role === 'primary' || report.role === 'standby');
  const Body = JSON.stringify(report);
  const ContentLength = Buffer.byteLength(Body);
  assert.ok(ContentLength <= maxJson);
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: `${prefix}_monitor/${report.role}.json`,
    Body, ContentLength, ContentType: 'application/json', ServerSideEncryption: 'AES256' }), { abortSignal: AbortSignal.timeout(12_000) });
}

function cosClient() {
  const credentials = readSmall(join(process.env.CREDENTIALS_DIRECTORY, 'monitor-cos'))?.text.trimEnd().split('\n');
  assert.ok(credentials?.length === 2 && credentials.every(value => /^[!-~]{1,256}$/.test(value)));
  const [accessKeyId, secretAccessKey] = credentials;
  const client = new S3Client({ region: 'ap-shanghai', endpoint: 'https://cos.ap-shanghai.myqcloud.com', maxAttempts: 2,
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', credentials: { accessKeyId, secretAccessKey } });
  client.middlewareStack.addRelativeTo(next => async args => {
    const result = await next(args);
    const response = result.response;
    try {
      if (response?.statusCode === 200) for (const field of ['version-id', 'server-side-encryption']) {
        const native = response.headers[`x-cos-${field}`]?.trim();
        const compatible = response.headers[`x-amz-${field}`]?.trim();
        if (native && native !== 'null') {
          assert.ok(!compatible || compatible === 'null' || compatible === native);
          response.headers[`x-amz-${field}`] = native;
        }
      }
    } catch (error) { response.body?.destroy?.(); throw error; }
    return result;
  }, { name: 'backupMonitorCosHeaders', relation: 'after', toMiddleware: 'deserializerMiddleware' });
  return client;
}

function saveHistory(path, report) {
  const pending = `${path}.pending`;
  fs.rmSync(pending, { force: true });
  try {
    fs.writeFileSync(pending, JSON.stringify(report), { mode: 0o600, flag: 'wx' });
    fs.renameSync(pending, path);
  } finally { fs.rmSync(pending, { force: true }); }
}

async function main() {
  const role = process.argv[2];
  assert.ok(process.argv.length === 3 && ['primary', 'standby'].includes(role) && process.platform === 'linux');
  const host = systemCommand('/usr/bin/hostname', ['-s'], 256).trim();
  assert.equal(host, role === 'primary' ? 'Jason' : 'VM-4-6-opencloudos');
  const client = cosClient();
  try {
    let report;
    if (role === 'primary') {
      const historyPath = join(process.env.STATE_DIRECTORY, 'primary.json');
      const pointer = await readPointer(client);
      const now = Date.now();
      const backupProperties = ['LoadState', 'ActiveState', 'Result', 'ExecMainStartTimestamp', 'InvocationID'];
      const backup = show(backupUnit, backupProperties);
      const timer = show('qms-pg-backup.timer', ['LoadState', 'LastTriggerUSec']);
      const publisher = show(syncUnit, ['LoadState', 'ActiveState', 'ExecMainStartTimestamp']);
      const backupRows = journal(backupUnit, now, '^qms_daily_(production_backup|cos_operation|backup_manifest|pending_manifest)=');
      assert.deepEqual(show(backupUnit, backupProperties), backup);
      assert.equal(show('qms-pg-backup.timer', ['LoadState', 'LastTriggerUSec']).LastTriggerUSec, timer.LastTriggerUSec);
      report = collectPrimary({ now, backup, timer, backupRows, publisher,
        publishRows: journal(syncUnit, now, '^qms_standby_(manifest_publish|publish|runner)='), pointer,
        recoveryRows: journal(null, now, '^qms_backup_recovery=PASS '),
        readApproved: snapshot => readLocalJson(join(manifestsDir, `${snapshot}.cos.json`))?.value,
        readPending: snapshot => readLocalJson(join(manifestsDir, `${snapshot}.pending.json`))?.value,
        readProof: snapshot => readLocalJson(join(recoveryProofDir, `${snapshot}.verified.json`))?.value,
        prior: readLocalJson(historyPath)?.value });
      const { planDate: failedDate, stage } = report.attempt ?? {};
      const failed = report.attempt?.state === 'FAILED';
      saveHistory(historyPath, { ...report, attempt: failed ? { planDate: failedDate, state: 'FAILED', stage } : undefined });
    } else {
      const syncProperties = ['LoadState', 'ActiveState', 'InvocationID', 'Result', 'ExecMainStartTimestamp', 'ExecMainExitTimestamp'];
      const sync = show(syncUnit, syncProperties);
      assert.equal(sync.LoadState, 'loaded');
      const inFlight = ['activating', 'active', 'deactivating', 'reloading'].includes(sync.ActiveState);
      if (inFlight) assert.ok(invocationPattern.test(sync.InvocationID));
      const path = join(cacheDir, 'current.json');
      const current = readLocalJson(path);
      assert.ok(!current || ['slot-0', 'slot-1'].includes(current.value?.slot));
      const slotPath = current && join(cacheDir, `${current.value.slot}.gpg`);
      const slot = slotPath && fs.lstatSync(slotPath, { throwIfNoEntry: false });
      const now = Date.now();
      const syncRows = journal(syncUnit, now, '^qms_standby_(backup_sync|pull|runner)=');
      const systemdFailures = journal(syncUnit, now);
      assert.deepEqual(show(syncUnit, syncProperties), sync);
      if (current) assertSameFile(current.stat, fs.lstatSync(path));
      const currentSlot = slotPath && fs.lstatSync(slotPath, { throwIfNoEntry: false });
      if (slot) assertSameFile(slot, currentSlot);
      else assert.equal(currentSlot, slot);
      report = collectStandby({ now, syncRows, sync, systemdFailures, cache: current?.value,
        cacheChangedAt: current && Math.max(current.stat.ctimeMs, current.stat.mtimeMs),
        slotChangedAt: slot && Math.max(slot.ctimeMs, slot.mtimeMs), slotBytes: slot?.isFile() ? slot.size : undefined });
    }
    await putReport(client, report);
    console.log(`qms_backup_monitoring=PASS role=${role}`);
  } finally { client.destroy(); }
}

if (require.main === module) main().catch(() => {
  console.error('qms_backup_monitoring=FAIL');
  process.exitCode = 1;
});

module.exports = { collectPrimary, collectStandby, parseJournal, putReport, readPointer, readLocalJson };
