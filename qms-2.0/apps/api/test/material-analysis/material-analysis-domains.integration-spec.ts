import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { CustomerComplaintLedgerService } from '../../src/modules/customer-quality/customer-complaint-ledger.service.js';
import { MaterialAnalysisService } from '../../src/modules/material-analysis/material-analysis.service.js';
import { ProcessDefectLedgerService } from '../../src/modules/process-quality/process-defect-ledger.service.js';
import { ProcessLedgerWorkflowConfigurationService } from '../../src/modules/process-quality/process-ledger-workflow-configuration.service.js';
import { importLedgerComplaint } from '../customer-quality/customer-ledger.fixture.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';
import { supplierEightDFixture } from '../supplier-quality/supplier-eight-d.fixture.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) {
  throw new Error('Material analysis source coverage requires disposable loopback PostgreSQL.');
}

const analysisPermissions = ['material-analysis:requests:read', 'material-analysis:requests:create', 'material-analysis:requests:handle', 'material-analysis:requests:assign'];
const dueOn = '2027-01-30';

describe('material analysis eligibility for process and customer ledgers', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  }, 120_000);

  afterAll(async () => { await app?.close(); });

  async function fixture(sourcePermissions: string[]) {
    const fixture = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    const { db, f } = fixture;
    const codes = [...analysisPermissions, ...sourcePermissions];
    const permissions = await db.permission.findMany({ where: { code: { in: codes } }, select: { id: true } });
    expect(permissions).toHaveLength(codes.length);
    await db.rolePermission.createMany({ data: permissions.map(permission => ({ roleId: f.role.id, permissionId: permission.id })), skipDuplicates: true });
    return { ...fixture, analysis: app.get(MaterialAnalysisService) };
  }

  it('permits separate process materials without making analysis confirmation a gate', async () => {
    const { analysis, f, sqe, outsider, profile, db, http, otherVendor } = await fixture(['process-quality:defects:read', 'process-quality:defects:write', 'process-quality:materials:review']);
    const process = app.get(ProcessDefectLedgerService);
    const originalProgress = 'Source inspection found a crack';
    const source = await process.create(sqe.actor, { factoryCode: 'FACTORY_1', occurredAt: new Date('2026-12-19T08:00:00.000Z'),
      productCode: 'PROCESS-PRODUCT', traceCode: randomUUID(),
      description: 'Two possible defective components', responsibilityCategory: 'MATERIAL', analysisProgress: originalProgress,
      materials: ['PART-A', 'PART-B'].map((materialCode, index) => ({ materialCode, supplierProfileId: profile.id, ...(index === 0 ? { sqeUserId: sqe.actor.id } : {}) })),
    }, randomUUID(), randomUUID());
    const refs = source.materials.map(material => ({ sourceDomain: 'PROCESS' as const, sourceId: source.id, materialId: material.id }));
    expect(refs).toHaveLength(2);
    const first = refs[0]!;
    const second = refs[1]!;
    const configuration = app.get(ProcessLedgerWorkflowConfigurationService);
    await configuration.update(sqe.actor, { expectedVersion: 0, boards: [
      { board: 'ANALYSIS', positionIds: [f.owner.assignment.positionId] },
      { board: 'RESPONSIBILITY', positionIds: [f.owner.assignment.positionId] },
    ] },
      randomUUID(), randomUUID());

    expect(await analysis.state(outsider.actor, first)).toMatchObject({ eligible: true, analysisCompleted: false, canCreate: true });
    const profilePermission = await db.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:profiles:read' } });
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ eligible: true, analysisCompleted: false, canCreate: true,
      sourceLabel: source.description, materialCode: 'PART-A', supplierId: profile.id, supplierName: profile.displayName,
      defectDescription: source.description, traceCode: source.traceCode, responsibleSqeId: sqe.actor.id, responsibleSqeName: expect.any(String) });
    await db.rolePermission.delete({ where: { roleId_permissionId: { roleId: f.role.id, permissionId: profilePermission.id } } });
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ sourceComplete: true, supplierId: null, supplierName: null });
    await db.rolePermission.create({ data: { roleId: f.role.id, permissionId: profilePermission.id } });
    await expect(analysis.confirm(outsider.actor, { ...first, expectedVersion: source.version }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ status: 403 });
    const confirmed = await analysis.confirm(sqe.actor, { ...first, expectedVersion: source.version }, randomUUID(), randomUUID());
    expect(confirmed).toMatchObject({ analysisCompleted: true, canCreate: true });
    const changed = await process.update(sqe.actor, source.id, { expectedVersion: source.version, analysisProgress: 'A subsequent measurement revised the finding' },
      randomUUID(), randomUUID());
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ sourceVersion: changed.version, analysisCompleted: false, canCreate: true });
    await expect(analysis.confirm(sqe.actor, { ...first, expectedVersion: source.version }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'CONCURRENCY_CONFLICT' } });
    await analysis.confirm(sqe.actor, { ...first, expectedVersion: changed.version }, randomUUID(), randomUUID());
    const firstRequest = await analysis.create(sqe.actor, { ...first, sourceVersion: changed.version, dueOn, confirmMaterialSync: true, assigneeUserId: sqe.actor.id }, randomUUID(), randomUUID());
    await expect(analysis.create(sqe.actor, { ...first, sourceVersion: (await analysis.state(sqe.actor, first)).sourceVersion, dueOn, confirmMaterialSync: true, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_ALREADY_ACTIVE' } });
    const secondRequest = await analysis.create(sqe.actor, { ...second, sourceVersion: (await analysis.state(sqe.actor, second)).sourceVersion, dueOn, confirmMaterialSync: true, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID());
    expect(firstRequest).toMatchObject({ ...first, materialCode: 'PART-A', status: 'PENDING', assigneeUserId: sqe.actor.id });
    expect(secondRequest).toMatchObject({ ...second, materialCode: 'PART-B', status: 'PENDING', assigneeUserId: outsider.actor.id });
    expect(await analysis.state(sqe.actor, second)).toMatchObject({ responsibleSqeId: outsider.actor.id, latestRequestId: secondRequest.id });
    expect(firstRequest.id).not.toBe(secondRequest.id);
    const revised = await process.update(sqe.actor, source.id, { expectedVersion: (await analysis.state(sqe.actor, second)).sourceVersion, analysisProgress: originalProgress }, randomUUID(), randomUUID());
    const restored = await process.update(sqe.actor, source.id, { expectedVersion: revised.version, analysisProgress: changed.analysisProgress }, randomUUID(), randomUUID());
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ sourceVersion: restored.version, analysisCompleted: false });
    const replacement = await db.supplierBusinessProfile.create({ data: { ownerOrganizationId: f.org.id, supplierOrganizationId: otherVendor.org.id,
      businessCode: randomUUID(), displayName: 'MFA replacement supplier' } });
    await process.update(sqe.actor, source.id, { expectedVersion: restored.version, confirmMaterialSync: true, materials: [
      { id: first.materialId, materialCode: 'PART-A', supplierProfileId: replacement.id, sqeUserId: sqe.actor.id },
      { id: second.materialId, materialCode: 'PART-B', supplierProfileId: profile.id },
    ] }, randomUUID(), randomUUID());
    expect(await analysis.detail(sqe.actor, firstRequest.id)).toMatchObject({ supplierName: replacement.displayName });
    expect(await analysis.list(sqe.actor, { search: replacement.displayName })).toMatchObject({ total: 1, items: [{ id: firstRequest.id, supplierName: replacement.displayName }] });
    expect(await analysis.list(sqe.actor, { supplierName: replacement.displayName, supplierId: replacement.id })).toMatchObject({ total: 1, items: [{ id: firstRequest.id }] });
    expect(await analysis.list(sqe.actor, { supplierId: profile.id })).toMatchObject({ total: 1, items: [{ id: secondRequest.id }] });
    await db.rolePermission.delete({ where: { roleId_permissionId: { roleId: f.role.id, permissionId: profilePermission.id } } });
    const deniedDetail = (await http(outsider.cookie, 'get', 'material-analysis/' + firstRequest.id).expect(200)).body;
    expect(deniedDetail).toMatchObject({ supplierName: null, materialCode: 'PART-A' });
    expect(await analysis.list(outsider.actor, { search: 'PART-A' })).toMatchObject({ total: 1, items: [{ id: firstRequest.id, supplierName: null }] });
    for (const value of [replacement, profile]) {
      expect(await analysis.list(outsider.actor, { search: value.displayName })).toMatchObject({ total: 0, items: [] });
      expect(await analysis.list(outsider.actor, { supplierName: value.displayName })).toMatchObject({ total: 0, items: [] });
      expect(await analysis.list(outsider.actor, { supplierId: value.id })).toMatchObject({ total: 0, items: [] });
    }
  }, 120_000);

  it('creates separate requests from saved customer material IDs and keeps them visible when FA is hidden', async () => {
    const { analysis, db, f, sqe } = await fixture(['customer-quality:complaints:read', 'customer-quality:complaints:write']);
    const ledger = app.get(CustomerComplaintLedgerService);
    const materialCode = 'COMPLAINT-MAT';
    const codes = [materialCode, 'COMPLAINT-MAT-SECOND'];
    await db.materialMaster.createMany({ data: codes.map(materialCode => ({ organizationId: f.org.id, materialCode, materialName: 'Customer defect material',
      createdById: sqe.actor.id, updatedById: sqe.actor.id })) });
    const source = await importLedgerComplaint(ledger, sqe.actor, { complaintType: 'AFTER_SALES', defectDescription: 'Customer reported intermittent contact' });
    const ref = { sourceDomain: 'CUSTOMER' as const, sourceId: source.id };
    const opened = await ledger.failureAnalysisLifecycle(sqe.actor, source.id, { action: 'OPEN', analysisUserId: sqe.actor.id, analysisDueOn: '2027-03-01' }, randomUUID(), randomUUID());
    const saved = await ledger.maintain(sqe.actor, source.id, { stage: 'ANALYSIS', confirmMaterialSync: true, expectedVersion: opened.version,
      materials: codes.map((materialCode, index) => ({ materialCode, ...(index === 0 ? { manufacturer: '原厂甲' } : {}) })) }, randomUUID(), randomUUID());
    const row = await ledger.detail(sqe.actor, source.id);
    expect(row.maintenance.materials).toHaveLength(2);
    const issued = [];
    for (const material of row.maintenance.materials ?? []) {
      expect(await analysis.state(sqe.actor, { ...ref, materialId: material.id })).toMatchObject({ sourceVersion: saved.version, analysisCompleted: false, canCreate: true });
      issued.push(await analysis.create(sqe.actor, { ...ref, materialId: material.id, sourceVersion: saved.version, manufacturer: '历史填写原厂', sampleQuantity: 4 }, randomUUID(), randomUUID()));
    }
    expect(issued).toMatchObject(codes.map((code, index) => ({ ...ref, materialCode: code, status: 'PENDING', assigneeUserId: null,
      number: expect.stringMatching(new RegExp('^ZX-MFA-\\d{4}000' + (index + 1) + '$')) })));
    const [first, second] = issued;
    const materials = row.maintenance.materials!.map(({ id, materialCode }) => ({ id, materialCode }));
    expect(first).toMatchObject({ manufacturer: '原厂甲', manufacturerFromSource: true });
    expect(second).toMatchObject({ manufacturer: '历史填写原厂', manufacturerFromSource: false });
    const revised = await ledger.maintain(sqe.actor, source.id, { stage: 'ANALYSIS', confirmMaterialSync: true, expectedVersion: saved.version,
      materials: [{ ...materials[0]!, manufacturer: '原厂乙' }, materials[1]!] }, randomUUID(), randomUUID());
    expect(await analysis.list(sqe.actor, { manufacturer: '原厂乙', pageSize: 1 })).toMatchObject({ total: 1, items: [{ id: first!.id, manufacturer: '原厂乙' }] });
    expect(await analysis.list(sqe.actor, { manufacturer: '原厂甲' })).toMatchObject({ total: 0 });
    expect(await analysis.list(sqe.actor, { search: '原厂乙', materialCode: codes[1] })).toMatchObject({ total: 0 });
    expect(await analysis.list(sqe.actor, { manufacturer: '历史填写原厂' })).toMatchObject({ total: 1, items: [{ id: second!.id }] });
    await ledger.maintain(sqe.actor, source.id, { stage: 'ANALYSIS', confirmMaterialSync: true, expectedVersion: revised.version,
      materials: [{ ...materials[0]!, manufacturer: null }, materials[1]!] }, randomUUID(), randomUUID());
    expect(await analysis.list(sqe.actor, { manufacturer: '原厂乙' })).toMatchObject({ total: 0 });
    expect(await analysis.list(sqe.actor, { manufacturerPresence: 'EMPTY' })).toMatchObject({ total: 1, items: [{ id: first!.id, manufacturer: null }] });
    await expect(ledger.failureAnalysisLifecycle(sqe.actor, source.id, { action: 'CLOSE', confirmStop: true }, randomUUID(), randomUUID())).rejects.toMatchObject({ response: { code: 'CUSTOMER_LEDGER_MATERIAL_ANALYSIS_ACTIVE' } });
    expect(await analysis.detail(sqe.actor, first!.id)).toMatchObject({ sourceId: source.id, status: 'PENDING', manufacturer: null, sampleQuantity: 4, sourceChanged: false });
    expect(await db.materialAnalysis.findUniqueOrThrow({ where: { id: first!.id } })).toMatchObject({ sourceSnapshot: { manufacturer: '原厂甲' }, details: { manufacturer: '历史填写原厂' } });
    const reopened = await ledger.failureAnalysisLifecycle(sqe.actor, source.id, { action: 'OPEN', analysisUserId: sqe.actor.id, analysisDueOn: '2027-03-01' }, randomUUID(), randomUUID());
    await ledger.maintain(sqe.actor, source.id, { stage: 'ANALYSIS', confirmMaterialSync: true, expectedVersion: reopened.version, materials: [materials[1]!] }, randomUUID(), randomUUID());
    expect(await analysis.detail(sqe.actor, first!.id)).toMatchObject({ sourceId: source.id, materialCode: codes[0], manufacturer: '原厂甲', sourceChanged: true });
    expect(await analysis.list(sqe.actor, { manufacturer: '原厂甲' })).toMatchObject({ total: 1, items: [{ id: first!.id, materialCode: codes[0] }] });
    await db.materialAnalysis.createMany({ data: Array.from({ length: 251 }, (_, index) => ({
      organizationId: f.org.id, sourceDomain: ref.sourceDomain, sourceId: source.id, sourceVersion: reopened.version,
      materialObjectId: materials[1]!.id, number: 'BATCH-RETAINED-' + index, sourceSnapshot: {}, details: {}, status: 'WITHDRAWN',
      materialCode: 'OLD-SNAPSHOT-ONLY', submittedById: sqe.actor.id,
    })) });
    expect(await analysis.list(sqe.actor, { materialCode: codes[1], page: 252, pageSize: 1 }))
      .toMatchObject({ page: 252, total: 252, items: [{ materialCode: codes[1] }] });
    expect(await analysis.list(sqe.actor, { materialCode: 'OLD-SNAPSHOT-ONLY' })).toMatchObject({ total: 0 });
  }, 120_000);
});
