import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get, type IncomingHttpHeaders } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { SessionService } from '../../src/modules/identity/session.service.js';
import { seedIncomingGzip } from '../supplier-incoming/gzip-incoming-fixture.js';
import { seedPlatformGzip } from '../supplier-quality/gzip-platform-fixture.js';
import { seedQualityGzip } from './gzip-quality-fixture.js';

const connection = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || connection?.hostname !== '127.0.0.1' || !connection.port || connection.port === '55440') {
  throw new Error('gzip benchmark requires disposable loopback PostgreSQL');
}

type Sample = { name: string; path: string; rows: number; cookie?: string; peerCookie?: string };
type Response = { status: number | undefined; headers: IncomingHttpHeaders; body: Buffer; headerMs: number; downloadMs: number };
const docker = (args: string[], input?: string) => execFileSync('docker', args, { encoding: 'utf8', input, timeout: 30_000 }).trim();
const median = (values: number[]) => [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)]!;

function request(port: number, path: string, encoding: string, cookie?: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const client = get({ host: '127.0.0.1', port, path, headers: { 'Accept-Encoding': encoding, Via: '1.1 isolated-benchmark', ...(cookie ? { Cookie: cookie } : {}) } }, response => {
      const firstByte = performance.now();
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks),
        headerMs: firstByte - started, downloadMs: performance.now() - firstByte }));
    });
    client.on('error', reject);
    client.setTimeout(8_000, () => client.destroy(new Error(`Gateway benchmark timed out: ${path.split('?')[0]}`)));
  });
}

test('compares authorized, populated list responses through isolated Nginx', async () => {
  let app: INestApplication | undefined;
  const container = `qms-gzip-matrix-${randomUUID()}`;
  const configuration = readFileSync(new URL('../../../../deployment/nginx.conf', import.meta.url), 'utf8');
  try {
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.listen(0, '127.0.0.1');
    const prisma = app.get(PrismaService);
    const sessions = app.get(SessionService);
    const organization = await prisma.organization.create({ data: { code: `GZIP-${randomUUID()}`, name: '隔离传输基准工厂', type: 'INTERNAL' } });
    const user = await prisma.user.create({ data: { organizationId: organization.id, username: `gzip-${randomUUID()}`, accountType: 'INTERNAL', passwordHash: 'test-only' } });
    const permissionCodes = ['platform:admin', 'console:api:read', 'console:exchanges:read'];
    const permissions = await prisma.permission.findMany({ where: { code: { in: permissionCodes } } });
    expect(permissions).toHaveLength(permissionCodes.length);
    const role = await prisma.role.create({ data: { organizationId: organization.id, code: 'GZIP', name: '隔离试验管理员',
      permissions: { create: permissions.map(({ id }) => ({ permissionId: id })) } } });
    await prisma.userRole.create({ data: { organizationId: organization.id, userId: user.id, roleId: role.id } });
    const adminCookie = `qms_session=${await sessions.create(user.id, prisma, { mfaVerified: true, reauthenticated: true })}`;
    const samples: Sample[] = [];
    const groups = { incoming: seedIncomingGzip, quality: seedQualityGzip, platform: seedPlatformGzip };
    const requestedGroup = process.env.QMS_GZIP_MATRIX_GROUP;
    if (requestedGroup && !Object.hasOwn(groups, requestedGroup)) throw new Error('Unknown benchmark group');
    for (const [group, seed] of Object.entries(groups)) {
      if (requestedGroup && group !== requestedGroup) continue;
      samples.push(...await seed(prisma, organization.id, user.id, sessions));
    }
    expect(samples.length).toBeGreaterThan(0);
    const approved = new Set((process.env.QMS_GZIP_VERIFY_ROUTES ?? '').split(',').filter(Boolean));
    const measurementOnly = approved.size === 0;
    if (!measurementOnly) for (const path of approved) expect(samples.some(sample => sample.path.split('?')[0] === path)).toBe(true);
    const unmodifiedConfig = configuration.replaceAll('http://api:3000', `http://host.docker.internal:${app.getHttpServer().address().port}`);
    const matrixLocations = [...new Set(samples.map(sample => sample.path.split('?')[0]!))].map(path => `    location = ${path} {
        proxy_pass http://host.docker.internal:${app!.getHttpServer().address().port};
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $http_x_forwarded_proto;
        gzip on;
        gzip_vary on;
        gzip_proxied any;
        gzip_types application/json;
        gzip_min_length 1024;
        gzip_comp_level 5;
    }
`).join('');
    const config = measurementOnly ? unmodifiedConfig.replace('    location /api/ {', `${matrixLocations}    location /api/ {`) : unmodifiedConfig;
    docker(['run', '-d', '--rm', '--pull=never', '--name', container, '-p', '127.0.0.1::80', 'nginx:1.29-alpine', 'sleep', '300']);
    docker(['exec', '-i', container, 'sh', '-c', 'cat >/etc/nginx/conf.d/default.conf && nginx -t && nginx'], config);
    const port = Number(docker(['port', container, '80/tcp']).split(':').at(-1));
    const rejected: string[] = [];
    for (const sample of samples) {
      const pathname = sample.path.split('?')[0]!;
      if (!measurementOnly && !approved.has(pathname)) continue;
      const cookie = sample.cookie ?? adminCookie;
      const identity = await request(port, sample.path, 'identity', cookie).catch((error: Error) => {
        if (!error.message.startsWith('Gateway benchmark timed out:')) throw error;
        console.info('gzip candidate timed out:', sample.name);
        rejected.push(sample.name);
        return undefined;
      });
      if (!identity) continue;
      if (identity.status !== 200) {
        console.info('gzip candidate unavailable:', JSON.stringify({ name: sample.name, status: identity.status,
          code: JSON.parse(identity.body.toString()).code }));
        rejected.push(sample.name);
        continue;
      }
      const payload = JSON.parse(identity.body.toString());
      const rows = (Array.isArray(payload) ? payload : payload.items ?? payload.rows ?? payload.data)?.length;
      if (rows !== sample.rows || !rows) {
        console.info('gzip candidate lacks expected rows:', JSON.stringify({ name: sample.name, rows, expected: sample.rows, keys: Object.keys(payload) }));
        rejected.push(sample.name);
        continue;
      }
      const compressed = await request(port, sample.path, 'gzip', cookie);
      const gzip = compressed.headers['content-encoding'] === 'gzip';
      expect(compressed.status).toBe(200);
      const decoded = gzip ? gunzipSync(compressed.body) : compressed.body;
      if (sample.path.startsWith('/api/v1/admin/console/')) {
        const { asOf: identityAsOf, ...identityData } = payload;
        const { asOf: gzipAsOf, ...gzipData } = JSON.parse(decoded.toString());
        for (const asOf of [identityAsOf, gzipAsOf]) expect(Number.isFinite(Date.parse(asOf))).toBe(true);
        expect(gzipData).toEqual(identityData);
      } else {
        expect(decoded).toEqual(identity.body);
      }
      expect(compressed.headers['cache-control']).toBe(identity.headers['cache-control']);
      if (!measurementOnly) {
        expect(gzip).toBe(true);
        expect(compressed.body.length).toBeLessThanOrEqual(identity.body.length / 2);
        expect(identity.body.length - compressed.body.length).toBeGreaterThanOrEqual(8 * 1024);
      }
      if (gzip) {
        expect(compressed.headers.vary).toMatch(/Accept-Encoding/i);
        const denied = await request(port, sample.path, 'gzip');
        expect([401, 403]).toContain(denied.status);
        expect(denied.headers['content-encoding']).toBeUndefined();
      }
      if (sample.name === 'supplier-portal-problems') {
        expect(sample.peerCookie).toBeDefined();
        for (const encoding of ['identity', 'gzip']) {
          const peer = await request(port, sample.path, encoding, sample.peerCookie);
          expect(peer.status).toBe(200);
          const peerBody = peer.headers['content-encoding'] === 'gzip' ? gunzipSync(peer.body) : peer.body;
          expect(JSON.parse(peerBody.toString())).toMatchObject({ total: 0, items: [] });
        }
      }
      const metrics: Record<string, Response[]> = { identity: [], gzip: [] };
      for (let round = 0; round < 5; round += 1) {
        for (const encoding of round % 2 ? ['gzip', 'identity'] : ['identity', 'gzip']) {
          const result = await request(port, sample.path, encoding, cookie);
          expect(result.status).toBe(200);
          metrics[encoding]!.push(result);
        }
      }
      console.info('gzip candidate:', JSON.stringify({ name: sample.name, path: sample.path.split('?')[0], rows,
        identity: identity.body.length, gzip: compressed.body.length, headerMs: [median(metrics.identity!.map(result => result.headerMs)).toFixed(1), median(metrics.gzip!.map(result => result.headerMs)).toFixed(1)],
        maxHeaderMs: [Math.max(...metrics.identity!.map(result => result.headerMs)).toFixed(1), Math.max(...metrics.gzip!.map(result => result.headerMs)).toFixed(1)],
        downloadMs: [median(metrics.identity!.map(result => result.downloadMs)).toFixed(1), median(metrics.gzip!.map(result => result.downloadMs)).toFixed(1)] }));
    }
    expect(rejected).toEqual([]);
  } finally {
    try {
      if (docker(['ps', '-aq', '--filter', `name=^/${container}$`])) docker(['rm', '-f', container]);
    } finally {
      await app?.close();
    }
  }
}, 240_000);
