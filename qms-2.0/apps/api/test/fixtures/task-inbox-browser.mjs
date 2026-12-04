import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PrismaService } from '../../dist/database/prisma.service.js';
import { PasswordHasherService } from '../../dist/common/security/password-hasher.service.js';
import { AuditLogService } from '../../dist/modules/audit-log/audit-log.service.js';
import { OutboxService } from '../../dist/modules/task-notification/outbox.service.js';
import { WorkflowDefinitionService } from '../../dist/modules/workflow/workflow-definition.service.js';
import { WorkflowValidationService } from '../../dist/modules/workflow/workflow-validation.service.js';
import { WorkflowRuntimeService } from '../../dist/modules/workflow/workflow-runtime.service.js';
import { ProblemIndexService } from '../../dist/modules/problem-index/problem-index.service.js';
import { NumberingService } from '../../dist/modules/problem-index/numbering.service.js';

const database = new URL(process.env.DATABASE_URL ?? 'http://invalid');
if (!['postgres:', 'postgresql:'].includes(database.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname)
  || database.port === '55440' || database.pathname.length <= 1 || database.search || database.hash || process.env.NODE_ENV !== 'development'
  || process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || process.env.QMS_ACCEPTANCE_DISPOSABLE_DATABASE !== 'true') {
  throw new Error('An explicitly disposable local development PostgreSQL database is required');
}
const prisma = new PrismaService(database.href);
const [action, ...identifiers] = process.argv.slice(2);
const prefix = 'INBOX_239_E2E_';
const owned = [];

async function cleanup(organizationIds) {
  await prisma.$transaction(async tx => {
    for (const id of organizationIds) {
      const organization = await tx.organization.findUniqueOrThrow({ where: { id } });
      if (!organization.code.startsWith(prefix)) throw new Error('Not an owned fixture');
      await tx.organization.update({ where: { id }, data: { status: 'DISABLED' } });
      await tx.user.updateMany({ where: { organizationId: id }, data: { status: 'DISABLED' } });
      await tx.workflowInstance.updateMany({ where: { organizationId: id }, data: { status: 'CANCELLED' } });
      await tx.workflowTask.updateMany({ where: { organizationId: id, status: { in: ['PENDING', 'IN_PROGRESS', 'OVERDUE', 'FAILED'] } }, data: { status: 'CANCELLED' } });
    }
  });
}

async function waitForTask(instanceId, entryInstanceVersion) {
  const deadline = Date.now() + 30_000;
  do {
    const task = await prisma.workflowTask.findUnique({ where: { workflowInstanceId_entryInstanceVersion: { workflowInstanceId: instanceId, entryInstanceVersion } } });
    if (task) return task;
    await delay(250);
  } while (Date.now() < deadline);
  throw new Error('The disposable Worker did not project the process brief task');
}

try {
  if (action === 'setup') {
    if (identifiers.length || (process.env.QMS_INBOX_FIXTURE_PASSWORD?.length ?? 0) < 16) throw new Error('Fixture password required');
    const passwordHash = await new PasswordHasherService().hash(process.env.QMS_INBOX_FIXTURE_PASSWORD);
    const suffix = randomUUID().replaceAll('-', '');
    const { organization, outside, users, outsider, administrator } = await prisma.$transaction(async tx => {
      const organization = await tx.organization.create({ data: { code: `${prefix}${suffix}`, name: 'Process brief inbox fixture', type: 'INTERNAL' } });
      const outside = await tx.organization.create({ data: { code: `${prefix}OUTSIDE_${suffix}`, name: 'Outside inbox fixture', type: 'INTERNAL' } });
      const account = (name, organizationId) => tx.user.create({ data: {
        username: `inbox_${name}_${suffix}`, passwordHash, organizationId, accountType: 'INTERNAL',
      }, select: { id: true, username: true } });
      const users = [await account('first', organization.id), await account('second', organization.id)];
      const outsider = await account('outside', outside.id);
      const administrator = await account('administrator', organization.id);
      const roles = [
        { code: 'INBOX_HANDLER', name: 'Inbox handler', permissions: ['workflow:act', 'process-quality:defects:read'], users },
        { code: 'INBOX_DISPATCH', name: 'Inbox dispatcher', permissions: ['workflow:start', 'task:transfer'], users: [users[0]] },
        { code: 'INBOX_ADMINISTRATOR', name: 'Inbox platform administrator', permissions: ['platform:admin'], users: [administrator] },
      ];
      for (const definition of roles) {
        const role = await tx.role.create({ data: { organizationId: organization.id, code: definition.code, name: definition.name } });
        for (const code of definition.permissions) {
          const permission = await tx.permission.findUniqueOrThrow({ where: { code } });
          await tx.rolePermission.create({ data: { roleId: role.id, permissionId: permission.id } });
        }
        await tx.userRole.createMany({ data: definition.users.map(user => ({ userId: user.id, roleId: role.id, organizationId: organization.id })) });
      }
      return { organization, outside, users, outsider, administrator };
    });
    owned.push(organization.id, outside.id);
    const audit = new AuditLogService(prisma);
    const outbox = new OutboxService(prisma);
    const definitions = new WorkflowDefinitionService(prisma, new WorkflowValidationService(), audit);
    const definition = await definitions.createDraft({ organizationId: organization.id, userId: users[0].id, code: 'PROCESS_BRIEF', name: 'Process brief browser workflow', draft: {
      nodes: [
        { id: 'handle', name: '浏览器简报办理', type: 'ACTION', config: { isStart: true, assignment: 'INBOX_HANDLER' } },
        { id: 'close', name: '关闭', type: 'CLOSE', config: { isEnd: true, assignment: 'INBOX_HANDLER' } },
      ], transitions: [{ id: 'submit', from: 'handle', to: 'close' }],
    } });
    const version = await definitions.publishVersion({ organizationId: organization.id, userId: users[0].id, definitionId: definition.id });
    const problem = await prisma.problemIndex.create({ data: { organizationId: organization.id, reportNumber: `INBOX-${suffix}`,
      domainCode: 'process-quality', problemType: 'PROCESS_DEFECT', sourceType: 'process-defect', severity: 'LOW' } });
    const runtime = new WorkflowRuntimeService(prisma, audit, outbox, new ProblemIndexService(prisma, new NumberingService(prisma), audit, outbox));
    const started = await runtime.startInstance({ organizationId: organization.id, actor: { id: users[0].id, organizationId: organization.id, accountType: 'INTERNAL' }, problemIndexId: problem.id, workflowDefinitionId: definition.id, workflowVersionId: version.id, instanceKey: problem.id, expectedProblemVersion: 1, idempotencyKey: randomUUID(), traceId: randomUUID() });
    const task = await waitForTask(started.instanceId, started.version);
    if (task.assigneeUserId || task.claimedByUserId) throw new Error('Role-only assignment unexpectedly has an owner');
    process.stdout.write(JSON.stringify({ organizationId: organization.id, outsideOrganizationId: outside.id, users, outsider, administrator,
      taskId: task.id, taskVersion: task.version, problemId: problem.id, reportNumber: problem.reportNumber }));
  } else if (action === 'cleanup' && identifiers.length === 2) {
    await cleanup(identifiers);
  } else throw new Error('Unknown fixture action');
} catch (error) {
  if (owned.length) await cleanup(owned);
  throw error;
} finally { await prisma.$disconnect(); }
