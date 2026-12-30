import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { MaterialAnalysisService } from '../../src/modules/material-analysis/material-analysis.service.js';
import { ProcessDefectLedgerService } from '../../src/modules/process-quality/process-defect-ledger.service.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';
import { supplierEightDFixture } from '../supplier-quality/supplier-eight-d.fixture.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) {
  throw new Error('Material analysis requires disposable loopback PostgreSQL.');
}

it('assigns a code-only process request and isolates the initiator, engineer and director privileges', async () => {
  const app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  try {
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    const { db, f, http, profile, sqe, outsider, manager, vendor } = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    const codes = ['supplier-incoming:defects:read', 'supplier-incoming:defects:write', 'process-quality:defects:read', 'process-quality:defects:write', 'material-analysis:requests:read',
      'material-analysis:requests:create', 'material-analysis:requests:handle'];
    const permissions = await db.permission.findMany({ where: { code: { in: codes } }, select: { id: true } });
    expect(permissions).toHaveLength(codes.length);
    await db.rolePermission.createMany({ data: permissions.map(permission => ({ roleId: f.role.id, permissionId: permission.id })), skipDuplicates: true });
    const assign = await db.permission.findUniqueOrThrow({ where: { code: 'material-analysis:requests:assign' } });
    const assignmentRole = await db.role.create({ data: { organizationId: f.org.id, code: randomUUID(), name: 'Material analysis assignment',
      permissions: { create: { permissionId: assign.id } } } });
    await db.userRole.create({ data: { organizationId: f.org.id, userId: manager.actor.id, roleId: assignmentRole.id } });
    const materialCode = 'MATERIAL-ANALYSIS';
    await db.materialMaster.create({ data: { organizationId: f.org.id, materialCode, materialName: 'Fixture material',
      createdById: sqe.actor.id, updatedById: sqe.actor.id } });
    const draft = (await http(sqe.cookie, 'post', 'supplier-incoming/defects', {
      profileId: profile.id, materialCode, materialCategory: 'STRUCTURE', arrivalCategory: 'MASS_PRODUCTION',
      defectDescription: 'Incoming fixture crack', defectQuantity: 2, severity: 'LOW', responsibleSqeId: sqe.actor.id, reportReplyDueOn: '2027-01-30',
      oaNumber: 'fixture-source-search-label',
    }).expect(201)).body;
    const source = { sourceDomain: 'INCOMING', sourceId: draft.id } as const;
    await http(sqe.cookie, 'post', 'material-analysis', { ...source, sourceVersion: draft.version }).expect(400);
    const submitted = (await http(sqe.cookie, 'put', `supplier-incoming/defects/${draft.id}/submit`, { expectedVersion: draft.version }).expect(200)).body;
    await http(sqe.cookie, 'post', 'material-analysis', { ...source, sourceVersion: submitted.version }).expect(400);
    await http(sqe.cookie, 'post', 'material-analysis/source/confirm', { ...source, expectedVersion: submitted.version, conclusion: 'Crack isolated to incoming material' }).expect(400);
    const service = app.get(MaterialAnalysisService);
    expect(await service.state(sqe.actor, source)).toMatchObject({ canCreate: false, canConfirm: false });
    const process = app.get(ProcessDefectLedgerService);
    const defect = await process.create(sqe.actor, { factoryCode: 'FACTORY_1', occurredAt: new Date('2026-12-19T08:00:00.000Z'),
      productCode: 'P-303', traceCode: randomUUID(), description: 'Crack in production', materials: [{ materialCode }] }, randomUUID(), randomUUID());
    const create = { sourceDomain: 'PROCESS' as const, sourceId: defect.id, materialId: defect.materials[0]!.id!, sourceVersion: defect.version };
    await expect(service.create(sqe.actor, { ...create, assigneeUserId: sqe.actor.id }, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 403 });
    const key = randomUUID();
    const concurrent = await Promise.allSettled([service.create(sqe.actor, create, randomUUID(), key), service.create(sqe.actor, create, randomUUID(), randomUUID())]);
    expect(concurrent.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(concurrent.filter(result => result.status === 'rejected')).toHaveLength(1);
    const winner = concurrent.find(result => result.status === 'fulfilled')!;
    expect(winner).toMatchObject({ value: expect.objectContaining({ status: 'PENDING', number: expect.stringMatching(/^ZX-MFA-\d{4}0001$/),
      assigneeUserId: null, dueOn: null, supplierName: null, overdue: false }) });
    if (winner.status !== 'fulfilled') throw new Error('Missing material analysis');
    const pending = winner.value;
    const path = 'material-analysis/' + pending.id;
    await db.materialAnalysis.update({ where: { id: pending.id }, data: { details: { operatingCondition: 'Legacy condition', sampleQuantity: 1 } } });
    expect((await service.detail(sqe.actor, pending.id)).operatingCondition).toBe('Legacy condition');
    const basic = { expectedVersion: pending.version, sourceVersion: pending.sourceVersion!, fields: { materialBatch: 'LOT-A' }, confirmMaterialSync: false };
    await http(sqe.cookie, 'patch', path + '/basic', basic).expect(409);
    await http(outsider.cookie, 'patch', path + '/basic', { ...basic, confirmMaterialSync: true }).expect(403);
    const basicResponse = await http(sqe.cookie, 'patch', path + '/basic', { ...basic, confirmMaterialSync: true }).expect(200);
    expect(basicResponse.body.materialBatch).toBe('LOT-A');
    expect(basicResponse.body.events.at(-1)).toMatchObject({ synchronized: true, details: ['物料批次　未填写 → LOT-A'] });
    await http(sqe.cookie, 'patch', path + '/basic', { ...basic, confirmMaterialSync: true }).expect(409);
    expect((await service.state(sqe.actor, create)).materialBatch).toBe('LOT-A');
    Object.assign(pending, basicResponse.body);
    expect(await service.listAssignedToMe(sqe.actor)).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: pending.id })]));
    expect(await service.listAssignedToMe(outsider.actor)).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: pending.id })]));
    await http(vendor.cookie, 'get', path).expect(403);
    await http(sqe.cookie, 'patch', path, { expectedVersion: pending.version, action: 'CLAIM' }).expect(400);
    await http(sqe.cookie, 'patch', path, { expectedVersion: pending.version, action: 'ACCEPT' }).expect(400);
    await expect(service.mutate(sqe.actor, pending.id, { expectedVersion: pending.version, action: 'ASSIGN', sourceVersion: pending.sourceVersion, confirmMaterialSync: true, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'FEATURE_PERMISSION_DENIED' } });
    await expect(service.mutate(manager.actor, pending.id, { expectedVersion: pending.version, action: 'ASSIGN', assigneeUserId: vendor.actor.id }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_ASSIGNEE_INVALID' } });
    await expect(service.assignees(sqe.actor, {})).rejects.toMatchObject({ status: 403 });
    expect(await service.assignees(manager.actor, { selectedId: outsider.actor.id })).toMatchObject([{ id: outsider.actor.id }]);
    const assigned = await service.mutate(manager.actor, pending.id, { expectedVersion: pending.version, action: 'ASSIGN', sourceVersion: pending.sourceVersion, confirmMaterialSync: true, assigneeUserId: outsider.actor.id }, randomUUID(), randomUUID());
    expect(assigned).toMatchObject({ status: 'PENDING', assigneeUserId: outsider.actor.id, allowedActions: ['ASSIGN'] });
    expect(await service.listAssignedToMe(outsider.actor)).toEqual(expect.arrayContaining([expect.objectContaining({ id: pending.id, dueAt: null, status: 'PENDING' })]));
    const inbox = 'my-inbox/tasks?kind=MATERIAL_ANALYSIS';
    expect((await http(outsider.cookie, 'get', inbox).expect(200)).body).toMatchObject({ items: [{ title: pending.number,
      stage: 'MATERIAL_ANALYSIS_PENDING', href: '/app/material-analysis?id=' + pending.id }], total: 1 });
    expect((await http(sqe.cookie, 'get', inbox).expect(200)).body).toMatchObject({ items: [], total: 0 });
    await expect(service.mutate(sqe.actor, pending.id, { expectedVersion: assigned.version, action: 'START' }, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(service.mutate(sqe.actor, pending.id, { expectedVersion: assigned.version, action: 'SUPPLEMENT', plan: 'Unauthorized plan' }, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(service.mutate(outsider.actor, pending.id, { expectedVersion: assigned.version, action: 'UPDATE', assigneeUserId: sqe.actor.id }, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 403 });
    const extra = { expectedVersion: assigned.version, action: 'SUPPLEMENT' as const, sampleQuantity: 4, operatingCondition: 'Only after reflow', sourceVersion: assigned.sourceVersion };
    await expect(service.mutate(sqe.actor, pending.id, extra, randomUUID(), randomUUID())).rejects.toMatchObject({ response: { code: 'MATERIAL_SYNC_CONFIRM_REQUIRED' } });
    const supplemented = await service.mutate(sqe.actor, pending.id, { ...extra, confirmMaterialSync: true }, randomUUID(), randomUUID());
    expect((await process.detail(sqe.actor, defect.id)).materials[0]?.notes).toBe('Only after reflow');
    expect(supplemented).toMatchObject({ status: 'PENDING', sampleQuantity: 4, operatingCondition: 'Only after reflow', allowedActions: ['WITHDRAW', 'SUPPLEMENT'] });
    const handling = await service.mutate(outsider.actor, pending.id, { expectedVersion: supplemented.version, action: 'START', plan: 'Confirm crack origin' }, randomUUID(), randomUUID());
    expect(handling).toMatchObject({ status: 'IN_ANALYSIS', plan: 'Confirm crack origin' });
    expect((await http(outsider.cookie, 'get', inbox).expect(200)).body).toMatchObject({ items: [{ stage: 'MATERIAL_ANALYSIS_HANDLE', status: 'IN_PROGRESS' }] });
    await expect(service.mutate(outsider.actor, pending.id, { expectedVersion: pending.version, action: 'UPDATE', plan: 'Stale' }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'CONCURRENCY_CONFLICT' } });
    await expect(service.mutate(outsider.actor, pending.id, { expectedVersion: handling.version, action: 'COMPLETE' }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_CONCLUSION_REQUIRED' } });
    await expect(service.mutate(outsider.actor, pending.id, { expectedVersion: handling.version, action: 'COMPLETE', conclusion: 'NOT_REPRODUCED',
      conclusionSummary: 'Failed to reproduce the crack', noReportReason: 'No external lab was involved' }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'MATERIAL_ANALYSIS_CONCLUSION_REQUIRED' } });
    const ended = await service.mutate(outsider.actor, pending.id, { expectedVersion: handling.version, action: 'TERMINATE', reason: 'New sample needed' }, randomUUID(), randomUUID());
    expect(ended).toMatchObject({ status: 'TERMINATED', events: [{ action: 'CREATE' }, { action: 'UPDATE' }, { action: 'ASSIGN' }, { action: 'SUPPLEMENT' }, { action: 'START' }, { action: 'TERMINATE' }] });
    await expect(service.mutate(sqe.actor, pending.id, { expectedVersion: ended.version, action: 'SUPPLEMENT', manufacturer: 'Late supplement' }, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 409 });
    create.sourceVersion = (await service.state(sqe.actor, create)).sourceVersion;
    const replay = await service.create(sqe.actor, create, randomUUID(), randomUUID());
    expect(replay).toMatchObject({ previousNumber: pending.number, number: expect.stringMatching(/^ZX-MFA-\d{4}0002$/), status: 'PENDING' });
    expect(await service.list(sqe.actor, { view: 'ENDED' })).toMatchObject({ items: [{ id: pending.id }], total: 1 });
    await db.materialAnalysis.update({ where: { id: replay.id }, data: { sourceSnapshot: { sourceLabel: defect.id, defectDescription: 'Crack in production' } } });
    await process.update(sqe.actor, defect.id, { expectedVersion: (await service.state(sqe.actor, create)).sourceVersion, description: 'Updated original defect description' }, randomUUID(), randomUUID());
    expect(await service.list(sqe.actor, { sourceLabel: defect.id })).toMatchObject({ total: 0 });
    expect(await service.list(sqe.actor, { sourceLabel: 'Crack in production', pageSize: 1 })).toMatchObject({ total: 0 });
    expect(await service.list(sqe.actor, { search: 'Updated original defect description', page: 2, pageSize: 1 })).toMatchObject({ total: 2, items: [{ sourceLabel: 'Updated original defect description' }] });
    expect(await service.list(sqe.actor, { sourceLabel: 'Updated original defect description' })).toMatchObject({ total: 2 });
    await http(sqe.cookie, 'post', 'supplier-incoming/defects/bulk-delete', { items: [{ id: draft.id, expectedVersion: submitted.version }] }).expect(201);
    expect(await service.list(sqe.actor, { sourceLabel: 'fixture-source-search-label' })).toMatchObject({ items: [], total: 0 });
    expect(await service.detail(sqe.actor, replay.id)).toMatchObject({ sourceId: defect.id, sourceLabel: 'Updated original defect description',
      defectDescription: 'Updated original defect description', sourceChanged: false, materialCode });
    await db.materialAnalysis.update({ where: { id: pending.id }, data: { sourceSnapshot: { sourceLabel: defect.id } } });
    expect(await service.detail(sqe.actor, pending.id)).toMatchObject({ sourceId: defect.id, sourceLabel: 'Updated original defect description' });
    expect(await service.list(sqe.actor, { view: 'ENDED' })).toMatchObject({ items: [{ id: pending.id, allowedActions: ['REOPEN'] }] });
    expect(await service.detail(manager.actor, pending.id)).toMatchObject({ allowedActions: [] });
    await expect(service.mutate(manager.actor, pending.id, { expectedVersion: ended.version, action: 'REOPEN' }, randomUUID(), randomUUID())).rejects.toMatchObject({ status: 403 });
    const blocked = await http(sqe.cookie, 'patch', path, { expectedVersion: ended.version, action: 'REOPEN' }).expect(409);
    expect(blocked.body).toMatchObject({ code: 'MATERIAL_ANALYSIS_ALREADY_ACTIVE', message: expect.stringContaining(replay.number) });
    const withdrawn = await service.mutate(sqe.actor, replay.id, { expectedVersion: replay.version, action: 'WITHDRAW', reason: 'Use original analysis' }, randomUUID(), randomUUID());
    expect(withdrawn.status).toBe('WITHDRAWN');
    const reopenKey = randomUUID();
    const reopened = (await http(sqe.cookie, 'patch', path, { expectedVersion: ended.version, action: 'REOPEN' }, reopenKey).expect(200)).body;
    expect(reopened).toMatchObject({ id: pending.id, number: pending.number, version: ended.version + 1, status: 'IN_ANALYSIS', assigneeUserId: outsider.actor.id,
      plan: 'Confirm crack origin', sampleQuantity: 4, operatingCondition: 'Only after reflow', acceptedAt: handling.acceptedAt });
    expect(reopened.events.at(-1)).toMatchObject({ action: 'REOPEN', previousStatus: 'TERMINATED', status: 'IN_ANALYSIS', actorName: f.owner.user.fullName });
    expect((await http(sqe.cookie, 'patch', path, { expectedVersion: ended.version, action: 'REOPEN' }, reopenKey).expect(200)).body.version).toBe(reopened.version);
    expect(await service.state(sqe.actor, create)).toMatchObject({ latestRequestId: pending.id, latestRequestStatus: 'IN_ANALYSIS', canCreate: false });
    expect((await http(outsider.cookie, 'get', inbox).expect(200)).body.total).toBe(1);
    const terminatedAgain = await service.mutate(outsider.actor, pending.id, { expectedVersion: reopened.version, action: 'TERMINATE', reason: 'Pause again' }, randomUUID(), randomUUID());
    const again = { expectedVersion: terminatedAgain.version, action: 'REOPEN' as const };
    const byEngineer = await service.mutate(outsider.actor, pending.id, again, randomUUID(), randomUUID());
    const paused = await service.mutate(outsider.actor, pending.id, { expectedVersion: byEngineer.version, action: 'TERMINATE', reason: 'Handoff' }, randomUUID(), randomUUID());
    await process.update(sqe.actor, defect.id, { expectedVersion: paused.sourceVersion!, confirmMaterialSync: true,
      materials: [{ id: create.materialId, materialCode, sqeUserId: sqe.actor.id, materialBatch: 'LOT-A', notes: 'Only after reflow' }] }, randomUUID(), randomUUID());
    const restart = { ...again, expectedVersion: paused.version };
    expect((await service.detail(outsider.actor, pending.id)).canEditBasic).toBe(false);
    await http(outsider.cookie, 'patch', path + '/basic', { ...basic, expectedVersion: paused.version,
      sourceVersion: (await service.state(sqe.actor, create)).sourceVersion, confirmMaterialSync: true }).expect(403);
    await expect(service.mutate(outsider.actor, pending.id, restart, randomUUID(), randomUUID())).rejects.toMatchObject({status:403});
    const engineerReopened = await service.mutate(sqe.actor, pending.id, restart, randomUUID(), randomUUID());
    expect(engineerReopened).toMatchObject({ status: 'IN_ANALYSIS', assigneeUserId: sqe.actor.id });
    expect((await http(outsider.cookie, 'get', inbox).expect(200)).body.total).toBe(0);
    expect((await http(sqe.cookie, 'get', inbox).expect(200)).body.total).toBe(1);
    await http(outsider.cookie, 'patch', path, { expectedVersion: engineerReopened.version, action: 'DELETE' }).expect(403);
    const deletePermission = await db.permission.findUniqueOrThrow({ where: { code: 'material-analysis:requests:delete' } });
    await db.rolePermission.create({ data: { roleId: assignmentRole.id, permissionId: deletePermission.id } });
    expect(await service.list(manager.actor, { view: 'ENDED' })).toMatchObject({ items: [{ id: replay.id, allowedActions: ['DELETE'] }] });
    await http(manager.cookie, 'patch', path, { expectedVersion: reopened.version, action: 'DELETE' }).expect(409);
    const deleteKey = randomUUID();
    const deleteCommand = { expectedVersion: engineerReopened.version, action: 'DELETE' };
    const deleted = (await http(manager.cookie, 'patch', path, deleteCommand, deleteKey).expect(200)).body;
    expect(deleted).toMatchObject({ id: pending.id, version: engineerReopened.version + 1, allowedActions: [] });
    expect(deleted.events.at(-1)).toMatchObject({ action: 'DELETE', actorName: f.manager.user.fullName });
    expect((await http(manager.cookie, 'patch', path, deleteCommand, deleteKey).expect(200)).body.version).toBe(deleted.version);
    expect(await db.materialAnalysis.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ deletedAt: expect.any(Date) });
    expect(await db.materialAnalysis.findUniqueOrThrow({ where: { id: replay.id } })).toMatchObject({ previousId: pending.id });
    expect(await service.list(sqe.actor, { search: pending.number })).toMatchObject({ total: 0 });
    await http(sqe.cookie, 'get', path).expect(404);
    expect((await http(outsider.cookie, 'get', inbox).expect(200)).body.total).toBe(0);
    const state = await service.state(sqe.actor, create);
    expect(state).toMatchObject({ latestRequestId: replay.id, canCreate: true });
    expect(await service.create(sqe.actor, { ...create, sourceVersion: state.sourceVersion }, randomUUID(), randomUUID())).toMatchObject({ status: 'PENDING', previousNumber: replay.number });
    const sourceRead = await db.permission.findUniqueOrThrow({ where: { code: 'process-quality:defects:read' } });
    await db.rolePermission.delete({ where: { roleId_permissionId: { roleId: f.role.id, permissionId: sourceRead.id } } });
    expect(await service.detail(sqe.actor, replay.id)).toMatchObject({ sourceId: null, sourceLabel: null });
    expect(await service.list(sqe.actor, { search: 'Crack in production' })).toMatchObject({ total: 0 });
    expect(await service.list(sqe.actor, { search: 'Updated original defect description' })).toMatchObject({ total: 0 });
  } finally {
    await app.close();
  }
}, 120_000);
