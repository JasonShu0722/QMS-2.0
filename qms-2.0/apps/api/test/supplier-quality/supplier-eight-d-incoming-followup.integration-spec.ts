import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { SupplierEightDService } from '../../src/modules/supplier-quality/supplier-eight-d.service.js';
import { SupplierEightDTaskService } from '../../src/modules/supplier-quality/supplier-eight-d-task.service.js';
import { SessionService } from '../../src/modules/identity/session.service.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';
import { supplierEightDDocument, supplierEightDFixture } from './supplier-eight-d.fixture.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) throw new Error('Supplier 8D requires disposable loopback PostgreSQL.');

describe('incoming supplier 8D follow-up', () => {
  let app: INestApplication;
  const analysisDueAt = '2099-12-09T15:59:59.999Z';
  beforeAll(async () => {
    app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  }, 120_000);
  afterAll(async () => { await app?.close(); });

  async function incomingInput(fixture: Awaited<ReturnType<typeof supplierEightDFixture>>) {
    const organizationId = fixture.f.org.id, defectId = randomUUID();
    await fixture.db.$executeRaw`INSERT INTO supplier_incoming_defects (id, owner_organization_id, facts, status, created_by_id)
      VALUES (${defectId}::uuid, ${organizationId}::uuid, '{}'::jsonb, 'SUBMITTED', ${fixture.sqe.actor.id}::uuid)`;
    return { organizationId, defectId, sourceVersion: 1, profileId: fixture.profile.id, materialCode: 'CAP_248%', materialCategory: 'STRUCTURE',
      defectDescription: 'Damaged capacitor', defectQuantity: 1, severity: 'LOW', responsibleSqeId: fixture.sqe.actor.id,
      professionalUserId: fixture.outsider.actor.id, analysisDueAt: new Date(analysisDueAt), traceId: randomUUID() } as const;
  }

  it('allows manual issuers and the incoming maintenance role to edit only their permitted reports', async () => {
    const fixture = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    const core = app.get(SupplierEightDService);
    const input = await incomingInput(fixture);
    const issued = await fixture.db.$transaction(tx => core.issueFromIncoming(tx, { ...input, issuerId: fixture.manager.actor.id }));
    const prefix = `supplier-quality/eight-d/${issued.id}`;
    const report = (await fixture.http(fixture.manager.cookie, 'get', prefix).expect(200)).body;
    expect(report.allowedActions).toContain('save');
    expect(report.allowedActions).not.toContain('submit');
    const document = { ...report.document, closureSummary: 'Incoming issuer update' };
    const saved = (await fixture.http(fixture.manager.cookie, 'put', prefix, { ...fixture.version(report), document }).expect(200)).body;
    await fixture.http(fixture.outsider.cookie, 'put', prefix, { ...fixture.version(saved), document }).expect(403);
    const maintain = await fixture.db.permission.findUniqueOrThrow({ where: { code: 'supplier-incoming:issues:maintain' } });
    await fixture.db.rolePermission.create({ data: { roleId: fixture.f.role.id, permissionId: maintain.id } });
    const key = randomUUID(), update = { ...fixture.version(saved), document: { ...document, closureSummary: 'Incoming maintainer update' } };
    await fixture.http(fixture.outsider.cookie, 'put', prefix, update, key).expect(200);
    await fixture.http(fixture.manager.cookie, 'put', fixture.prefix, { ...fixture.version(fixture.issued), document }).expect(403);
    await fixture.db.rolePermission.deleteMany({ where: { roleId: fixture.f.role.id, permissionId: maintain.id } });
    await fixture.http(fixture.outsider.cookie, 'put', prefix, update, key).expect(403);
  }, 30_000);

  it('requires extension review permission when selecting a reviewer and issuing a new report', async () => {
    const fixture = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    const core = app.get(SupplierEightDService);
    const input = await incomingInput(fixture);
    const permission = await fixture.db.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:issues:deadlines' } });
    await fixture.db.rolePermission.deleteMany({ where: { roleId: fixture.f.role.id, permissionId: permission.id } });
    const rejection = { status: 409, response: { code: 'SUPPLIER_WORKFLOW_CONFIGURATION_INVALID' } };
    await expect(fixture.db.$transaction(tx => core.assertIncomingProfessional(tx, input.organizationId, input.professionalUserId))).rejects.toMatchObject(rejection);
    await expect(fixture.db.$transaction(tx => core.preflightIncomingIssue(tx, input))).rejects.toMatchObject(rejection);
    await expect(fixture.db.$transaction(tx => core.issueFromIncoming(tx, input))).rejects.toMatchObject(rejection);
    await fixture.db.rolePermission.create({ data: { roleId: fixture.f.role.id, permissionId: permission.id } });
    const issued = await fixture.db.$transaction(tx => core.issueFromIncoming(tx, input));
    expect(issued.reportNumber).toMatch(/^ZX8D-IQ0-\d{4}-001$/);
  }, 30_000);

  it('issues a system-attributed report and routes analysis extension approval to the independent reviewer', async () => {
    const fixture = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    const core = app.get(SupplierEightDService), tasks = app.get(SupplierEightDTaskService);
    const input = await incomingInput(fixture);
    const issueAutomatic = () => fixture.db.$transaction(tx => core.issueFromIncoming(tx, { ...input, materialCategory: 'ELECTRONIC', materialCode: 'AUTO-CAP' }));
    const automatic = await issueAutomatic();
    expect(await issueAutomatic()).toEqual(automatic);
    await fixture.db.user.update({ where: { id: fixture.sqe.actor.id }, data: { fullName: '来料跟进甲' } });
    await fixture.db.user.update({ where: { id: fixture.outsider.actor.id }, data: { fullName: '专业审核乙' } });
    expect(await fixture.db.supplierQualityProblem.findUniqueOrThrow({ where: { id: automatic.id } })).toMatchObject({
      createdById: null, internalResponderId: fixture.sqe.actor.id, releasedToSupplierAt: null,
    });
    expect(await fixture.db.supplierResponseDraft.findUniqueOrThrow({ where: { problemId: automatic.id } })).toMatchObject({ updatedById: null });
    const instance = await fixture.db.workflowInstance.findFirstOrThrow({ where: { problemIndexId: automatic.problemIndexId } });
    expect(instance.createdById).toBeNull();
    expect(await fixture.db.workflowMutation.findUniqueOrThrow({ where: { instanceId_instanceVersion: { instanceId: instance.id, instanceVersion: 1 } } }))
      .toMatchObject({ actorUserId: null, action: 'START' });
    expect(await fixture.db.auditEvent.findFirstOrThrow({ where: { resourceId: automatic.id, action: 'SUPPLIER_EIGHT_D_INCOMING_AUTO_ISSUE' } }))
      .toMatchObject({ actorUserId: null, metadata: { targetUserId: fixture.sqe.actor.id, sourceId: input.defectId, sourceVersion: 1 } });
    expect(await tasks.listAssignedToMe(fixture.sqe.actor)).toContainEqual(expect.objectContaining({ supplierProblemId: automatic.id, stage: 'ANALYSIS', dueAt: analysisDueAt }));
    expect(await tasks.listAssignedToMe(fixture.manager.actor)).not.toContainEqual(expect.objectContaining({ supplierProblemId: automatic.id }));
    const prefix = `supplier-quality/eight-d/${automatic.id}`;
    const automaticReport = (await fixture.http(fixture.sqe.cookie, 'get', prefix).expect(200)).body;
    expect(automaticReport).toMatchObject({ sqeName: '来料跟进甲', professionalReviewerName: '专业审核乙', responsibleSectionName: 'Section', collaboratorNames: [] });
    const extensionPath = `${prefix}/deadline-extensions`;
    const newDueAt = '2099-12-10T15:59:59.999Z';
    const extension = (await fixture.http(fixture.sqe.cookie, 'post', extensionPath, { ...fixture.version(automaticReport),
      expectedContentVersion: automaticReport.contentVersion, stage: 'ANALYSIS', requestedDueAt: newDueAt, reason: '需要补充分析证据' }).expect(201)).body;
    const decision = { expectedVersion: extension.version, duty: 'SQE', decision: 'APPROVE', comment: '证据核对完成' };
    await fixture.http(fixture.sqe.cookie, 'post', `${extensionPath}/${extension.id}/decide`, decision).expect(403);
    expect((await fixture.http(fixture.sqe.cookie, 'get', extensionPath).expect(200)).body[0].allowedActions).toEqual(['cancel']);
    expect((await fixture.http(fixture.outsider.cookie, 'get', extensionPath).expect(200)).body[0].allowedActions).toEqual(['approve-sqe', 'return-sqe']);
    expect(await tasks.listAssignedToMe(fixture.outsider.actor)).toContainEqual(expect.objectContaining({ supplierProblemId: automatic.id, requestId: extension.id, kind: 'EXTENSION' }));
    expect(await tasks.listAssignedToMe(fixture.sqe.actor)).not.toContainEqual(expect.objectContaining({ requestId: extension.id }));
    await fixture.http(fixture.outsider.cookie, 'post', `${extensionPath}/${extension.id}/decide`, decision).expect(200);
    expect((await fixture.http(fixture.sqe.cookie, 'get', prefix).expect(200)).body.analysisDueAt).toBe(newDueAt);
    expect((await fixture.http(fixture.sqe.cookie, 'get', prefix + '/flow-records').expect(200)).body).toEqual([
      { occurredAt: expect.any(String), person: '专业审核乙', content: '分析期限 · 延期已通过',
        details: [expect.stringMatching(/分析期限：2099-12-09.* → 2099-12-10/)] },
      { occurredAt: expect.any(String), person: '来料跟进甲', content: '分析期限 · 申请延期：需要补充分析证据' },
      { occurredAt: expect.any(String), person: '系统', content: '自动发起来料 8D' },
    ]);
  }, 30_000);

  it.each([false, true])('filters and pages incoming reports and handles professional review with management change %s', async changed => {
    const fixture = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    await fixture.db.user.update({ where: { id: fixture.sqe.actor.id }, data: { fullName: '来料验证 SQE' } });
    const core = app.get(SupplierEightDService);
    const organizationId = fixture.f.org.id;
    const query = { page: 1, pageSize: 1 };
    const defectRead = await fixture.db.permission.findUniqueOrThrow({ where: { code: 'supplier-incoming:defects:read' } });
    await expect(core.listIncomingFollowup(fixture.sqe.actor, query)).rejects.toMatchObject({ status: 403 });
    await fixture.db.rolePermission.create({ data: { roleId: fixture.f.role.id, permissionId: defectRead.id } });
    expect(typeof core.listIncomingFollowup).toBe('function');
    expect(typeof core.readIncomingIssue).toBe('function');
    expect(typeof core.assertIncomingProfessional).toBe('function');
    expect(await core.listIncomingFollowup(fixture.sqe.actor, query)).toEqual({ items: [], total: 0, ...query });
    const issueInput = { ...await incomingInput(fixture), issuerId: fixture.manager.actor.id };
    const { defectId } = issueInput;
    await fixture.db.$transaction(tx => core.preflightIncomingIssue(tx, issueInput));
    await expect(fixture.db.$transaction(tx => core.preflightIncomingIssue(tx, { ...issueInput, professionalUserId: fixture.sqe.actor.id })))
      .rejects.toMatchObject({ status: 409 });
    const issued = await fixture.db.$transaction(tx => core.issueFromIncoming(tx, issueInput));
    expect(await fixture.db.$transaction(tx => core.issueFromIncoming(tx, issueInput))).toEqual(issued);
    const second = await incomingInput(fixture);
    const automatic = await fixture.db.$transaction(tx => core.issueFromIncoming(tx, { ...second, materialCategory: 'ELECTRONIC', materialCode: 'AUTO-CAP' }));
    expect(automatic.reportNumber).toMatch(/^ZX8D-IQ1-\d{4}-002$/);
    const { id } = issued;
    expect(issued.reportNumber).toMatch(/^ZX8D-IQ0-\d{4}-001$/);
    const report = (await fixture.http(fixture.sqe.cookie, 'get', `supplier-quality/eight-d/${id}`).expect(200)).body;
    await fixture.db.$transaction(async tx => {
      expect(await core.readIncomingIssue(tx, organizationId, defectId, id)).toEqual(issued);
      await expect(core.readIncomingIssue(tx, organizationId, randomUUID(), id)).rejects.toMatchObject({ status: 404 });
      await expect(core.readIncomingIssue(tx, organizationId, defectId, fixture.draft.id)).rejects.toMatchObject({ status: 404 });
      await core.assertIncomingProfessional(tx, organizationId, fixture.outsider.actor.id);
      await expect(core.assertIncomingProfessional(tx, organizationId, fixture.vendor.actor.id)).rejects.toMatchObject({ status: 409 });
    });
    const page = await core.listIncomingFollowup(fixture.sqe.actor, { ...query, responsibleSqeId: fixture.sqe.actor.id,
      search: 'cap_248%', status: 'IN_PROGRESS', stage: 'ANALYSIS', dueFrom: analysisDueAt, dueTo: analysisDueAt });
    expect(page).toEqual({ ...query, total: 1, items: [expect.objectContaining({ id, problemIndexId: report.problemId, reportNumber: report.reportNumber,
      supplierName: 'Supplier actual profile', materialCode: 'CAP_248%', ownerId: fixture.sqe.actor.id,
      stage: 'ANALYSIS', analysisDueAt, analysisCompletedAt: null, effectiveDueAt: analysisDueAt })] });
    expect(page.items[0]?.phase).toBeTruthy();
    expect(page.items[0]?.ownerName).toBe('来料验证 SQE');
    expect((await core.listIncomingFollowup(fixture.sqe.actor, { ...query, search: report.reportNumber })).total).toBe(1);
    for (const search of ['Supplier actual', page.items[0]!.phase, page.items[0]!.ownerName!]) {
      expect((await core.listIncomingFollowup(fixture.sqe.actor, { ...query, search })).total).toBe(2);
    }
    expect(await core.listIncomingFollowup(fixture.sqe.actor, { ...query, page: 3 })).toEqual({ items: [], total: 2, page: 3, pageSize: 1 });
    expect((await core.listIncomingFollowup(fixture.sqe.actor, { ...query, search: 'CAPx248%' })).total).toBe(0);
    expect((await core.listIncomingFollowup(fixture.sqe.actor, { ...query, responsibleSqeId: fixture.outsider.actor.id })).total).toBe(0);
    const prefix = `supplier-quality/eight-d/${id}`;
    const collaborator = fixture.minister;
    const roster = { ...fixture.version(report), userIds: [collaborator.actor.id] };
    await fixture.http(collaborator.cookie, 'put', `${prefix}/collaborators`, roster).expect(403);
    await fixture.http(fixture.sqe.cookie, 'put', `${prefix}/collaborators`, { ...roster, userIds: [fixture.outsider.actor.id] }).expect(409);
    const assigned = (await fixture.http(fixture.sqe.cookie, 'put', `${prefix}/collaborators`, roster).expect(200)).body;
    expect(assigned.collaboratorUserIds).toEqual(roster.userIds);
    const draft = { ...fixture.version(assigned), document: supplierEightDDocument() };
    const saveKey = randomUUID();
    const saved = (await fixture.http(collaborator.cookie, 'put', prefix, draft, saveKey).expect(200)).body;
    expect(saved.allowedActions).toContain('save');
    expect(saved.allowedActions).not.toContain('submit');
    const submissionDueAt = '2099-12-15T15:00:00.000Z';
    await fixture.http(collaborator.cookie, 'post', `${prefix}/analysis-complete`, { ...fixture.version(saved), submissionDueAt }).expect(403);
    await fixture.http(collaborator.cookie, 'post', `${prefix}/submit`, fixture.version(saved)).expect(403);
    const removed = (await fixture.http(fixture.sqe.cookie, 'put', `${prefix}/collaborators`, { ...fixture.version(saved), userIds: [] }).expect(200)).body;
    await fixture.http(collaborator.cookie, 'put', prefix, draft, saveKey).expect(403);
    const analyzed = (await fixture.http(fixture.sqe.cookie, 'post', `${prefix}/analysis-complete`, { ...fixture.version(removed), submissionDueAt }).expect(201)).body;
    expect((await core.listIncomingFollowup(fixture.sqe.actor, { ...query, search: report.reportNumber, dueTo: analysisDueAt })).total).toBe(0);
    expect((await core.listIncomingFollowup(fixture.sqe.actor, { ...query, stage: 'SUBMISSION', dueFrom: submissionDueAt })).items[0])
      .toMatchObject({ id, analysisDueAt, analysisCompletedAt: expect.any(String), effectiveDueAt: submissionDueAt });
    const reviewerGrants = await fixture.db.permission.findMany({ where: { code: { in: ['supplier-quality:issues:read', 'supplier-quality:issues:deadlines'] } } });
    const reviewer = await fixture.db.role.create({ data: { organizationId, code: randomUUID(), name: '来料专业审核',
      permissions: { create: reviewerGrants.map(({ id }) => ({ permissionId: id })) } } });
    await fixture.db.userRole.deleteMany({ where: { roleId: fixture.f.role.id, userId: fixture.outsider.actor.id } });
    await fixture.db.userRole.create({ data: { organizationId, roleId: reviewer.id, userId: fixture.outsider.actor.id } });
    const submitted = (await fixture.http(fixture.sqe.cookie, 'post', `${prefix}/submit`, fixture.version(analyzed)).expect(201)).body;
    expect(submitted.closure.duties).toContainEqual(expect.objectContaining({ duty: 'PROFESSIONAL', userId: fixture.outsider.actor.id }));
    if (changed) await fixture.db.$executeRaw`UPDATE department_management_bindings SET version = version + 1 WHERE id = ${fixture.f.managerBinding}::uuid`;
    const returned = await fixture.decide(fixture.outsider, submitted.closure, ['PROFESSIONAL'], 'RETURN');
    expect(returned.status).toBe(200);
    expect(returned.body.status).toBe(changed ? 'CANCELLED' : 'RETURNED');

    await expect(core.listIncomingFollowup(fixture.vendor.actor, query)).rejects.toMatchObject({ status: 403 });
    await expect(core.listIncomingFollowup({ ...fixture.sqe.actor, scopeOrganizationId: fixture.vendor.org.id }, query)).rejects.toMatchObject({ status: 403 });
    const permission = await fixture.db.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:issues:read' } });
    await fixture.db.rolePermission.deleteMany({ where: { roleId: { in: [fixture.f.role.id, reviewer.id] }, permissionId: permission.id } });
    await expect(core.listIncomingFollowup(fixture.sqe.actor, query)).rejects.toMatchObject({ status: 403 });
    await expect(fixture.db.$transaction(tx => core.assertIncomingProfessional(tx, organizationId, fixture.outsider.actor.id)))
      .rejects.toMatchObject({ status: 409 });
  }, 30_000);

  it.each([['SUBMISSION', 'submissionDueAt'], ['CLOSURE', 'closureDueAt']] as const)(
    'routes %s extensions to the independent reviewer and drops their task on revocation', async (stage, field) => {
      const fixture = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
      const core = app.get(SupplierEightDService), tasks = app.get(SupplierEightDTaskService);
      const input = await incomingInput(fixture);
      const issued = await fixture.db.$transaction(tx => core.issueFromIncoming(tx, input));
      const prefix = `supplier-quality/eight-d/${issued.id}`, path = `${prefix}/deadline-extensions`;
      const dueAt = '2099-12-15T15:00:00.000Z', requestedDueAt = '2099-12-16T15:00:00.000Z';
      const report = (await fixture.http(fixture.sqe.cookie, 'get', prefix).expect(200)).body;
      const current = (await fixture.http(fixture.sqe.cookie, 'put', prefix, { ...fixture.version(report), document: supplierEightDDocument() }).expect(200)).body;
      const ready = (await (stage === 'SUBMISSION'
        ? fixture.http(fixture.sqe.cookie, 'post', `${prefix}/analysis-complete`, { ...fixture.version(current), submissionDueAt: dueAt }).expect(201)
        : fixture.http(fixture.sqe.cookie, 'put', `${prefix}/deadlines`, { ...fixture.version(current), closureDueAt: dueAt }).expect(200))).body;
      const request = (await fixture.http(fixture.sqe.cookie, 'post', path, { ...fixture.version(ready),
        expectedContentVersion: ready.contentVersion, stage, requestedDueAt, reason: '需要补充阶段证据' }).expect(201)).body;
      const decide = (cookie: string) => fixture.http(cookie, 'post', `${path}/${request.id}/decide`, {
        expectedVersion: request.version, duty: 'SQE', decision: 'APPROVE', comment: '证据核对完成',
      });
      const assigned = expect.objectContaining({ stage, requestId: request.id, kind: 'EXTENSION' });
      expect(await tasks.listAssignedToMe(fixture.outsider.actor)).toContainEqual(assigned);
      expect(await tasks.listAssignedToMe(fixture.sqe.actor)).not.toContainEqual(assigned);
      await decide(fixture.sqe.cookie).expect(403);
      const history = (await fixture.http(fixture.outsider.cookie, 'get', path).expect(200)).body;
      expect(history).toContainEqual(expect.objectContaining({ id: request.id, allowedActions: ['approve-sqe', 'return-sqe'] }));
      const permission = await fixture.db.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:issues:deadlines' } });
      await fixture.db.rolePermission.deleteMany({ where: { roleId: fixture.f.role.id, permissionId: permission.id } });
      expect(await tasks.listAssignedToMe(fixture.outsider.actor)).not.toContainEqual(assigned);
      await decide(fixture.outsider.cookie).expect(403);
      await fixture.db.rolePermission.create({ data: { roleId: fixture.f.role.id, permissionId: permission.id } });
      await decide(fixture.outsider.cookie).expect(200);
      expect((await fixture.http(fixture.sqe.cookie, 'get', prefix).expect(200)).body[field]).toBe(requestedDueAt);
    }, 30_000,
  );

  it('requires an explicit target scope for platform administrators to read an incoming 8D', async () => {
    const fixture = await supplierEightDFixture(app, 'LOW', false, 'INTERNAL');
    const core = app.get(SupplierEightDService);
    const input = await incomingInput(fixture);
    const { organizationId } = input;
    const issued = await fixture.db.$transaction(tx => core.issueFromIncoming(tx, input));
    const home = await fixture.db.organization.create({ data: { code: randomUUID(), name: 'Administrator home', type: 'INTERNAL' } });
    const marker = await fixture.db.permission.findUniqueOrThrow({ where: { code: 'platform:admin' } });
    const role = await fixture.db.role.create({ data: { organizationId: home.id, code: randomUUID(), name: 'Platform administrator', permissions: { create: { permissionId: marker.id } } } });
    const user = await fixture.db.user.create({ data: { organizationId: home.id, accountType: 'INTERNAL', username: randomUUID(), passwordHash: 'unused-test-session',
      userRoles: { create: { organizationId: home.id, roleId: role.id } } } });
    const token = await app.get(SessionService).create(user.id, fixture.db, { mfaVerified: true, reauthenticated: true });
    const cookie = `qms_session=${token}`, prefix = `supplier-quality/eight-d/${issued.id}`;
    await fixture.http(cookie, 'get', prefix).expect(404);
    const report = (await fixture.http(cookie, 'get', `${prefix}?organizationId=${organizationId}`).expect(200)).body;
    expect(report.allowedActions).not.toContain('save');
    await fixture.http(cookie, 'get', `${prefix}?organizationId=${home.id}`).expect(404);
    await fixture.http(cookie, 'get', `${prefix}/deadline-extensions?organizationId=${organizationId}`).expect(200);
    await fixture.http(cookie, 'get', `${prefix}/approval-history?organizationId=${organizationId}`).expect(200, []);
    await fixture.http(cookie, 'get', `${prefix}/approval-history?organizationId=${home.id}`).expect(404);
    await fixture.http(cookie, 'get', `${prefix}/flow-records?organizationId=${organizationId}`).expect(200);
    await fixture.http(cookie, 'get', `${prefix}/flow-records?organizationId=${home.id}`).expect(404);
    await fixture.http(cookie, 'get', `${prefix}/revisions?organizationId=${organizationId}`).expect(200);
    await fixture.http(cookie, 'get', `${prefix}/report?view=CURRENT&organizationId=${organizationId}`).expect(200);
    await fixture.http(cookie, 'put', `${prefix}?organizationId=${organizationId}`, { ...fixture.version(report), document: supplierEightDDocument() }).expect(404);
    await fixture.http(cookie, 'get', `supplier-quality/eight-d/${fixture.draft.id}?organizationId=${organizationId}`).expect(404);
  }, 30_000);
});
