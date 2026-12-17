import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const assets = {
  'index-abCD012_.js': 'console.log("static gzip");\n'.repeat(160),
  'index-abCD012-.css': 'body { color: purple; }\n'.repeat(160),
};
const fallback = 'fallback-aBcD0123.js';
const shell = '<!doctype html><title>QMS test shell</title>';
const graph = JSON.stringify({ nodes: Array.from({ length: 30 }, (_, index) => ({ id: index, name: '功能图谱目录及指南' })) });

function fixture(context) {
  const directory = mkdtempSync(join(tmpdir(), 'qms-precompress-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('build helper emits only level-6 gzip for hashed JS and CSS', (context) => {
  const dist = fixture(context);
  const assetDir = join(dist, 'assets');
  mkdirSync(assetDir);
  writeFileSync(join(dist, 'index.html'), shell);
  writeFileSync(join(dist, 'outside-abCD012_.js'), 'outside assets');
  const inputs = { ...assets, 'unhashed.js': 'not hashed', 'icon-abCD012_.svg': '<svg/>' };
  const modified = new Date('2026-01-01T00:00:00Z');
  for (const [name, source] of Object.entries(inputs)) {
    const path = join(assetDir, name);
    writeFileSync(path, source);
    utimesSync(path, modified, modified);
  }

  execFileSync(process.execPath, [fileURLToPath(new URL('./precompress-web.mjs', import.meta.url)), dist]);

  assert.deepEqual(readdirSync(dist).sort(), ['assets', 'index.html', 'outside-abCD012_.js']);
  assert.deepEqual(readdirSync(assetDir).sort(), [
    ...Object.keys(inputs), ...Object.keys(assets).map((name) => `${name}.gz`),
  ].sort());
  for (const [name, source] of Object.entries(assets)) {
    const path = join(assetDir, name);
    assert.equal(readFileSync(path, 'utf8'), source);
    assert.ok(readFileSync(`${path}.gz`).equals(gzipSync(source, { level: 6 })));
    assert.equal(statSync(`${path}.gz`).mtimeMs, statSync(path).mtimeMs);
  }
});

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000 }).trim();
}

function request(port, path, acceptEncoding, authenticated = false, method = 'GET') {
  return new Promise((resolve, reject) => {
    const headers = acceptEncoding ? { 'Accept-Encoding': acceptEncoding, Via: '1.1 proxy' } : {};
    if (authenticated) headers.Cookie = 'qms_session=fixture';
    const outgoing = get({ host: '127.0.0.1', port, path, headers, method }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks),
      }));
    });
    outgoing.on('error', reject);
    outgoing.setTimeout(2_000, () => outgoing.destroy(new Error('nginx request timed out')));
  });
}

test('nginx negotiates gzip sidecars without exposing or caching excluded responses', async (context) => {
  const directory = fixture(context);
  const html = join(directory, 'html');
  const assetDir = join(html, 'assets');
  const config = join(directory, 'config');
  mkdirSync(assetDir, { recursive: true });
  mkdirSync(config);
  writeFileSync(join(html, 'index.html'), shell);
  for (const [name, source] of Object.entries(assets)) {
    writeFileSync(join(assetDir, name), source);
    writeFileSync(join(assetDir, `${name}.gz`), gzipSync(source, { level: 6 }));
  }
  writeFileSync(join(assetDir, fallback), assets['index-abCD012_.js']);
  writeFileSync(join(assetDir, 'missing-abCD012_.js.gz'), gzipSync('orphan sidecar'));
  writeFileSync(join(assetDir, 'index-abCD012_.js.br'), 'not a public representation');
  copyFileSync(new URL('../deployment/nginx.conf', import.meta.url), join(config, 'default.conf'));
  writeFileSync(join(config, 'test-api.conf'), `server {
    listen 127.0.0.1:3000;
    location = /api/v1/workbench/graph {
        default_type application/json;
        if ($cookie_qms_session != fixture) { return 401 '{"code":"AUTH_SESSION_REQUIRED"}'; }
        add_header Cache-Control "no-store";
        return 200 '${graph}';
    }
    location /api/ {
        add_header Cache-Control "private, no-store";
        default_type application/json;
        return 200 '${graph}';
    }
  }\n`);
  const container = `qms-precompress-${randomUUID()}`;
  docker('run', '--detach', '--pull=never', '--name', container,
    '--add-host', 'api:127.0.0.1', '--publish', '127.0.0.1::80',
    '--mount', `type=bind,src=${html},dst=/usr/share/nginx/html,readonly`,
    '--mount', `type=bind,src=${config},dst=/etc/nginx/conf.d,readonly`, 'nginx:1.29-alpine');
  context.after(() => docker('rm', '--force', container));
  const port = Number(docker('port', container, '80/tcp').split(':').at(-1));
  for (let attempt = 0; ; attempt++) {
    try {
      await request(port, '/');
      break;
    } catch (error) {
      if (attempt >= 30) throw new Error(`nginx fixture failed to start: ${docker('logs', container)}`, { cause: error });
      await delay(100);
    }
  }

  for (const [name, source] of Object.entries(assets)) {
    await context.test(`${name} returns exact precompressed bytes and original MIME`, async () => {
      const path = `/assets/${name}`;
      const expected = readFileSync(join(assetDir, `${name}.gz`));
      const encoded = await request(port, path, 'br, gzip');
      assert.equal(encoded.status, 200);
      assert.equal(encoded.headers['content-encoding'], 'gzip');
      assert.equal(encoded.headers['content-length'], String(expected.length), 'static gzip has a known length');
      assert.ok(encoded.body.equals(expected));
      assert.equal(encoded.headers['cache-control'], 'public, max-age=31536000, immutable');
      assert.equal(encoded.headers.vary, 'Accept-Encoding');
      assert.match(encoded.headers['content-type'], name.endsWith('.js') ? /^(application|text)\/javascript\b/ : /^text\/css\b/);

      for (const encoding of [undefined, 'br', 'gzip;q=0']) {
        const identity = await request(port, path, encoding);
        assert.equal(identity.status, 200);
        assert.equal(identity.headers['content-encoding'], undefined);
        assert.equal(identity.headers['content-type'], encoded.headers['content-type']);
        assert.equal(identity.headers['cache-control'], encoded.headers['cache-control']);
        assert.equal(identity.headers.vary, 'Accept-Encoding');
        assert.equal(identity.body.toString(), source);
      }
    });
  }

  await context.test('missing originals and direct sidecar requests return uncached 404s', async () => {
    for (const name of ['index-abCD012_.js.gz', 'index-abCD012_.js.br', 'missing-abCD012_.js', 'absent-abCD012_.css']) {
      const response = await request(port, `/assets/${name}`, 'gzip');
      assert.equal(response.status, 404, name);
      assert.equal(response.headers['cache-control'], undefined, name);
    }
  });

  await context.test('dynamic gzip, SPA routes and private API keep their existing behavior', async () => {
    const dynamic = await request(port, `/assets/${fallback}`, 'gzip');
    assert.equal(dynamic.headers['content-encoding'], 'gzip');
    assert.equal(dynamic.headers['content-length'], undefined);
    assert.equal(dynamic.headers.vary, 'Accept-Encoding');
    assert.equal(gunzipSync(dynamic.body).toString(), assets['index-abCD012_.js']);

    for (const path of ['/', '/app/account', '/app/console']) {
      const response = await request(port, path, 'gzip');
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-encoding'], undefined);
      assert.doesNotMatch(response.headers['cache-control'] ?? '', /immutable/);
      assert.equal(response.body.toString(), shell);
    }

    const api = await request(port, '/api/v1/account', 'gzip');
    assert.equal(api.status, 200);
    assert.equal(api.headers['content-encoding'], undefined);
    assert.equal(api.headers['cache-control'], 'private, no-store');
    assert.equal(api.body.toString(), graph);
  });

  await context.test('graph JSON negotiates compression without changing bytes, authentication or caching', async () => {
    const path = '/api/v1/workbench/graph';
    const encoded = await request(port, path, 'gzip', true);
    assert.equal(encoded.status, 200);
    assert.equal(encoded.headers['content-encoding'], 'gzip');
    assert.equal(encoded.headers['cache-control'], 'no-store');
    assert.match(encoded.headers.vary, /Accept-Encoding/i);
    assert.equal(gunzipSync(encoded.body).toString(), graph);
    for (const acceptEncoding of [undefined, 'gzip;q=0']) {
      const identity = await request(port, path, acceptEncoding, true);
      assert.equal(identity.status, 200);
      assert.equal(identity.headers['cache-control'], 'no-store');
      assert.equal(identity.headers['content-encoding'], undefined);
      assert.equal(identity.body.toString(), graph);
    }
    const denied = await request(port, path, 'gzip');
    assert.equal(denied.status, 401);
    assert.equal(denied.headers['cache-control'], 'no-store');
    assert.equal(denied.headers['content-encoding'], undefined);
  });

  await context.test('only the defect summary GET negotiates JSON compression', async () => {
    const list = '/api/v1/process-quality/defects';
    const summary = `${list}?page=1&projection=summary`;
    const encoded = await request(port, summary, 'gzip', true);
    assert.equal(encoded.status, 200);
    assert.equal(encoded.headers['content-encoding'], 'gzip');
    assert.equal(encoded.headers.vary, 'Accept-Encoding');
    assert.equal(encoded.headers['cache-control'], 'private, no-store');
    assert.equal(gunzipSync(encoded.body).toString(), graph);

    for (const [path, encoding, method] of [
      [summary, undefined, 'GET'],
      [summary, 'gzip;q=0', 'GET'],
      [summary, 'gzip', 'POST'],
      [list, 'gzip', 'GET'],
      [`${list}/fixture?projection=summary`, 'gzip', 'GET'],
    ]) {
      const identity = await request(port, path, encoding, true, method);
      assert.equal(identity.status, 200);
      assert.equal(identity.headers['content-encoding'], undefined);
      assert.equal(identity.headers['cache-control'], 'private, no-store');
      assert.equal(identity.body.toString(), graph);
    }
  });

  await context.test('only approved business list GETs negotiate gzip', async () => {
    const approved = [
      '/process-quality/shipment-reports', '/supplier-incoming/inspections', '/supplier-incoming/defects',
      '/supplier-incoming/problems', '/supplier-incoming/key-material-checks', '/problem-index/process-followup',
      '/problem-index/customer-followup', '/supplier-quality/problems', '/supplier-portal/problems',
    ];
    for (const route of approved) {
      const path = `/api/v1${route}`;
      const result = await request(port, `${path}?page=1&pageSize=20`, 'br, gzip', true);
      assert.equal(result.status, 200);
      assert.equal(result.headers['content-encoding'], 'gzip', route);
      assert.equal(result.headers.vary, 'Accept-Encoding');
      assert.equal(result.headers['cache-control'], 'private, no-store');
      assert.equal(gunzipSync(result.body).toString(), graph);
      for (const [url, method, encoding] of [[path, 'POST', 'gzip'], [path, 'HEAD', 'gzip'], [`${path}/fixture`, 'GET', 'gzip'], [`${path}:fixture`, 'GET', 'gzip'], [path, 'GET', 'gzip;q=0'], [path, 'GET', undefined]]) {
        const unchanged = await request(port, url, encoding, true, method);
        assert.equal(unchanged.headers['content-encoding'], undefined, `${method} ${url}`);
        assert.equal(unchanged.headers['cache-control'], 'private, no-store');
      }
    }
    for (const route of ['/problem-index', '/customer-quality/ledger', '/supplier-quality/profiles', '/supplier-incoming/solderability-records', '/admin/console/data-exchanges', '/my-inbox/tasks']) {
      const result = await request(port, `/api/v1${route}`, 'gzip', true);
      assert.equal(result.headers['content-encoding'], undefined, route);
    }
  });
});
