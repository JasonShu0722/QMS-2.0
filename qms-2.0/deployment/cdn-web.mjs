import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assetPattern } from './cdn-worker.mjs';

export const cdnOrigin = 'https://qms-static.ics-quality.com';
const digest = data => createHash('sha256').update(data).digest('hex');

export function renderCdnHtml(html, assets) {
  const inventory = new Set(assets);
  let count = 0;
  const result = html.replace(/<(?:script|link)\b[^>]*>/g, tag => {
    const reference = tag.match(/\b(?:src|href)="(\/assets\/[^"<>]+)"/);
    if (!reference) return tag;
    const asset = reference[1];
    if (!inventory.has(asset)) throw new Error(`Missing asset in CDN inventory: ${asset}`);
    count += 1;
    const rewritten = tag.replace(`"${asset}"`, `"${cdnOrigin}${asset}"`);
    return /\bcrossorigin[\s=>]/i.test(rewritten) ? rewritten : rewritten.replace(/>$/, ' crossorigin="anonymous">');
  });
  if (!count) throw new Error('No public bundle references in HTML');
  return result;
}

async function artifact(dist) {
  const entries = await readdir(join(dist, 'assets'), { withFileTypes: true });
  if (entries.some(entry => entry.isFile() && !entry.name.endsWith('.gz') && !assetPattern.test(`/assets/${entry.name}`))) {
    throw new Error('Unexpected output in public asset directory; review CDN policy');
  }
  const files = entries.filter(entry => entry.isFile() && assetPattern.test(`/assets/${entry.name}`)).map(entry => `/assets/${entry.name}`).sort();
  if (!files.some(file => file.endsWith('.js')) || !files.some(file => file.endsWith('.css'))) throw new Error('Incomplete public bundle inventory');
  return Promise.all(files.map(async path => ({ path, bytes: await readFile(join(dist, path.slice(1))) })));
}

export async function packageCdn(dist, output) {
  const files = await artifact(dist);
  const html = await readFile(join(dist, 'index.html'), 'utf8');
  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'index.html'), renderCdnHtml(html, files.map(file => file.path)));
  await writeFile(join(output, 'manifest.json'), JSON.stringify(files.map(({ path, bytes }) => ({ path, size: bytes.length, sha256: digest(bytes) }))));
}

export async function publishCdn(dist, manifestPath, env = process.env, request = fetch) {
  const { QMS_CF_ACCOUNT_ID: account, QMS_CF_KV_NAMESPACE_ID: namespace, QMS_CF_ASSET_TOKEN: token } = env;
  if (!/^[a-f0-9]{32}$/.test(account ?? '') || !/^[a-f0-9]{32}$/.test(namespace ?? '') || !token) throw new Error('CDN publisher credentials are missing or invalid');
  const values = `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${namespace}/values/`;
  const files = await artifact(dist);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const actual = files.map(({ path, bytes }) => ({ path, size: bytes.length, sha256: digest(bytes) }));
  if (JSON.stringify(actual) !== JSON.stringify(manifest)) throw new Error('Web image and CDN manifest do not match');
  const api = { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' };
  let uploaded = false;
  for (let index = 0; index < files.length; index += 8) await Promise.all(files.slice(index, index + 8).map(async ({ path, bytes }) => {
    const url = values + encodeURIComponent(path);
    const existing = await request(url, { ...api, signal: AbortSignal.timeout(30_000) });
    if (existing.ok) {
      if (digest(Buffer.from(await existing.arrayBuffer())) !== digest(bytes)) throw new Error(`Refusing to overwrite historical CDN asset ${path}`);
      return;
    }
    await existing.body?.cancel();
    if (existing.status !== 404) throw new Error(`Cloudflare asset lookup failed: HTTP ${existing.status}`);
    const written = await request(url, { ...api, method: 'PUT', body: bytes, signal: AbortSignal.timeout(30_000) });
    const result = await written.json();
    if (!written.ok || result.success !== true) throw new Error(`Cloudflare asset upload failed: HTTP ${written.status}`);
    uploaded = true;
  }));
  if (uploaded && request === fetch) await new Promise(resolve => setTimeout(resolve, 65_000));
  for (let index = 0; index < manifest.length; index += 8) await Promise.all(manifest.slice(index, index + 8).map(async ({ path, size, sha256 }) => {
    for (let attempt = 0; attempt < 7; attempt += 1) {
      try {
        const response = await request(cdnOrigin + path, { headers: { Origin: 'https://qms.ics-quality.com' }, redirect: 'error', signal: AbortSignal.timeout(25_000) });
        const type = path.endsWith('.css') ? 'text/css' : 'application/javascript';
        if (response.status === 200 && response.headers.get('content-type')?.startsWith(type) && response.headers.get('access-control-allow-origin') === '*'
          && response.headers.get('cache-control')?.includes('immutable') && !response.headers.has('set-cookie')) {
          const bytes = Buffer.from(await response.arrayBuffer());
          if (bytes.length === size && digest(bytes) === sha256) return;
        } else await response.body?.cancel();
      } catch { }
      if (attempt < 6) await new Promise(resolve => setTimeout(resolve, 10_000));
    }
    throw new Error(`Public CDN verification failed for ${path}`);
  }));
  console.log(`CDN ready: ${manifest.length} public hashed bundles verified`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [command, dist, output] = process.argv.slice(2);
  if (command === 'package' && dist && output) await packageCdn(dist, output);
  else if (command === 'publish' && dist && output) await publishCdn(dist, output);
  else throw new Error('Usage: cdn-web.mjs package|publish <dist> <output directory or manifest>');
}
