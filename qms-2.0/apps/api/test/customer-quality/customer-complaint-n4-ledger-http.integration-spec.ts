import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { SessionService } from '../../src/modules/identity/session.service.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { configureHttpBodyParser } from '../../src/http-body-parser.js';

if (!process.env.DATABASE_URL || process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || new URL(process.env.DATABASE_URL).port === '55440') throw new Error('Disposable PostgreSQL is required');

describe('N4 ledger HTTP with real guards and PostgreSQL', () => {
  let app: NestExpressApplication; let prisma: PrismaService; let cookie: string; let customerId: string;
  const csrf = randomUUID(); const organizationId = randomUUID(); const userId = randomUUID();
  const path = '/api/v1/customer-quality/ledger';
  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureHttpBodyParser(app);
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.organization.create({ data: { id: organizationId, code: `N4-HTTP-${organizationId}`, name: 'N4 HTTP', type: 'INTERNAL' } });
    await prisma.user.create({ data: { id: userId, organizationId, username: `N4-http-${userId}`, accountType: 'INTERNAL', passwordHash: 'test-only' } });
    const role = await prisma.role.create({ data: { organizationId, code: 'N4_HTTP', name: 'No identity from name' } });
    for (const code of ['customer-quality:complaints:read','customer-quality:complaints:write']) {
      const permission = await prisma.permission.upsert({ where: { code }, create: { code, name: code }, update: {} });
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
    }
    await prisma.userRole.create({ data: { organizationId, userId, roleId: role.id } });
    customerId = (await prisma.customerQualityCustomer.create({ data: { organizationId, code: 'N4-HTTP', name: 'N4 HTTP customer', createdById: userId, updatedById: userId } })).id;
    cookie = `qms_session=${await app.get(SessionService).create(userId, prisma, { reauthenticated: true })}; qms_csrf=${csrf}`;
  });
  afterAll(async () => app?.close());
  const post = (suffix: string, body: object, key = randomUUID()) => request(app.getHttpServer()).post(`${path}${suffix}`).set('Cookie', cookie).set('x-csrf-token',csrf).set('Idempotency-Key',key).send(body);

  const registration = (fields: object = {}) => ({ customerId, registerPendingComponent: true,
    fields: { complaintType: 'ZERO_KM', componentCode: 'CP-PENDING-258', defectDescription: 'Confirmed defect', quantity: 1, occurredOn: '2026-12-08', ...fields } });

  it('requires the selected customer, component, description, positive integer quantity and valid date on manual create', async () => {
    await post('', { ...registration({ customerName: 'N4 HTTP customer' }), customerId: undefined }).expect(400);
    await post('', { ...registration(), customerId: randomUUID() }).expect(409);
    await post('', { ...registration({ componentCode: 'NO-OPT-IN-258' }), registerPendingComponent: false }).expect(409);
    for (const fields of [{ componentCode: '' }, { defectDescription: '  ' }, { quantity: 0 }, { quantity: 1.5 }, { occurredOn: '2026-02-30' }]) {
      await post('', registration(fields)).expect(400);
    }
  });

  it('revalidates manual assignment at registration and ignores legacy ADD assignment fields', async () => {
    const qualityEngineerAssignmentId = randomUUID();
    await post('', { ...registration(), qualityEngineerAssignmentId }).expect(409);
    const department = await prisma.department.create({ data: { organizationId, code: 'N4-HTTP', name: 'Quality' } });
    const position = await prisma.position.create({ data: { organizationId, departmentId: department.id, code: 'QE', name: 'Quality engineer' } });
    const assignment = await prisma.userPosition.create({ data: { organizationId, userId, positionId: position.id, startedAt: new Date('2026-01-01') } });
    const registered = await post('', { ...registration(), qualityEngineerAssignmentId: assignment.id }).expect(201);
    expect(registered.body).toMatchObject({ qualityEngineerId: userId, qualityEngineerAssignmentId: assignment.id, qualityEngineerSource: 'MANUAL' });
    const result = await post('/import/commit', { mode: 'CONTINUE', rows: [{ rowNumber: 1, action: 'ADD', fields: {}, qualityEngineerAssignmentId }] }).expect(201);
    expect(result.body.items[0]).toMatchObject({ outcome: 'CREATED', record: { qualityEngineerId: null } });
  });

  it('finds secondary barcodes in list and import preview, preserving imported single codes', async () => {
    const [first, second] = [randomUUID(), randomUUID()];
    const record = (await post('', registration({ barcodes: [first, ` ${second} `, first] })).expect(201)).body;
    expect(record.normalized).toMatchObject({ barcode: first, barcodes: [first, second] });
    const list = await request(app.getHttpServer()).get(path).set('Cookie', cookie).query({ search: second }).expect(200);
    expect(list.body.items.map((item: { id: string }) => item.id)).toEqual([record.id]);
    const imported = (await post('/import/commit', { mode: 'CONTINUE', rows: [{ rowNumber: 1, action: 'ADD', fields: { barcode: second } }] }).expect(201)).body.items[0].record;
    expect(imported.normalized).toMatchObject({ barcode: second, barcodes: [second] });
    const preview = await post('/import/preview', { mode: 'CONTINUE', rows: [{ rowNumber: 1, action: 'ADD', fields: { barcodes: ['other', second] } }] }).expect(201);
    expect(preview.body.items[0].similarities.map((item: { id: string }) => item.id)).toEqual(expect.arrayContaining([record.id, imported.id]));
  });

  it('keeps blank mileage and unresolved project cells as imported and mirrors the normalized mileage', async () => {
    const fields = { complaintType: '零公里', mileage: '  ', projectCode: '  HISTORIC-251  ', defectDescription: '原文' };
    const result = await post('/import/commit', { mode: 'CONTINUE', rows: [{ rowNumber: 1, action: 'ADD', fields }] }).expect(201);
    const record = result.body.items[0].record;
    expect(record).toMatchObject({ raw: fields, normalized: { mileage: 0, projectCode: null }, warnings: expect.arrayContaining([{ field: 'projectCode', code: 'PROJECT_UNAVAILABLE' }]) });
    const updated = await request(app.getHttpServer()).put(`${path}/${record.id}`).set('Cookie', cookie).set('x-csrf-token', csrf).set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: record.version, fields: { defectDescription: '补正' } }).expect(200);
    expect(updated.body).toMatchObject({ raw: { mileage: '  ', projectCode: fields.projectCode }, normalized: { mileage: 0, projectCode: null } });
    expect(await prisma.customerQualityComplaint.findUniqueOrThrow({ where: { id: record.id } })).toMatchObject({ mileage: 0 });
  });

  it('registers a pending component atomically, defaults new zero-km mileage and exposes the pending component to complaint users', async () => {
    const componentCode = 'CP-PENDING-251';
    const key = randomUUID();
    const body = registration({ componentCode, occurredAtRegion: '华东' });
    const first = await post('', body, key).expect(201);
    expect(first.body).toMatchObject({ normalized: { mileage: 0, occurredAtRegion: '华东', productionOn: null }, mapping: { outcome: 'unmapped' } });
    expect((await post('', body, key).expect(201)).body.id).toBe(first.body.id);
    const options = await request(app.getHttpServer()).get(`${path}/component-options`).set('Cookie', cookie).query({ search: componentCode }).expect(200);
    expect(options.body).toEqual({ exactMatch: true, items: [{ code: componentCode, name: null, projectCode: null, stage: null }] });
    await request(app.getHttpServer()).get(`${path}/component-options`).query({ search: componentCode }).expect(401);
    await post('', registration({ componentCode: 'CP-ROLLBACK-251', projectCode: 'UNKNOWN-251' })).expect(409);
    const rolledBack = await request(app.getHttpServer()).get(`${path}/component-options`).set('Cookie', cookie).query({ search: 'CP-ROLLBACK-251' }).expect(200);
    expect(rolledBack.body).toEqual({ exactMatch: false, items: [] });
  });

  it('recalculates aftermarket MIS after supplementing production date and preserves old model and region values', async () => {
    const record = (await post('', registration({ complaintType: 'AFTER_SALES',
      productModel: 'old model', mileage: 3600, occurredOn: '2026-07-31' })).expect(201)).body;
    expect(record.misTag).toBeNull();
    const edited = await request(app.getHttpServer()).put(`${path}/${record.id}`).set('Cookie', cookie).set('x-csrf-token', csrf).set('Idempotency-Key', randomUUID())
      .send({ expectedVersion: record.version, fields: { productionOn: '2026-01-31' } }).expect(200);
    expect(edited.body).toMatchObject({ misTag: '6MIS', normalized: { mileage: 3600, productModel: 'old model', projectCode: null } });
    const imported = await post('/import/commit', { mode: 'CONTINUE', rows: [{ rowNumber: 1, action: 'ADD', fields: { complaintType: '售后', occurredAtRegion: '历史自由文本', productModel: '旧模板' } }] }).expect(201);
    expect(imported.body.items[0].record.raw).toMatchObject({ occurredAtRegion: '历史自由文本', productModel: '旧模板' });
  });

  it('persists invalid imported cells without fictitious normalized facts', async () => {
    const rows = [
      { rowNumber: 1, action: 'ADD', fields: { complaintType: 'ZERO_KM', customerName: 'unresolved' } },
      { rowNumber: 2, action: 'ADD', fields: { complaintType: 'AFTER_SALES', quantity: '待补正', mileage: -1, occurredOn: '2026-02-30' } },
    ];
    const batch = await post('/import/commit', { mode: 'CONTINUE', rows }).expect(201);
    expect(batch.body.created).toBe(2);
    expect(batch.body.items[0].record).toMatchObject({ customerId: null, normalized: { mileage: 0, customerName: 'unresolved' }, qualityEngineerId: null });
    const read = await request(app.getHttpServer()).get(`${path}/${batch.body.items[1].complaintId}`).set('Cookie',cookie).expect(200);
    expect(read.body).toMatchObject({ status: 'FOLLOWING', normalized: { quantity: null, mileage: null, occurredOn: null }, raw: { quantity: '待补正' }, history: [] });
  });
  it('enforces envelope validation, query bounds, CSRF and actual authentication', async () => {
    await request(app.getHttpServer()).get(path).expect(401);
    await request(app.getHttpServer()).get(`${path}?pageSize=101`).set('Cookie',cookie).expect(400);
    await post('', { fields: {}, createdById: userId }).expect(400);
    await post('', { fields: { quantity: 1 }, customerId: 'not-uuid' }).expect(400);
    await post('', { fields: { defectDescription: 'x'.repeat(20001) } }).expect(400);
    await request(app.getHttpServer()).post(path).set('Cookie',cookie).set('Idempotency-Key',randomUUID()).send({ fields: {} }).expect(403);
  });
  it('resolves component project metadata with the existing customer ledger permission', async () => {
    const componentCode = 'PART-CUSTOMER-17';
    const projectId = randomUUID();
    const projectCode = 'PROJECT-CUSTOMER-17';
    await prisma.$executeRaw`INSERT INTO component_project_records (id, organization_id, code, name, stage, created_by_user_id, updated_by_user_id)
      VALUES (${projectId}::uuid, ${organizationId}::uuid, ${projectCode}, 'Customer project', 'MASS_PRODUCTION', ${userId}::uuid, ${userId}::uuid)`;
    await prisma.$executeRaw`INSERT INTO component_project_mappings (organization_id, component_code, project_record_id, product_category, created_by_user_id, updated_by_user_id)
      VALUES (${organizationId}::uuid, ${componentCode}, ${projectId}::uuid, 'controller', ${userId}::uuid, ${userId}::uuid)`;
    const endpoint = `${path}/candidates`;
    await request(app.getHttpServer()).get(endpoint).query({ componentCode }).expect(401);
    const scoped = await request(app.getHttpServer()).get(endpoint).set('Cookie', cookie).query({ componentCode, limit: 10 }).expect(200);
    expect(scoped.body).toMatchObject({ mapping: { outcome: 'matched', componentCode, project: { code: projectCode, stage: 'MASS_PRODUCTION' } } });
    const projects = await request(app.getHttpServer()).get(`${path}/project-options`).set('Cookie', cookie).query({ search: projectCode }).expect(200);
    expect(projects.body).toEqual({ exactMatch: true, items: [{ code: projectCode, name: 'Customer project', projectCode, stage: 'MASS_PRODUCTION' }] });
    const mapped = (await post('', { ...registration({ componentCode }), registerPendingComponent: false }).expect(201)).body;
    const standalone = (await post('', registration({ complaintType: 'AFTER_SALES', componentCode: 'CP-PENDING-WITH-PROJECT', projectCode })).expect(201)).body;
    expect(standalone).toMatchObject({ stage: 'MASS_PRODUCTION', qualityEngineerId: null });
    const listed = await request(app.getHttpServer()).get(path).set('Cookie', cookie).query({ projectCode }).expect(200);
    expect(listed.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: mapped.id, normalized: expect.objectContaining({ mileage: 0 }), mapping: expect.objectContaining({ mapping: expect.objectContaining({ productCategory: 'controller' }) }) }),
      expect.objectContaining({ id: standalone.id, normalized: expect.objectContaining({ projectCode }) }),
    ]));
    const byStage = await request(app.getHttpServer()).get(path).set('Cookie', cookie).query({ projectCode, stage: 'MASS_PRODUCTION' }).expect(200);
    expect(byStage.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: standalone.id, stage: 'MASS_PRODUCTION' })]));
    const replacementCode = 'PROJECT-CUSTOMER-18';
    await prisma.$executeRaw`UPDATE component_project_records SET status = 'DISABLED' WHERE id = ${projectId}::uuid`;
    await prisma.$executeRaw`INSERT INTO component_project_records (organization_id, code, name, stage, created_by_user_id, updated_by_user_id)
      VALUES (${organizationId}::uuid, ${replacementCode}, 'Current project', 'NEW_PRODUCT', ${userId}::uuid, ${userId}::uuid)`;
    const fallback = (await post('', { ...registration({ componentCode, projectCode: replacementCode }), registerPendingComponent: false }).expect(201)).body;
    const detail = await request(app.getHttpServer()).get(`${path}/${fallback.id}`).set('Cookie', cookie).expect(200);
    expect(detail.body).toMatchObject({ stage: 'NEW_PRODUCT', normalized: { projectCode: replacementCode }, mapping: { outcome: 'inactive' } });
    const replacementList = await request(app.getHttpServer()).get(path).set('Cookie', cookie).query({ projectCode: replacementCode, stage: 'NEW_PRODUCT' }).expect(200);
    expect(replacementList.body.items.map((row: { id: string }) => row.id)).toContain(fallback.id);
    const inactiveList = await request(app.getHttpServer()).get(path).set('Cookie', cookie).query({ projectCode }).expect(200);
    expect(inactiveList.body.items.map((row: { id: string }) => row.id)).not.toContain(fallback.id);
    await post('', registration({ occurredAtRegion: '自由输入' })).expect(400);
    const broad = await request(app.getHttpServer()).get(endpoint).set('Cookie', cookie).expect(200);
    expect(broad.body).not.toHaveProperty('mapping');
  });
  it('receiving cannot smuggle quantity and technical retries do not create another complaint', async () => {
    const key = randomUUID(); const body = registration({ quantity: 2 });
    const first = await post('',body,key).expect(201);
    const second = await post('',body,key).expect(201);
    expect(second.body.id).toBe(first.body.id);
    await request(app.getHttpServer()).put(`${path}/${first.body.id}/receiving`).set('Cookie',cookie).set('x-csrf-token',csrf).set('Idempotency-Key',randomUUID())
      .send({ expectedVersion: 1, quantity: 99 }).expect(400);
    await post(`/${first.body.id}/close`,{ expectedVersion: 1, note: 'Registrar is not corresponding engineer' }).expect(403);
    const list = await request(app.getHttpServer()).get(`${path}?page=1&pageSize=1`).set('Cookie',cookie).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.total).toBeGreaterThanOrEqual(1);
  });
  it('adopts a legacy row through B update and fences every subsequent legacy HTTP path', async () => {
    const base = '/api/v1/customer-quality';
    const customer = await request(app.getHttpServer()).post(`${base}/customers`).set('Cookie',cookie).set('x-csrf-token',csrf).set('Idempotency-Key',randomUUID())
      .send({ code: randomUUID(), name: 'Legacy HTTP customer' }).expect(201);
    const original = await request(app.getHttpServer()).post(`${base}/complaints`).set('Cookie',cookie).set('x-csrf-token',csrf).set('Idempotency-Key',randomUUID())
      .send({ customerId: customer.body.id, complaintType: 'ZERO_KM', defectDescription: 'old facts', severity: 'LOW', severityPolicyVersion: 'legacy', severitySnapshot: { level: 'LOW' } }).expect(201);
    const adopted = await request(app.getHttpServer()).put(`${path}/${original.body.id}`).set('Cookie',cookie).set('x-csrf-token',csrf).set('Idempotency-Key',randomUUID())
      .send({ expectedVersion: 1, customerId: null, fields: { defectDescription: null } }).expect(200);
    expect(adopted.body).toMatchObject({ status: 'FOLLOWING', customerId: null, normalized: { defectDescription: null, mileage: null } });
    await request(app.getHttpServer()).get(`${base}/complaints/${original.body.id}`).set('Cookie',cookie).expect(409);
    await request(app.getHttpServer()).get(`${base}/complaints/${original.body.id}/8d`).set('Cookie',cookie).expect(409);
    await request(app.getHttpServer()).put(`${base}/complaints/${original.body.id}`).set('Cookie',cookie).set('x-csrf-token',csrf).set('Idempotency-Key',randomUUID())
      .send({ expectedVersion: adopted.body.version, defectDescription: 'legacy bypass' }).expect(409);
    const legacyList = await request(app.getHttpServer()).get(`${base}/complaints`).set('Cookie',cookie).expect(200);
    expect(legacyList.body.map((row: { id: string }) => row.id)).not.toContain(original.body.id);
  });
  it('lists original customer documents on the formal ledger without using the fenced legacy entry or changing quantities', async () => {
    const created = await post('', registration({ complaintType: 'AFTER_SALES', quantity: 2, batch: 'Customer-list-only batch' })).expect(201);
    const endpoint = `${path}/${created.body.id}/attachments`;
    await request(app.getHttpServer()).get(endpoint).expect(401);
    const empty = await request(app.getHttpServer()).get(endpoint).set('Cookie', cookie).expect(200);
    expect(empty.body).toEqual([]);
    const initialized = await request(app.getHttpServer()).post('/api/v1/files/uploads').set('Cookie', cookie)
      .set('x-csrf-token', csrf).set('Idempotency-Key', randomUUID()).send({ resourceType: 'CustomerComplaint', resourceId: created.body.id,
        originalName: 'customer-list.txt', contentType: 'text/plain', sizeBytes: 5, sha256: 'a'.repeat(64) }).expect(201);
    const listed = await request(app.getHttpServer()).get(endpoint).set('Cookie', cookie).expect(200);
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0]).toMatchObject({ id: initialized.body.file.id, resourceType: 'CustomerComplaint', resourceId: created.body.id,
      status: 'QUARANTINED', scanStatus: 'WAITING_UPLOAD' });
    const unchanged = await request(app.getHttpServer()).get(`${path}/${created.body.id}`).set('Cookie', cookie).expect(200);
    expect(unchanged.body).toMatchObject({ version: created.body.version, normalized: { quantity: 2 }, status: 'FOLLOWING' });
    await request(app.getHttpServer()).get(`/api/v1/customer-quality/complaints/${created.body.id}/attachments`).set('Cookie', cookie).expect(409);
    await request(app.getHttpServer()).get(`${path}/${randomUUID()}/attachments`).set('Cookie', cookie).expect(404);
    const grant = await prisma.userRole.findFirstOrThrow({ where: { userId, organizationId } });
    const writePermission = await prisma.permission.findUniqueOrThrow({ where: { code: 'customer-quality:complaints:write' } });
    await prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: grant.roleId, permissionId: writePermission.id } } });
    const readOnly = await request(app.getHttpServer()).get(endpoint).set('Cookie', cookie).expect(200);
    expect(readOnly.body.map((file: { id: string }) => file.id)).toEqual([initialized.body.file.id]);
    await request(app.getHttpServer()).post('/api/v1/files/uploads').set('Cookie', cookie)
      .set('x-csrf-token', csrf).set('Idempotency-Key', randomUUID()).send({ resourceType: 'CustomerComplaint', resourceId: created.body.id,
        originalName: 'forbidden.txt', contentType: 'text/plain', sizeBytes: 5, sha256: 'b'.repeat(64) }).expect(403);
    expect(await prisma.fileObject.count({ where: { resourceId: created.body.id } })).toBe(1);
    const permission = await prisma.permission.findUniqueOrThrow({ where: { code: 'customer-quality:complaints:read' } });
    await prisma.rolePermission.delete({ where: { roleId_permissionId: { roleId: grant.roleId, permissionId: permission.id } } });
    await request(app.getHttpServer()).get(endpoint).set('Cookie', cookie).expect(403);
  });
});
