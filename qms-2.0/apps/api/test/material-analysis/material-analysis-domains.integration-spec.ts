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
    const { analysis, f, sqe, outsider, profile, db } = await fixture(['process-quality:defects:read', 'process-quality:defects:write', 'process-quality:materials:review']);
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
    await configuration.update(sqe.actor, { expectedVersion: 0, boards: [{ board: 'ANALYSIS', positionIds: [f.owner.assignment.positionId] }] },
      randomUUID(), randomUUID());

    expect(await analysis.state(outsider.actor, first)).toMatchObject({ eligible: true, analysisCompleted: false, canCreate: true });
    const profilePermission = await db.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:profiles:read' } });
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ eligible: true, analysisCompleted: false, canCreate: true,
      sourceLabel: source.description, materialCode: 'PART-A', supplierId: profile.id, supplierName: profile.displayName,
      defectDescription: source.description, traceCode: source.traceCode, responsibleSqeId: sqe.actor.id, responsibleSqeName: expect.any(String) });
    await db.rolePermission.delete({ where: { roleId_permissionId: { roleId: f.role.id, permissionId: profilePermission.id } } });
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ sourceComplete: true, supplierId: null, supplierName: null });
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
    const firstRequest = await analysis.create(sqe.actor, { ...first, sourceVersion: changed.version, dueOn, assigneeUserId: sqe.actor.id }, randomUUID(), randomUUID());
    await expect(analysis.create(sqe.actor, { ...first, sourceVersion: changed.version, dueOn, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_ALREADY_ACTIVE' } });
    const secondRequest = await analysis.create(sqe.actor, { ...second, sourceVersion: changed.version, dueOn, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID());
    expect(firstRequest).toMatchObject({ ...first, materialCode: 'PART-A', status: 'PENDING', assigneeUserId: sqe.actor.id });
    expect(secondRequest).toMatchObject({ ...second, materialCode: 'PART-B', status: 'PENDING', assigneeUserId: outsider.actor.id });
    expect(await analysis.state(sqe.actor, second)).toMatchObject({ responsibleSqeId: null, latestRequestId: secondRequest.id });
    expect(firstRequest.id).not.toBe(secondRequest.id);
    const revised = await process.update(sqe.actor, source.id, { expectedVersion: changed.version, analysisProgress: originalProgress }, randomUUID(), randomUUID());
    const restored = await process.update(sqe.actor, source.id, { expectedVersion: revised.version, analysisProgress: changed.analysisProgress }, randomUUID(), randomUUID());
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ sourceVersion: restored.version, analysisCompleted: false });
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
    const opened = await ledger.failureAnalysisLifecycle(sqe.actor, source.id, { action: 'OPEN' }, randomUUID(), randomUUID());
    const saved = await ledger.maintain(sqe.actor, source.id, { stage: 'ANALYSIS', expectedVersion: opened.version, materials: codes.map(materialCode => ({ materialCode })) }, randomUUID(), randomUUID());
    const row = await ledger.detail(sqe.actor, source.id);
    expect(row.maintenance.materials).toHaveLength(2);
    const issued = [];
    for (const material of row.maintenance.materials ?? []) {
      expect(await analysis.state(sqe.actor, { ...ref, materialId: material.id })).toMatchObject({ sourceVersion: saved.version, analysisCompleted: false, canCreate: true });
      issued.push(await analysis.create(sqe.actor, { ...ref, materialId: material.id, sourceVersion: saved.version }, randomUUID(), randomUUID()));
    }
    expect(issued).toMatchObject(codes.map((code, index) => ({ ...ref, materialCode: code, status: 'PENDING', assigneeUserId: null,
      number: expect.stringMatching(new RegExp('^ZX-MFA-\\d{4}000' + (index + 1) + '$')) })));
    await ledger.failureAnalysisLifecycle(sqe.actor, source.id, { action: 'CLOSE' }, randomUUID(), randomUUID());
    expect(await analysis.detail(sqe.actor, issued[0]!.id)).toMatchObject({ sourceId: source.id, status: 'PENDING' });
  }, 120_000);
});
