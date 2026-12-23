import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { MaterialAnalysisService } from '../../src/modules/material-analysis/material-analysis.service.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';
import { supplierEightDFixture } from '../supplier-quality/supplier-eight-d.fixture.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) {
  throw new Error('Material analysis requires disposable loopback PostgreSQL.');
}

it('requires confirmed source facts, creates a single assigned request and retains history across retry', async () => {
  const app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  try {
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    const { db, f, http, profile, sqe, outsider, vendor } = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    const codes = ['supplier-incoming:defects:read', 'supplier-incoming:defects:write', 'material-analysis:requests:read',
      'material-analysis:requests:create', 'material-analysis:requests:handle'];
    const permissions = await db.permission.findMany({ where: { code: { in: codes } }, select: { id: true } });
    expect(permissions).toHaveLength(codes.length);
    await db.rolePermission.createMany({ data: permissions.map(permission => ({ roleId: f.role.id, permissionId: permission.id })), skipDuplicates: true });
    const materialCode = 'MATERIAL-ANALYSIS';
    await db.materialMaster.create({ data: { organizationId: f.org.id, materialCode, materialName: 'Fixture material',
      createdById: sqe.actor.id, updatedById: sqe.actor.id } });
    const draft = (await http(sqe.cookie, 'post', 'supplier-incoming/defects', {
      profileId: profile.id, materialCode, materialCategory: 'STRUCTURE', arrivalCategory: 'MASS_PRODUCTION',
      defectDescription: 'Incoming fixture crack', defectQuantity: 2, severity: 'LOW', responsibleSqeId: sqe.actor.id, reportReplyDueOn: '2027-01-30',
      oaNumber: 'fixture-source-search-label',
    }).expect(201)).body;
    const source = { sourceDomain: 'INCOMING', sourceId: draft.id } as const;
    const dueOn = '2027-01-30';
    await http(sqe.cookie, 'post', 'material-analysis', { ...source, sourceVersion: draft.version, dueOn }).expect(409);
    const submitted = (await http(sqe.cookie, 'put', `supplier-incoming/defects/${draft.id}/submit`, { expectedVersion: draft.version }).expect(200)).body;
    const create = { ...source, sourceVersion: submitted.version, dueOn };
    await http(sqe.cookie, 'post', 'material-analysis', create).expect(409);
    await http(sqe.cookie, 'post', 'material-analysis/source/confirm', { ...source, expectedVersion: submitted.version, conclusion: 'Crack isolated to incoming material' }).expect(201);
    const service = app.get(MaterialAnalysisService);
    const key = randomUUID();
    const concurrent = await Promise.allSettled([service.create(sqe.actor, create, randomUUID(), key), service.create(sqe.actor, create, randomUUID(), randomUUID())]);
    expect(concurrent.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(concurrent.filter(result => result.status === 'rejected')).toHaveLength(1);
    const winner = concurrent.find(result => result.status === 'fulfilled')!;
    expect(winner).toMatchObject({ value: expect.objectContaining({ status: 'PENDING', number: expect.stringMatching(/^MA-\d{4}-001$/) }) });
    if (winner.status !== 'fulfilled') throw new Error('Missing material analysis');
    const pending = winner.value;
    const path = `material-analysis/${pending.id}`;
    expect(await service.listAssignedToMe(sqe.actor)).toEqual(expect.arrayContaining([expect.objectContaining({ id: pending.id })]));
    expect(await service.listAssignedToMe(outsider.actor)).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: pending.id })]));
    await http(vendor.cookie, 'get', path).expect(403);
    await expect(service.mutate(outsider.actor, pending.id, { expectedVersion: pending.version, action: 'ACCEPT' }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'FEATURE_PERMISSION_DENIED' } });
    const handling = await service.mutate(sqe.actor, pending.id, { expectedVersion: pending.version, action: 'ACCEPT' }, randomUUID(), randomUUID());
    await expect(service.mutate(sqe.actor, pending.id, { expectedVersion: pending.version, action: 'UPDATE', plan: 'Stale' }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'CONCURRENCY_CONFLICT' } });
    await expect(service.mutate(sqe.actor, pending.id, { expectedVersion: handling.version, action: 'COMPLETE' }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_CONCLUSION_REQUIRED' } });
    await expect(service.mutate(sqe.actor, pending.id, { expectedVersion: handling.version, action: 'COMPLETE', conclusion: 'NOT_REPRODUCED',
      conclusionSummary: 'Failed to reproduce the crack', noReportReason: 'No external lab was involved' }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_CONCLUSION_REQUIRED' } });
    const ended = await service.mutate(sqe.actor, pending.id, { expectedVersion: handling.version, action: 'TERMINATE', reason: 'New sample needed' }, randomUUID(), randomUUID());
    expect(ended).toMatchObject({ status: 'TERMINATED', events: [{ action: 'CREATE' }, { action: 'ACCEPT' }, { action: 'TERMINATE' }] });
    await expect(service.create(sqe.actor, create, randomUUID(), randomUUID())).rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_RETRY_REASON_REQUIRED' } });
    const replay = await service.create(sqe.actor, { ...create, previousId: pending.id, reason: 'New sample received' }, randomUUID(), randomUUID());
    expect(replay).toMatchObject({ previousNumber: pending.number, number: expect.stringMatching(/^MA-\d{4}-002$/), status: 'PENDING' });
    expect(await service.list(sqe.actor, { view: 'ENDED' })).toMatchObject({ items: [{ id: pending.id }], total: 1 });
    expect(await service.list(sqe.actor, { sourceLabel: 'fixture-source-search-label' })).toMatchObject({ total: 2 });
    await http(sqe.cookie, 'post', 'supplier-incoming/defects/bulk-delete', { items: [{ id: draft.id, expectedVersion: submitted.version }] }).expect(201);
    expect(await service.list(sqe.actor, { sourceLabel: 'fixture-source-search-label' })).toMatchObject({ items: [], total: 0 });
    expect(await service.detail(sqe.actor, replay.id)).toMatchObject({ sourceId: null, sourceChanged: true, materialCode });
  } finally {
    await app.close();
  }
}, 120_000);
