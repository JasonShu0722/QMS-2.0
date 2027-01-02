import { randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { Prisma } from '../../src/generated/prisma/client.js';
import { AppModule } from '../../src/app.module.js';
import { GlobalExceptionFilter } from '../../src/common/contracts/global-exception.filter.js';
import { SessionService } from '../../src/modules/identity/session.service.js';
import { AuditLogService } from '../../src/modules/audit-log/audit-log.service.js';
import { WorkflowRuntimeService } from '../../src/modules/workflow/workflow-runtime.service.js';
import { ProblemIndexService } from '../../src/modules/problem-index/problem-index.service.js';
import { NumberingService } from '../../src/modules/problem-index/numbering.service.js';
import { OutboxService } from '../../src/modules/task-notification/outbox.service.js';
import { canProcessWorkflowNode } from '../../src/modules/workflow/workflow-access-policy.js';
import { Test, type TestingModule } from '@nestjs/testing';
import { DatabaseModule } from '../../src/database/database.module.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { TaskNotificationModule } from '../../src/modules/task-notification/task-notification.module.js';
import { TaskService } from '../../src/modules/task-notification/task.service.js';
import { TaskTransferService } from '../../src/modules/task-notification/task-transfer.service.js';
import { NotificationService } from '../../src/modules/task-notification/notification.service.js';
import { OUTBOX_HANDLER, OutboxWorkerService, type AtomicOutboxHandler } from '../../src/modules/task-notification/outbox-worker.service.js';
import { clearTimingEvents, timingFixture } from './workflow-timing-fixture.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) {
  throw new Error('Explicit disposable loopback PostgreSQL is required for task inbox.');
}

type TaskFixtureCalendar = { now: Date; dayStart: Date; dayEnd: Date; weekEnd: Date };

function pendingTaskDateCounts(dueAt: Date | null, calendar: TaskFixtureCalendar) {
  return {
    overdue: Number(dueAt !== null && dueAt < calendar.now),
    dueToday: Number(dueAt !== null && dueAt >= calendar.dayStart && dueAt < calendar.dayEnd),
    dueThisWeek: Number(dueAt !== null && dueAt >= calendar.dayStart && dueAt < calendar.weekEnd),
  };
}

async function sampleTaskStatistics(
  readCalendar: () => Promise<TaskFixtureCalendar>,
  readStatistics: () => ReturnType<TaskService['statistics']>,
) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const calendar = await readCalendar();
    const statistics = await readStatistics();
    const after = await readCalendar();
    // Independent transactions must bracket statistics within the same PostgreSQL day.
    if (calendar.dayStart.getTime() === after.dayStart.getTime()
      && calendar.dayEnd.getTime() === after.dayEnd.getTime()
      && calendar.weekEnd.getTime() === after.weekEnd.getTime()) {
      return { calendar, statistics };
    }
  }
  throw new Error('Task statistics calendar changed across both samples');
}

describe('task inbox fixture calendar', () => {
  it('resamples statistics once across midnight and rejects a second unstable sample', async () => {
    const before = {
      now: new Date('2026-10-26T23:59:59Z'),
      dayStart: new Date('2026-10-26T00:00:00Z'),
      dayEnd: new Date('2026-10-27T00:00:00Z'),
      weekEnd: new Date('2026-11-02T00:00:00Z'),
    };
    const after = {
      now: new Date('2026-10-27T00:00:01Z'),
      dayStart: before.dayEnd,
      dayEnd: new Date('2026-10-28T00:00:00Z'),
      weekEnd: new Date('2026-11-03T00:00:00Z'),
    };
    const statistics = { total: 1, pending: 1, inProgress: 0, overdue: 0, unclaimed: 1, mine: 0, dueToday: 1, dueThisWeek: 1, failed: 0 };
    for (const calendars of [[before, before], [before, after, after, after], [before, after, before, after]]) {
      let calendarReads = 0;
      let statisticsReads = 0;
      const sample = sampleTaskStatistics(async () => {
        expect(statisticsReads).toBe(Math.ceil(calendarReads / 2));
        return calendars[calendarReads++]!;
      }, async () => {
        expect(calendarReads).toBe(statisticsReads * 2 + 1);
        statisticsReads += 1;
        return { ...statistics, dueToday: statisticsReads - 1 };
      });
      if (calendars.length === 4 && calendars[2] === before) {
        await expect(sample).rejects.toThrow('Task statistics calendar changed across both samples');
      } else {
        await expect(sample).resolves.toEqual({ calendar: calendars[2] ?? before, statistics: { ...statistics, dueToday: calendars.length === 4 ? 1 : 0 } });
      }
      expect(calendarReads).toBe(calendars.length);
      expect(statisticsReads).toBe(calendars.length / 2);
    }
  });

  it('counts a 60-minute SLA across midnight and at midday using the supplied calendar bounds', () => {
    const calendar = {
      now: new Date('2026-10-26T23:05:00Z'),
      dayStart: new Date('2026-10-26T00:00:00Z'),
      dayEnd: new Date('2026-10-27T00:00:00Z'),
      weekEnd: new Date('2026-11-02T00:00:00Z'),
    };
    expect(pendingTaskDateCounts(new Date('2026-10-27T00:05:00Z'), calendar)).toEqual({ overdue: 0, dueToday: 0, dueThisWeek: 1 });
    expect(pendingTaskDateCounts(new Date('2026-10-26T13:00:00Z'), { ...calendar, now: new Date('2026-10-26T12:00:00Z') })).toEqual({ overdue: 0, dueToday: 1, dueThisWeek: 1 });
    expect(pendingTaskDateCounts(calendar.dayStart, { ...calendar, now: calendar.dayStart })).toEqual({ overdue: 0, dueToday: 1, dueThisWeek: 1 });
    expect(pendingTaskDateCounts(calendar.dayEnd, calendar)).toEqual({ overdue: 0, dueToday: 0, dueThisWeek: 1 });
    expect(pendingTaskDateCounts(calendar.weekEnd, calendar)).toEqual({ overdue: 0, dueToday: 0, dueThisWeek: 0 });
    expect(pendingTaskDateCounts(calendar.now, calendar)).toEqual({ overdue: 0, dueToday: 1, dueThisWeek: 1 });
    expect(pendingTaskDateCounts(new Date(calendar.now.getTime() - 1), calendar)).toEqual({ overdue: 1, dueToday: 1, dueThisWeek: 1 });
    expect(pendingTaskDateCounts(null, calendar)).toEqual({ overdue: 0, dueToday: 0, dueThisWeek: 0 });
    expect(pendingTaskDateCounts(new Date('2026-11-02T00:05:00Z'), {
      now: new Date('2026-11-01T23:05:00Z'),
      dayStart: new Date('2026-11-01T04:00:00Z'),
      dayEnd: new Date('2026-11-02T05:00:00Z'),
      weekEnd: new Date('2026-11-08T05:00:00Z'),
    })).toEqual({ overdue: 0, dueToday: 1, dueThisWeek: 1 });
  });
});

describe('authorized task inbox on PostgreSQL', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let tasks: TaskService;
  let transfers: TaskTransferService;
  let notifications: NotificationService;
  let runtime: WorkflowRuntimeService;
  let worker: OutboxWorkerService;
  let handler: AtomicOutboxHandler;
  const organizations: string[] = [];
  beforeAll(async () => {
    module = await Test.createTestingModule({ imports: [DatabaseModule, TaskNotificationModule] }).compile();
    await module.init();
    prisma = module.get(PrismaService);
    tasks = module.get(TaskService);
    transfers = module.get(TaskTransferService);
    notifications = module.get(NotificationService);
    worker = module.get(OutboxWorkerService);
    handler = module.get(OUTBOX_HANDLER);
    const audit = new AuditLogService(prisma);
    const outbox = new OutboxService(prisma);
    runtime = new WorkflowRuntimeService(prisma, audit, outbox, new ProblemIndexService(prisma, new NumberingService(prisma), audit, outbox));
  });
  afterEach(() => clearTimingEvents(prisma, organizations));
  afterAll(() => module?.close());

  async function actor(user: { id: string; organizationId: string; accountType: 'INTERNAL' | 'SUPPLIER' }) {
    const session = await prisma.session.create({ data: { userId: user.id, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3600000), reauthenticatedAt: new Date(Date.now() - 600000) } });
    return { id: user.id, organizationId: user.organizationId, accountType: user.accountType, sessionId: session.id };
  }
  async function fixture(exactAssignment: 'none' | 'start' | 'close' = 'none') {
    const context = await timingFixture(prisma, organizations, {}, exactAssignment);
    for (const code of ['task:read', 'task:claim', 'task:transfer', 'notification:read']) {
      const permission = await prisma.permission.upsert({ where: { code }, create: { code, name: code }, update: {} });
      await prisma.rolePermission.create({ data: { roleId: context.role.id, permissionId: permission.id } });
    }
    const peer = await prisma.user.create({ data: { organizationId: context.organization.id, username: randomUUID(), passwordHash: 'fixture', accountType: 'INTERNAL' } });
    await prisma.userRole.create({ data: { userId: peer.id, roleId: context.role.id, organizationId: context.organization.id } });
    const task = await projectTask(context.started.instanceId);
    return { ...context, task, actor: await actor(context.user), peer: await actor(peer) };
  }

  async function projectTask(instanceId: string) {
    const where = { workflowInstanceId: instanceId };
    const existing = await prisma.workflowTask.findFirst({ where });
    if (existing) return existing;
    // Include future events and active leases for a conservative bound as they become due.
    const queued = await prisma.outboxEvent.count({ where: { eventType: { in: [...handler.eventTypes] }, status: { in: ['PENDING', 'PROCESSING'] } } });
    const maxBatches = Math.ceil(queued / 100);
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const result = await worker.processAtomicDue(100, handler);
      const task = await prisma.workflowTask.findFirst({ where });
      if (task) {
        // Other fixtures share the queue; prove this START's actual delivery, not global batch success.
        const event = await prisma.outboxEvent.findUniqueOrThrow({ where: { eventKey: `workflow:${instanceId}:1` } });
        expect(event).toMatchObject({ status: 'PROCESSED', attempts: 0, lastError: null, processedAt: expect.any(Date) });
        expect(await prisma.outboxDeliveryAttempt.findMany({ where: { outboxEventId: event.id }, select: { outcome: true } })).toEqual([{ outcome: 'PROCESSED' }]);
        return task;
      }
      if (!result.processed && !result.failed && !result.retried) throw new Error(`Task projection made no progress for ${instanceId}: ${JSON.stringify(result)}`);
    }
    throw new Error(`Task projection missing for ${instanceId} after ${maxBatches} batches (${queued} queued events)`);
  }

  function action(context: Awaited<ReturnType<typeof fixture>>, who = context.actor) {
    return { organizationId: context.organization.id, actor: who, problemIndexId: context.problem.id, workflowVersionId: context.started.workflowVersionId,
      idempotencyKey: randomUUID(), traceId: randomUUID(), instanceId: context.started.instanceId, currentNodeId: context.started.currentNodeId,
      expectedVersion: context.started.version, expectedProblemVersion: context.started.problemVersion, action: 'SUBMIT' as const };
  }

  async function holdLock(lock: Prisma.Sql) {
    let unlock!: () => void;
    let acquired!: (pid: number) => void;
    const released = new Promise<void>((resolve) => { unlock = resolve; });
    const ready = new Promise<number>((resolve) => { acquired = resolve; });
    const holder = prisma.$transaction(async (tx) => {
      const [backend] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await tx.$queryRaw(lock);
      acquired(backend!.pid);
      await released;
    }, { timeout: 15000 });
    const pid = await ready;
    return { pid, release: async () => { unlock(); await holder; } };
  }

  async function waitForBlocked(pid: number) {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const [row] = await prisma.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${pid}::int = ANY(pg_blocking_pids(pid))) AS waiting`;
      if (row!.waiting) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error('Request did not wait for the independently held PostgreSQL lock');
  }

  it('projects its own start while preserving an unrelated malformed event as a real failure', async () => {
    const foreign = await timingFixture(prisma, organizations);
    const event = await prisma.outboxEvent.update({ where: { eventKey: `workflow:${foreign.started.instanceId}:1` },
      data: { payload: { schemaVersion: 0 }, attempts: 4, createdAt: new Date('1900-01-01T00:00:00Z') } });
    const context = await fixture();
    expect(context.task.workflowInstanceId).toBe(context.started.instanceId);
    expect(await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      status: 'FAILED', attempts: 5, lastError: 'WORKFLOW_EVENT_INVALID', processedAt: null,
    });
    expect(await prisma.outboxDeliveryAttempt.findMany({ where: { outboxEventId: event.id }, select: { outcome: true } })).toEqual([{ outcome: 'FAILED' }]);
    expect(await prisma.workflowTask.count({ where: { workflowInstanceId: foreign.started.instanceId } })).toBe(0);
  });

  it('keeps unassigned work out of the list while retaining statistics and assigned paging totals', async () => {
    const context = await fixture();
    expect(await tasks.list(context.actor, { pageSize: 1 })).toEqual({ total: 0, items: [] });
    // The fixture SLA can cross midnight; use PostgreSQL's calendar, not the machine's local date.
    const { calendar, statistics } = await sampleTaskStatistics(async () => {
      const [calendar] = await prisma.$queryRaw<(TaskFixtureCalendar & { timezone: string })[]>`
        SELECT CURRENT_TIMESTAMP AS now, current_setting('TimeZone') AS timezone,
          CURRENT_DATE::timestamptz AS "dayStart",
          (CURRENT_DATE + INTERVAL '1 day')::timestamptz AS "dayEnd",
          (CURRENT_DATE + INTERVAL '7 days')::timestamptz AS "weekEnd"`;
      return calendar!;
    }, () => tasks.statistics(context.actor));
    const expectedDates = pendingTaskDateCounts(context.task.dueAt, calendar);
    console.info('Task inbox calendar fixture', JSON.stringify({ enteredAt: context.task.enteredAt, dueAt: context.task.dueAt, calendar, expectedDates, statistics }));
    expect(statistics).toMatchObject({ total: 1, pending: 1, inProgress: 0, overdue: expectedDates.overdue, unclaimed: 1, mine: 0, dueToday: expectedDates.dueToday, dueThisWeek: expectedDates.dueThisWeek });
    await prisma.workflowTask.update({ where: { id: context.task.id }, data: { assigneeUserId: context.actor.id } });
    expect(await tasks.list(context.actor, { pageSize: 1 })).toMatchObject({ total: 1, items: [{ id: context.task.id, canAct: true, canClaim: false, canRelease: false }] });
    expect(await tasks.list(context.actor, { offset: 5 })).toEqual({ total: 1, items: [] });
    expect(await tasks.list(context.actor, { claim: 'UNCLAIMED' })).toEqual({ total: 0, items: [] });
  });

  describe('with a real multi-organization event backlog', () => {
    let backlogTasks: { id: string }[];
    let backlogEvents: { id: string }[];

    beforeAll(async () => {
      const instances: string[] = [];
      for (let index = 0; index < 5; index += 1) {
        const context = await timingFixture(prisma, organizations, { reminders: Array.from({ length: 20 }, (_, offsetMinutes) => ({ offsetMinutes })) });
        instances.push(context.started.instanceId);
      }
      // Real starts from two hours ago make their handler-generated timing events due now.
      await prisma.outboxEvent.updateMany({ where: { aggregateId: { in: instances }, eventType: 'WORKFLOW_STARTED' }, data: { createdAt: new Date(Date.now() - 2 * 3600000) } });
      for (const instanceId of instances) await projectTask(instanceId);
      backlogTasks = await prisma.workflowTask.findMany({ where: { workflowInstanceId: { in: instances } }, select: { id: true } });
      // Seed only our real timing events, including any already consumed while projecting the starts.
      await prisma.outboxEvent.updateMany({ where: { aggregateId: { in: backlogTasks.map((task) => task.id) } }, data: { status: 'PENDING', processedAt: null } });
      backlogEvents = await prisma.outboxEvent.findMany({ where: {
        aggregateId: { in: backlogTasks.map((task) => task.id) }, eventType: { in: [...handler.eventTypes] }, status: 'PENDING', availableAt: { lte: new Date() },
      }, select: { id: true } });
    }, 30_000);

    it('projects the fixture task behind more than one batch of valid events from other organizations', async () => {
      expect(backlogTasks).toHaveLength(5);
      expect(backlogEvents).toHaveLength(110);

      const context = await fixture();
      expect(context.task).toMatchObject({ organizationId: context.organization.id, entryInstanceVersion: 1, status: 'PENDING' });
      expect(await prisma.outboxEvent.count({ where: { id: { in: backlogEvents.map((event) => event.id) }, status: 'PROCESSED', attempts: 0, lastError: null } })).toBe(110);
      expect(await tasks.list(context.actor, {})).toEqual({ total: 0, items: [] });
    }, 30_000);
  });

  it('lists failed tasks and retries them with authorization, CAS and audit', async () => {
    const context = await fixture();
    await prisma.workflowTask.update({ where: { id: context.task.id }, data: { status: 'FAILED', assigneeUserId: context.actor.id } });
    await expect(tasks.list(context.actor, { status: 'FAILED' })).resolves.toMatchObject({ total: 1, items: [{ id: context.task.id, status: 'FAILED', canRetry: true }] });
    await expect(tasks.retry(context.actor, context.task.id, context.organization.id, 1, randomUUID())).resolves.toMatchObject({ id: context.task.id, status: 'PENDING', version: 2, canRetry: false });
    expect(await prisma.workflowTask.findUniqueOrThrow({ where: { id: context.task.id } })).toMatchObject({ status: 'PENDING', assigneeUserId: context.actor.id, claimedByUserId: null, claimedAt: null, version: 2 });
    expect(await prisma.auditEvent.count({ where: { resourceId: context.task.id, action: 'TASK_RETRIED' } })).toBe(1);
    await expect(tasks.retry(context.actor, context.task.id, context.organization.id, 1, randomUUID())).rejects.toMatchObject({ response: { code: 'CONCURRENCY_CONFLICT' } });
  });

  it('exposes failed task recovery through the guarded HTTP contract', async () => {
    const context = await fixture();
    await prisma.workflowTask.update({ where: { id: context.task.id }, data: { status: 'FAILED', assigneeUserId: context.actor.id } });
    const application = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(prisma).compile();
    const app = application.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    try {
      const token = await app.get(SessionService).create(context.actor.id, prisma, { mfaVerified: true, reauthenticated: true });
      const cookie = `qms_session=${token}; qms_csrf=g6-csrf`;
      await request(app.getHttpServer()).get('/api/v1/tasks?status=FAILED').set('Cookie', cookie).expect(200).expect((response) => {
        expect(response.body).toMatchObject({ total: 1, items: [{ id: context.task.id, status: 'FAILED', canRetry: true }] });
      });
      await request(app.getHttpServer()).post(`/api/v1/tasks/${context.task.id}/retry`).set('Cookie', cookie).set('x-csrf-token', 'g6-csrf').send({ expectedVersion: 1 }).expect(201).expect((response) => {
        expect(response.body).toMatchObject({ id: context.task.id, status: 'PENDING', version: 2, canRetry: false });
      });
    } finally { await app.close(); }
  });

  it('lets only one concurrent transfer win and replays the winning request', async () => {
    const context = await fixture();
    await prisma.session.update({ where: { id: context.actor.sessionId }, data: { reauthenticatedAt: new Date() } });
    const dispatches = [context.actor.id, context.peer.id].map((assigneeUserId) => ({
      key: randomUUID(), input: { assigneeUserId, items: [{ id: context.task.id, expectedVersion: 1 }] },
    }));
    const dispatch = ({ input, key }: typeof dispatches[number]) => transfers.transfer(context.actor, context.organization.id, input, randomUUID(), key);
    const results = await Promise.allSettled(dispatches.map(dispatch));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { response: { code: 'CONCURRENCY_CONFLICT' } } });
    const winnerIndex = results.findIndex((result) => result.status === 'fulfilled');
    const winner = dispatches[winnerIndex]!;
    const result = [{ id: context.task.id, version: 2, assigneeUserId: winner.input.assigneeUserId, status: 'IN_PROGRESS' }];
    expect(results[winnerIndex]).toEqual({ status: 'fulfilled', value: result });
    expect(await dispatch(winner)).toEqual(result);
    expect(await prisma.workflowTask.findUniqueOrThrow({ where: { id: context.task.id } })).toMatchObject({ version: 2, claimedByUserId: winner.input.assigneeUserId });
    expect(await prisma.auditEvent.count({ where: { resourceId: context.task.id, action: 'TASK_TRANSFERRED' } })).toBe(1);
  });

  it('transfers a brief to a qualified handler and rechecks ownership and source access', async () => {
    const { role, actor, peer, task, problem, organization } = await fixture();
    const write = 'process-quality:defects:write', read = 'process-quality:defects:read';
    const organizationId = organization.id;
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permission: { code: 'workflow:act' } } });
    for (const code of [read, write]) {
      const permission = await prisma.permission.upsert({ where: { code }, create: { code, name: code }, update: {} });
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
    }
    await prisma.workflowDefinition.updateMany({ where: { organizationId }, data: { code: 'PROCESS_BRIEF' } });
    await prisma.problemIndex.update({ where: { id: problem.id }, data: { domainCode: 'process-quality', sourceType: 'process-defect', sourceId: randomUUID() } });
    await prisma.workflowNode.update({ where: { id: task.workflowNodeId }, data: { config: { isStart: true, assignment: { roleCode: 'HANDLER', permission: write } } } });
    await prisma.workflowTask.update({ where: { id: task.id }, data: { assigneeUserId: actor.id } });
    await prisma.session.update({ where: { id: actor.sessionId }, data: { reauthenticatedAt: new Date() } });
    const move = (assigneeUserId: string, expectedVersion: number) => transfers.transfer(actor, organizationId,
      { assigneeUserId, items: [{ id: task.id, expectedVersion }] }, randomUUID(), randomUUID());
    await expect(tasks.listAssignedToMe(actor)).resolves.toMatchObject({ total: 1 });
    await expect(tasks.listAssignedToMe(peer)).resolves.toMatchObject({ total: 0 });
    await expect(move(peer.id, 1)).resolves.toMatchObject([{ version: 2 }]);
    await expect(tasks.listAssignedToMe(actor)).resolves.toMatchObject({ total: 0 });
    await expect(tasks.listAssignedToMe(peer)).resolves.toMatchObject({ total: 1 });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permission: { code: read } } });
    await expect(tasks.listAssignedToMe(peer)).resolves.toMatchObject({ total: 0 });
    await expect(move(actor.id, 2)).rejects.toMatchObject({ response: { code: 'TASK_ASSIGNEE_NOT_ELIGIBLE' } });
  });

  it('lists only current personal assignments with the source permission but without generic task read', async () => {
    const context = await fixture();
    const read = (who = context.actor, query = {}) => tasks.listAssignedToMe(who, query);
    const empty = { total: 0, items: [] };
    await expect(read()).resolves.toEqual(empty);
    const node = await prisma.workflowNode.findUniqueOrThrow({ where: { id: context.task.workflowNodeId } });
    const setAssignment = (assignment: Prisma.InputJsonValue) => prisma.workflowNode.update({
      where: { id: node.id }, data: { config: { ...node.config as Prisma.JsonObject, assignment } },
    });
    await setAssignment({ roleCode: 'HANDLER', assigneeUserId: context.actor.id });
    await prisma.rolePermission.deleteMany({ where: { roleId: context.role.id, permission: { code: 'task:read' } } });
    await expect(tasks.list(context.actor, {})).rejects.toMatchObject({ response: { code: 'FEATURE_PERMISSION_DENIED' } });
    await expect(read()).resolves.toEqual(empty);
    const permission = await prisma.permission.findUniqueOrThrow({ where: { code: 'problem-index:read' } });
    await prisma.rolePermission.create({ data: { roleId: context.role.id, permissionId: permission.id } });
    const page = await read();
    expect(page).toEqual({ total: 1, items: [{ id: context.task.id, isBrief: false, retryVersion: null, supplierSourceId: null,
      name: node.name, reportNumber: context.problem.reportNumber,
      dueAt: expect.any(String), status: 'PENDING' }] });
    expect(new Date(page.items[0]!.dueAt!)).toEqual(context.task.dueAt);
    await expect(read(context.peer)).resolves.toEqual(empty);
    await expect(read(context.actor, { pageSize: 1, offset: 1 })).resolves.toEqual({ total: 1, items: [] });
    await setAssignment({ roleCode: 'HANDLER' });
    await prisma.workflowTask.update({ where: { id: context.task.id }, data: { assigneeUserId: context.actor.id } });
    await expect(read()).resolves.toMatchObject({ total: 1 });
    await prisma.session.update({ where: { id: context.actor.sessionId }, data: { reauthenticatedAt: new Date() } });
    await expect(transfers.transfer(context.actor, context.organization.id, { assigneeUserId: context.peer.id, items: [{ id: context.task.id, expectedVersion: 1 }] }, randomUUID(), randomUUID()))
      .resolves.toMatchObject([{ id: context.task.id, version: 2 }]);
    await expect(read()).resolves.toEqual(empty);
    await expect(read(context.peer)).resolves.toMatchObject({ total: 1, items: [{ id: context.task.id, retryVersion: null }] });
    await prisma.userRole.deleteMany({ where: { userId: context.peer.id } });
    await expect(read(context.peer)).resolves.toEqual(empty);
    await expect(read()).resolves.toEqual(empty);
  });

  it('denies personal reads for supplier actors and revoked sessions, and filters stale projections', async () => {
    const context = await fixture();
    await prisma.workflowTask.update({ where: { id: context.task.id }, data: { assigneeUserId: context.actor.id } });
    await prisma.userRole.create({ data: { userId: context.actor.id, roleId: context.managerRole.id, organizationId: context.organization.id } });
    await expect(tasks.listAssignedToMe(context.actor)).resolves.toMatchObject({ total: 1, items: [{ id: context.task.id }] });
    const supplier = await prisma.user.create({ data: { organizationId: context.organization.id, username: randomUUID(), passwordHash: 'fixture', accountType: 'SUPPLIER' } });
    await expect(tasks.listAssignedToMe(await actor(supplier), {})).rejects.toMatchObject({ response: { code: 'ORGANIZATION_SCOPE_DENIED' } });
    await context.action(context.started, 'SUBMIT');
    await expect(tasks.listAssignedToMe(context.actor, {})).resolves.toEqual({ total: 0, items: [] });
    await prisma.session.update({ where: { id: context.actor.sessionId }, data: { revokedAt: new Date() } });
    await expect(tasks.listAssignedToMe(context.actor, {})).rejects.toMatchObject({ response: { code: 'AUTH_SESSION_REQUIRED' } });
  });

  it('hides stale projection tasks after runtime advances while retaining history notifications', async () => {
    const context = await fixture('start');
    await context.action(context.started, 'SUBMIT');
    expect(await tasks.list(context.actor, {})).toEqual({ total: 0, items: [] });
    const page = await notifications.list(context.actor, {});
    expect(page).toMatchObject({ total: 1, items: [{ kind: 'TASK_ASSIGNED', readAt: null, organizationId: context.organization.id, problemId: context.problem.id, instanceId: context.started.instanceId }] });
    const result = await notifications.read(context.actor, page.items[0]!.id, context.organization.id, 1, randomUUID());
    expect(result).toMatchObject({ version: 2, readAt: expect.any(String) });
    await expect(notifications.read(context.peer, page.items[0]!.id, context.organization.id, 2, randomUUID())).rejects.toMatchObject({ response: { code: 'NOTIFICATION_NOT_FOUND' } });
  });

  it('allows native submission on an unassigned role-only node without listing it', async () => {
    const context = await fixture();
    await prisma.userRole.create({ data: { userId: context.peer.id, roleId: context.managerRole.id, organizationId: context.organization.id } });
    expect(context.task).toMatchObject({ assigneeUserId: null, claimedByUserId: null });
    await expect(tasks.list(context.peer, {})).resolves.toEqual({ total: 0, items: [] });
    await expect(tasks.listAssignedToMe(context.peer)).resolves.toEqual({ total: 0, items: [] });
    await expect(runtime.submitAction(action(context, context.peer))).resolves.toMatchObject({ version: 2 });
  });

  it('lists dispatched tasks only for the current owner and denies the former owner native submission', async () => {
    const context = await fixture();
    await prisma.session.update({ where: { id: context.actor.sessionId }, data: { reauthenticatedAt: new Date() } });
    const organizationId = context.organization.id;
    const item = (expectedVersion: number) => [{ id: context.task.id, expectedVersion }];
    const dispatch = (assigneeUserId: string, expectedVersion: number) => transfers.transfer(context.actor, organizationId,
      { assigneeUserId, items: item(expectedVersion) }, randomUUID(), randomUUID());
    const empty = { total: 0, items: [] };
    await expect(tasks.list(context.actor, {})).resolves.toEqual(empty);
    await expect(tasks.list(context.peer, {})).resolves.toEqual(empty);
    await dispatch(context.actor.id, 1);
    await expect(tasks.list(context.actor, {})).resolves.toMatchObject({ total: 1, items: [{ id: context.task.id, version: 2 }] });
    await expect(tasks.list(context.peer, {})).resolves.toEqual(empty);
    await dispatch(context.peer.id, 2);
    await expect(tasks.list(context.actor, {})).resolves.toEqual(empty);
    await expect(tasks.list(context.peer, {})).resolves.toMatchObject({ total: 1, items: [{ id: context.task.id, version: 3 }] });
    await expect(runtime.submitAction(action(context))).rejects.toMatchObject({ response: { code: 'TASK_CLAIM_OWNER_REQUIRED' } });
    await expect(runtime.submitAction(action(context, context.peer))).resolves.toMatchObject({ version: 2 });
  });

  it.each(['role', 'user', 'session'] as const)('rechecks failed-task retry %s after waiting for the task lock', async (revocation) => {
    const context = await fixture();
    await prisma.workflowTask.update({ where: { id: context.task.id }, data: { status: 'FAILED', assigneeUserId: context.actor.id } });
    const held = await holdLock(Prisma.sql`SELECT id FROM workflow_tasks WHERE id = ${context.task.id}::uuid FOR UPDATE`);
    const pending = tasks.retry(context.actor, context.task.id, context.organization.id, 1, randomUUID()).then((value) => ({ value }), (error: unknown) => ({ error }));
    try {
      await waitForBlocked(held.pid);
      if (revocation === 'role') await prisma.userRole.deleteMany({ where: { userId: context.actor.id } });
      if (revocation === 'user') await prisma.user.update({ where: { id: context.actor.id }, data: { status: 'DISABLED' } });
      if (revocation === 'session') await prisma.session.update({ where: { id: context.actor.sessionId }, data: { revokedAt: new Date() } });
    } finally { await held.release(); }
    expect(await pending).toMatchObject({ error: { response: { code: revocation === 'role' ? 'FEATURE_PERMISSION_DENIED' : 'AUTH_SESSION_REQUIRED' } } });
    expect(await prisma.workflowTask.findUnique({ where: { id: context.task.id } })).toMatchObject({ version: 1, claimedByUserId: null });
  });

  it('checks runtime authentication after waiting for the instance lock', async () => {
    const context = await fixture();
    const held = await holdLock(Prisma.sql`SELECT id FROM workflow_instances WHERE id = ${context.started.instanceId}::uuid FOR UPDATE`);
    const pending = runtime.submitAction(action(context)).then((value) => ({ value }), (error: unknown) => ({ error }));
    try {
      await waitForBlocked(held.pid);
      await prisma.session.update({ where: { id: context.actor.sessionId }, data: { revokedAt: new Date() } });
    } finally { await held.release(); }
    expect(await pending).toMatchObject({ error: { response: { code: 'AUTH_SESSION_REQUIRED' } } });
  });

  it('requires role AND assignee AND permission, with independently granted role and permission', async () => {
    const context = await fixture();
    const rule = { roleCode: 'HANDLER', assigneeUserId: context.actor.id, permission: 'problem-index:read' };
    const permitted = () => prisma.$transaction((tx) => canProcessWorkflowNode(tx, context.actor.id, context.organization.id, rule));
    expect(await permitted()).toBe(false);
    await prisma.userRole.create({ data: { userId: context.actor.id, roleId: context.managerRole.id, organizationId: context.organization.id } });
    expect(await permitted()).toBe(true);
    expect(await prisma.$transaction((tx) => canProcessWorkflowNode(tx, context.peer.id, context.organization.id, rule))).toBe(false);
    await prisma.role.update({ where: { id: context.role.id }, data: { code: 'NOT_HANDLER' } });
    expect(await permitted()).toBe(false);
  });

  it('permits an internal cross-organization role but rejects supplier cross-organization access', async () => {
    const context = await fixture();
    const home = await prisma.organization.create({ data: { code: randomUUID(), name: 'External home', type: 'INTERNAL' } });
    organizations.push(home.id);
    const user = await prisma.user.create({ data: { organizationId: home.id, username: randomUUID(), passwordHash: 'fixture', accountType: 'INTERNAL' } });
    await prisma.userRole.create({ data: { userId: user.id, roleId: context.role.id, organizationId: context.organization.id } });
    const internal = await actor(user);
    expect(await tasks.list(internal, { organizationId: context.organization.id })).toEqual({ total: 0, items: [] });
    await prisma.user.update({ where: { id: user.id }, data: { accountType: 'SUPPLIER' } });
    await expect(tasks.list({ ...internal, accountType: 'SUPPLIER' }, { organizationId: context.organization.id })).rejects.toMatchObject({ response: { code: 'ORGANIZATION_SCOPE_DENIED' } });
  });

  it('does not invalidate an existing assignment when only task:claim is revoked', async () => {
    const context = await fixture('start');
    await prisma.rolePermission.deleteMany({ where: { roleId: context.role.id, permission: { code: 'task:claim' } } });
    expect(await tasks.list(context.actor, {})).toMatchObject({ items: [{ canAct: true, canClaim: false, canRelease: false }] });
    await runtime.submitAction(action(context));
  });

  it('rolls back failed-task retry and read receipts when audit fails', async () => {
    const context = await fixture('start');
    const audit = { record: async () => { throw new Error('audit unavailable'); } } as unknown as AuditLogService;
    await prisma.workflowTask.update({ where: { id: context.task.id }, data: { status: 'FAILED' } });
    await expect(new TaskService(prisma, audit).retry(context.actor, context.task.id, context.organization.id, 1, randomUUID())).rejects.toThrow('audit unavailable');
    expect(await prisma.workflowTask.findUnique({ where: { id: context.task.id } })).toMatchObject({ status: 'FAILED', version: 1, claimedByUserId: null });
    const notification = await prisma.notification.findFirstOrThrow({ where: { workflowTaskId: context.task.id, recipientUserId: context.actor.id } });
    await expect(new NotificationService(prisma, audit).read(context.actor, notification.id, context.organization.id, 1, randomUUID())).rejects.toThrow('audit unavailable');
    expect(await prisma.notification.findUnique({ where: { id: notification.id } })).toMatchObject({ version: 1, readAt: null });
  });

  it('requires MFA when configured and permits complete sessions older than five minutes', async () => {
    const context = await fixture('start');
    await prisma.workflowTask.update({ where: { id: context.task.id }, data: { status: 'FAILED' } });
    await prisma.role.update({ where: { id: context.role.id }, data: { mfaRequired: true } });
    await expect(tasks.retry(context.actor, context.task.id, context.organization.id, 1, randomUUID())).rejects.toMatchObject({ response: { code: 'AUTH_MFA_REQUIRED' } });
    await prisma.session.update({ where: { id: context.actor.sessionId }, data: { mfaVerifiedAt: new Date(Date.now() - 600000) } });
    await expect(tasks.retry(context.actor, context.task.id, context.organization.id, 1, randomUUID())).resolves.toMatchObject({ version: 2 });
  });

  it('enforces real cookie/CSRF guards and rejects forged actor fields or generic completion', async () => {
    const context = await fixture('start');
    const application = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(prisma).compile();
    const app = application.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
    try {
      const token = await app.get(SessionService).create(context.actor.id, prisma, { mfaVerified: true, reauthenticated: true });
      const cookie = `qms_session=${token}; qms_csrf=inbox-csrf`;
      const peerToken = await app.get(SessionService).create(context.peer.id, prisma, { mfaVerified: true, reauthenticated: true });
      const path = `/api/v1/tasks/${context.task.id}`;
      await request(app.getHttpServer()).get('/api/v1/tasks').expect(401);
      await request(app.getHttpServer()).get('/api/v1/tasks').set('Cookie', cookie).expect(200).expect(({ body }) => {
        expect(body).toMatchObject({ total: 1, items: [{ id: context.task.id }] });
      });
      await request(app.getHttpServer()).get('/api/v1/tasks').set('Cookie', `qms_session=${peerToken}`).expect(200, { total: 0, items: [] });
      await request(app.getHttpServer()).get('/api/v1/tasks?pageSize=101').set('Cookie', cookie).expect(400);
      const transferPermission = await prisma.permission.findUniqueOrThrow({ where: { code: 'task:transfer' } });
      const readPermission = await prisma.permission.findUniqueOrThrow({ where: { code: 'task:read' } });
      const readGrant = { roleId: context.role.id, permissionId: readPermission.id };
      const transferGrant = { roleId: context.role.id, permissionId: transferPermission.id };
      await prisma.rolePermission.delete({ where: { roleId_permissionId: transferGrant } });
      await request(app.getHttpServer()).get('/api/v1/tasks').set('Cookie', cookie).expect(200);
      await prisma.rolePermission.create({ data: transferGrant });
      await prisma.rolePermission.delete({ where: { roleId_permissionId: readGrant } });
      await request(app.getHttpServer()).get('/api/v1/tasks').set('Cookie', cookie).expect(403);
      await prisma.rolePermission.create({ data: readGrant });
      const transfer = () => request(app.getHttpServer()).post('/api/v1/tasks/transfer').set('Cookie', cookie).set('Idempotency-Key', randomUUID());
      const dispatch = { assigneeUserId: context.actor.id, items: [{ id: context.task.id, expectedVersion: 1 }] };
      await transfer().send(dispatch).expect(403);
      for (const body of [{ expectedVersion: 0 }, { expectedVersion: 1.5 }, { expectedVersion: 1, actor: context.peer.id }, { expectedVersion: 1, claimedByUserId: context.peer.id }]) {
        await transfer().set('x-csrf-token', 'inbox-csrf').send({ ...dispatch, items: [{ id: context.task.id, ...body }] }).expect(400);
      }
      for (const action of ['claim', 'release', 'complete']) {
        await request(app.getHttpServer()).post(`${path}/${action}`).set('Cookie', cookie).set('x-csrf-token', 'inbox-csrf').send({ expectedVersion: 1 }).expect(404);
      }
      await transfer().set('x-csrf-token', 'inbox-csrf').send(dispatch).expect(201);
      const page = await request(app.getHttpServer()).get('/api/v1/notifications').set('Cookie', cookie).expect(200);
      await request(app.getHttpServer()).post(`/api/v1/notifications/${page.body.items[0].id}/read`).set('Cookie', cookie).set('x-csrf-token', 'inbox-csrf').send({ expectedVersion: 1 }).expect(201);
    } finally { await app.close(); }
  });

  it('authorizes before pagination with many unauthorized tasks in the same organization', async () => {
    const context = await fixture('start');
    const instance = await prisma.workflowInstance.findUniqueOrThrow({ where: { id: context.started.instanceId } });
    const hiddenNode = await prisma.workflowNode.create({ data: { organizationId: context.organization.id, workflowVersionId: instance.workflowVersionId, nodeKey: randomUUID(), name: 'Private node', type: 'ACTION', config: { assignment: 'OTHER' } } });
    for (let index = 0; index < 35; index += 1) {
      const nodeId = index < 30 ? hiddenNode.id : context.task.workflowNodeId;
      const problem = await prisma.problemIndex.create({ data: { organizationId: context.organization.id, reportNumber: randomUUID(), domainCode: 'neutral-test', problemType: 'test', sourceType: 'neutral', severity: 'LOW' } });
      const cloned = await prisma.workflowInstance.create({ data: { organizationId: instance.organizationId, problemIndexId: problem.id, workflowDefinitionId: instance.workflowDefinitionId, workflowVersionId: instance.workflowVersionId, currentNodeId: nodeId, instanceKey: randomUUID() } });
      await prisma.problemIndex.update({ where: { id: problem.id }, data: { workflowInstanceId: cloned.id } });
      await prisma.workflowTask.create({ data: { organizationId: context.organization.id, workflowInstanceId: cloned.id, workflowVersionId: instance.workflowVersionId, workflowNodeId: nodeId, entryInstanceVersion: 1, dueAt: new Date(1000 + index), assigneeUserId: context.actor.id } });
    }
    const first = await tasks.list(context.actor, { pageSize: 4 });
    const second = await tasks.list(context.actor, { pageSize: 4, offset: 4 });
    expect(first.total).toBe(6);
    expect(first.items).toHaveLength(4);
    expect(second.total).toBe(6);
    expect(second.items).toHaveLength(2);
    expect(new Set([...first.items, ...second.items].map((task) => task.id)).size).toBe(6);
    expect(await tasks.list(context.actor, { offset: 100 })).toEqual({ total: 6, items: [] });
  });

  it('allows all three notification kinds by their own historical node policies and denies untrusted kinds', async () => {
    const context = await fixture('start');
    const permission = await prisma.permission.findUniqueOrThrow({ where: { code: 'notification:read' } });
    await prisma.rolePermission.create({ data: { roleId: context.managerRole.id, permissionId: permission.id } });
    const manager = await actor(context.manager);
    const timedWorker = new OutboxWorkerService(prisma, () => context.task.dueAt!);
    await timedWorker.processAtomicDue(100, handler);
    await runtime.submitAction(action(context));
    await prisma.problemIndex.update({ where: { id: context.problem.id }, data: { workflowInstanceId: null } });
    expect(await notifications.list(context.actor, {})).toMatchObject({ total: 3 });
    expect(await notifications.list(manager, {})).toMatchObject({ total: 1, items: [{ kind: 'TASK_ESCALATED' }] });
    await expect(prisma.notification.create({ data: { organizationId: context.organization.id, recipientUserId: context.actor.id, workflowTaskId: context.task.id, channel: 'IN_APP', status: 'DELIVERED', kind: 'UNKNOWN', body: 'untrusted kind' } })).rejects.toThrow();
    await prisma.notification.createMany({ data: ['LEGACY', 'TASK_ASSIGNED'].map((kind) => ({ organizationId: context.organization.id, recipientUserId: context.actor.id, workflowTaskId: kind === 'TASK_ASSIGNED' ? null : context.task.id, channel: 'IN_APP', status: 'DELIVERED' as const, kind, body: 'not an authorization source' })) });
    expect(await notifications.list(context.actor, {})).toMatchObject({ total: 3 });
    await prisma.rolePermission.deleteMany({ where: { roleId: context.role.id, permission: { code: 'workflow:act' } } });
    expect(await notifications.list(context.actor, {})).toEqual({ total: 0, items: [] });
    await prisma.role.update({ where: { id: context.managerRole.id }, data: { code: 'OTHER' } });
    expect(await notifications.list(manager, {})).toEqual({ total: 0, items: [] });
  });

  it('rechecks notification authorization after waiting for its row lock', async () => {
    const context = await fixture('start');
    const notification = await prisma.notification.findFirstOrThrow({ where: { workflowTaskId: context.task.id, recipientUserId: context.actor.id } });
    const held = await holdLock(Prisma.sql`SELECT id FROM notifications WHERE id = ${notification.id}::uuid FOR UPDATE`);
    const pending = notifications.read(context.actor, notification.id, context.organization.id, 1, randomUUID()).then((value) => ({ value }), (error: unknown) => ({ error }));
    try {
      await waitForBlocked(held.pid);
      await prisma.rolePermission.deleteMany({ where: { roleId: context.role.id, permission: { code: 'workflow:act' } } });
    } finally { await held.release(); }
    expect(await pending).toMatchObject({ error: { response: { code: 'NOTIFICATION_NOT_FOUND' } } });
    expect(await prisma.notification.findUnique({ where: { id: notification.id } })).toMatchObject({ readAt: null, version: 1 });
  });

  it('keeps a returned round off the list until dispatch and replays without changing the new owner', async () => {
    const context = await fixture('close');
    await prisma.session.update({ where: { id: context.actor.sessionId }, data: { reauthenticatedAt: new Date() } });
    const dispatch = (id: string, assigneeUserId: string) => transfers.transfer(context.actor, context.organization.id,
      { assigneeUserId, items: [{ id, expectedVersion: 1 }] }, randomUUID(), randomUUID());
    await dispatch(context.task.id, context.actor.id);
    const command = action(context);
    const submitted = await runtime.submitAction(command);
    await worker.processAtomicDue(100, handler);
    const returned = await context.action(submitted, 'RETURN');
    await worker.processAtomicDue(100, handler);
    const current = await prisma.workflowTask.findFirstOrThrow({ where: { workflowInstanceId: returned.instanceId, entryInstanceVersion: returned.version } });
    expect(current).toMatchObject({ claimedByUserId: null, assigneeUserId: null });
    await expect(tasks.list(context.actor, {})).resolves.toEqual({ total: 0, items: [] });
    await expect(tasks.list(context.peer, {})).resolves.toEqual({ total: 0, items: [] });
    await dispatch(current.id, context.peer.id);
    expect(await runtime.submitAction(command)).toEqual(submitted);
    expect(await tasks.list(context.actor, {})).toEqual({ total: 0, items: [] });
    expect(await tasks.list(context.peer, {})).toMatchObject({ total: 1, items: [{ id: current.id }] });
  });

  it('preserves overdue status and schedule while dispatch races the timeout worker', async () => {
    const context = await fixture();
    await prisma.session.update({ where: { id: context.actor.sessionId }, data: { reauthenticatedAt: new Date() } });
    const dueAt = context.task.dueAt!;
    const timedWorker = new OutboxWorkerService(prisma, () => dueAt);
    const dispatch = (expectedVersion: number) => transfers.transfer(context.actor, context.organization.id,
      { assigneeUserId: context.actor.id, items: [{ id: context.task.id, expectedVersion }] }, randomUUID(), randomUUID());
    const results = await Promise.allSettled([dispatch(1), timedWorker.processAtomicDue(100, handler)]);
    expect(results[1]!.status).toBe('fulfilled');
    let current = await prisma.workflowTask.findUniqueOrThrow({ where: { id: context.task.id } });
    if (results[0]!.status === 'rejected') {
      expect(results[0]).toMatchObject({ reason: { response: { code: 'CONCURRENCY_CONFLICT' } } });
      await dispatch(current.version);
      current = await prisma.workflowTask.findUniqueOrThrow({ where: { id: context.task.id } });
    }
    expect(current).toMatchObject({ status: 'OVERDUE', dueAt, enteredAt: context.task.enteredAt, entryInstanceVersion: 1, claimedByUserId: context.actor.id });
    expect(await prisma.workflowInstance.findUnique({ where: { id: context.started.instanceId } })).toMatchObject({ version: 1, taskProjectionVersion: 1 });
  });

  it.each(['task:read', 'task:claim', 'workflow:act', 'notification:read'] as const)('denies access when required permission %s is revoked', async (permission) => {
    const context = await fixture('start');
    await prisma.rolePermission.deleteMany({ where: { roleId: context.role.id, permission: { code: permission } } });
    if (permission === 'task:read') await expect(tasks.list(context.actor, {})).rejects.toMatchObject({ response: { code: 'FEATURE_PERMISSION_DENIED' } });
    if (permission === 'task:claim') await expect(tasks.retry(context.actor, context.task.id, context.organization.id, 1, randomUUID())).rejects.toMatchObject({ response: { code: 'FEATURE_PERMISSION_DENIED' } });
    if (permission === 'workflow:act') {
      expect(await tasks.list(context.actor, {})).toEqual({ total: 0, items: [] });
      expect(await notifications.list(context.actor, {})).toEqual({ total: 0, items: [] });
    }
    if (permission === 'notification:read') await expect(notifications.list(context.actor, {})).rejects.toMatchObject({ response: { code: 'FEATURE_PERMISSION_DENIED' } });
  });

  it('rejects malformed assignment constraints and honors a global role assigned in the target organization', async () => {
    const context = await fixture();
    const invalidRules = [null, {}, { roleCode: '' }, { roleCode: 'HANDLER', permission: 1 }, { assigneeUserId: 'invalid' }];
    for (const rule of invalidRules) expect(await prisma.$transaction((tx) => canProcessWorkflowNode(tx, context.actor.id, context.organization.id, rule))).toBe(false);
    const global = await prisma.role.create({ data: { code: randomUUID(), name: 'Global role' } });
    await prisma.userRole.create({ data: { userId: context.actor.id, roleId: global.id, organizationId: context.organization.id } });
    expect(await prisma.$transaction((tx) => canProcessWorkflowNode(tx, context.actor.id, context.organization.id, { roleCode: global.code }))).toBe(true);
  });

  it('enforces claim pair and owner foreign key constraints without changing the fixed-assignee foreign key', async () => {
    const context = await fixture();
    await expect(prisma.workflowTask.update({ where: { id: context.task.id }, data: { claimedAt: new Date() } })).rejects.toThrow();
    await expect(prisma.workflowTask.update({ where: { id: context.task.id }, data: { claimedByUserId: randomUUID(), claimedAt: new Date() } })).rejects.toThrow();
    const foreign = await timingFixture(prisma, organizations);
    await expect(prisma.workflowTask.update({ where: { id: context.task.id }, data: { assigneeUserId: foreign.user.id } })).rejects.toThrow();
    expect(await prisma.workflowTask.findUnique({ where: { id: context.task.id } })).toMatchObject({ claimedByUserId: null, claimedAt: null, assigneeUserId: null });
  });

  it('permits action before the Worker creates a task and serializes late projection through the instance lock', async () => {
    const context = await timingFixture(prisma, organizations, {}, 'start');
    const who = await actor(context.user);
    let continueAction!: () => void;
    let acquired!: (pid: number) => void;
    const released = new Promise<void>((resolve) => { continueAction = resolve; });
    const ready = new Promise<number>((resolve) => { acquired = resolve; });
    const command = { organizationId: context.organization.id, actor: who, problemIndexId: context.problem.id, workflowVersionId: context.started.workflowVersionId,
      idempotencyKey: randomUUID(), traceId: randomUUID(), instanceId: context.started.instanceId, currentNodeId: context.started.currentNodeId,
      expectedVersion: context.started.version, expectedProblemVersion: context.started.problemVersion, action: 'SUBMIT' as const };
    const pending = runtime.submitAction(command, undefined, async (tx) => {
      const [backend] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      acquired(backend!.pid);
      await released;
    });
    const pid = await ready;
    const projection = worker.processAtomicDue(100, handler);
    try { await waitForBlocked(pid); } finally { continueAction(); }
    const submitted = await pending;
    await projection;
    await worker.processAtomicDue(100, handler);
    expect(await prisma.workflowTask.findMany({ where: { workflowInstanceId: context.started.instanceId }, orderBy: { entryInstanceVersion: 'asc' } })).toMatchObject([
      { entryInstanceVersion: 1, status: 'COMPLETED', claimedByUserId: null },
      { entryInstanceVersion: submitted.version, status: 'PENDING', claimedByUserId: null },
    ]);
  });

  it('replays a successful command from a new valid session for the same actor', async () => {
    const context = await timingFixture(prisma, organizations, {}, 'start');
    const command = { organizationId: context.organization.id, actor: await actor(context.user), problemIndexId: context.problem.id, workflowVersionId: context.started.workflowVersionId,
      idempotencyKey: randomUUID(), traceId: randomUUID(), instanceId: context.started.instanceId, currentNodeId: context.started.currentNodeId,
      expectedVersion: context.started.version, expectedProblemVersion: context.started.problemVersion, action: 'SUBMIT' as const };
    const submitted = await runtime.submitAction(command);
    await prisma.session.update({ where: { id: command.actor.sessionId }, data: { revokedAt: new Date() } });
    await expect(runtime.submitAction(command)).rejects.toMatchObject({ response: { code: 'AUTH_SESSION_REQUIRED' } });
    expect(await runtime.submitAction({ ...command, actor: await actor(context.user) })).toEqual(submitted);
  });
});
