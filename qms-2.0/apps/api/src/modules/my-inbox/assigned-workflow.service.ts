import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { assertWorkflowFeature, canProcessWorkflowNode, type WorkflowActor } from '../workflow/workflow-access-policy.js';
import { workflowCapabilities } from '../workflow/workflow-capabilities.js';
import { jsonObject, workflowError } from '../workflow/workflow-runtime-policy.js';
import { WorkflowRuntimeService } from '../workflow/workflow-runtime.service.js';
import { briefReadPermission, workflowTaskOwner } from '../workflow/workflow-task-assignment.js';
import type { AssignedWorkflowActionDto, AssignedWorkflowTaskDto } from './my-inbox.dto.js';
import { MyInboxIdentity } from './my-inbox.service.js';

@Injectable()
export class AssignedWorkflowService {
  constructor(private readonly prisma: PrismaService, private readonly identity: MyInboxIdentity, private readonly runtime: WorkflowRuntimeService) {}

  async read(actor: WorkflowActor, taskId: string): Promise<AssignedWorkflowTaskDto> {
    return this.prisma.$transaction(async tx => {
      await this.identity.assertInternalActor(actor, tx);
      const row = await this.assigned(tx, actor, taskId);
      const { task, problem, permission, instance } = row;
      if (instance.status !== 'RUNNING' || instance.currentNodeId !== task.workflowNodeId || instance.version !== task.entryInstanceVersion
        || !['PENDING', 'IN_PROGRESS', 'OVERDUE', 'FAILED'].includes(task.status) || ['CLOSED', 'ARCHIVED'].includes(problem.status)) {
        workflowError('TASK_NOT_FOUND', 404);
      }
      await assertWorkflowFeature(tx, actor, task.organizationId, permission);
      const detail = { id: task.id, reportNumber: problem.reportNumber, nodeName: task.workflowNode.name, expectedTaskVersion: task.version,
        expectedProblemVersion: problem.version, dueAt: task.dueAt?.toISOString() ?? null };
      if (task.status === 'FAILED') return { ...detail, actions: [] };
      const capabilities = await workflowCapabilities(tx, actor, problem, row.instance);
      if (capabilities.taskId !== task.id || capabilities.claimedByUserId !== actor.id) workflowError('TASK_NOT_FOUND', 404);
      return { ...detail, actions: capabilities.allowedActions.filter(action => action !== 'REOPEN') };
    }, { isolationLevel: 'ReadCommitted' });
  }

  async act(actor: WorkflowActor, taskId: string, input: AssignedWorkflowActionDto, key: string, traceId: string) {
    await this.identity.assertInternalActor(actor);
    const { task, instance, problem, permission } = await this.prisma.$transaction(tx => this.assigned(tx, actor, taskId));
    return this.runtime.submitAction({ actor, organizationId: task.organizationId, problemIndexId: problem.id,
      workflowVersionId: task.workflowVersionId, instanceId: instance.id, currentNodeId: task.workflowNodeId,
      expectedVersion: task.entryInstanceVersion, expectedProblemVersion: input.expectedProblemVersion,
      action: input.action, idempotencyKey: key, traceId, commandPayload: { taskId, expectedTaskVersion: input.expectedTaskVersion },
    }, undefined, undefined, async (tx, { replay }) => {
      await tx.$queryRaw`SELECT id FROM workflow_tasks WHERE id = ${taskId}::uuid AND organization_id = ${task.organizationId}::uuid FOR UPDATE`;
      const next = await this.assigned(tx, actor, taskId);
      if (next.permission !== permission) workflowError('WORKFLOW_ACTION_INVALID', 409);
      await assertWorkflowFeature(tx, actor, task.organizationId, permission);
      const completedProjection = replay && next.task.status === 'COMPLETED' && next.task.version === input.expectedTaskVersion + 1;
      if (next.task.version !== input.expectedTaskVersion && !completedProjection) workflowError('CONCURRENCY_CONFLICT', 409);
      if (!replay && !['PENDING', 'IN_PROGRESS', 'OVERDUE'].includes(next.task.status)) workflowError('TASK_NOT_FOUND', 404);
    });
  }

  private async assigned(tx: Prisma.TransactionClient, actor: WorkflowActor, taskId: string) {
    const task = await tx.workflowTask.findFirst({ where: { id: taskId, organizationId: actor.organizationId },
      include: { workflowNode: true, workflowInstance: { include: { definition: true } } } });
    if (!task || workflowTaskOwner(task, task.workflowNode.config) !== actor.id
      || !await canProcessWorkflowNode(tx, actor.id, task.organizationId, jsonObject(task.workflowNode.config).assignment)) workflowError('TASK_NOT_FOUND', 404);
    const instance = task.workflowInstance;
    if (!instance.problemIndexId) workflowError('TASK_NOT_FOUND', 404);
    const problem = await tx.problemIndex.findFirst({ where: { id: instance.problemIndexId, organizationId: task.organizationId, workflowInstanceId: instance.id, archivedAt: null } });
    if (!problem) workflowError('TASK_NOT_FOUND', 404);
    const permission = briefReadPermission(problem.domainCode, problem.sourceType, instance.definition.code);
    if (!permission) workflowError('TASK_NOT_FOUND', 404);
    return { task, instance, problem, permission };
  }
}
