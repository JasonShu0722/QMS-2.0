import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { CustomerComplaintAnalysisService } from '../../src/modules/customer-quality/customer-complaint-analysis.service.js';
import { SessionService } from '../../src/modules/identity/session.service.js';
import { OUTBOX_HANDLER, OutboxWorkerService, type AtomicOutboxHandler } from '../../src/modules/task-notification/outbox-worker.service.js';
import { clearTimingEvents, timingFixture } from '../task-notification/workflow-timing-fixture.js';
import { clearProcessEightDTaskFixtureEvents, createProcessEightDTaskFixture, requireDisposableProcessEightDDatabase } from '../process-quality/process-eight-d-task.fixture.js';

requireDisposableProcessEightDDatabase();

describe('assigned inbox with real HTTP sessions and PostgreSQL', () => {
  const path = '/api/v1/my-inbox/tasks';
  const organizations: string[] = [];
  let app: INestApplication;
  let prisma: PrismaService;
  let sessions: SessionService;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
  }, 120_000);

  afterEach(async () => {
    await clearTimingEvents(prisma, organizations);
    await clearProcessEightDTaskFixtureEvents(prisma, organizations);
  });
  afterAll(async () => app?.close());

  const get = (token: string, query: Record<string, unknown> = {}) => request(app.getHttpServer()).get(path).query(query).set('Cookie', `qms_session=${token}`);
  const token = (userId: string) => sessions.create(userId, prisma, { mfaVerified: true, reauthenticated: true });
  const fixture = () => createProcessEightDTaskFixture(app, organizations);

  it('allows default internal entry and denies injected scope, supplier sessions, and revoked sessions', async () => {
    const { org } = await fixture();
    const internal = await prisma.user.create({ data: { organizationId: org.id, username: randomUUID(), accountType: 'INTERNAL', passwordHash: 'fixture-only' } });
    const internalToken = await token(internal.id);
    await request(app.getHttpServer()).get(path).expect(401);
    await get(internalToken).expect('Cache-Control', 'no-store').expect(200, { total: 0, items: [] });
    await get(internalToken, { organizationId: randomUUID() }).expect(400);
    await get(internalToken, { userId: randomUUID() }).expect(400);
    const supplierOrganization = await prisma.organization.create({ data: { code: randomUUID(), name: 'Supplier', type: 'SUPPLIER' } });
    const supplier = await prisma.user.create({ data: { organizationId: supplierOrganization.id, username: randomUUID(), accountType: 'SUPPLIER', passwordHash: 'fixture-only' } });
    await get(await token(supplier.id)).expect(403);
    await sessions.revoke(internalToken);
    await get(internalToken).expect(401);
  }, 120_000);

  it('paginates real FAE and 8D work globally, and follows current assignment and completion', async () => {
    const f = await fixture();
    const colleague = await f.person(f.section.id);
    const granted = await prisma.permission.findMany({ where: { code: { in: ['customer-quality:complaints:read', 'customer-quality:complaints:write', 'customer-quality:analyses:fae'] } }, select: { id: true } });
    expect(granted).toHaveLength(3);
    await prisma.rolePermission.createMany({ data: granted.map(permission => ({ roleId: f.role.id, permissionId: permission.id })) });
    await prisma.rolePermission.deleteMany({ where: { roleId: f.role.id, permission: { code: 'task:read' } } });
    const complaint = await prisma.customerQualityComplaint.create({ data: { organizationId: f.org.id, complaintNumber: 'FAE-inbox-001',
      createdById: f.professional.user.id, updatedById: f.professional.user.id, qualityEngineerId: f.professional.user.id,
      qualityEngineerAssignmentId: f.professional.assignment.id, qualityEngineerSource: 'MANUAL', registeredStage: 'MASS_PRODUCTION', ledgerStatus: 'FOLLOWING' } });
    const analysis = app.get(CustomerComplaintAnalysisService);
    const assigned = await analysis.assign(f.professional.actor, complaint.id, 'FAE', { expectedVersion: 0,
      assigneeUserId: f.owner.user.id, assigneeAssignmentId: f.owner.assignment.id }, randomUUID(), randomUUID());
    const ownerToken = await token(f.owner.user.id);
    const colleagueToken = await token(colleague.user.id);
    const first = await get(ownerToken, { pageSize: 1 }).expect(200);
    expect(first.body).toEqual({ total: 2, items: [{ id: `PROCESS_EIGHT_D:handling:${f.problem.id}`, kind: 'PROCESS_EIGHT_D', title: f.problem.reportNumber,
      stage: 'ANALYSIS', status: 'OVERDUE', dueAt: f.dueAt.toISOString(), href: `/app/my-tasks?eightD=PROCESS_EIGHT_D%3Ahandling%3A${f.problem.id}&problemId=${f.problem.id}` }] });
    const second = await get(ownerToken, { pageSize: 1, offset: 1 }).expect(200);
    expect(second.body).toEqual({ total: 2, items: [{ id: `CUSTOMER_FAE:${assigned.id}`, kind: 'CUSTOMER_FAE', title: complaint.complaintNumber,
      stage: 'FAE', status: 'PENDING', dueAt: null, href: `/app/my-tasks?fae=${assigned.id}` }] });
    await get(colleagueToken).expect(200, { total: 0, items: [] });
    const transferred = await analysis.transfer(f.owner.actor, assigned.id, { expectedVersion: assigned.version,
      assigneeUserId: colleague.user.id, assigneeAssignmentId: colleague.assignment.id }, randomUUID(), randomUUID());
    await get(ownerToken, { kind: 'CUSTOMER_FAE' }).expect(200, { total: 0, items: [] });
    await get(colleagueToken, { kind: 'CUSTOMER_FAE' }).expect(200, { total: 1, items: second.body.items });
    await analysis.save(colleague.actor, assigned.id, { expectedVersion: transferred.version, text: 'Confirmed root cause' }, randomUUID(), randomUUID(), 'FAE');
    await get(colleagueToken, { kind: 'CUSTOMER_FAE' }).expect(200, { total: 0, items: [] });
    await prisma.userPosition.update({ where: { id: f.owner.assignment.id }, data: { endedAt: new Date() } });
    await get(ownerToken, { kind: 'PROCESS_EIGHT_D' }).expect(200, { total: 0, items: [] });
  }, 120_000);

  it('opens an assigned analysis without general problem, task, or workflow permission and rejects stale appointments', async () => {
    const f = await fixture();
    const colleague = await f.person(f.section.id);
    await prisma.rolePermission.deleteMany({ where: { roleId: f.role.id, permission: { code: { in: ['problem-index:read', 'task:read', 'workflow:act'] } } } });
    const ownerToken = await token(f.owner.user.id);
    const otherToken = await token(colleague.user.id);
    const taskId = `PROCESS_EIGHT_D:handling:${f.problem.id}`;
    const detail = (session: string, problemId = f.problem.id) => request(app.getHttpServer()).get(`${path}/eight-d/${encodeURIComponent(taskId)}`).query({ problemId }).set('Cookie', `qms_session=${session}`);
    await request(app.getHttpServer()).get(`/api/v1/problem-index/${f.problem.id}/workspace`).set('Cookie', `qms_session=${ownerToken}`).expect(403);
    const list = await get(ownerToken, { kind: 'PROCESS_EIGHT_D' }).expect(200);
    expect(list.body.items[0]?.href).toBe(`/app/my-tasks?eightD=${encodeURIComponent(taskId)}&problemId=${f.problem.id}`);
    const mine = await detail(ownerToken).expect('Cache-Control', 'no-store').expect(200);
    expect(mine.body).toMatchObject({ id: `handling:${f.problem.id}`, problemId: f.problem.id, userId: f.owner.user.id, actions: ['OPEN_REPORT', 'ANALYSIS_COMPLETE', 'REQUEST_EXTENSION'] });
    await detail(otherToken).expect(404);
    await detail(ownerToken, randomUUID()).expect(404);
    await prisma.userPosition.update({ where: { id: f.owner.assignment.id }, data: { endedAt: new Date() } });
    await detail(ownerToken).expect(404);
  }, 120_000);

  it('lists a pending closure duty without task:read and hides it from non-assignees', async () => {
    const f = await fixture();
    const round = await f.toClosure();
    await prisma.rolePermission.deleteMany({ where: { roleId: f.role.id, permission: { code: 'task:read' } } });
    const managerToken = await token(f.manager.user.id);
    const result = await get(managerToken, { kind: 'CLOSURE' }).expect(200);
    expect(result.body.total).toBe(1);
    expect(result.body.items).toMatchObject([{ id: `CLOSURE:${round.duties.find(duty => duty.duty === 'SECTION_MANAGER')!.id}`, stage: 'SECTION_MANAGER',
      href: null }]);
    await get(await token(f.owner.user.id), { kind: 'CLOSURE' }).expect(200, { total: 0, items: [] });
  }, 120_000);

  it('uses a configured business action only on the matching assigned brief and rechecks revocation', async () => {
    const write = 'process-quality:defects:write';
    const f = await timingFixture(prisma, organizations, { assignment: { roleCode: 'HANDLER', permission: write } });
    const organizationId = f.organization.id;
    const grants = await prisma.permission.findMany({ where: { code: { in: [write, 'process-quality:defects:read', 'notification:read'] } } });
    await prisma.rolePermission.createMany({ data: grants.map(({ id }) => ({ roleId: f.role.id, permissionId: id })) });
    await prisma.rolePermission.deleteMany({ where: { roleId: f.role.id, permission: { code: 'workflow:act' } } });
    await prisma.workflowDefinition.updateMany({ where: { organizationId }, data: { code: 'PROCESS_BRIEF' } });
    await prisma.problemIndex.update({ where: { id: f.problem.id }, data: { domainCode: 'process-quality', sourceType: 'process-defect', sourceId: randomUUID() } });
    const node = await prisma.workflowNode.findUniqueOrThrow({ where: { id: f.started.currentNodeId } });
    await prisma.workflowNode.update({ where: { id: node.id }, data: { config: { ...node.config as object,
      assignment: { roleCode: 'HANDLER', permission: write, assigneeUserId: f.user.id } } } });
    await app.get(OutboxWorkerService).processAtomicDue(100, app.get<AtomicOutboxHandler>(OUTBOX_HANDLER));
    const task = await prisma.workflowTask.findFirstOrThrow({ where: { workflowInstanceId: f.started.instanceId } });
    const session = await token(f.user.id);
    const list = () => get(session, { kind: 'WORKFLOW' });
    const detailPath = `${path}/workflow/${task.id}`;
    const detail = () => request(app.getHttpServer()).get(detailPath).set('Cookie', `qms_session=${session}`);
    const notices = () => request(app.getHttpServer()).get('/api/v1/notifications').query({ organizationId }).set('Cookie', `qms_session=${session}`);
    expect((await list().expect(200)).body.total).toBe(1);
    expect((await detail().expect(200)).body.actions).toEqual(['SUBMIT']);
    expect((await notices().expect(200)).body.items).toContainEqual(expect.objectContaining({ taskId: task.id }));
    await prisma.problemIndex.update({ where: { id: f.problem.id }, data: { sourceId: null } });
    await list().expect(200, { total: 0, items: [] });
    await detail().expect(404);
    await prisma.problemIndex.update({ where: { id: f.problem.id }, data: { sourceId: randomUUID(), sourceType: 'other' } });
    await list().expect(200, { total: 0, items: [] });
    await detail().expect(404);
    await prisma.problemIndex.update({ where: { id: f.problem.id }, data: { sourceType: 'process-defect' } });
    const grant = { roleId: f.role.id, permissionId: grants.find(p => p.code === write)!.id };
    await prisma.rolePermission.deleteMany({ where: grant });
    await list().expect(200, { total: 0, items: [] });
    await detail().expect(404);
    expect((await notices().expect(200)).body.items).toEqual([]);
    await prisma.rolePermission.create({ data: grant });
    await request(app.getHttpServer()).post(`${detailPath}/action`).set('Cookie', `qms_session=${session}; qms_csrf=my-inbox-test`)
      .set('x-csrf-token', 'my-inbox-test').set('Idempotency-Key', randomUUID())
      .send({ action: 'SUBMIT', expectedTaskVersion: task.version, expectedProblemVersion: f.started.problemVersion }).expect(200);
  }, 120_000);

  it('shows a brief only to its current same-org assignee with source read access', async () => {
    const context = await timingFixture(prisma, organizations);
    const organizationId = context.organization.id;
    const colleague = await prisma.user.create({ data: { organizationId, username: randomUUID(), accountType: 'INTERNAL', passwordHash: 'fixture-only' } });
    await prisma.userRole.create({ data: { organizationId, userId: colleague.id, roleId: context.role.id } });
    const transferPermission = await prisma.permission.findUniqueOrThrow({ where: { code: 'task:transfer' } });
    const sourceRead = await prisma.permission.findUniqueOrThrow({ where: { code: 'process-quality:defects:read' } });
    const sourceGrant = { roleId: context.role.id, permissionId: sourceRead.id };
    await prisma.rolePermission.createMany({ data: [sourceGrant, { roleId: context.managerRole.id, permissionId: transferPermission.id }] });
    await prisma.workflowDefinition.updateMany({ where: { organizationId }, data: { code: 'PROCESS_BRIEF' } });
    await prisma.problemIndex.update({ where: { id: context.problem.id }, data: { domainCode: 'process-quality', sourceType: 'process-defect', problemType: 'PROCESS_DEFECT' } });
    const instance = await prisma.workflowInstance.findUniqueOrThrow({ where: { id: context.started.instanceId } });
    const task = await prisma.workflowTask.create({ data: { organizationId, workflowInstanceId: instance.id, workflowVersionId: instance.workflowVersionId,
      workflowNodeId: instance.currentNodeId!, entryInstanceVersion: instance.version, status: 'PENDING' } });
    const ownerToken = await token(context.user.id);
    const managerToken = await token(context.manager.id);
    const colleagueToken = await token(colleague.id);
    const list = (session: string) => get(session, { kind: 'WORKFLOW' });
    const detail = (session: string) => request(app.getHttpServer()).get(`${path}/workflow/${task.id}`).set('Cookie', `qms_session=${session}`);
    const transfer = (assigneeUserId: string, expectedVersion: number) => request(app.getHttpServer()).post('/api/v1/tasks/transfer').query({ organizationId })
      .set('Cookie', `qms_session=${managerToken}; qms_csrf=my-inbox-test`).set('x-csrf-token', 'my-inbox-test')
      .set('Idempotency-Key', randomUUID()).send({ items: [{ id: task.id, expectedVersion }], assigneeUserId });
    const empty = { total: 0, items: [] };

    await list(ownerToken).expect(200, empty);
    await detail(ownerToken).expect(404);
    const assigned = await transfer(context.user.id, task.version).expect(201, [
      { id: task.id, version: task.version + 1, assigneeUserId: context.user.id, status: 'IN_PROGRESS' },
    ]);
    const mine = { total: 1, items: [{ id: `WORKFLOW:${task.id}`, kind: 'WORKFLOW', title: context.problem.reportNumber,
      stage: 'Handle', status: 'IN_PROGRESS', dueAt: null, href: `/app/my-tasks?workflow=${task.id}` }] };
    await list(ownerToken).expect(200, mine);
    expect((await detail(ownerToken).expect(200)).body).toMatchObject({ id: task.id, expectedTaskVersion: task.version + 1, actions: ['SUBMIT'] });
    await list(colleagueToken).expect(200, empty);
    await detail(colleagueToken).expect(404);

    await transfer(colleague.id, assigned.body[0].version).expect(201, [
      { id: task.id, version: task.version + 2, assigneeUserId: colleague.id, status: 'IN_PROGRESS' },
    ]);
    await list(ownerToken).expect(200, empty);
    await detail(ownerToken).expect(404);
    await list(colleagueToken).expect(200, mine);
    expect((await detail(colleagueToken).expect(200)).body).toMatchObject({ id: task.id, expectedTaskVersion: task.version + 2, actions: ['SUBMIT'] });
    await prisma.rolePermission.deleteMany({ where: sourceGrant });
    await list(colleagueToken).expect(200, empty);
    await detail(colleagueToken).expect(403);
  }, 120_000);

  it('preserves the existing failed-task retry only for the assigned handler with the retry permission', async () => {
    const context = await timingFixture(prisma, organizations, {}, 'start');
    await app.get(OutboxWorkerService).processAtomicDue(100, app.get<AtomicOutboxHandler>(OUTBOX_HANDLER));
    const task = await prisma.workflowTask.findUniqueOrThrow({ where: { workflowInstanceId_entryInstanceVersion: { workflowInstanceId: context.started.instanceId, entryInstanceVersion: 1 } } });
    await prisma.workflowTask.update({ where: { id: task.id }, data: { status: 'FAILED' } });
    const indexRead = await prisma.permission.findUniqueOrThrow({ where: { code: 'problem-index:read' } });
    const retryGrant = await prisma.permission.findUniqueOrThrow({ where: { code: 'task:claim' } });
    await prisma.rolePermission.create({ data: { roleId: context.role.id, permissionId: indexRead.id } });
    const ownerToken = await token(context.user.id);
    const retry = () => request(app.getHttpServer()).post(`/api/v1/tasks/${task.id}/retry`)
      .set('Cookie', `qms_session=${ownerToken}; qms_csrf=my-inbox-test`).set('x-csrf-token', 'my-inbox-test').send({ expectedVersion: task.version });
    const rows = async () => (await get(ownerToken, { kind: 'WORKFLOW', status: 'FAILED' }).expect(200)).body.items;
    expect((await rows())[0]).not.toHaveProperty('retryVersion');
    await retry().expect(403);
    await prisma.rolePermission.create({ data: { roleId: context.role.id, permissionId: retryGrant.id } });
    expect((await rows())[0]).toMatchObject({ id: `WORKFLOW:${task.id}`, href: null, retryVersion: task.version });
    await retry().expect(201);
    expect(await rows()).toEqual([]);
  }, 120_000);

  it('lists generic work without a false action link and handles a brief without index access', async () => {
    const context = await timingFixture(prisma, organizations, {}, 'both');
    const worker = app.get(OutboxWorkerService);
    await worker.processAtomicDue(100, app.get<AtomicOutboxHandler>(OUTBOX_HANDLER));
    const task = await prisma.workflowTask.findUniqueOrThrow({ where: { workflowInstanceId_entryInstanceVersion: { workflowInstanceId: context.started.instanceId, entryInstanceVersion: 1 } } });
    expect(task.assigneeUserId).toBe(context.user.id);
    const ownerToken = await token(context.user.id);
    const otherToken = await token(context.manager.id);
    const detailPath = `${path}/workflow/${task.id}`;
    const detail = (session: string) => request(app.getHttpServer()).get(detailPath).set('Cookie', `qms_session=${session}`);
    const command = (session: string, data: object, key = randomUUID()) => request(app.getHttpServer()).post(`${detailPath}/action`)
      .set('Cookie', `qms_session=${session}; qms_csrf=my-inbox-test`).set('x-csrf-token', 'my-inbox-test').set('Idempotency-Key', key).send(data);
    const body = { action: 'SUBMIT', expectedTaskVersion: task.version, expectedProblemVersion: context.started.problemVersion };
    await get(ownerToken, { kind: 'WORKFLOW' }).expect(200, { total: 0, items: [] });
    const indexRead = await prisma.permission.findUniqueOrThrow({ where: { code: 'problem-index:read' } });
    const indexGrant = { roleId: context.role.id, permissionId: indexRead.id };
    await prisma.rolePermission.create({ data: indexGrant });
    expect((await get(ownerToken, { kind: 'WORKFLOW' }).expect(200)).body).toMatchObject({ total: 1, items: [{
      id: `WORKFLOW:${task.id}`, href: null,
    }] });
    await detail(ownerToken).expect(404);
    await command(ownerToken, body).expect(404);
    await prisma.rolePermission.deleteMany({ where: indexGrant });
    const supplierSource = randomUUID();
    await prisma.problemIndex.update({ where: { id: context.problem.id }, data: { domainCode: 'supplier-quality', sourceType: 'supplier-quality', sourceId: supplierSource } });
    await get(ownerToken, { kind: 'WORKFLOW' }).expect(200, { total: 0, items: [] });
    const supplierRead = await prisma.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:problems:read' } });
    const supplierWrite = await prisma.permission.findUniqueOrThrow({ where: { code: 'supplier-quality:problems:write' } });
    await prisma.rolePermission.create({ data: { roleId: context.role.id, permissionId: supplierRead.id } });
    expect((await get(ownerToken, { kind: 'WORKFLOW' }).expect(200)).body.items[0]).toMatchObject({ href: null });
    await prisma.rolePermission.create({ data: { roleId: context.role.id, permissionId: supplierWrite.id } });
    expect((await get(ownerToken, { kind: 'WORKFLOW' }).expect(200)).body.items[0]).toMatchObject({ href: `/app/supplier-quality/problems/${supplierSource}` });
    await prisma.problemIndex.update({ where: { id: context.problem.id }, data: { domainCode: 'process-quality', sourceType: 'process-defect', problemType: 'PROCESS_DEFECT' } });
    await prisma.workflowDefinition.updateMany({ where: { organizationId: context.organization.id }, data: { code: 'PROCESS_BRIEF' } });
    await get(ownerToken, { kind: 'WORKFLOW' }).expect(200, { total: 0, items: [] });
    await detail(ownerToken).expect(403);
    const ledgerRead = await prisma.permission.findUniqueOrThrow({ where: { code: 'process-quality:defects:read' } });
    await prisma.rolePermission.create({ data: { roleId: context.role.id, permissionId: ledgerRead.id } });
    await request(app.getHttpServer()).get(`/api/v1/problem-index/${context.problem.id}/workspace`).set('Cookie', `qms_session=${ownerToken}`).expect(403);
    expect((await get(ownerToken, { kind: 'WORKFLOW' }).expect(200)).body.items[0]?.href).toBe(`/app/my-tasks?workflow=${task.id}`);
    const mine = await detail(ownerToken).expect('Cache-Control', 'no-store').expect(200);
    expect(mine.body).toEqual({ id: task.id, reportNumber: context.problem.reportNumber, nodeName: 'Handle', expectedTaskVersion: task.version,
      expectedProblemVersion: context.started.problemVersion, actions: ['SUBMIT'], dueAt: task.dueAt?.toISOString() });
    const problemWhere = { id: context.problem.id };
    await prisma.problemIndex.update({ where: problemWhere, data: { workflowInstanceId: null } });
    await detail(ownerToken).expect(404);
    await command(ownerToken, body).expect(404);
    await prisma.problemIndex.update({ where: problemWhere, data: { workflowInstanceId: context.started.instanceId, archivedAt: new Date() } });
    await detail(ownerToken).expect(404);
    await command(ownerToken, body).expect(404);
    await prisma.problemIndex.update({ where: problemWhere, data: { archivedAt: null } });
    await detail(otherToken).expect(404);
    await command(otherToken, body).expect(404);
    await command(ownerToken, { ...body, expectedTaskVersion: task.version + 1 }).expect(409);
    const key = randomUUID();
    await command(ownerToken, body, key).expect(200);
    const ledgerGrant = { roleId: context.role.id, permissionId: ledgerRead.id };
    await prisma.rolePermission.deleteMany({ where: ledgerGrant });
    await command(ownerToken, body, key).expect(403);
    await prisma.rolePermission.create({ data: ledgerGrant });
    await command(ownerToken, body, key).expect(200);
    expect(await prisma.workflowMutation.count({ where: { organizationId: context.organization.id, actorUserId: context.user.id, key } })).toBe(1);
    await detail(ownerToken).expect(404);
  }, 120_000);
});
