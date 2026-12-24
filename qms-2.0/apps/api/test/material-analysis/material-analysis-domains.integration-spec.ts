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

const analysisPermissions = ['material-analysis:requests:read', 'material-analysis:requests:create', 'material-analysis:requests:handle'];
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

  it('requires the source analysis position, invalidates changed analysis and permits separate process materials', async () => {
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

    expect(await analysis.state(outsider.actor, first)).toMatchObject({ eligible: true, analysisCompleted: false, canConfirm: false, canCreate: false });
    const profilePermission = await db.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:profiles:read' } });
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ eligible: true, analysisCompleted: false, canConfirm: true, canCreate: false,
      sourceLabel: source.id, materialCode: 'PART-A', supplierId: profile.id, supplierName: profile.displayName,
      defectDescription: source.description, traceCode: source.traceCode, responsibleSqeId: sqe.actor.id, responsibleSqeName: expect.any(String) });
    await db.rolePermission.delete({ where: { roleId_permissionId: { roleId: f.role.id, permissionId: profilePermission.id } } });
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ sourceComplete: true, supplierId: null, supplierName: null });
    await expect(analysis.confirm(outsider.actor, { ...first, expectedVersion: source.version }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ status: 403 });
    await expect(analysis.create(sqe.actor, { ...first, sourceVersion: source.version, dueOn }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_SOURCE_NOT_READY' } });

    const confirmed = await analysis.confirm(sqe.actor, { ...first, expectedVersion: source.version }, randomUUID(), randomUUID());
    expect(confirmed).toMatchObject({ analysisCompleted: true, canCreate: true });
    const changed = await process.update(sqe.actor, source.id, { expectedVersion: source.version, analysisProgress: 'A subsequent measurement revised the finding' },
      randomUUID(), randomUUID());
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ sourceVersion: changed.version, analysisCompleted: false, canCreate: false });
    await expect(analysis.create(sqe.actor, { ...first, sourceVersion: changed.version, dueOn }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_SOURCE_NOT_READY' } });
    await expect(analysis.confirm(sqe.actor, { ...first, expectedVersion: source.version }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'CONCURRENCY_CONFLICT' } });
    await analysis.confirm(sqe.actor, { ...first, expectedVersion: changed.version }, randomUUID(), randomUUID());
    const firstRequest = await analysis.create(sqe.actor, { ...first, sourceVersion: changed.version, dueOn }, randomUUID(), randomUUID());
    await expect(analysis.create(sqe.actor, { ...first, sourceVersion: changed.version, dueOn, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_ASSIGNEE_INVALID' } });
    const secondRequest = await analysis.create(sqe.actor, { ...second, sourceVersion: changed.version, dueOn, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID());
    expect(firstRequest).toMatchObject({ ...first, materialCode: 'PART-A', status: 'PENDING', assigneeUserId: sqe.actor.id });
    expect(secondRequest).toMatchObject({ ...second, materialCode: 'PART-B', status: 'PENDING', assigneeUserId: outsider.actor.id });
    expect(await analysis.state(sqe.actor, second)).toMatchObject({ responsibleSqeId: null, latestRequestId: secondRequest.id });
    expect(firstRequest.id).not.toBe(secondRequest.id);
    const revised = await process.update(sqe.actor, source.id, { expectedVersion: changed.version, analysisProgress: originalProgress }, randomUUID(), randomUUID());
    const restored = await process.update(sqe.actor, source.id, { expectedVersion: revised.version, analysisProgress: changed.analysisProgress }, randomUUID(), randomUUID());
    expect(await analysis.state(sqe.actor, first)).toMatchObject({ sourceVersion: restored.version, analysisCompleted: false });
  }, 120_000);

  it('uses the saved customer analysis date and material responsibility and validates the assigned SQE', async () => {
    const { analysis, db, f, sqe, outsider, profile } = await fixture(['customer-quality:complaints:read', 'customer-quality:complaints:write']);
    const ledger = app.get(CustomerComplaintLedgerService);
    const materialCode = 'COMPLAINT-MAT';
    await db.materialMaster.create({ data: { organizationId: f.org.id, materialCode, materialName: 'Customer defect material',
      createdById: sqe.actor.id, updatedById: sqe.actor.id } });
    const source = await importLedgerComplaint(ledger, sqe.actor, { complaintType: 'AFTER_SALES', defectDescription: 'Customer reported intermittent contact' });
    const ref = { sourceDomain: 'CUSTOMER' as const, sourceId: source.id };
    const analysisNotes = { analysisNotes: 'Contact measured', materialCode, supplierProfileId: profile.id };
    const preliminary = await ledger.maintain(sqe.actor, source.id, { stage: 'ANALYSIS', expectedVersion: source.version, ...analysisNotes }, randomUUID(), randomUUID());
    const classified = await ledger.maintain(sqe.actor, source.id, { stage: 'RESPONSIBILITY', expectedVersion: preliminary.version, responsibilityCategory: 'MATERIAL' }, randomUUID(), randomUUID());
    expect(await analysis.state(sqe.actor, ref)).toMatchObject({ eligible: true, analysisCompleted: false, canConfirm: false, canCreate: false });
    await expect(analysis.create(sqe.actor, { ...ref, sourceVersion: classified.version, dueOn, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_SOURCE_NOT_READY' } });
    const finished = await ledger.maintain(sqe.actor, source.id, { stage: 'ANALYSIS', expectedVersion: classified.version, analysisCompletedOn: '2026-12-19' }, randomUUID(), randomUUID());
    expect(await analysis.state(sqe.actor, ref)).toMatchObject({ sourceVersion: finished.version, eligible: true, analysisCompleted: true, canConfirm: false, canCreate: true });
    await expect(analysis.create(sqe.actor, { ...ref, sourceVersion: finished.version, dueOn }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_ASSIGNEE_INVALID' } });
    const issued = await analysis.create(sqe.actor, { ...ref, sourceVersion: finished.version, dueOn, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID());
    expect(issued).toMatchObject({ ...ref, materialCode, status: 'PENDING', assigneeUserId: outsider.actor.id });
  }, 120_000);
});
