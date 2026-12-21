import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const source = (await readFile(new URL('../deployment/deploy.sh', import.meta.url), 'utf8')).replaceAll('\r', '');
const workflow = await readFile(new URL('../../.github/workflows/qms-2-deploy.yml', import.meta.url), 'utf8');
const builder = await readFile(new URL('../deployment/deploy-builder.sh', import.meta.url), 'utf8');
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const posix = (path) => path.replaceAll('\\', '/').replace(/^([a-z]):/i, (_, drive) => `/${drive.toLowerCase()}`);
const sha = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const database = `qms_cutover_${'c'.repeat(32)}`;

async function deploy(context, scenario = '') {
  const temp = await realpath(tmpdir());
  const directory = await mkdtemp(join(temp, 'qms-deploy-flow-'));
  context.after(async () => {
    assert.equal(await realpath(directory), directory);
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await writeFile(join(directory, 'deployed-sha'), `${scenario === 'same-sha' ? sha : previous}\n`);
  await writeFile(join(directory, 'trace'), '');
  if (scenario === 'legacy-retagged') {
    await writeFile(join(directory, 'successful-images'), `${sha} sha256:${'1'.padStart(64, '0')} sha256:${'3'.padStart(64, '0')}\n`);
  }
  if (scenario === 'pending') await writeFile(join(directory, 'migration-started-sha'), `${sha}\n`);
  const root = posix(directory);
  const checkpointStart = source.indexOf('# Migration backup checkpoint:');
  const checkpointEnd = source.indexOf('# End migration backup checkpoint');
  assert.ok(checkpointStart > 0 && checkpointEnd > checkpointStart);
  const wrapper = `set -- ${sha}
export PATH="$PATH"
flock() { return 0; }
stat() {
  case "$*" in
    */cdn-assets.env) printf '0:600\n' ;;
    */web-history|*/web-history/assets) printf '0:755\n' ;;
    *) command stat "$@" ;;
  esac
}
systemctl() {
  [[ "$SCENARIO" != unpinned ]] || return 0
  printf 'QMS_BACKUP_DATABASE=${database}\n'
}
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
    'context show') printf 'default\n';;
    'context inspect default '*) printf 'unix:///var/run/docker.sock\n';;
    'buildx inspect '*)
      [[ "$SCENARIO" != unavailable ]] || return 1
      printf 'Name: qms2-deploy\nDriver: docker-container\nNodes:\nName: qms2-deploy0\nEndpoint: default\nStatus: running\n';;
    'buildx create '*) return 1;;
    'container inspect '*buildx_buildkit_qms2-deploy0*) printf 'QMS_DEPLOY_BUILDER=qms2-deploy\n';;
    'image inspect qms2-foundation-api:'*) [[ "$SCENARIO" != legacy-missing ]];;
    'create '*) printf 'candidate\n' ;;
    'cp candidate:'*) printf '<html>candidate</html>\n' > "\${@: -1}" ;;
    'cp fixture:'*) mkdir -p -- "\${@: -1}"; printf 'old bytes\n' > "\${@: -1}/index-oldHash1.js" ;;
    *' config --format json') printf '{}\n' ;;
    *' config --environment')
      case "$SCENARIO" in
        wrong-site) printf 'QMS_PUBLIC_BASE_URL=https://qms.bigshuaibee.cn\n' ;;
        missing-site) : ;;
        *) printf 'QMS_PUBLIC_BASE_URL=https://qms.ics-quality.com\n' ;;
      esac ;;
    'info '*) printf '${root}\\n' ;;
    'inspect '*State.Running*)
      case "$SCENARIO" in
        onboarding-resume|onboarding-wrong-database) printf 'false\n' ;;
        *) printf 'true\n' ;;
      esac ;;
    'inspect '*Config.Env*) printf '[]\n' ;;
    'inspect '*State.Health*) [[ "$SCENARIO" != scanner ]] && printf 'healthy\n' || printf 'unhealthy\n' ;;
    'exec -i fixture node '*) cat >/dev/null; [[ "$SCENARIO" != wrong-database ]] && printf '17|123\n' ;;
    'exec fixture sh '*) printf '17|123\n' ;;
    'inspect '*State.StartedAt*) printf 'running|time\\n' ;;
    'image inspect --format '*qms2-foundation-api:*) printf 'sha256:%064x\n' 1 ;;
    'image inspect --format '*qms2-foundation-web:*) printf 'sha256:%064x\n' 2 ;;
    'inspect '*'.Image'*)
      if [[ "$SCENARIO" == restore && ! -f '${root}/restored' ]]; then
        printf 'sha256:other|running|healthy\\n'
      else
        printf 'sha256:previous|running|healthy\\n'
      fi ;;
    'logs '*) printf 'QMS_WORKER_READY\\n' ;;
    *' ps -q '*|*' ps --all -q '*) printf 'fixture\\n' ;;
    *' up '*'--pull never'*) touch '${root}/restored' ;;
    *' run '*entrypoint*) cat >/dev/null; [[ "$SCENARIO" != onboarding-wrong-database ]] && printf '17|123\n' ;;
    *' exec -T postgres '*_prisma_migrations*)
      [[ "$SCENARIO" == onboarding ]] && printf 't\n' || printf 'f\n' ;;
    *' run '*migrate*) [[ "$SCENARIO" != migrate ]] ;;
    *' build '*) [[ "$SCENARIO" != legacy-build-failed ]] ;;
    *) : ;;
  esac
}
df() {
  case "$SCENARIO" in
    disk) printf 'Available\n10737418239\n';;
    threshold) printf 'Available\n10737418240\n';;
    unreadable) return 1;;
    *) printf 'Available\n21474836480\n';;
  esac
}
curl() {
  printf 'curl %s\n' "$*" >> '${root}/trace'
  if [[ "$SCENARIO" == health ]]; then printf 503
  elif [[ " $* " == *' --write-out '* ]]; then printf 200
  elif [[ "$SCENARIO" == stale-html ]]; then printf '<html>stale</html>\n'
  else printf '<html>candidate</html>\n'; fi
}
bash() {
  printf 'cleanup %s\\n' "$*" >> '${root}/trace'
  [[ "$QMS_DEPLOY_TARGET" == legacy || $(cat '${root}/deployed-sha') == '${sha}' ]] || return 65
  [[ "$SCENARIO" != cleanup ]] || return 73
}
${(source.slice(0, checkpointStart) + '[[ "$SCENARIO" != backup && "$SCENARIO" != pending && "$SCENARIO" != restore ]]\n' + source.slice(checkpointEnd))
    .replace('source deployment/deploy-builder.sh', () => builder.replaceAll('\r', ''))
    .replaceAll('/opt/qms2', root)
    .replace('cd "$app"', ':')
    .replace('test -f "$env_file"', ':')}
`;
  const result = spawnSync(bash, ['-s'], { input: wrapper, env: { ...process.env, SCENARIO: scenario, QMS_DEPLOY_TARGET: scenario.startsWith('legacy') ? 'legacy' : 'main' }, encoding: 'utf8', timeout: 30000 });
  const marker = (await readFile(join(directory, 'deployed-sha'), 'utf8')).trim();
  const pending = await readFile(join(directory, 'migration-started-sha'), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  const trace = await readFile(join(directory, 'trace'), 'utf8');
  const retainedAsset = await readFile(join(directory, 'web-history', 'assets', 'index-oldHash1.js'), 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  const history = await readFile(join(directory, 'successful-images'), 'utf8').catch(e => {
    if (e.code !== 'ENOENT') throw e;
    return '';
  });
  return { result, marker, pending: pending.trim(), trace, retainedAsset, history };
}

test('retains previous origin chunks and refuses to record a release when the public HTML is stale', async (context) => {
  const stale = await deploy(context, 'stale-html');
  assert.notEqual(stale.result.status, 0);
  assert.match(stale.result.stderr, /Production login HTML differs from the selected candidate/);
  assert.equal(stale.retainedAsset, 'old bytes\n');
  assert.equal(stale.marker, previous);
  assert.equal(stale.pending, sha);
  assert.doesNotMatch(stale.trace, /cleanup/);
});

test('each host deploys independently with its own credential names', () => {
  assert.doesNotMatch(workflow, /DEDICATED_BUILDER/);
  assert.deepEqual(workflow.match(/vars\.QMS_\w+/g), ['vars.QMS_DEPLOY_CLEANUP_APPLY']);
  assert.match(workflow, /cleanup_dry_run=1[^]*CLEANUP_APPLY[^]*cleanup_dry_run=0[^]*DRY_RUN=\$cleanup_dry_run/);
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
  const legacy = await deploy(context, 'legacy');
  assert.equal(legacy.result.status, 0, legacy.result.stderr);
  assert.deepEqual(legacy.trace.match(/^git .*fetch .*https:\/\/github\.com.*:refs\/remotes\/origin\/main$/gm)?.length, 2);
  assert.match(legacy.result.stdout, /Standby images prepared:/);
  assert.match(legacy.trace, /build --builder qms2-deploy api[^]*build --builder qms2-deploy web[^]*image inspect qms2-foundation-api:[a-f0-9]+ qms2-foundation-web:[a-f0-9]+[^]*cleanup .*--lock-held/);
  assert.equal(legacy.history, `${sha} sha256:${'1'.padStart(64, '0')} sha256:${'2'.padStart(64, '0')}\n`);
  assert.equal(legacy.marker, previous);
  assert.doesNotMatch(legacy.trace, / up | run | exec |curl/);
  const missing = await deploy(context, 'legacy-missing');
  assert.notEqual(missing.result.status, 0);
  assert.equal(missing.history, '');
  assert.doesNotMatch(missing.trace, /cleanup/);
  const legacyFailure = await deploy(context, 'legacy-build-failed');
  assert.notEqual(legacyFailure.result.status, 0);
  assert.equal(legacyFailure.marker, previous);
  assert.doesNotMatch(legacyFailure.trace, / up | run | exec |cleanup|curl/);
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

test('main requires its pinned live database and never reconciles infrastructure', async (context) => {
  for (const scenario of ['unpinned', 'wrong-database', 'scanner']) {
    const { result, marker, trace } = await deploy(context, scenario);
    assert.notEqual(result.status, 0);
    assert.equal(marker, previous);
    assert.doesNotMatch(trace, / up | run |cleanup/);
  }
  const { result, trace } = await deploy(context);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`database=${database}`));
  assert.doesNotMatch(trace, / up .*postgres/);
  assert.match(trace, / up -d --no-deps --no-build --wait --wait-timeout 180 api worker web/);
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

test('builder outages preserve Compose build and explicitly disable cache cleanup', async (context) => {
  const { result, trace } = await deploy(context, 'unavailable');
  assert.equal(result.status, 0, result.stderr);
  assert.match(trace, /build api[^]*build web/);
  assert.match(result.stderr, /::warning::.*cache cleanup disabled/);
});

test('10 GiB warns, 20 GiB is normal and failed disk probes block builds', async (context) => {
  const warn = await deploy(context, 'threshold');
  assert.equal(warn.result.status, 0, warn.result.stderr);
  assert.match(warn.result.stderr, /::warning::.*20 GiB/);
  const normal = await deploy(context);
  assert.doesNotMatch(normal.result.stderr, /20 GiB/);
  const failed = await deploy(context, 'unreadable');
  assert.notEqual(failed.result.status, 0);
  assert.doesNotMatch(failed.trace, / build | migrate /);
});

test('low disk aborts before building, migrating or pruning', async (context) => {
  const { result, marker, trace } = await deploy(context, 'disk');
  assert.notEqual(result.status, 0);
  assert.equal(marker, previous);
  assert.doesNotMatch(trace, / build | migrate /);
  assert.match(trace, /cleanup .*deploy-cleanup\.sh --lock-held/);
  assert.match(result.stderr, /Insufficient deployment disk space/);
});

test('retagging one of the standby images invalidates a same-SHA retry', async context => {
  const { result, history, trace } = await deploy(context, 'legacy-retagged');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /image IDs changed/);
  assert.equal(history.trim().split('\n').length, 1);
  assert.doesNotMatch(trace, / build |cleanup/);
});

test('retrying the current successful SHA never rebuilds its rollback tags', async (context) => {
  const { result, marker, pending, trace } = await deploy(context, 'same-sha');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(marker, sha);
  assert.equal(pending, '');
  assert.doesNotMatch(trace, / build /);
  assert.match(trace, /image inspect qms2-foundation-api:/);
});

test('pre-migration failure leaves the previous application untouched', async (context) => {
  for (const scenario of ['backup', 'restore']) {
    const { result, marker, pending, trace } = await deploy(context, scenario);
    assert.notEqual(result.status, 0);
    assert.equal(marker, previous);
    assert.equal(pending, '');
    assert.doesNotMatch(trace, / up | migrate |cleanup/);
  }
});

for (const scenario of ['migrate', 'health', 'pending']) {
  test(`${scenario} failure preserves the previous successful SHA and blocks automatic rollback and cleanup`, async (context) => {
    const { result, marker, pending, trace } = await deploy(context, scenario);
    assert.notEqual(result.status, 0);
    assert.equal(marker, previous);
    assert.equal(pending, sha);
    assert.match(result.stderr, scenario === 'pending' ? /Unresolved migration marker/ : /Automatic rollback disabled/);
    if (scenario === 'pending') assert.doesNotMatch(trace, / up | run /);
    assert.doesNotMatch(trace, /cleanup|--pull never/);
  });
}


test('stops the old API before the onboarding migration and resumes without starting it', async (context) => {
  const first = await deploy(context, 'onboarding');
  assert.equal(first.result.status, 0, first.result.stderr);
  assert.match(first.trace, / stop api[^]* migrate deploy[^]* up -d .* api worker web/);
  const resume = await deploy(context, 'onboarding-resume');
  assert.equal(resume.result.status, 0, resume.result.stderr);
  assert.match(resume.trace, / run .*--entrypoint node api[^]* migrate deploy[^]* up -d .* api worker web/);
  assert.doesNotMatch(resume.trace, / stop api|docker exec -i fixture node/);
  const wrongDatabase = await deploy(context, 'onboarding-wrong-database');
  assert.notEqual(wrongDatabase.result.status, 0);
  assert.equal(wrongDatabase.marker, previous);
  assert.doesNotMatch(wrongDatabase.trace, / stop api| migrate deploy| up -d /);
});
