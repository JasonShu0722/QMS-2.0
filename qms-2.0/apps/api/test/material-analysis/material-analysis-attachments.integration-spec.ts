import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { AuditLogService } from '../../src/modules/audit-log/audit-log.service.js';
import { FileLifecycleService } from '../../src/modules/file-management/file-lifecycle.service.js';
import { FileScanWorkerService } from '../../src/modules/file-management/file-scan-worker.service.js';
import { FileVerificationService } from '../../src/modules/file-management/file-verification.service.js';
import { MaterialAnalysisService } from '../../src/modules/material-analysis/material-analysis.service.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';
import { supplierEightDFixture } from '../supplier-quality/supplier-eight-d.fixture.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) {
  throw new Error('Material analysis attachments require disposable loopback PostgreSQL.');
}
for (const name of ['QMS_OBJECT_STORAGE_ENDPOINT', 'QMS_OBJECT_STORAGE_BUCKET', 'QMS_FILE_SCANNER_HOST', 'QMS_FILE_SCANNER_PORT']) {
  if (!process.env[name]) throw new Error('Material analysis attachments require ' + name);
}

it('allows the initiator to supplement scanned evidence and preserves conclusion and closure protections', async () => {
  const app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  try {
    await app.init();
    const { db, f, profile, sqe, outsider, vendor } = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    const { actor } = sqe;
    const initiator = outsider.actor;
    const codes = ['material-analysis:requests:read', 'material-analysis:requests:create', 'material-analysis:requests:handle'];
    const permissions = await db.permission.findMany({ where: { code: { in: codes } }, select: { id: true } });
    expect(permissions).toHaveLength(codes.length);
    await db.rolePermission.createMany({ data: permissions.map(permission => ({ roleId: f.role.id, permissionId: permission.id })), skipDuplicates: true });
    const source = randomUUID();
    const row = await db.materialAnalysis.create({ data: {
      organizationId: f.org.id, number: 'MA-' + randomUUID(), sourceDomain: 'INCOMING', sourceId: source, materialObjectId: source,
      sourceVersion: 1, sourceSnapshot: { sourceLabel: 'Original incoming fact', defectDescription: 'Reported crack' },
      materialCode: 'ATTACH-MAT', supplierId: profile.id, assigneeUserId: actor.id, submittedById: initiator.id,
      status: 'PENDING', dueOn: new Date('2027-01-30T00:00:00.000Z'),
    } });
    const analysis = app.get(MaterialAnalysisService);
    const files = app.get(FileLifecycleService);
    const [{ now }] = await db.$queryRaw<{ now: Date }[]>`SELECT CURRENT_TIMESTAMP AS "now"`;
    const offset = now.getTime() - Date.now() + 1000;
    const scanner = new FileScanWorkerService(db, app.get(FileVerificationService), app.get(AuditLogService), () => new Date(Date.now() + offset));
    const bytes = Buffer.from('Measured specimen crack verified.');
    const input = { resourceType: 'material-analysis-report', resourceId: row.id, originalName: 'report.txt', contentType: 'text/plain',
      sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    const upload = await files.initializeUpload(initiator, input, randomUUID(), randomUUID());
    expect((await fetch(upload.uploadUrl, { method: 'PUT', headers: upload.headers, body: bytes })).status).toBe(200);
    await files.complete(initiator, upload.file.id, upload.file.version, randomUUID(), randomUUID());
    const supplement = { expectedVersion: row.version, action: 'SUPPLEMENT' as const, reportFileIds: [upload.file.id] };
    await expect(analysis.mutate(initiator, row.id, supplement, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 409 });
    await scanner.processDue(100);
    expect(await files.get(actor, upload.file.id)).toMatchObject({ status: 'AVAILABLE', scanStatus: 'CLEAN' });
    const prepared = await analysis.mutate(initiator, row.id, supplement, randomUUID(), randomUUID());
    expect(prepared).toMatchObject({ status: 'PENDING', reportFileIds: [upload.file.id] });
    const started = await analysis.mutate(actor, row.id, { expectedVersion: prepared.version, action: 'START' }, randomUUID(), randomUUID());
    const command = { expectedVersion: started.version, action: 'COMPLETE' as const, conclusion: 'CONFIRMED_DEFECT' as const,
      conclusionSummary: 'Specimen crack verified' };
    await expect(analysis.mutate(initiator, row.id, command, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 403 });
    const result = await analysis.mutate(actor, row.id, command, randomUUID(), randomUUID());
    expect(result).toMatchObject({ status: 'COMPLETED', reportFileIds: [upload.file.id], allowedActions: [] });
    const download = await files.download(actor, upload.file.id, randomUUID());
    expect(Buffer.from(await (await fetch(download.url)).arrayBuffer())).toEqual(bytes);
    await expect(files.download(vendor.actor, upload.file.id, randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(files.initializeUpload(actor, input, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(files.initializeUpload(initiator, input, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 403 });
  } finally { await app.close(); }
}, 120_000);
