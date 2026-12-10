import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { packageCdn, publishCdn, renderCdnHtml } from './cdn-web.mjs';
import { serveAsset } from './cdn-worker.mjs';

const cdn = 'https://qms-static.ics-quality.com';
const entry = '/assets/index-aBCdef09.js';
const style = '/assets/index-xBCdef09.css';
const html = `<script type="module" crossorigin src="${entry}"></script><link rel="stylesheet" href="${style}"><link rel="icon" href="/qms-icon.svg">`;

test('only compiled public JS/CSS tags are externalized; absent files stop packaging', () => {
  const result = renderCdnHtml(html, [entry, style]);
  assert.ok(result.includes(`src="${cdn}${entry}"`));
  assert.ok(result.includes(`href="${cdn}${style}"`));
  assert.ok(result.includes('href="/qms-icon.svg"'));
  assert.throws(() => renderCdnHtml(html, [style]), /Missing asset/);
});

test('only present hashed JS/CSS can be served, with correct CORS, MIME and cache policy', async () => {
  const storage = { get: async path => path === entry ? new TextEncoder().encode('export {};').buffer : null };
  const request = (path, method = 'GET') => new Request(cdn + path, { method });
  const result = await serveAsset(request(entry), storage);
  assert.equal(result.status, 200);
  assert.equal(await result.text(), 'export {};');
  assert.equal(result.headers.get('access-control-allow-origin'), '*');
  assert.match(result.headers.get('cache-control'), /immutable/);
  assert.match(result.headers.get('content-type'), /javascript/);
  const head = await serveAsset(request(entry, 'HEAD'), storage);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  for (const [path, method, status] of [[style, 'GET', 404], [entry, 'POST', 405], [`${entry}?q=1`, 'GET', 404], ['/login', 'GET', 404], ['/api/v1/me', 'GET', 404], [entry + '.gz', 'GET', 404]]) {
    const rejected = await serveAsset(request(path, method), storage);
    assert.equal(rejected.status, status);
    assert.equal(rejected.headers.get('cache-control'), 'no-store');
  }
});

test('publishes the candidate artifact before verifying public bytes and preserves historical objects', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qms-cdn-'));
  try {
    const dist = join(root, 'dist');
    const output = join(root, 'candidate');
    await mkdir(join(dist, 'assets'), { recursive: true });
    await writeFile(join(dist, 'index.html'), html);
    const body = { [entry]: 'export {};', [style]: 'body {}' };
    for (const [path, contents] of Object.entries(body)) await writeFile(join(dist, path.slice(1)), contents);
    await packageCdn(dist, output);
    const manifest = join(output, 'manifest.json');
    assert.equal(JSON.parse(await readFile(manifest, 'utf8')).length, 2);
    const objects = new Map([[entry, body[entry]], ['/assets/index-historic.js', 'old']]);
    const events = [];
    const request = async (url, options) => {
      if (url.startsWith(cdn)) {
        const path = new URL(url).pathname;
        assert.equal(options.headers.Authorization, undefined);
        events.push(`verify ${path}`);
        assert.equal(objects.get(path), body[path]);
        return serveAsset(new Request(url), { get: async key => Buffer.from(objects.get(key)) });
      }
      const path = decodeURIComponent(url.split('/values/')[1]);
      if (options.method === 'PUT') {
        events.push(`upload ${path}`);
        objects.set(path, options.body.toString());
        return Response.json({ success: true });
      }
      return objects.has(path) ? new Response(objects.get(path)) : new Response(null, { status: 404 });
    };
    const env = { QMS_CF_ACCOUNT_ID: 'a'.repeat(32), QMS_CF_KV_NAMESPACE_ID: 'b'.repeat(32), QMS_CF_ASSET_TOKEN: 'test' };
    await publishCdn(dist, manifest, env, request);
    assert.deepEqual(events, [`upload ${style}`, `verify ${entry}`, `verify ${style}`]);
    assert.equal(objects.get('/assets/index-historic.js'), 'old');
    objects.set(entry, 'collision');
    events.length = 0;
    await assert.rejects(publishCdn(dist, manifest, env, request), /Refusing to overwrite/);
    assert.equal(objects.get(entry), 'collision');
    assert.deepEqual(events, []);
    await writeFile(join(dist, entry.slice(1)), 'wrong artifact');
    await assert.rejects(publishCdn(dist, manifest, env, request), /manifest do not match/);
    assert.deepEqual(events, []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
