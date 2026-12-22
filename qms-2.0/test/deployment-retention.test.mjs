import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';

const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const posix = (path) => path.replaceAll('\\', '/').replace(/^([a-z]):/i, (_, drive) => `/${drive.toLowerCase()}`);
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const helper = new URL('../deployment/deploy-cleanup.sh', import.meta.url);
const sha = (number) => number.toString(16).padStart(40, '0');
const imageId = (number) => `sha256:${number.toString(16).padStart(64, '0')}`;
const image = (service, number, id = number, index = number, repository = `qms2-foundation-${service}`) =>
  `${repository}|${sha(number)}|${imageId(id)}|2024-01-${String(index).padStart(2, '0')} 00:00:00 +0000 UTC`;
const tag = (service, number) => `qms2-foundation-${service}:${sha(number)}`;
const builder = await readFile(new URL('../deployment/deploy-builder.sh', import.meta.url), 'utf8');
const versions = [1, 2, 3, 4, 5, 6, 7];
const pairs = versions.flatMap(n => [image('api', n), image('web', n, n + 40)]);
const action = { args: ['--lock-held'], inherited: true };

async function fixture(context, { images = pairs, containers = [], success = [2, 3, 4, 5, 6, 7, 1], approved = true, labelsByRef = {} } = {}) {
  assert.ok(existsSync(helper), 'deployment cleanup helper must exist');
  const directory = await mkdtemp(join(tmpdir(), 'qms-retention-'));
  context.after(async () => {
    const resolved = await realpath(directory);
    assert.equal(dirname(resolved), await realpath(tmpdir()));
    assert.match(basename(resolved), /^qms-retention-[a-zA-Z0-9]+$/);
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const root = await realpath(directory);
  const trace = join(root, 'trace');
  const source = (await readFile(helper, 'utf8')).replace('source "$(dirname -- "$0")/deploy-builder.sh"', () => builder).replaceAll('\r', '').replaceAll('/opt/qms2', posix(root));
  const snapshots = join(root, 'migration-backups-v1');
  const keys = join(root, 'migration-backup-keys-v1');
  await mkdir(snapshots, { mode: 0o700 });
  await mkdir(keys, { mode: 0o700 });
  await writeFile(join(root, 'deployed-sha'), `${sha(1)}\n`);
  await writeFile(join(root, 'successful-images'), success.map(n => `${sha(n)} ${imageId(n)} ${imageId(n + 40)}\n`).join(''));
  if (approved) await writeFile(join(root, 'cleanup-approved-v1'), 'a'.repeat(64) + '\n');
  await writeFile(join(snapshots, 'snapshot.old'), 'old');
  await writeFile(join(keys, 'key.old'), 'old');
  const run = async ({ args = [], dry = '0', fault = '', inherited = false } = {}) => {
    await writeFile(trace, '');
    const wrapper = `
trace=${quote(posix(trace))}
root=${quote(posix(root))}
record() { printf '%s\n' "$*" >> "$trace"; }
id() { [[ "$*" == -u ]] && printf '0\n'; }
stat() {
  case "$1 $2" in
    '-c %u') printf '0\n';;
    '-c %a') if [[ -d "\${!#}" ]]; then printf '700\n'; else printf '600\n'; fi;;
    *) command stat "$@";;
  esac
}
flock() {
  record "flock $*"
  [[ "$FAULT" != lock ]] || return 1
  ${process.platform === 'win32' ? ': >&9' : 'command flock "$@"'}
}
docker() {
  record "docker $*"
  case "$*" in
    'info --format '*DockerRootDir*) printf '%s\n' "$root";;
    'container ls '*--all*--quiet*--no-trunc*)
      ${containers.map((_, index) => `printf '%s\n' ${quote(imageId(index + 100).slice(7))}`).join('\n      ') || ':'} ;;
    'container inspect '*'.Image'*'.Config.Image'*)
      [[ "$FAULT" != inspect ]] || return 31
      ${containers.map((line) => `printf '%s\n' ${quote(line)}`).join('\n      ') || ':'} ;;
    'image ls '*)
      ${images.map((line) => `printf '%s\n' ${quote(line.split('|').slice(0, 3).join('|'))}`).join('\n      ') || ':'} ;;
    'image inspect --format '*)
      case "\${!#}" in
        ${images.map(line => {
          const [repo, version, id] = line.split('|');
          const ref = repo === '<none>' ? id : `${repo}:${version}`;
          const service = repo === '<none>' ? 'web' : repo.split('-').pop();
          const labels = labelsByRef[ref] ?? (repo === '<none>' ? [null, null, sha(22), 'web'] : ['qms2-foundation', service, null, null]);
          const details = values => quote([id, repo === '<none>' ? '' : ref, ...values, ''].join('|'));
          // Docker renders a missing map key as <no value> unless the template encodes it explicitly.
          return `${quote(ref)}) if [[ "$4" == *'{{json (index '* ]]; then
            printf '%s\\n' ${details(labels.map(value => JSON.stringify(value)))}
          else
            printf '%s\\n' ${details(labels.map(value => value ?? '<no value>'))}
          fi;;`;
        }).join('\n        ')}
        *) return 76;;
      esac ;;
    'image rm --no-prune '*) [[ "$FAULT" != image ]];;
    'context show') if [[ "$FAULT" == context ]]; then printf 'alternate\n'; else printf 'default\n'; fi;;
    'context inspect default '*'.Endpoints.docker.Host'*) printf 'unix:///var/run/docker.sock\n';;
    'buildx inspect qms2-deploy') printf 'Name: qms2-deploy\nDriver: docker-container\nNodes:\nName: qms2-deploy0\nEndpoint: default\nStatus: running\n';;
    'container inspect '*buildx_buildkit_qms2-deploy0*) [[ "$FAULT" != builder ]] && printf 'QMS_DEPLOY_BUILDER=qms2-deploy\n';;
    'buildx du --help')
      if [[ "$FAULT" == old-* ]]; then printf '  --verbose   Provide a more verbose output\n'; else printf '  --format string  Format the output\n'; fi;;
    'exec buildx_buildkit_qms2-deploy0 buildctl --addr unix:///run/buildkit/buildkitd.sock du --format '*)
      [[ "$FAULT" == old-* ]] || return 66
      if [[ "$FAULT" == old-error ]]; then return 125; fi
      if [[ "$FAULT" == old-invalid ]]; then printf 'cache1|true\nbad|true|false\n'; return 0; fi
      if [[ ! -e "$root/pruned" ]]; then printf 'cache1|true\ncache2|false\n'; fi;;
    'buildx du --builder qms2-deploy '*)
      [[ "$FAULT" != old-* && "$FAULT" != du-error ]] || return 125
      if [[ ! -e "$root/pruned" ]]; then printf 'cache1|true\ncache2|false\n'; fi;;
    'buildx prune --builder qms2-deploy --force --filter id~=^(cache1)$') touch "$root/pruned";;
    *) printf 'Unexpected Docker operation\n' >&2; return 66;;
  esac
}
${inherited ? 'exec 9<>"$root/deploy.lock"\nflock -n 9' : ''}
set -- ${args.map(quote).join(' ')}
${source}
`;
    const result = spawnSync(bash, ['-s'], {
      input: wrapper,
      env: { ...process.env, BUILDX_BUILDER: '', DOCKER_HOST: '', DOCKER_CONTEXT: '', DRY_RUN: dry, QMS_DEPLOY_TARGET: 'main', FAULT: fault },
      encoding: 'utf8', timeout: 30000,
    });
    assert.ifError(result.error);
    return { ...result, calls: (await readFile(trace, 'utf8')).trim().split('\n'), output: result.stdout + result.stderr };
  };
  return { run, root, snapshots, keys };
}

const removed = r => r.calls.filter(c => c.startsWith('docker image rm ')).sort();
const mutations = r => r.calls.filter(c => /\b(?:rm|prune)\b/.test(c));

test('legacy Compose ownership requires absent QMS keys, never blank, partial or conflicting values', async context => {
  const { run } = await fixture(context, { labelsByRef: {
    [tag('web', 2)]: ['qms2-foundation', 'web', '', ''],
    [tag('api', 3)]: ['qms2-foundation', 'api', sha(3), null],
    [tag('web', 3)]: ['qms2-foundation', 'web', '<no value>', '<no value>'],
    [tag('api', 4)]: [null, null, null, null],
    [tag('web', 4)]: [null, null, sha(4), 'web'],
  } });
  const result = await run({ dry: '1' });
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.stdout.split('\n').filter(line => line.startsWith('Candidate image ')).sort(), [
    `Candidate image ${tag('api', 2)} ${imageId(2)}`,
    `Candidate image ${tag('web', 4)} ${imageId(44)}`,
  ]);
  assert.deepEqual(mutations(result), []);
});

test('preview reports rollback versions, candidates and measured disk delta without mutation', async context => {
  const { run } = await fixture(context);
  const result = await run({ dry: '1' });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls[0], 'flock -w 600 9');
  assert.match(result.stdout, /Candidate image qms2-foundation-api:/);
  assert.match(result.stdout, /Candidate cache cache1/);
  assert.match(result.stdout, /net_free_bytes=-?\d+ remaining_bytes=\d+/);
  assert.match(result.stdout, /image_candidates=6 images_removed=0 cache_candidates=1 cache_removed=0/);
  assert.deepEqual(mutations(result), []);
});

test('Buildx 0.27 reads the same reviewed IDs via the dedicated BuildKit socket before and after prune', async context => {
  const { run } = await fixture(context, { approved: false });
  const modern = await run({ dry: '1' });
  const preview = await run({ dry: '1', fault: 'old-client' });
  assert.equal(preview.status, 0, preview.output);
  assert.deepEqual(mutations(preview), []);
  const digest = modern.stdout.match(/review_sha256=([a-f0-9]{64})/)[1];
  assert.ok(preview.stdout.includes('review_sha256=' + digest));
  const result = await run({ args: ['--apply', digest], fault: 'old-client' });
  assert.equal(result.status, 0, result.output);
  assert.equal(result.calls.filter(c => c.startsWith('docker exec buildx_buildkit_qms2-deploy0 buildctl ')).length, 2);
  assert.deepEqual(result.calls.filter(c => c.includes('prune --builder')), ['docker buildx prune --builder qms2-deploy --force --filter id~=^(cache1)$']);
  assert.match(result.stdout, /cache_candidates=1 cache_removed=1/);
});

test('failed or malformed cache inventory cannot authorize a partial first cleanup', async context => {
  const { run, root } = await fixture(context, { approved: false });
  for (const fault of ['old-error', 'old-invalid', 'du-error']) {
    const preview = await run({ dry: '1', fault });
    assert.notEqual(preview.status, 0, preview.output);
    assert.doesNotMatch(preview.stdout, /Candidate cache/);
    const digest = preview.stdout.match(/review_sha256=([a-f0-9]{64})/)[1];
    const first = await run({ args: ['--apply', digest], fault });
    assert.notEqual(first.status, 0);
    assert.deepEqual(mutations(first), []);
    assert.ok(!existsSync(join(root, 'cleanup-approved-v1')));
    if (fault === 'du-error') assert.ok(!first.calls.some(c => c.startsWith('docker exec ')));
  }
});

test('requires the deployment lock, explicit authorization and the first reviewed inventory', async context => {
  const { run } = await fixture(context, { approved: false });
  for (const options of [{}, { args: ['--lock-held'] }, { dry: '1', fault: 'lock' }, { args: ['--apply'] }]) {
    const result = await run(options);
    assert.notEqual(result.status, 0, result.output);
    assert.deepEqual(mutations(result), []);
  }
  const preview = await run(action);
  assert.equal(preview.status, 0, preview.output);
  assert.deepEqual(mutations(preview), []);
  const digest = preview.stdout.match(/review_sha256=([a-f0-9]{64})/)?.[1];
  assert.ok(digest, preview.output);
  const stale = await run({ args: ['--apply', 'f'.repeat(64)] });
  assert.notEqual(stale.status, 0);
  assert.deepEqual(mutations(stale), []);
  const first = await run({ args: ['--apply', digest] });
  assert.equal(first.status, 0, first.output);
  assert.equal(removed(first).length, 6);
  const later = await run(action);
  assert.equal(later.status, 0, later.output);
  assert.equal(removed(later).length, 6);
});

test('bootstrap with reviewed historical SHAs is read-only until exact candidate approval', async context => {
  const { run, root } = await fixture(context, { success: [1], approved: false });
  const file = join(root, 'successful-images');
  const before = await readFile(file, 'utf8');
  const blocked = await run(action);
  assert.match(blocked.stdout, /Pending history .*api.*sha256:/);
  const digest = blocked.stdout.match(/review_sha256=([a-f0-9]{64})/)?.[1];
  const refused = await run({ args: ['--apply', digest] });
  assert.notEqual(refused.status, 0);
  assert.deepEqual(mutations(refused), []);
  const args = ['--verified-history', ...[5, 6, 7].map(sha)];
  const preview = await run({ args, dry: '1' });
  assert.equal(preview.status, 0, preview.output);
  assert.equal(await readFile(file, 'utf8'), before);
  const reviewed = preview.stdout.match(/review_sha256=([a-f0-9]{64})/)?.[1];
  const first = await run({ args: ['--apply', reviewed, ...args] });
  assert.equal(first.status, 0, first.output);
  assert.equal(removed(first).length, 6);
  assert.equal((await readFile(file, 'utf8')).trim().split('\n').length, 4);
  assert.ok(existsSync(join(root, 'cleanup-approved-v1')));
});

test('only confirmed releases count toward rollback, preserving current, stopped, foreign and aliased images', async context => {
  const images = [ ...pairs, image('api', 8, 80), image('api', 9, 90), image('api', 10, 100), image('api', 11, 110),
    image('api', 12, 120, 12, 'other/qms2-foundation-api'), image('web', 13).replace(sha(13), 'latest'),
    image('api', 14).replace(sha(14), `${sha(14)}x`), image('api', 15, 150), image('api', 15, 150, 15, 'maic'),
    `<none>|<none>|${imageId(22)}` ];
  const { run, snapshots, keys } = await fixture(context, { images, success: [5, 6, 7, 4, 3, 2, 1],
    containers: [`${imageId(80)}|${tag('api', 9)}`, `${imageId(100)}|other/stopped:old`] });
  const result = await run(action);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(removed(result), [...[5,6,7].flatMap(n => [tag('api',n),tag('web',n)]), tag('api',11), imageId(22)]
    .map(ref => `docker image rm --no-prune ${ref}`).sort());
  assert.equal(await readFile(join(snapshots, 'snapshot.old'), 'utf8'), 'old');
  assert.equal(await readFile(join(keys, 'key.old'), 'utf8'), 'old');
  assert.doesNotMatch(result.output, /snapshot|migration-backup/);
  assert.deepEqual(result.calls.filter(c => c.includes('prune --builder')), ['docker buildx prune --builder qms2-deploy --force --filter id~=^(cache1)$']);
  assert.match(result.stdout, /images_removed=8 cache_candidates=1 cache_removed=1/);
});

test('insufficient success evidence protects historical images, even when failed builds are complete', async context => {
  const { run } = await fixture(context, { success: [4, 3, 1] });
  const result = await run(action);
  assert.deepEqual(removed(result), []);
  assert.match(result.output, /rollback.*2\/3/i);
});

test('skip shared caches and refuse an incomplete container inventory, without fallback pruning', async context => {
  const { run } = await fixture(context, {containers: [`${imageId(99)}|other/stopped:old`]});
  for (const fault of ['inspect', 'context', 'builder', 'image']) {
    const result = await run({...action, fault});
    assert.notEqual(result.status, 0, result.output);
    if (fault === 'inspect' || fault === 'context') assert.deepEqual(removed(result), []);
    if (fault !== 'image') assert.ok(!result.calls.some(c => c.includes('prune --builder')));
    if (fault === 'image') assert.match(result.stdout, /images_removed=0/);
  }
});
