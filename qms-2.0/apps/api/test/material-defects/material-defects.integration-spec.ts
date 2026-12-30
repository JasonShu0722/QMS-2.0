import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { MaterialDefectsModule } from '../../src/modules/material-defects/material-defects.module.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';
import { supplierEightDFixture } from '../supplier-quality/supplier-eight-d.fixture.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) {
  throw new Error('Material unified ledger requires disposable loopback PostgreSQL.');
}

describe('material unified ledger', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = (await Test.createTestingModule({ imports: [AppModule, MaterialDefectsModule] }).compile()).createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  }, 120_000);
  afterAll(async () => { await app?.close(); });

  it('includes saved incoming drafts, filters matching material rows, and deduplicates visible current 8D links', async () => {
    const { db, f, http, sqe, vendor, draft, profile } = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    const org = f.org.id;
    function grant(code: string) {
      return db.permission.findUniqueOrThrow({ where: { code } }).then(permission => db.rolePermission.create({ data: { roleId: f.role.id, permissionId: permission.id } }));
    }
    for (const code of ['material-defects:ledger:read', 'supplier-incoming:defects:read', 'customer-quality:complaints:read', 'process-quality:defects:read', 'problem-index:read']) {
      await grant(code);
    }
    const problem = await db.problemIndex.findFirstOrThrow({ where: { organizationId: org, sourceId: draft.id, domainCode: 'supplier-quality' } });
    const addSource = (sourceDomain: string, sourceType: string, sourceId: string) => db.domainSourceIssueLink.create({ data: {
      organizationId: org, problemIndexId: problem.id, sourceDomain, sourceType, sourceId, sourceVersion: 1, sourceSnapshot: {}, createdBy: sqe.actor.id,
    } });
    const incomingId = randomUUID();
    await db.$executeRaw`INSERT INTO supplier_incoming_defects (id, owner_organization_id, facts, created_by_id)
      VALUES (${incomingId}::uuid, ${org}::uuid, '{"oaNumber":"OA-100","materialCode":"M-01","supplierName":"甲供应商"}'::jsonb, ${sqe.actor.id}::uuid)`;
    const customer = await db.customerQualityComplaint.create({ data: { organizationId: org, complaintNumber: randomUUID(), createdById: sqe.actor.id, updatedById: sqe.actor.id } });
    const customerProjectId = randomUUID();
    await db.$executeRaw`INSERT INTO component_project_records (id, organization_id, code, name, stage, created_by_user_id, updated_by_user_id)
      VALUES (${customerProjectId}::uuid, ${org}::uuid, 'CUSTOMER-PROJECT-77', 'Customer project', 'MASS_PRODUCTION', ${sqe.actor.id}::uuid, ${sqe.actor.id}::uuid)`;
    await db.$executeRaw`INSERT INTO component_project_mappings (organization_id, component_code, project_record_id, created_by_user_id, updated_by_user_id)
      VALUES (${org}::uuid, 'CUSTOMER-COMPONENT', ${customerProjectId}::uuid, ${sqe.actor.id}::uuid, ${sqe.actor.id}::uuid)`;
    await db.$executeRaw`UPDATE customer_quality_complaints SET ledger_maintenance = '{"responsibilityCategory":"MATERIAL","materialCode":"M-01"}'::jsonb,
      ledger_normalized = '{"componentCode":"CUSTOMER-COMPONENT","projectCode":"STALE-PROJECT-77"}'::jsonb WHERE id = ${customer.id}::uuid`;
    const process = await db.processDefect.create({ data: { organizationId: org, description: 'Material fault', projectCode: 'PROJ-UNIQUE-88', responsibilityCategory: 'MATERIAL',
      createdById: sqe.actor.id, updatedById: sqe.actor.id } });
    await db.$executeRaw`INSERT INTO process_defect_material_items (id, organization_id, defect_id, position, material_code, material_batch, supplier_profile_id, created_by_id, updated_by_id)
      VALUES (${randomUUID()}::uuid, ${org}::uuid, ${process.id}::uuid, 1, 'M-01', 'Batch-A', NULL, ${sqe.actor.id}::uuid, ${sqe.actor.id}::uuid),
        (${randomUUID()}::uuid, ${org}::uuid, ${process.id}::uuid, 2, 'M-02', 'Batch-B', ${profile.id}::uuid, ${sqe.actor.id}::uuid, ${sqe.actor.id}::uuid)`;
    const processLink = await addSource('process-quality', 'process-defect', process.id);
    const customerLink = await addSource('customer-quality', 'customer-complaint', customer.id);
    const ledger = 'material-defects/ledger';
    const eightD = 'material-defects/eight-d';
    expect((await http(sqe.cookie, 'get', `${ledger}?pageSize=1`).expect(200)).body).toMatchObject({
      total: 3, items: [{ id: incomingId, source: 'INCOMING', status: 'DRAFT', sourceNumber: 'OA-100' }],
    });
    const filter = encodeURIComponent(JSON.stringify({ logic: 'ALL', items: [{ field: 'materialCode', operator: 'EQ', value: 'M-01' },
      { field: 'materialBatch', operator: 'EQ', value: 'Batch-B' }] }));
    expect((await http(sqe.cookie, 'get', `${ledger}?filters=${filter}`).expect(200)).body).toMatchObject({ total: 0, items: [] });
    expect((await http(sqe.cookie, 'get', eightD).expect(200)).body).toMatchObject({ total: 1, items: [{ id: problem.id, version: problem.version,
      sources: [{ id: customer.id, source: 'CUSTOMER' }, { id: process.id, source: 'PROCESS' }] }] });
    expect((await http(sqe.cookie, 'get', `${ledger}?search=unique-88&pageSize=1`).expect(200)).body).toMatchObject({ total: 1, items: [{ id: process.id }] });
    expect((await http(sqe.cookie, 'get', `${eightD}?search=unique-88`).expect(200)).body).toMatchObject({ total: 1, items: [{ id: problem.id }] });
    expect((await http(sqe.cookie, 'get', `${eightD}?search=nonconformity`).expect(200)).body).toMatchObject({ total: 1, items: [{ id: problem.id }] });
    expect((await http(sqe.cookie, 'get', `${eightD}?search=supplier%20defect`).expect(200)).body).toMatchObject({ total: 1, items: [{ id: problem.id }] });
    expect((await http(sqe.cookie, 'get', `${ledger}?search=customer-project-77`).expect(200)).body).toMatchObject({ total: 1, items: [{ id: customer.id }] });
    expect((await http(sqe.cookie, 'get', `${eightD}?search=customer-project-77`).expect(200)).body).toMatchObject({ total: 1, items: [{ id: problem.id }] });
    expect((await http(sqe.cookie, 'get', `${eightD}?search=stale-project-77`).expect(200)).body).toMatchObject({ total: 0, items: [] });
    await db.user.update({ where: { id: sqe.actor.id }, data: { fullName: '物料责任工程师' } });
    const customerMaterials = [
      { id: randomUUID(), materialCode: 'M-01', materialBatch: 'Customer-A', responsibleSqeId: sqe.actor.id },
      { id: randomUUID(), materialCode: 'M-02', materialBatch: 'Customer-B' },
    ];
    await db.$executeRaw`UPDATE customer_quality_complaints SET ledger_maintenance = ledger_maintenance || ${JSON.stringify({ materials: customerMaterials })}::jsonb WHERE id = ${customer.id}::uuid`;
    const customerBatch = (value: string) => encodeURIComponent(JSON.stringify({ logic: 'ALL', items: [
      { field: 'materialBatch', operator: 'EQ', value }, { field: 'sqeName', operator: 'EQ', value: '物料责任工程师' },
    ] }));
    expect((await http(sqe.cookie, 'get', `${ledger}?filters=${customerBatch('Customer-A')}`).expect(200)).body).toMatchObject({ total: 1,
      items: [{ id: customer.id, materials: [{ materialBatch: 'Customer-A', sqeUserId: sqe.actor.id, sqeName: '物料责任工程师' }, { materialBatch: 'Customer-B', sqeUserId: null }] }] });
    expect((await http(sqe.cookie, 'get', `${ledger}?filters=${customerBatch('Customer-B')}`).expect(200)).body).toMatchObject({ total: 0 });
    const customerPermission = await db.permission.findUniqueOrThrow({ where: { code: 'customer-quality:complaints:read' } });
    await db.rolePermission.deleteMany({ where: { roleId: f.role.id, permissionId: customerPermission.id } });
    expect((await http(sqe.cookie, 'get', eightD).expect(200)).body).toMatchObject({ total: 1, items: [{ id: problem.id, sources: [{ id: process.id, source: 'PROCESS' }] }] });
    expect((await http(sqe.cookie, 'get', `${eightD}?search=customer-project-77`).expect(200)).body).toMatchObject({ total: 0, items: [] });
    await db.domainSourceIssueLink.updateMany({ where: { id: { in: [processLink.id, customerLink.id] } }, data: { removedAt: new Date() } });
    expect((await http(sqe.cookie, 'get', eightD).expect(200)).body).toMatchObject({ total: 0, items: [] });

    const projectId = randomUUID(), selectionId = randomUUID(), previewId = randomUUID();
    const copySources = JSON.stringify([{ kind: 'NEW_PRODUCT_SELECTION', sourceId: selectionId, sourceVersion: 1 }]);
    const fixtureDigest = '0'.repeat(64);
    await db.$executeRaw`INSERT INTO new_product_projects (id, organization_id, code, name, product_code, created_by_id)
      VALUES (${projectId}::uuid, ${org}::uuid, 'P-1', 'Pilot project', 'P-1', ${sqe.actor.id}::uuid)`;
    await db.$executeRaw`INSERT INTO new_product_defect_selections (id, organization_id, project_id, defect_id, source_version, source_snapshot, selected_by_id)
      VALUES (${selectionId}::uuid, ${org}::uuid, ${projectId}::uuid, ${process.id}::uuid, 1, '{}'::jsonb, ${sqe.actor.id}::uuid)`;
    await db.$executeRaw`INSERT INTO supplier_copy_previews (id, organization_id, actor_user_id, actor_session_id, supplier_profile_id, sources, projection_digest, profile_digest, expires_at)
      VALUES (${previewId}::uuid, ${org}::uuid, ${sqe.actor.id}::uuid, ${sqe.actor.sessionId}::uuid, ${profile.id}::uuid,
        ${copySources}::jsonb, ${fixtureDigest}, ${fixtureDigest}, CURRENT_TIMESTAMP + interval '15 minutes')`;
    await db.$executeRaw`INSERT INTO supplier_copy_provenance (id, organization_id, preview_id, supplier_problem_id, actor_user_id, sources, projection_digest)
      VALUES (${randomUUID()}::uuid, ${org}::uuid, ${previewId}::uuid, ${draft.id}::uuid, ${sqe.actor.id}::uuid, ${copySources}::jsonb, ${fixtureDigest})`;
    expect((await http(sqe.cookie, 'get', eightD).expect(200)).body).toMatchObject({ total: 0, items: [] });
    await grant('new-product-quality:projects:read');
    expect((await http(sqe.cookie, 'get', eightD).expect(200)).body).toMatchObject({ total: 1, items: [{ id: problem.id, sources: [{ id: process.id, source: 'PROCESS' }] }] });
    expect((await http(sqe.cookie, 'get', `${ledger}?source=PROCESS`).expect(200)).body).toMatchObject({ total: 1, items: [{ id: process.id, eightDs: [{ id: problem.id }] }] });
    await http(vendor.cookie, 'get', ledger).expect(403);
    await http(sqe.cookie, 'get', `${ledger}?organizationId=${vendor.org.id}`).expect(403);
  }, 120_000);
});
