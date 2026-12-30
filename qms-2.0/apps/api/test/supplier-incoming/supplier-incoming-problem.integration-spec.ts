import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { parseCookie, SessionService } from '../../src/modules/identity/session.service.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { FileScanWorkerService } from '../../src/modules/file-management/file-scan-worker.service.js';
import { IncomingDefectService } from '../../src/modules/supplier-incoming/incoming-defect.service.js';
import { KeyMaterialService } from '../../src/modules/supplier-incoming/key-material.service.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || new URL(databaseUrl).port === '55440') {
  throw new Error('IQC problem integration requires independent disposable PostgreSQL');
}
for (const name of ['QMS_OBJECT_STORAGE_ENDPOINT', 'QMS_OBJECT_STORAGE_BUCKET', 'QMS_OBJECT_STORAGE_ACCESS_KEY', 'QMS_OBJECT_STORAGE_SECRET_KEY', 'QMS_FILE_SCANNER_HOST', 'QMS_FILE_SCANNER_PORT']) {
  if (!process.env[name]) throw new Error(`IQC photo integration requires ${name}`);
}

describe('IQC NG to supplier problem draft', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const owner = randomUUID();
  const otherOwner = randomUUID();
  const supplier = randomUUID();
  const actorId = randomUUID();
  const otherActorId = randomUUID();
  const reviewerId = randomUUID();
  const roleId = randomUUID();
  const otherRoleId = randomUUID();
  const profileId = randomUUID();
  const inspectionId = randomUUID();
  const csrf = randomUUID();
  let cookie: string;
  let otherCookie: string;
  let reviewerCookie: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    prisma = app.get(PrismaService);
    for (const [id, type] of [[owner, 'INTERNAL'], [otherOwner, 'INTERNAL'], [supplier, 'SUPPLIER']] as const) {
      await prisma.organization.create({ data: { id, code: `IQC-${id.slice(0, 8)}`, name: `IQC ${type}`, type } });
    }
    for (const [userId, organizationId, assignedRoleId] of [[actorId, owner, roleId], [otherActorId, otherOwner, otherRoleId]]) {
      await prisma.user.create({ data: { id: userId, organizationId, username: `iqc-${userId.slice(0, 8)}`, accountType: 'INTERNAL', passwordHash: 'test-only' } });
      await prisma.role.create({ data: { id: assignedRoleId, organizationId, code: `IQC-${assignedRoleId.slice(0, 8)}`, name: 'IQC' } });
      for (const code of ['supplier-incoming:inspections:read', 'supplier-incoming:inspections:write', 'supplier-quality:problems:write']) {
        const permission = await prisma.permission.upsert({ where: { code }, create: { code, name: code }, update: {} });
        await prisma.rolePermission.create({ data: { roleId: assignedRoleId, permissionId: permission.id } });
      }
      await prisma.userRole.create({ data: { userId, organizationId, roleId: assignedRoleId } });
    }
    const sessions = app.get(SessionService);
    for (const code of ['supplier-incoming:defects:read', 'supplier-incoming:defects:write', 'supplier-incoming:key-materials:read', 'supplier-incoming:key-materials:configure', 'supplier-incoming:key-materials:inspect', 'supplier-incoming:key-materials:review']) {
      const permission = await prisma.permission.findUniqueOrThrow({ where: { code } });
      await prisma.rolePermission.create({ data: { roleId, permissionId: permission.id } });
    }
    await prisma.user.create({ data: { id: reviewerId, organizationId: owner, username: `iqc-review-${reviewerId.slice(0, 8)}`, accountType: 'INTERNAL', passwordHash: 'test-only' } });
    await prisma.userRole.create({ data: { userId: reviewerId, organizationId: owner, roleId } });
    cookie = `qms_session=${await sessions.create(actorId, prisma, { reauthenticated: true })}; qms_csrf=${csrf}`;
    otherCookie = `qms_session=${await sessions.create(otherActorId, prisma, { reauthenticated: true })}; qms_csrf=${csrf}`;
    reviewerCookie = `qms_session=${await sessions.create(reviewerId, prisma, { reauthenticated: true })}; qms_csrf=${csrf}`;
    await prisma.supplierBusinessProfile.create({ data: { id: profileId, ownerOrganizationId: owner, supplierOrganizationId: supplier, businessCode: 'IQC-01', displayName: 'IQC 供应商' } });
    await prisma.materialMaster.createMany({ data: ['MANUAL-B247', 'KEY-B247', 'SOLDER-B247', 'ADMIN-B247', 'MASTER-B247', 'MASTER-B247-NEXT'].map(materialCode => ({
      organizationId: owner, materialCode, materialName: `${materialCode} 名称`, createdById: actorId, updatedById: actorId,
    })) });
    await prisma.materialMaster.create({ data: { organizationId: otherOwner, materialCode: 'OTHER-B247', materialName: '其他组织物料', createdById: otherActorId, updatedById: otherActorId } });
    await prisma.$executeRaw`
      INSERT INTO supplier_incoming_inspections (id, owner_organization_id, profile_id, supplier_organization_id, supplier_business_code, supplier_name,
        material_code, incoming_batch, received_quantity, sampled_quantity, conclusion, status, inspector_id,
        source_system, source_snapshot, inspected_at, created_by_id)
      VALUES (${inspectionId}::uuid, ${owner}::uuid, ${profileId}::uuid, ${supplier}::uuid, 'IQC-01', 'IQC 供应商',
        'MAT-IQC', 'BATCH-IQC', 100, 10, 'NG', 'COMPLETED', ${actorId}::uuid, 'MANUAL', '{}'::jsonb, CURRENT_TIMESTAMP, ${actorId}::uuid)`;
  });

  afterAll(async () => { await app?.close(); });

  function trigger(session: string, key: string, expectedVersion = 1, sourceId = inspectionId) {
    return request(app.getHttpServer()).post(`/api/v1/supplier-incoming/inspections/${sourceId}/problem-links`)
      .set('Cookie', session).set('x-csrf-token', csrf).set('Idempotency-Key', key)
      .send({ expectedVersion, title: '来料批次检验不合格', defectDescription: '来料批次抽检发现不合格', defectQuantity: 1, severity: 'MEDIUM', responseForm: 'BRIEF', replyMode: 'SUPPLIER' });
  }

  const api = '/api/v1/supplier-incoming';
  function write(method: 'post' | 'put', path: string, payload: object, session = cookie, key = randomUUID()) {
    return request(app.getHttpServer())[method](`${api}/${path}`).set('Cookie', session).set('x-csrf-token', csrf).set('Idempotency-Key', key).send(payload);
  }

  async function uploadEvidence(resourceType: string, resourceId: string) {
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=', 'base64');
    const response = await request(app.getHttpServer()).post('/api/v1/files/uploads').set('Cookie', cookie)
      .set('x-csrf-token', csrf).set('Idempotency-Key', randomUUID()).send({ resourceType, resourceId, originalName: '检查照片.png',
        contentType: 'image/png', sizeBytes: image.length, sha256: createHash('sha256').update(image).digest('hex') }).expect(201);
    const fileId = response.body.file.id as string;
    expect((await fetch(response.body.uploadUrl, { method: 'PUT', headers: response.body.headers, body: image })).status).toBe(200);
    await request(app.getHttpServer()).post(`/api/v1/files/${fileId}/complete`).set('Cookie', cookie)
      .set('x-csrf-token', csrf).set('Idempotency-Key', randomUUID()).send({ expectedVersion: 1 }).expect(202);
    await app.get(FileScanWorkerService).processDue(100);
    expect((await request(app.getHttpServer()).get(`/api/v1/files/${fileId}`).set('Cookie', cookie).expect(200)).body).toMatchObject({ status: 'AVAILABLE', scanStatus: 'CLEAN' });
    return fileId;
  }

  it('validates manual master selections within the write scope and snapshots the chosen name', async () => {
    const materialCode = 'MASTER-B247';
    const materialName = `${materialCode} 名称`;
    const inspection = { profileId, incomingBatch: 'B-MASTER', receivedQuantity: 10, sampledQuantity: 2, items: [{ order: 1, name: '外观', result: 'PASS' }] };
    const requirements = [{ kind: 'APPEARANCE', parameters: '检视外观' }];
    const solder = { testedOn: '2026-12-07', conclusion: 'PASS' };
    await write('post', 'defects', { materialCode: 'OTHER-B247' }).expect(409);
    await write('post', 'inspections', { ...inspection, materialCode: 'OTHER-B247' }).expect(409);
    await write('post', 'key-material-requirements', { materialCode: 'OTHER-B247', requirements }).expect(409);
    await write('post', 'solderability-records', { ...solder, materialCode: 'OTHER-B247' }).expect(409);
    await write('post', 'defects', { materialCode, profileId: randomUUID() }).expect(404);
    const selected = (await write('post', 'defects', { materialCode, profileId }).expect(201)).body;
    expect(selected).toMatchObject({ materialName, supplierName: 'IQC 供应商' });
    const intake = (await write('post', 'inspections', { ...inspection, materialCode }).expect(201)).body;
    expect(intake).toMatchObject({ materialName });
    const requirement = (await write('post', 'key-material-requirements', { materialCode, requirements }).expect(201)).body;
    const check = (await write('post', 'key-material-checks', { materialCode }).expect(201)).body;
    const tested = (await write('post', 'solderability-records', { ...solder, materialCode }).expect(201)).body;
    expect([requirement.materialName, check.materialName, tested.materialName]).toEqual([materialName, materialName, materialName]);
    const solderList = () => request(app.getHttpServer()).get('/api/v1/supplier-incoming/solderability-records').set('Cookie', cookie);
    const matching = await solderList().query({ testedOn: solder.testedOn, materialName }).expect(200);
    expect(matching.body.items.map((item: { id: string }) => item.id)).toContain(tested.id);
    const unmatched = await solderList().query({ testedOn: '2026-12-08', materialName }).expect(200);
    expect(unmatched.body.total).toBe(0);
    await solderList().query({ testedOn: 'invalid' }).expect(400);

    await prisma.materialMaster.delete({ where: { organizationId_materialCode: { organizationId: owner, materialCode } } });
    await write('post', 'key-material-checks', { materialCode }).expect(409);
    expect((await write('post', 'key-material-checks', { materialCode, inspectionId: intake.id }).expect(201)).body).toMatchObject({ materialName });
    await write('put', `inspections/${intake.id}/complete`, { expectedVersion: 1, conclusion: 'NG' }).expect(200);
    expect((await write('post', 'defects', { source: { type: 'IQC', id: intake.id, version: 2 } }).expect(201)).body)
      .toMatchObject({ materialCode, materialName, supplierName: 'IQC 供应商' });
    expect((await write('put', `key-material-requirements/${requirement.id}`, { materialCode, requirements, expectedVersion: 1 }).expect(200)).body).toMatchObject({ materialName });
    expect((await write('put', `solderability-records/${tested.id}`, { ...solder, materialCode, expectedVersion: 1 }).expect(200)).body).toMatchObject({ materialName });
    const preserved = (await write('put', `defects/${selected.id}`, { expectedVersion: 1, materialCode, oaNumber: 'OA-MASTER' }).expect(200)).body;
    expect(preserved).toMatchObject({ materialName, materialCode, oaNumber: 'OA-MASTER' });
    await write('put', `defects/${selected.id}`, { expectedVersion: 2, materialCode: 'OTHER-B247' }).expect(409);
    expect((await write('put', `defects/${selected.id}`, { expectedVersion: 2, materialCode: 'MASTER-B247-NEXT' }).expect(200)).body)
      .toMatchObject({ materialCode: 'MASTER-B247-NEXT', materialName: 'MASTER-B247-NEXT 名称' });
    await write('put', `solderability-records/${tested.id}`, { ...solder, materialCode: 'OTHER-B247', expectedVersion: 2 }).expect(409);
  }, 30_000);

  it('creates one audited supplier draft and stable source link with replay and scope protection', async () => {
    await trigger(otherCookie, randomUUID()).expect(404);
    await trigger(cookie, randomUUID(), 99).expect(409);
    expect(await prisma.supplierQualityProblem.count({ where: { ownerOrganizationId: owner } })).toBe(0);
    const key = randomUUID();
    const created = await trigger(cookie, key).expect(201);
    expect(created.body).toMatchObject({ inspection_id: inspectionId, conclusion_snapshot: 'NG' });
    expect((await trigger(cookie, key).expect(201)).body).toEqual(created.body);
    expect((await trigger(cookie, randomUUID()).expect(201)).body.problem_id).toBe(created.body.problem_id);
    await trigger(cookie, key, 2).expect(409);
    expect((await prisma.supplierQualityProblem.findMany({ where: { id: created.body.problem_id } })).length).toBe(1);
    expect((await prisma.$queryRaw<{ count: bigint }[]>`SELECT count(*)::bigint AS count FROM supplier_incoming_problem_links WHERE inspection_id = ${inspectionId}::uuid`)[0]?.count).toBe(1n);
    expect(await prisma.auditEvent.count({ where: { organizationId: owner, resourceId: inspectionId, action: 'SUPPLIER_INCOMING_PROBLEM_LINKED' } })).toBe(1);
    const supplierWrite = await prisma.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:problems:write' } });
    await prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId, permissionId: supplierWrite.id } } });
    await trigger(cookie, key).expect(403);
  });

  it('uploads a photo to real object storage, waits for ClamAV, then archives one scanned reference', async () => {
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=', 'base64');
    const created = await request(app.getHttpServer()).post('/api/v1/files/uploads').set('Cookie', cookie)
      .set('x-csrf-token', csrf).set('Idempotency-Key', randomUUID()).send({ resourceType: 'supplier-incoming', resourceId: inspectionId,
        originalName: '检验照片.png', contentType: 'image/png', sizeBytes: image.length, sha256: createHash('sha256').update(image).digest('hex') }).expect(201);
    const fileId = created.body.file.id as string;
    expect(created.body.file).toMatchObject({ status: 'QUARANTINED', scanStatus: 'WAITING_UPLOAD' });
    const archive = (version: number, key = randomUUID()) => request(app.getHttpServer()).post(`/api/v1/supplier-incoming/inspections/${inspectionId}/photos`)
      .set('Cookie', cookie).set('x-csrf-token', csrf).set('Idempotency-Key', key).send({ fileId, expectedVersion: version });
    await archive(1).expect(409);
    expect((await fetch(created.body.uploadUrl, { method: 'PUT', headers: created.body.headers, body: image })).status).toBe(200);
    await request(app.getHttpServer()).post(`/api/v1/files/${fileId}/complete`).set('Cookie', cookie)
      .set('x-csrf-token', csrf).set('Idempotency-Key', randomUUID()).send({ expectedVersion: 1 }).expect(202);
    await archive(1).expect(409);
    await app.get(FileScanWorkerService).processDue(100);
    expect((await request(app.getHttpServer()).get(`/api/v1/files/${fileId}`).set('Cookie', cookie).expect(200)).body).toMatchObject({ status: 'AVAILABLE', scanStatus: 'CLEAN' });
    await archive(1).expect(201);
    await archive(1).expect(409);
    const detail = await request(app.getHttpServer()).get(`/api/v1/supplier-incoming/inspections/${inspectionId}`).set('Cookie', cookie).expect(200);
    expect(detail.body).toMatchObject({ version: 2, photos: [{ file_id: fileId }] });
    await request(app.getHttpServer()).get(`/api/v1/files/${fileId}`).set('Cookie', otherCookie).expect(403);
    expect(await prisma.auditEvent.count({ where: { organizationId: owner, resourceId: inspectionId, action: 'SUPPLIER_INCOMING_PHOTO_ATTACHED' } })).toBe(1);
  });

  it('preserves a legacy source link, deduplicates concurrent registration and versions facts without auto issuing legacy rows', async () => {
    const source = { type: 'IQC', id: inspectionId, version: 2 };
    const payload = { source, oaNumber: 'OA-B247', arrivalCategory: 'MASS_PRODUCTION', severity: 'HIGH', defectDescription: 'IQC 不良' };
    await write('post', 'defects', payload, otherCookie).expect(403);
    const rows = await Promise.all([write('post', 'defects', payload).expect(201), write('post', 'defects', payload).expect(201)]);
    const fact = rows[0].body;
    expect(rows[1].body).toEqual(fact);
    expect(fact).toMatchObject({ status: 'DRAFT', version: 1, profileId, materialCode: 'MAT-IQC', defectQuantity: null, sampledQuantity: 10, receivedQuantity: 100,
      source: { ...source, organizationId: owner, evidenceFileIds: [expect.any(String)] }, legacyProblemId: expect.any(String) });
    await write('put', `defects/${fact.id}/submit`, { expectedVersion: 1 }).expect(200);
    await write('put', `defects/${fact.id}`, { expectedVersion: 1, defectQuantity: 3 }).expect(409);
    const revised = await write('put', `defects/${fact.id}`, { expectedVersion: 2, defectQuantity: 3 }).expect(200);
    expect(revised.body).toMatchObject({ status: 'SUBMITTED', version: 3, defectQuantity: 3, source: fact.source });
    const history = (await request(app.getHttpServer()).get(api + '/defects/' + fact.id).set('Cookie', cookie).expect(200)).body.updateRecords;
    expect(history).toHaveLength(3);
    expect(history[0].content).toContain('实际不良数量');
    expect(history[1].content).toContain('状态：草稿 → 已提交');
    const page = await request(app.getHttpServer()).get(`${api}/defects`).query({ oaNumber: 'OA-B247' }).set('Cookie', cookie).expect(200);
    expect(page.body).toMatchObject({ total: 1, items: [{ id: fact.id }] });
    expect(await prisma.outboxEvent.count({ where: { aggregateId: fact.id } })).toBe(0);
  });

  it('keeps snapshotted inspection evidence readable after the inspection is deleted', async () => {
    const draft = (await write('post', 'inspections', { profileId, materialCode: 'MANUAL-B247', incomingBatch: 'DELETED-EVIDENCE', receivedQuantity: 10, sampledQuantity: 2,
      items: [{ order: 1, name: '外观', result: 'NG' }],
    }).expect(201)).body;
    const recorded = await uploadEvidence('supplier-incoming', draft.id);
    const unused = await uploadEvidence('supplier-incoming', draft.id);
    await write('post', `inspections/${draft.id}/photos`, { fileId: recorded, expectedVersion: draft.version }).expect(201);
    const inspection = (await write('put', `inspections/${draft.id}/complete`, { expectedVersion: draft.version + 1, conclusion: 'NG' }).expect(200)).body;
    const defect = (await write('post', 'defects', { source: { type: 'IQC', id: inspection.id, version: inspection.version } }).expect(201)).body;
    expect(defect.source.evidenceFileIds).toEqual([recorded]);
    const inspectionDetail = (await request(app.getHttpServer()).get(api + '/inspections/' + inspection.id).set('Cookie', cookie).expect(200)).body;
    expect(inspectionDetail.updateRecords[0].content).toContain('检验结论：待判定 → 不合格');
    expect(inspectionDetail.updateRecords[1].attachments).toEqual([{ added: true, name: expect.any(String), fileId: recorded }]);
    expect(JSON.stringify(inspectionDetail.updateRecords)).not.toContain(unused);
    await write('post', 'inspections/bulk-delete', { items: [{ id: inspection.id, expectedVersion: inspection.version }] }).expect(201);
    await request(app.getHttpServer()).get(`${api}/inspections/${inspection.id}`).set('Cookie', cookie).expect(404);
    expect((await request(app.getHttpServer()).get(`${api}/defects/${defect.id}`).set('Cookie', cookie).expect(200)).body.source).toEqual(defect.source);
    const download = await request(app.getHttpServer()).post(`/api/v1/files/${recorded}/download`).set('Cookie', cookie).set('x-csrf-token', csrf).send({}).expect(201);
    expect((await fetch(download.body.url)).status).toBe(200);
    await request(app.getHttpServer()).get(`/api/v1/files/${unused}`).set('Cookie', cookie).expect(403);
    await request(app.getHttpServer()).get(`/api/v1/files/${recorded}`).set('Cookie', otherCookie).expect(403);
  }, 30_000);

  it('queues the submitted version once and queues the next valid revision under a different key', async () => {
    const fact = (await write('post', 'defects', { materialCode: 'MANUAL-B247', defectDescription: '尺寸不符', arrivalCategory: 'MASS_PRODUCTION', severity: 'MEDIUM' }).expect(201)).body;
    const key = randomUUID();
    await write('put', `defects/${fact.id}/submit`, { expectedVersion: 1 }, cookie, key).expect(200);
    await write('put', `defects/${fact.id}/submit`, { expectedVersion: 1 }, cookie, key).expect(200);
    await write('put', `defects/${fact.id}`, { expectedVersion: 2, defectQuantity: 2 }).expect(200);
    await write('put', `defects/${fact.id}`, { expectedVersion: 3, disposition: 'CLOSED' }).expect(200);
    const events = await prisma.outboxEvent.findMany({ where: { aggregateId: fact.id }, orderBy: { eventKey: 'asc' } });
    expect(events.map(event => event.eventKey)).toEqual([2, 3].map(version => `supplier-incoming:auto-issue:${fact.id}:${version}`));
    expect(events[0]).toMatchObject({ eventType: 'SUPPLIER_INCOMING_AUTO_ISSUE', payload: { sourceVersion: 2, defectId: fact.id, organizationId: owner, traceId: expect.any(String) } });
  });

  it('returns the registered fact after its original IQC has been corrected and guards the old draft entry', async () => {
    const sourceId = randomUUID();
    await prisma.$executeRaw`INSERT INTO supplier_incoming_inspections (id, owner_organization_id, profile_id, supplier_organization_id,
      supplier_business_code, supplier_name, material_code, incoming_batch, received_quantity, sampled_quantity, conclusion, status, inspector_id, inspected_at, created_by_id)
      VALUES (${sourceId}::uuid, ${owner}::uuid, ${profileId}::uuid, ${supplier}::uuid, 'IQC-01', '供应商', 'MAT-CORRECTED', 'B', 100, 10,
        'NG', 'COMPLETED', ${actorId}::uuid, CURRENT_TIMESTAMP, ${actorId}::uuid)`;
    const supplierWrite = await prisma.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:problems:write' } });
    await prisma.rolePermission.create({ data: { roleId, permissionId: supplierWrite.id } });
    const fact = (await write('post', 'defects', { source: { type: 'IQC', id: sourceId, version: 1 } }).expect(201)).body;
    const defects = app.get(IncomingDefectService);
    const assertSource = () => prisma.$transaction(async tx => {
      const current = await defects.lockForIssue(tx, owner, fact.id);
      return defects.assertIssueSource(tx, current);
    });
    await expect(assertSource()).resolves.toBeUndefined();
    await prisma.$transaction(async tx => {
      const current = await defects.lockForIssue(tx, owner, fact.id);
      const replay = await write('post', 'defects', { source: { type: 'IQC', id: sourceId, version: 1 } }).expect(201);
      expect(replay.body.id).toBe(fact.id);
      await defects.assertIssueSource(tx, current);
    });
    const [legacy] = await prisma.$queryRaw<{ problem_id: string }[]>`SELECT problem_id FROM supplier_incoming_problem_links WHERE inspection_id = ${inspectionId}::uuid`;
    const lateLinkId = randomUUID();
    await prisma.$executeRaw`INSERT INTO supplier_incoming_problem_links (id, owner_organization_id, inspection_id, problem_id, conclusion_snapshot, created_by_id)
      VALUES (${lateLinkId}::uuid, ${owner}::uuid, ${sourceId}::uuid, ${legacy.problem_id}::uuid, 'NG', ${actorId}::uuid)`;
    await expect(assertSource()).rejects.toMatchObject({ response: { code: 'SUPPLIER_INCOMING_ISSUE_SOURCE_LINKED' } });
    await prisma.$executeRaw`DELETE FROM supplier_incoming_problem_links WHERE id = ${lateLinkId}::uuid`;
    await trigger(cookie, randomUUID(), 1, sourceId).expect(409);
    await write('put', `inspections/${sourceId}/correct`, { expectedVersion: 1, conclusion: 'PASS', reason: '复测更正' }).expect(200);
    await expect(assertSource()).rejects.toMatchObject({ response: { code: 'SUPPLIER_INCOMING_ISSUE_SOURCE_CHANGED' } });
    const replay = await write('post', 'defects', { source: { type: 'IQC', id: sourceId, version: 2 } }).expect(201);
    expect(replay.body).toEqual(fact);
  });

  it('explicitly refreshes a revised NG IQC snapshot and retains the previous revision', async () => {
    const sourceId = randomUUID();
    await prisma.$executeRaw`INSERT INTO supplier_incoming_inspections (id, owner_organization_id, profile_id, supplier_organization_id,
      supplier_business_code, supplier_name, material_code, incoming_batch, received_quantity, sampled_quantity, conclusion, status, inspector_id, inspected_at, created_by_id)
      VALUES (${sourceId}::uuid, ${owner}::uuid, ${profileId}::uuid, ${supplier}::uuid, 'IQC-01', '供应商', 'MAT-REFRESH', 'B', 100, 10,
        'NG', 'COMPLETED', ${actorId}::uuid, CURRENT_TIMESTAMP, ${actorId}::uuid)`;
    const created = (await write('post', 'defects', { source: { type: 'IQC', id: sourceId, version: 1 }, defectDescription: '来料不良', arrivalCategory: 'MASS_PRODUCTION', severity: 'HIGH' }).expect(201)).body;
    const path = `defects/${created.id}`;
    const submitted = (await write('put', `${path}/submit`, { expectedVersion: 1 }).expect(200)).body;
    await write('put', `inspections/${sourceId}/correct`, { expectedVersion: 1, conclusion: 'NG', reason: '复测确认' }).expect(200);
    await write('put', `${path}/source-refresh`, { expectedVersion: 1, source: { version: 2 } }).expect(409);
    const key = randomUUID();
    const command = { expectedVersion: 2, source: { version: 2 } };
    const refreshed = (await write('put', `${path}/source-refresh`, command, cookie, key).expect(200)).body;
    expect(refreshed).toMatchObject({ version: 3, defectDescription: '来料不良', source: { id: sourceId, version: 2, snapshot: { correction_reason: '复测确认' } } });
    expect((await write('put', `${path}/source-refresh`, command, cookie, key).expect(200)).body).toEqual(refreshed);
    const inspectionHistory = (await request(app.getHttpServer()).get(api + '/inspections/' + sourceId).set('Cookie', cookie).expect(200)).body.updateRecords;
    expect(inspectionHistory[0].content).toContain('更正原因：复测确认');
    const [original] = await prisma.$queryRaw<{ snapshot: object }[]>`SELECT snapshot FROM supplier_incoming_fact_revisions
      WHERE resource_type = 'supplier-incoming-defect' AND resource_id = ${created.id}::uuid AND version = 2`;
    expect(original.snapshot).toEqual(submitted);
    const events = await prisma.outboxEvent.findMany({ where: { aggregateId: created.id }, orderBy: { eventKey: 'asc' } });
    expect(events.map(event => event.payload)).toMatchObject([{ sourceVersion: 2 }, { sourceVersion: 3 }]);
    await write('put', `inspections/${sourceId}/correct`, { expectedVersion: 2, conclusion: 'PASS', reason: '复测通过' }).expect(200);
    await write('put', `${path}/source-refresh`, { expectedVersion: 3, source: { version: 3 } }).expect(409);
  }, 20_000);

  it('freezes applicable requirements, supports reassignment and holds confirmation until evidence and barcodes are complete', async () => {
    const position = await prisma.position.create({ data: { organizationId: owner, code: 'B247-SQE', name: 'SQE' } });
    const startedAt = new Date(Date.now() - 60_000);
    await prisma.userPosition.create({ data: { organizationId: owner, userId: actorId, positionId: position.id, startedAt } });
    const reviewerAppointment = await prisma.userPosition.create({ data: { organizationId: owner, userId: reviewerId, positionId: position.id, startedAt } });
    const sessions = app.get(SessionService);
    const actor = async (id: string, session: string) => {
      const found = await sessions.resolve(parseCookie(session, 'qms_session')!);
      if (!found) throw new Error('Expected a live fixture session');
      return { id, organizationId: owner, accountType: 'INTERNAL' as const, sessionId: found.id };
    };
    const inspector = await actor(actorId, cookie);
    const reviewer = await actor(reviewerId, reviewerCookie);
    const checks = app.get(KeyMaterialService);
    const materialCode = 'KEY-B247';
    await write('post', 'key-material-checks', { materialCode }).expect(409);
    const requirements = [{ kind: 'APPEARANCE', parameters: '检视外观' }, { kind: 'DYNE', parameters: '至少 42' }];
    const requirement = (await write('post', 'key-material-requirements', { materialCode, requirements }).expect(201)).body;
    const check = (await write('post', 'key-material-checks', { materialCode, profileId }).expect(201)).body;
    const checkPath = `key-material-checks/${check.id}`;
    await write('put', checkPath, { expectedVersion: 1, inspectedOn: '2026-12-07', mesInspectionCode: 'MES-B247', barcode: 'B247', expectedBarcode: 'WRONG', conclusion: 'NG' }).expect(200);
    const checkList = () => request(app.getHttpServer()).get('/api/v1/supplier-incoming/key-material-checks').set('Cookie', cookie);
    const matchingDate = await checkList().query({ inspectedOn: '2026-12-07', mesInspectionCode: 'MES-B247' }).expect(200);
    expect(matchingDate.body.items.map((item: { id: string }) => item.id)).toContain(check.id);
    await checkList().query({ inspectedOn: 'invalid' }).expect(400);
    expect((await write('put', `${checkPath}/submit`, { expectedVersion: 2 }).expect(200)).body).toMatchObject({ status: 'AWAITING_ASSIGNMENT', barcodeStatus: 'MISMATCH', missingEvidence: ['APPEARANCE', 'DYNE'] });
    await write('put', `key-material-requirements/${requirement.id}`, { materialCode, expectedVersion: 1, requirements: [{ kind: 'ROUGHNESS', parameters: 'Ra' }] }).expect(200);
    await write('put', `${checkPath}/assign`, { expectedVersion: 3, responsibleSqeId: actorId }).expect(200);
    await expect(checks.listAssignedToMe(inspector)).resolves.toContainEqual({ id: check.id, materialCode });
    const assigned = await write('put', `${checkPath}/assign`, { expectedVersion: 4, responsibleSqeId: reviewerId.toUpperCase() }).expect(200);
    expect(assigned.body.responsibleSqeId).toBe(reviewerId);
    await expect(checks.listAssignedToMe(inspector)).resolves.not.toContainEqual({ id: check.id, materialCode });
    await prisma.$executeRaw`UPDATE supplier_key_material_checks SET facts = jsonb_set(facts, '{responsibleSqeId}', to_jsonb(${reviewerId.toUpperCase()}::text)) WHERE id = ${check.id}::uuid`;
    await expect(checks.listAssignedToMe(reviewer)).resolves.toContainEqual({ id: check.id, materialCode });
    await write('put', `${checkPath}/review`, { expectedVersion: 5, decision: 'CONFIRM' }).expect(403);
    await write('put', `${checkPath}/review`, { expectedVersion: 5, decision: 'CONFIRM' }, reviewerCookie).expect(409);
    await write('put', `${checkPath}/review`, { expectedVersion: 5, decision: 'SUPPLEMENT', note: '补充检查证据' }, reviewerCookie).expect(200);
    const fileId = await uploadEvidence('supplier-key-material-check', check.id);
    const evidence = requirements.map(({ kind }) => ({ kind, fileIds: [fileId] }));
    await write('put', checkPath, { expectedVersion: 6, expectedBarcode: 'B247', evidence }).expect(200);
    await write('put', `${checkPath}/submit`, { expectedVersion: 7 }).expect(200);
    const confirmed = await write('put', `${checkPath}/review`, { expectedVersion: 8, decision: 'CONFIRM' }, reviewerCookie).expect(200);
    expect(confirmed.body).toMatchObject({ status: 'CONFIRMED', requirementVersion: 1, requirements, conclusion: 'NG', barcodeStatus: 'MATCH', missingEvidence: [] });
    const [download] = await Promise.all([
      request(app.getHttpServer()).post(`/api/v1/files/${fileId}/download`).set('Cookie', reviewerCookie).set('x-csrf-token', csrf).send({}).expect(201),
      request(app.getHttpServer()).post(`/api/v1/files/${fileId}/download`).set('Cookie', otherCookie).set('x-csrf-token', csrf).send({}).expect(403),
    ]);
    expect((await fetch(download.body.url)).status).toBe(200);
    const fromCheck = await write('post', 'defects', { source: { type: 'KEY_MATERIAL_CHECK', id: check.id, version: 9 } }).expect(201);
    expect(fromCheck.body).toMatchObject({ materialCode, profileId, source: { evidenceFileIds: [fileId] } });
    const defects = app.get(IncomingDefectService);
    const assertSource = () => prisma.$transaction(async tx => defects.assertIssueSource(tx, await defects.lockForIssue(tx, owner, fromCheck.body.id)));
    await expect(assertSource()).resolves.toBeUndefined();
    await prisma.$executeRaw`UPDATE supplier_key_material_checks SET facts = jsonb_set(facts, '{conclusion}', '"PASS"') WHERE id = ${check.id}::uuid`;
    await expect(assertSource()).rejects.toMatchObject({ response: { code: 'SUPPLIER_INCOMING_PROBLEM_REQUIRES_NG' } });
    await prisma.$executeRaw`UPDATE supplier_key_material_checks SET version = version + 1 WHERE id = ${check.id}::uuid`;
    await expect(assertSource()).rejects.toMatchObject({ response: { code: 'SUPPLIER_INCOMING_ISSUE_SOURCE_CHANGED' } });
    const nextCheck = (await write('post', 'key-material-checks', { materialCode, profileId }).expect(201)).body;
    const nextPath = `key-material-checks/${nextCheck.id}`;
    await write('put', nextPath, { expectedVersion: 1, inspectedOn: '2026-12-07', mesInspectionCode: 'MES-NEXT', barcode: 'NEXT', conclusion: 'NG' }).expect(200);
    await write('put', `${nextPath}/submit`, { expectedVersion: 2 }).expect(200);
    await write('put', `${nextPath}/assign`, { expectedVersion: 3, responsibleSqeId: reviewerId }).expect(200);
    await prisma.userPosition.update({ where: { id: reviewerAppointment.id }, data: { endedAt: new Date(Date.now() - 1) } });
    await expect(checks.listAssignedToMe(reviewer)).resolves.not.toContainEqual({ id: nextCheck.id, materialCode });
    await write('put', `${nextPath}/review`, { expectedVersion: 4, decision: 'SUPPLEMENT', note: '应拒绝' }, reviewerCookie).expect(409);
    const checkDefect = (await write('post', 'defects', { source: { type: 'KEY_MATERIAL_CHECK', id: nextCheck.id, version: 4 } }).expect(201)).body;
    await write('put', `${nextPath}/assign`, { expectedVersion: 4, responsibleSqeId: actorId }).expect(200);
    await expect(checks.listAssignedToMe(inspector)).resolves.toContainEqual({ id: nextCheck.id, materialCode });
    const refreshed = await write('put', `defects/${checkDefect.id}/source-refresh`, { expectedVersion: 1, source: { version: 5 } }).expect(200);
    expect(refreshed.body).toMatchObject({ status: 'DRAFT', version: 2, source: { type: 'KEY_MATERIAL_CHECK', id: nextCheck.id, version: 5,
      snapshot: { responsibleSqeId: actorId, conclusion: 'NG' } } });
  }, 20_000);

  it('recovers a stale check draft after the inspector confirms the exact requirement version', async () => {
    const materialCode = 'KEY-REFRESH-B247';
    await prisma.materialMaster.create({ data: { organizationId: owner, materialCode, materialName: '检查物料快照', createdById: actorId, updatedById: actorId } });
    const appearance = { kind: 'APPEARANCE', parameters: '检视外观' };
    const dyne = { kind: 'DYNE', parameters: '至少 42' };
    const matingFit = { kind: 'MATING_FIT', parameters: '检查对手件适配' };
    const oldRequirements = [appearance, dyne, matingFit, { kind: 'FILM_CAPACITOR_FIT', parameters: '检查薄膜电容' }];
    const requirement = (await write('post', 'key-material-requirements', { materialCode, requirements: oldRequirements }).expect(201)).body;
    const requirementPath = `key-material-requirements/${requirement.id}`;
    const inspection = (await write('post', 'inspections', { profileId, materialCode, incomingBatch: 'KEY-REFRESH', receivedQuantity: 10, sampledQuantity: 2,
      items: [{ order: 1, name: '外观', result: 'NG' }],
    }).expect(201)).body;
    const draft = (await write('post', 'key-material-checks', { materialCode, inspectionId: inspection.id }).expect(201)).body;
    const path = `key-material-checks/${draft.id}`;
    const fileId = await uploadEvidence('supplier-key-material-check', draft.id);
    const evidence = oldRequirements.map(({ kind }) => ({ kind, fileIds: [fileId] }));
    const saved = (await write('put', path, { expectedVersion: draft.version, inspectedOn: '2026-12-07', mesInspectionCode: 'MES-REFRESH',
      barcode: 'REFRESH', expectedBarcode: 'REFRESH', conclusion: 'NG', evidence,
    }).expect(200)).body;
    const nextRequirements = [appearance, { kind: 'ROUGHNESS', parameters: 'Ra ≤ 1' }];
    const nextRequirement = (await write('put', requirementPath, { materialCode, expectedVersion: requirement.version, requirements: nextRequirements }).expect(200)).body;
    await write('put', `${path}/submit`, { expectedVersion: saved.version }).expect(409);
    const guidanceFileId = await uploadEvidence('supplier-key-material-requirement', requirement.id);
    const latestRequirements = [appearance, { ...dyne, parameters: '至少 44' },
      { ...matingFit, guidanceFileIds: [guidanceFileId] }, { kind: 'ROUGHNESS', parameters: 'Ra ≤ 0.8' }];
    const latest = (await write('put', requirementPath, { materialCode, expectedVersion: nextRequirement.version, requirements: latestRequirements }).expect(200)).body;
    await write('put', path, { expectedVersion: saved.version, confirmRequirementVersion: nextRequirement.version }).expect(409);
    await write('put', path, { expectedVersion: draft.version, confirmRequirementVersion: latest.version }).expect(409);

    const key = randomUUID();
    const confirm = { expectedVersion: saved.version, confirmRequirementVersion: latest.version };
    await write('put', path, { ...confirm, evidence: saved.evidence }).expect(400);
    const refreshed = (await write('put', path, confirm, cookie, key).expect(200)).body;
    const missingEvidence = ['DYNE', 'MATING_FIT', 'ROUGHNESS'];
    expect(refreshed).toMatchObject({ status: 'DRAFT', version: saved.version + 1, requirementId: requirement.id, requirementVersion: latest.version,
      requirements: latestRequirements, evidence: [evidence[0]], missingEvidence, inspectionId: inspection.id,
      profileId, materialName: '检查物料快照', mesInspectionCode: 'MES-REFRESH', barcodeStatus: 'MATCH', conclusion: 'NG',
    });
    expect((await write('put', path, confirm, cookie, key).expect(200)).body).toEqual(refreshed);
    const [history] = await prisma.$queryRaw<{ snapshot: object }[]>`SELECT snapshot FROM supplier_incoming_fact_revisions
      WHERE resource_type = 'supplier-key-material-check' AND resource_id = ${draft.id}::uuid AND version = ${saved.version}`;
    expect(history.snapshot).toMatchObject({ requirementVersion: requirement.version, requirements: oldRequirements, evidence });

    const submitted = (await write('put', `${path}/submit`, { expectedVersion: refreshed.version }).expect(200)).body;
    expect(submitted).toMatchObject({ status: 'AWAITING_ASSIGNMENT', requirementVersion: latest.version, missingEvidence });
    await write('put', path, { expectedVersion: submitted.version, confirmRequirementVersion: latest.version }).expect(409);

    const bulk = (await write('post', 'key-material-requirements/bulk-configure', {
      materials: [{ materialCode, expectedId: requirement.id, expectedVersion: latest.version }], requirements: latestRequirements.map(({ kind, parameters }) => ({ kind, parameters })),
    }).expect(201)).body;
    expect(bulk).toMatchObject([{ id: requirement.id, version: latest.version + 1, requirements: latestRequirements }]);
    await write('post', 'key-material-requirements/bulk-delete', { items: [{ id: requirement.id, expectedVersion: bulk[0].version }] }).expect(201);
    await request(app.getHttpServer()).get(`${api}/${requirementPath}`).set('Cookie', cookie).expect(404);
    expect((await request(app.getHttpServer()).get(`${api}/${path}`).set('Cookie', cookie).expect(200)).body).toMatchObject({ requirementVersion: latest.version, requirements: latestRequirements });
    await request(app.getHttpServer()).get(`/api/v1/files/${guidanceFileId}`).set('Cookie', cookie).expect(200);
  }, 25_000);

  it('records solderability independently of configured key material checks', async () => {
    const record = await write('post', 'solderability-records', { materialCode: 'SOLDER-B247', testedOn: '2026-12-07', batch: 'B247', conclusion: 'PASS' }).expect(201);
    expect(record.body).toMatchObject({ version: 1, materialCode: 'SOLDER-B247', testedOn: '2026-12-07', conclusion: 'PASS' });
    const fileId = await uploadEvidence('supplier-solderability', record.body.id);
    await write('put', `solderability-records/${record.body.id}`, { materialCode: 'SOLDER-B247', expectedVersion: 1, testedOn: '2026-12-07', batch: 'B247', conclusion: 'PASS', evidenceFileIds: [fileId] }).expect(200);
    await request(app.getHttpServer()).get(`${api}/solderability-records/${record.body.id}`).set('Cookie', otherCookie).expect(403);
  });

  it('projects active platform administrator permissions and blocks disabled and supplier scopes', async () => {
    const adminId = randomUUID();
    const adminRoleId = randomUUID();
    const adminPermission = await prisma.permission.findUniqueOrThrow({ where: { code: 'platform:admin' } });
    if (!adminPermission) throw new Error('Platform administrator permission is missing');
    await prisma.user.create({ data: { id: adminId, organizationId: owner, username: `b247-admin-${adminId.slice(0, 8)}`, accountType: 'INTERNAL', passwordHash: 'test-only' } });
    await prisma.role.create({ data: { id: adminRoleId, organizationId: owner, code: `B247-ADMIN-${adminRoleId.slice(0, 8)}`, name: 'B247 管理员', permissions: { create: { permissionId: adminPermission.id } } } });
    await prisma.userRole.create({ data: { userId: adminId, organizationId: owner, roleId: adminRoleId } });
    const supplierActorId = randomUUID();
    await prisma.user.create({ data: { id: supplierActorId, organizationId: supplier, username: `b247-supplier-${supplierActorId.slice(0, 8)}`, accountType: 'SUPPLIER', passwordHash: 'test-only' } });
    const sessions = app.get(SessionService);
    const adminCookie = `qms_session=${await sessions.create(adminId, prisma, { mfaVerified: true, reauthenticated: true })}; qms_csrf=${csrf}`;
    const supplierCookie = `qms_session=${await sessions.create(supplierActorId, prisma, { reauthenticated: true })}; qms_csrf=${csrf}`;
    await request(app.getHttpServer()).get(`${api}/defects`).set('Cookie', adminCookie).expect(200);
    await write('post', 'defects', { materialCode: 'ADMIN-B247' }, adminCookie).expect(201);
    await write('post', 'key-material-requirements', { materialCode: 'ADMIN-B247', requirements: [{ kind: 'APPEARANCE', parameters: '检视外观' }] }, adminCookie).expect(201);
    await request(app.getHttpServer()).get(`${api}/defects`).set('Cookie', supplierCookie).expect(403);
    await prisma.organization.update({ where: { id: otherOwner }, data: { status: 'DISABLED' } });
    await write('post', 'defects', { organizationId: otherOwner, materialCode: 'DISABLED-B247' }, adminCookie).expect(403);
  });
});
