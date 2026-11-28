import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const source = (await readFile(new URL('../deployment/deploy.sh', import.meta.url), 'utf8')).replaceAll('\r', '');
const workflow = await readFile(new URL('../../.github/workflows/qms-2-deploy.yml', import.meta.url), 'utf8');
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const posix = (path) => path.replaceAll('\\', '/').replace(/^([a-z]):/i, (_, drive) => `/${drive.toLowerCase()}`);
const sha = 'a'.repeat(40);
const previous = 'b'.repeat(40);

async function deploy(context, scenario = '') {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(join(temp, 'qms-deploy-flow-'));
  context.after(async () => {
    assert.equal(await realpath(directory), directory);
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await writeFile(join(directory, 'deployed-sha'), `${scenario === 'same-sha' ? sha : previous}\n`);
  if (scenario === 'pending') await writeFile(join(directory, 'migration-started-sha'), `${sha}\n`);
  const root = posix(directory);
  const checkpointStart = source.indexOf('# Migration backup checkpoint:');
  const checkpointEnd = source.indexOf('# End migration backup checkpoint');
  assert.ok(checkpointStart > 0 && checkpointEnd > checkpointStart);
  const wrapper = `set -- ${sha}
export PATH="$PATH"
flock() { return 0; }
git() {
  case "$*" in
    *branch*) printf 'main\\n' ;;
    *fetch*)
      printf 'git %s\nssh %s\n' "$*" "\${GIT_SSH_COMMAND:-}" >> '${root}/trace'
      case "$*" in
        *https://github.com*) [[ "$SCENARIO" != fallback && "$SCENARIO" != legacy-fallback && "$SCENARIO" != fetch-failed ]] ;;
        *) [[ "$SCENARIO" != fetch-failed ]] ;;
      esac ;;
    *remote*get-url*) printf 'git@github.com:JasonShu0722/QMS-2.0.git\n' ;;
    *config*core.sshCommand*)
      [[ "$SCENARIO" == legacy-fallback ]] || return 1
      printf 'ssh -i /root/.ssh/legacy-repo -o StrictHostKeyChecking=accept-new\n' ;;
    *status*|*merge*|*show*) : ;;
    *'rev-parse HEAD') printf '%s\n' "$([[ "$SCENARIO" == ahead ]] && printf '${previous}' || printf '${sha}')" ;;
    *rev-parse*) printf '${sha}\\n' ;;
    *) return 40 ;;
  esac
}
docker() {
  printf 'docker %s\\n' "$*" >> '${root}/trace'
  case "$*" in
    *' config --environment')
      case "$SCENARIO" in
        wrong-site) printf 'QMS_PUBLIC_BASE_URL=https://qms.bigshuaibee.cn\n' ;;
        missing-site) : ;;
        *) printf 'QMS_PUBLIC_BASE_URL=https://qms.ics-quality.com\n' ;;
      esac ;;
    'info '*) printf '${root}\\n' ;;
    'inspect '*State.StartedAt*) printf 'running|time\\n' ;;
    'image inspect --format '*) printf 'sha256:previous\\n' ;;
    'inspect '*'.Image'*)
      if [[ "$SCENARIO" == restore && ! -f '${root}/restored' ]]; then
        printf 'sha256:other|running|healthy\\n'
      else
        printf 'sha256:previous|running|healthy\\n'
      fi ;;
    'logs '*) printf 'QMS_WORKER_READY\\n' ;;
    *' ps -q '*) printf 'fixture\\n' ;;
    *' up '*'--pull never'*) touch '${root}/restored' ;;
    *' run '*migrate*) [[ "$SCENARIO" != migrate ]] ;;
    *) : ;;
  esac
}
df() { printf 'Available\\n%s\\n' "$([[ "$SCENARIO" == disk ]] && printf 100 || printf 99999999999)"; }
curl() {
  printf 'curl %s\n' "$*" >> '${root}/trace'
  if [[ "$SCENARIO" == health ]]; then printf 503; else printf 200; fi
}
bash() {
  printf 'cleanup %s\\n' "$*" >> '${root}/trace'
  [[ $(cat '${root}/deployed-sha') == '${sha}' ]] || return 65
  [[ "$SCENARIO" != cleanup ]] || return 73
}
${(source.slice(0, checkpointStart) + '[[ "$SCENARIO" != backup && "$SCENARIO" != pending && "$SCENARIO" != restore ]]\n' + source.slice(checkpointEnd))
    .replaceAll('/opt/qms2', root)
    .replace('cd "$app"', ':')
    .replace('test -f "$env_file"', ':')}
`;
  const result = spawnSync(bash, ['-s'], { input: wrapper, env: { ...process.env, SCENARIO: scenario, QMS_DEPLOY_TARGET: ['fallback', 'wrong-site', 'missing-site'].includes(scenario) ? 'main' : 'legacy' }, encoding: 'utf8', timeout: 30000 });
  const marker = (await readFile(join(directory, 'deployed-sha'), 'utf8')).trim();
  const pending = await readFile(join(directory, 'migration-started-sha'), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const trace = await readFile(join(directory, 'trace'), 'utf8');
  return { result, marker, pending: pending.trim(), trace };
}

test('each host deploys independently with its own credential names', () => {
  assert.match(workflow, /fail-fast: false/);
  assert.match(workflow, /group: qms-2-production-\$\{\{ matrix\.target \}\}/);
  assert.match(workflow, /target: legacy/);
  assert.match(workflow, /target: main/);
  for (const name of ['HOST', 'SSH_KEY', 'KNOWN_HOSTS']) {
    assert.match(workflow, new RegExp(`QMS_DEPLOY_${name}\\b`));
    assert.match(workflow, new RegExp(`QMS_DEPLOY_${name}_MAIN\\b`));
  }
});

test('fetches a fresh ref at both checkpoints with HTTPS first and probes the target host', async (context) => {
  const legacy = await deploy(context);
  assert.equal(legacy.result.status, 0, legacy.result.stderr);
  assert.deepEqual(legacy.trace.match(/^git .*fetch .*https:\/\/github\.com.*:refs\/remotes\/origin\/main$/gm)?.length, 2);
  assert.match(legacy.trace, /https:\/\/qms\.bigshuaibee\.cn\/login/);
  const legacyFallback = await deploy(context, 'legacy-fallback');
  assert.equal(legacyFallback.result.status, 0, legacyFallback.result.stderr);
  assert.match(legacyFallback.trace, /^ssh ssh -o BatchMode=yes -o StrictHostKeyChecking=yes .* -i \/root\/\.ssh\/legacy-repo -o StrictHostKeyChecking=accept-new$/m);

  const main = await deploy(context, 'fallback');
  assert.equal(main.result.status, 0, main.result.stderr);
  const transports = main.trace.split('\n').filter(line => line.startsWith('git ')).map(line => line.includes('https://github.com') ? 'https' : 'ssh');
  assert.deepEqual(transports, ['https', 'ssh', 'https', 'ssh']);
  assert.equal(main.trace.match(/^ssh .*StrictHostKeyChecking=yes.*-i \/root\/\.ssh\/qms-repo-main -o IdentitiesOnly=yes$/gm)?.length, 2);
  assert.match(main.trace, /https:\/\/qms\.ics-quality\.com\/login/);
  assert.doesNotMatch(main.trace, /qms\.bigshuaibee\.cn/);

  const failed = await deploy(context, 'fetch-failed');
  assert.notEqual(failed.result.status, 0);
  assert.equal(failed.marker, previous);
  assert.doesNotMatch(failed.trace, /docker /);
});

test('main rejects a missing or mismatched public URL before building or migrating', async (context) => {
  for (const scenario of ['wrong-site', 'missing-site']) {
    const { result, marker, trace } = await deploy(context, scenario);
    assert.notEqual(result.status, 0);
    assert.equal(marker, previous);
    assert.match(result.stderr, /QMS_PUBLIC_BASE_URL.*https:\/\/qms\.ics-quality\.com/);
    assert.doesNotMatch(trace, / build | migrate /);
  }
});

test('does not build a clean checkout whose local HEAD differs from the validated SHA', async (context) => {
  const { result, marker, trace } = await deploy(context, 'ahead');
  assert.notEqual(result.status, 0);
  assert.equal(marker, previous);
  assert.doesNotMatch(trace, /docker .* build /);
});

test('successful deployment and cleanup warning both retain the healthy SHA and exit successfully', async (context) => {
  for (const scenario of ['', 'cleanup']) {
    const { result, marker, pending, trace } = await deploy(context, scenario);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(marker, sha);
    assert.equal(pending, '');
    assert.match(trace, /cleanup .*deploy-cleanup\.sh --lock-held\n/);
    assert.match(result.stdout, /Deployment successful:/);
    if (scenario) assert.match(result.stderr, /cleanup failed/i);
  }
});

test('low disk aborts before building, migrating or pruning', async (context) => {
  const { result, marker, trace } = await deploy(context, 'disk');
  assert.notEqual(result.status, 0);
  assert.equal(marker, previous);
  assert.doesNotMatch(trace, / build | migrate /);
  assert.match(trace, /cleanup .*deploy-cleanup\.sh --lock-held/);
  assert.match(result.stderr, /Insufficient deployment disk space/);
});

test('retrying the current successful SHA never rebuilds its rollback tags', async (context) => {
  const { result, marker, pending, trace } = await deploy(context, 'same-sha');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(marker, sha);
  assert.equal(pending, '');
  assert.doesNotMatch(trace, / build /);
  assert.match(trace, /image inspect qms2-foundation-api:/);
});

test('pre-migration failure preserves a healthy previous application or restores its exact version', async (context) => {
  for (const scenario of ['backup', 'restore']) {
    const { result, marker, pending, trace } = await deploy(context, scenario);
    assert.notEqual(result.status, 0);
    assert.equal(marker, previous);
    assert.equal(pending, '');
    assert.doesNotMatch(trace, / migrate |cleanup/);
    if (scenario === 'backup') {
      assert.doesNotMatch(trace, /--pull never/);
      assert.match(result.stdout, /Previous deployment is still healthy/);
    } else {
      assert.match(trace, / up -d --no-deps --no-build --pull never --wait --wait-timeout 180 api worker web/);
      assert.match(result.stdout, /Previous deployment restored and verified/);
    }
  }
});

for (const scenario of ['migrate', 'health', 'pending']) {
  test(`${scenario} failure preserves the previous successful SHA and blocks automatic rollback and cleanup`, async (context) => {
    const { result, marker, pending, trace } = await deploy(context, scenario);
    assert.notEqual(result.status, 0);
    assert.equal(marker, previous);
    assert.equal(pending, sha);
    assert.match(result.stderr, /Automatic rollback disabled/);
    assert.doesNotMatch(trace, /cleanup|--pull never/);
  });
}
