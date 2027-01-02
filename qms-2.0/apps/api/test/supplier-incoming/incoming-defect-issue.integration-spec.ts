import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { OutboxWorkerService } from '../../src/modules/task-notification/outbox-worker.service.js';
import { IncomingDefectIssueService } from '../../src/modules/supplier-incoming/incoming-defect-issue.service.js';
import { supplierEightDFixture } from '../supplier-quality/supplier-eight-d.fixture.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) throw new Error('Incoming formal issue requires disposable loopback PostgreSQL.');

describe('incoming formal issue', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  }, 120_000);
  afterAll(async () => { await app?.close(); });

  it('lists and configures only professionals with the permission to review deadlines', async () => {
    const { db, f, http, outsider, sqe } = await supplierEightDFixture(app, 'HIGH', false, 'INTERNAL');
    const deadlines = await db.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:issues:deadlines' } });
    await db.rolePermission.deleteMany({ where: { roleId: f.role.id, permissionId: deadlines.id } });
    const professionals = 'supplier-incoming/issue-configuration/professionals?pageSize=1';
    const configuration = 'supplier-incoming/issue-configuration';
    const settings = { expectedVersion: 0, enabled: true, professionalUserId: outsider.actor.id };

    expect((await http(sqe.cookie, 'get', professionals).expect(200)).body).toMatchObject({ total: 0, items: [] });
    await http(sqe.cookie, 'put', configuration, settings).expect(409);

    const reviewerRole = await db.role.create({ data: { organizationId: f.org.id, code: randomUUID(), name: 'Deadline reviewer',
      permissions: { create: { permissionId: deadlines.id } },
    } });
    await db.userRole.create({ data: { organizationId: f.org.id, userId: outsider.actor.id, roleId: reviewerRole.id } });
    await db.user.update({ where: { id: outsider.actor.id }, data: { mustChangePassword: true } });
    expect((await http(sqe.cookie, 'get', professionals).expect(200)).body).toMatchObject({ total: 0, items: [] });
    await http(sqe.cookie, 'put', configuration, settings).expect(409);
    await db.user.update({ where: { id: outsider.actor.id }, data: { mustChangePassword: false, fullName: null } });
    expect((await http(sqe.cookie, 'get', professionals).expect(200)).body).toMatchObject({ total: 1, items: [{ userId: outsider.actor.id, name: '姓名未记录' }] });
    expect((await http(sqe.cookie, 'put', configuration, settings).expect(200)).body).toMatchObject({ professionalUserId: outsider.actor.id, version: 1 });
  }, 90_000);

  it('issues through the outbox to the assigned SQE and returns the same number on authorized manual replay', async () => {
    const fixture = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    for (const code of ['supplier-incoming:defects:read', 'supplier-incoming:defects:write', 'supplier-incoming:defects:issue']) {
      const permission = await fixture.db.permission.findUniqueOrThrow({ where: { code } });
      await fixture.db.rolePermission.create({ data: { roleId: fixture.f.role.id, permissionId: permission.id } });
    }
    const { http, sqe, outsider, db, profile } = fixture;
    await db.rolePermission.deleteMany({ where: { roleId: fixture.f.role.id, permission: { code: { in: ['workflow:start', 'workflow:act'] } } } });
    await db.materialMaster.create({ data: { organizationId: fixture.f.org.id, materialCode: 'IQ-TEST', materialName: 'Incoming fixture material', createdById: sqe.actor.id, updatedById: sqe.actor.id } });
    await http(sqe.cookie, 'get', 'material-masters?search=fixture').expect(403);
    const materials = (await http(sqe.cookie, 'get', 'supplier-incoming/material-options?search=fixture&pageSize=1').expect(200)).body;
    expect(materials).toMatchObject({ items: [{ materialCode: 'IQ-TEST', materialName: 'Incoming fixture material' }], total: 1, page: 1, pageSize: 1 });
    await http(fixture.vendor.cookie, 'get', 'supplier-incoming/material-options').expect(403);
    const legacyDraftWrite = await db.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:problems:write' } });
    await db.rolePermission.deleteMany({ where: { roleId: fixture.f.role.id, permissionId: legacyDraftWrite.id } });
    await http(sqe.cookie, 'get', 'supplier-quality/reference-options?kind=profiles').expect(403);
    const profiles = (await http(sqe.cookie, 'get', `supplier-incoming/reference-options?kind=profiles&selectedId=${profile.id}`).expect(200)).body;
    expect(profiles.items).toEqual([{ id: profile.id, label: `${profile.businessCode} · ${profile.displayName}` }]);
    const partial = `${profile.businessCode} · suffix`;
    await db.supplierBusinessProfile.create({ data: { ownerOrganizationId: fixture.f.org.id, businessCode: partial, displayName: 'Similar supplier' } });
    const findExact = (businessCode: string) => `supplier-incoming/reference-options?kind=profiles&businessCode=${encodeURIComponent(businessCode)}`;
    expect((await http(sqe.cookie, 'get', findExact(profile.businessCode)).expect(200)).body).toEqual(profiles);
    expect((await http(sqe.cookie, 'get', findExact(partial)).expect(200)).body.items).toEqual([expect.objectContaining({ label: `${partial} · Similar supplier` })]);
    expect((await http(sqe.cookie, 'get', findExact('Similar supplier')).expect(200)).body).toEqual({ items: [], total: 0 });
    await http(sqe.cookie, 'get', `${findExact(profile.businessCode)}&search=Similar`).expect(400);
    expect((await http(fixture.vendor.cookie, 'get', findExact(profile.businessCode)).expect(403)).body.code).toBe('ORGANIZATION_SCOPE_DENIED');
    const candidates = (await http(sqe.cookie, 'get', `supplier-incoming/reference-options?kind=sqes&selectedId=${sqe.actor.id}`).expect(200)).body;
    const sqeInfo = await db.user.findUniqueOrThrow({ where: { id: sqe.actor.id } });
    expect(candidates.items).toEqual([{ id: sqe.actor.id, label: (sqeInfo.fullName?.trim() || '姓名未填写') + ' / Section' }]);
    const configureSqe = (version: number, positionId: string) => db.$executeRaw`INSERT INTO problem_workflow_configuration_revisions
      (organization_id, scope, version, stages, updated_by_id) VALUES (${fixture.f.org.id}::uuid, 'BUSINESS_PEOPLE', ${version},
      ${JSON.stringify({ SQE: [positionId] })}::jsonb, ${sqe.actor.id}::uuid)`;
    await configureSqe(1, fixture.f.manager.position.id);
    const selected = 'supplier-incoming/reference-options?kind=sqes&selectedId=' + sqe.actor.id;
    expect((await http(sqe.cookie, 'get', selected).expect(200)).body).toEqual({ items: [], total: 0 });
    await http(sqe.cookie, 'post', 'supplier-incoming/defects', { materialCode: 'IQ-TEST', responsibleSqeId: sqe.actor.id }).expect(409);
    await configureSqe(2, fixture.f.owner.position.id);
    expect((await http(sqe.cookie, 'get', selected).expect(200)).body).toEqual(candidates);
    await http(fixture.vendor.cookie, 'get', 'supplier-incoming/reference-options?kind=profiles').expect(403);
    await http(sqe.cookie, 'put', 'supplier-incoming/issue-configuration', {
      expectedVersion: 0, enabled: true, professionalUserId: outsider.actor.id,
    }).expect(200);
    const draft = (await http(sqe.cookie, 'post', 'supplier-incoming/defects', {
      profileId: profile.id, materialCode: 'IQ-TEST', materialCategory: 'STRUCTURE', arrivalCategory: 'MASS_PRODUCTION',
      defectDescription: 'Incoming inspection found damage', defectQuantity: 2, severity: 'HIGH',
      responsibleSqeId: sqe.actor.id, reportReplyDueOn: '2027-01-30',
    }).expect(201)).body;
    expect((await http(sqe.cookie, 'get', 'supplier-incoming/defects?materialName=fixture&defectDescription=damage&defectQuantity=2&pageSize=1').expect(200)).body)
      .toMatchObject({ total: 1, items: [{ id: draft.id }] });
    expect((await http(sqe.cookie, 'get', 'supplier-incoming/defects?defectDescription=fixture').expect(200)).body).toMatchObject({ total: 0 });
    const submitted = (await http(sqe.cookie, 'put', `supplier-incoming/defects/${draft.id}/submit`, { expectedVersion: draft.version }).expect(200)).body;
    await db.$executeRaw`INSERT INTO problem_workflow_configuration_revisions (organization_id, scope, version, stages, updated_by_id)
      VALUES (${fixture.f.org.id}::uuid, 'INCOMING_EIGHT_D', 1, '{"ISSUE":[]}'::jsonb, ${sqe.actor.id}::uuid)`;
    const expectedVersion = submitted.version;
    await http(sqe.cookie, 'post', `supplier-incoming/defects/${draft.id}/issue`, { expectedVersion, recurrence: 'RECURRENCE' }).expect(403);
    const handler = app.get(IncomingDefectIssueService);
    const processed = await app.get(OutboxWorkerService).processAtomicDue(25, handler);
    const attempts = await db.outboxEvent.findMany({ where: { eventType: { in: handler.eventTypes as string[] }, lastError: { not: null } }, select: { lastError: true } });
    expect(attempts).toEqual([]);
    expect(processed).toMatchObject({ failed: 0, retried: 0 });
    const fact = (await http(sqe.cookie, 'get', `supplier-incoming/defects/${draft.id}`).expect(200)).body;
    expect(fact.problemId).toBeTruthy();
    await http(outsider.cookie, 'post', `supplier-incoming/defects/${draft.id}/issue`, { expectedVersion, recurrence: 'RECURRENCE' }).expect(403);
    await db.$executeRaw`INSERT INTO problem_workflow_configuration_revisions (organization_id, scope, version, stages, updated_by_id)
      VALUES (${fixture.f.org.id}::uuid, 'INCOMING_EIGHT_D', 2, ${JSON.stringify({ ISSUE: [fixture.f.professional.assignment.positionId] })}::jsonb, ${sqe.actor.id}::uuid)`;
    const receipt = (await http(outsider.cookie, 'post', `supplier-incoming/defects/${draft.id}/issue`, { expectedVersion, recurrence: 'RECURRENCE' }).expect(201)).body;
    expect(receipt).toMatchObject({ id: fact.problemId, reportNumber: expect.stringMatching(/^ZX8D-IQ0-\d{4}-\d{3}$/) });
    const problem = await db.problemIndex.findUniqueOrThrow({ where: { id: receipt.problemIndexId } });
    expect(problem).toMatchObject({ ownerId: sqe.actor.id, createdById: null });
    const report = (await http(sqe.cookie, 'get', `supplier-quality/eight-d/${receipt.id}`).expect(200)).body;
    expect(report.title).toBe(draft.defectDescription);
    expect(report.incomingSources[0].sourceSnapshot.recurrence).toBeNull();
    expect(report.analysisDueAt).toBe('2027-01-30T15:59:59.999Z');
    const assigned = (await http(sqe.cookie, 'get', 'my-inbox/tasks?kind=SUPPLIER_EIGHT_D').expect(200)).body;
    expect(assigned.items).toEqual(expect.arrayContaining([expect.objectContaining({ title: receipt.reportNumber })]));
    const otherTasks = (await http(outsider.cookie, 'get', 'my-inbox/tasks?kind=SUPPLIER_EIGHT_D').expect(200)).body;
    expect(otherTasks.items).not.toEqual(expect.arrayContaining([expect.objectContaining({ title: receipt.reportNumber })]));
    const followup = (await http(sqe.cookie, 'get', 'supplier-incoming/problems?search=IQ-TEST').expect(200)).body;
    expect(followup.items).toMatchObject([{ id: receipt.id, ownerId: sqe.actor.id, reportNumber: receipt.reportNumber, title: draft.defectDescription, version: problem.version }]);

    const removeSource = { items: [{ id: draft.id, expectedVersion: fact.version }] };
    await http(sqe.cookie, 'post', 'supplier-incoming/defects/bulk-delete', removeSource).expect(201, { deletedIds: [draft.id] });
    await http(sqe.cookie, 'get', `supplier-incoming/defects/${draft.id}`).expect(404);
    await http(sqe.cookie, 'get', `supplier-quality/eight-d/${receipt.id}`).expect(200);

    const deletion = { organizationId: fixture.f.org.id, items: [{ id: problem.id, expectedVersion: problem.version }] };
    await http(sqe.cookie, 'post', 'problem-index/followup-deletions/preview', deletion).expect(403);
    const permission = await db.permission.findUniqueOrThrow({ where: { code: 'problem-index:followup:delete' } });
    await db.rolePermission.create({ data: { roleId: fixture.f.role.id, permissionId: permission.id } });
    await http(sqe.cookie, 'post', 'problem-index/followup-deletions/preview', deletion)
      .expect(201, { allowed: true, items: [{ id: problem.id, reportNumber: receipt.reportNumber }] });
    await http(sqe.cookie, 'post', 'problem-index/followup-deletions', { ...deletion, reason: '重复来料问题' }).expect(201, { deletedIds: [problem.id] });
    const incomingList = await http(sqe.cookie, 'get', 'supplier-incoming/problems?search=IQ-TEST').expect(200);
    expect(incomingList.body.items).toEqual([]);
    await http(sqe.cookie, 'get', `supplier-incoming/defects/${draft.id}`).expect(404);
    const inbox = await http(sqe.cookie, 'get', 'my-inbox/tasks?kind=SUPPLIER_EIGHT_D').expect(200);
    expect(inbox.body.items).not.toEqual(expect.arrayContaining([expect.objectContaining({ title: receipt.reportNumber })]));
  }, 90_000);

  async function linkedInspectionFixture() {
    const { http, sqe, outsider, vendor, db, profile, f } = await supplierEightDFixture(app, 'HIGH', false, 'INTERNAL');
    const permissions = await db.permission.findMany({ where: { code: { in: [
      'supplier-quality:issues:report', 'supplier-incoming:inspections:read', 'supplier-incoming:inspections:write',
      'supplier-incoming:defects:read', 'supplier-incoming:defects:write', 'supplier-incoming:defects:issue',
      'supplier-incoming:key-materials:read', 'supplier-incoming:key-materials:configure', 'supplier-incoming:key-materials:inspect',
    ] } }, select: { id: true } });
    await db.rolePermission.createMany({ data: permissions.map(permission => ({ roleId: f.role.id, permissionId: permission.id })) });
    const materialCode = 'LINKED-IQC';
    await db.materialMaster.create({ data: { organizationId: f.org.id, materialCode, materialName: 'Linked inspection material', createdById: sqe.actor.id, updatedById: sqe.actor.id } });
    await http(sqe.cookie, 'put', 'supplier-incoming/issue-configuration', { expectedVersion: 0, enabled: true, professionalUserId: outsider.actor.id }).expect(200);
    const inspectionDraft = (await http(sqe.cookie, 'post', 'supplier-incoming/inspections', {
      profileId: profile.id, materialCode, incomingBatch: 'LINKED-BATCH', receivedQuantity: 10, sampledQuantity: 2,
      items: [{ order: 1, name: 'Appearance', result: 'NG' }],
    }).expect(201)).body;
    const inspection = (await http(sqe.cookie, 'put', `supplier-incoming/inspections/${inspectionDraft.id}/complete`, {
      expectedVersion: inspectionDraft.version, conclusion: 'NG',
    }).expect(200)).body;
    expect((await http(sqe.cookie, 'get', 'supplier-incoming/inspections?materialName=inspection&incomingBatch=LINKED-BATCH&conclusion=NG&pageSize=1').expect(200)).body)
      .toMatchObject({ total: 1, items: [{ id: inspection.id }] });
    await http(sqe.cookie, 'post', 'supplier-incoming/key-material-requirements', {
      materialCode, requirements: [{ kind: 'APPEARANCE', parameters: 'Check for damage' }],
    }).expect(201);
    const check = (await http(sqe.cookie, 'post', 'supplier-incoming/key-material-checks', { materialCode, inspectionId: inspection.id }).expect(201)).body;
    const checkPath = `supplier-incoming/key-material-checks/${check.id}`;
    const updated = (await http(sqe.cookie, 'put', checkPath, {
      expectedVersion: check.version, inspectedOn: '2026-12-07', mesInspectionCode: 'LINKED-CHECK', barcode: 'LINKED-REEL', conclusion: 'NG',
    }).expect(200)).body;
    const completed = (await http(sqe.cookie, 'put', `${checkPath}/submit`, { expectedVersion: updated.version }).expect(200)).body;
    const legacyLink = (key = randomUUID(), cookie = sqe.cookie) => http(cookie, 'post', `supplier-incoming/inspections/${inspection.id}/problem-links`, {
      expectedVersion: inspection.version, title: 'Linked inspection defect', defectDescription: 'Damage', defectQuantity: 1,
      severity: 'HIGH', responseForm: 'BRIEF', replyMode: 'SUPPLIER',
    }, key);
    const submitDefect = async (type: 'KEY_MATERIAL_CHECK' | 'IQC') => {
      const origin = type === 'IQC' ? inspection : completed;
      const defect = (await http(sqe.cookie, 'post', 'supplier-incoming/defects', {
        source: { type, id: origin.id, version: origin.version },
        arrivalCategory: 'MASS_PRODUCTION', materialCategory: 'STRUCTURE', defectDescription: 'Damage', defectQuantity: 1,
        severity: 'HIGH', responsibleSqeId: sqe.actor.id, reportReplyDueOn: '2027-01-30',
      }).expect(201)).body;
      const path = `supplier-incoming/defects/${defect.id}`;
      const submitted = (await http(sqe.cookie, 'put', `${path}/submit`, { expectedVersion: defect.version }).expect(200)).body;
      return {
        issue: (recurrence: string | null = 'NOT_RECURRENCE', issueTitle?: string) => http(sqe.cookie, 'post', `${path}/issue`, { expectedVersion: submitted.version, ...(recurrence ? { recurrence } : {}), issueTitle }),
        status: () => http(sqe.cookie, 'get', `${path}/issue-status`), submitted,
      };
    };
    return { legacyLink, submitDefect, vendor, http, sqe, inspection, completed };
  }

  it('keeps the inspection snapshot after source removal and ignores a queued issue for a removed defect', async () => {
    const { http, sqe, inspection, submitDefect } = await linkedInspectionFixture();
    const { submitted } = await submitDefect('IQC');
    await http(sqe.cookie, 'post', 'supplier-incoming/inspections/bulk-delete', {
      items: [{ id: inspection.id, expectedVersion: inspection.version }],
    }).expect(201);
    await http(sqe.cookie, 'get', `supplier-incoming/inspections/${inspection.id}`).expect(404);
    const path = `supplier-incoming/defects/${submitted.id}`;
    expect((await http(sqe.cookie, 'get', path).expect(200)).body.source).toEqual(submitted.source);
    const items = [{ id: submitted.id, expectedVersion: submitted.version }];
    const disposition = (await http(sqe.cookie, 'post', 'supplier-incoming/defects/bulk-disposition', { items, disposition: 'SORT' }).expect(201)).body;
    expect(disposition).toMatchObject([{ id: submitted.id, disposition: 'SORT', version: submitted.version + 1 }]);
    await http(sqe.cookie, 'post', 'supplier-incoming/defects/bulk-delete', { items }).expect(409);
    await http(sqe.cookie, 'post', 'supplier-incoming/defects/bulk-delete', {
      items: [{ id: submitted.id, expectedVersion: disposition[0].version }],
    }).expect(201);
    await http(sqe.cookie, 'get', path).expect(404);
    const processed = await app.get(OutboxWorkerService).processAtomicDue(25, app.get(IncomingDefectIssueService));
    expect(processed).toMatchObject({ failed: 0, retried: 0 });
  }, 90_000);

  it('keeps a corrected inspection ineligible for issuance after deletion', async () => {
    const { http, sqe, inspection, submitDefect } = await linkedInspectionFixture();
    const defect = await submitDefect('IQC');
    const path = `supplier-incoming/inspections/${inspection.id}`;
    const corrected = (await http(sqe.cookie, 'put', `${path}/correct`, {
      expectedVersion: inspection.version, conclusion: 'PASS', reason: 'Rechecked the original result',
    }).expect(200)).body;
    await defect.issue().expect(409);
    await http(sqe.cookie, 'post', 'supplier-incoming/inspections/bulk-delete', {
      items: [{ id: inspection.id, expectedVersion: corrected.version }],
    }).expect(201);
    await defect.issue().expect(409);
    await http(sqe.cookie, 'put', `${path}/correct`, {
      expectedVersion: corrected.version, conclusion: 'NG', reason: 'Second inspection',
    }).expect(404);
  }, 90_000);

  it('releases an unissued deleted registration and keeps a deleted issued registration reserved', async () => {
    const { http, sqe, inspection, submitDefect } = await linkedInspectionFixture();
    const first = await submitDefect('IQC');
    const deleteFact = (fact: { id: string; version: number }) => http(sqe.cookie, 'post', 'supplier-incoming/defects/bulk-delete', {
      items: [{ id: fact.id, expectedVersion: fact.version }],
    });
    await deleteFact(first.submitted).expect(201);
    const second = await submitDefect('IQC');
    expect(second.submitted.id).not.toBe(first.submitted.id);
    await second.issue(null).expect(400);
    await second.issue('NOT_RECURRENCE', '  ').expect(400);
    const issued = (await second.issue('NOT_RECURRENCE', '外观损伤复核').expect(201)).body;
    const report = (await http(sqe.cookie, 'get', `supplier-quality/eight-d/${issued.id}`).expect(200)).body;
    expect(report.title).toBe('外观损伤复核');
    const preview = (await http(sqe.cookie, 'get', `supplier-quality/eight-d/${issued.id}/report`).expect(200)).body;
    expect(preview.snapshot.issueTitle).toBe('外观损伤复核');
    await second.issue('NOT_RECURRENCE', '并发提交的标题').expect(409);
    expect(report.incomingSources[0].sourceSnapshot).toMatchObject({ recurrence: 'NOT_RECURRENCE', recurrenceReason: null });
    await deleteFact(second.submitted).expect(201);
    const rejected = await http(sqe.cookie, 'post', 'supplier-incoming/defects', {
      source: { type: 'IQC', id: inspection.id, version: inspection.version },
    }).expect(409);
    expect(rejected.body.code).toBe('HTTP_409');
  }, 90_000);

  it('rejects a legacy link after a linked key-material defect issues 8D', async () => {
    const { legacyLink, submitDefect } = await linkedInspectionFixture();
    const defect = await submitDefect('KEY_MATERIAL_CHECK');
    const issue = (await defect.issue().expect(201)).body;
    await legacyLink().expect(409);
    expect((await defect.issue().expect(201)).body.id).toBe(issue.id);
  }, 90_000);

  it('rejects issuance when the legacy link wins and preserves authorized legacy replay', async () => {
    const { legacyLink, submitDefect, vendor } = await linkedInspectionFixture();
    const defect = await submitDefect('KEY_MATERIAL_CHECK');
    const key = randomUUID();
    const link = (await legacyLink(key).expect(201)).body;
    await defect.issue().expect(409);
    expect((await defect.status().expect(200)).body).toEqual({ status: 'BLOCKED', reason: 'SUPPLIER_INCOMING_ISSUE_SOURCE_LINKED' });
    expect((await legacyLink(key).expect(201)).body.problem_id).toBe(link.problem_id);
    expect((await legacyLink().expect(201)).body.problem_id).toBe(link.problem_id);
    await legacyLink(key, vendor.cookie).expect(403);
  }, 90_000);

  it('issues only one formal problem when the direct and linked defects compete for the same IQC inspection', async () => {
    const { submitDefect } = await linkedInspectionFixture();
    const defects = [await submitDefect('IQC'), await submitDefect('KEY_MATERIAL_CHECK')];
    const outcomes = await Promise.all(defects.map(defect => defect.issue()));
    expect(outcomes.map(outcome => outcome.status).sort()).toEqual([201, 409]);
    const winner = outcomes.findIndex(outcome => outcome.status === 201);
    expect((await defects[winner].issue().expect(201)).body.id).toBe(outcomes[winner].body.id);
    expect((await defects[1 - winner].status().expect(200)).body).toEqual({ status: 'BLOCKED', reason: 'SUPPLIER_INCOMING_ISSUE_SOURCE_LINKED' });
  }, 90_000);

  it('commits only one problem when legacy link and linked key-material issuance race', async () => {
    const { legacyLink, submitDefect } = await linkedInspectionFixture();
    const defect = await submitDefect('KEY_MATERIAL_CHECK');
    const [legacy, formal] = await Promise.all([legacyLink(), defect.issue()]);
    expect([legacy.status, formal.status].sort()).toEqual([201, 409]);
    if (legacy.status === 201) {
      expect((await legacyLink().expect(201)).body.problem_id).toBe(legacy.body.problem_id);
      expect((await defect.status().expect(200)).body).toEqual({ status: 'BLOCKED', reason: 'SUPPLIER_INCOMING_ISSUE_SOURCE_LINKED' });
    } else {
      expect((await defect.issue().expect(201)).body.id).toBe(formal.body.id);
      await legacyLink().expect(409);
    }
  }, 90_000);
});
