import { readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const dist = process.argv[2];
if (!dist) throw new Error('Usage: node scripts/precompress-web.mjs <Vite outDir>');

const assets = join(dist, 'assets');
const bundles = readdirSync(assets, { withFileTypes: true }).filter((entry) =>
  entry.isFile() && /^[^/]+-[A-Za-z0-9_-]{8}\.(js|css)$/.test(entry.name),
);
if (bundles.length === 0) throw new Error(`No hashed JavaScript or CSS bundles in ${assets}`);

for (const bundle of bundles) {
  const original = join(assets, bundle.name);
  const { atime, mtime } = statSync(original);
  const sidecar = `${original}.gz`;
  writeFileSync(sidecar, gzipSync(readFileSync(original), { level: 6 }));
  utimesSync(sidecar, atime, mtime);
}
