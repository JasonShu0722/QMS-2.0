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

function request(port, path, acceptEncoding) {
  return new Promise((resolve, reject) => {
    const headers = acceptEncoding ? { 'Accept-Encoding': acceptEncoding, Via: '1.1 proxy' } : {};
    const outgoing = get({ host: '127.0.0.1', port, path, headers }, (response) => {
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
    location /api/ {
        add_header Cache-Control "private, no-store";
        return 200 "private test response";
    }
  }\n`);
  const container = `qms-precompress-${randomUUID()}`;
  docker('run', '--rm', '--detach', '--pull=never', '--name', container,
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
      if (attempt >= 30) throw error;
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
    assert.equal(api.body.toString(), 'private test response');
  });
});
