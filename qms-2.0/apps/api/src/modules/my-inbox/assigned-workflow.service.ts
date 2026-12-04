import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import type { WorkflowActor } from '../workflow/workflow-access-policy.js';
import { WorkflowRuntimeService } from '../workflow/workflow-runtime.service.js';
import type { AssignedWorkflowActionDto, AssignedWorkflowTaskDto } from './my-inbox.dto.js';
import { MyInboxIdentity } from './my-inbox.service.js';

@Injectable()
export class AssignedWorkflowService {
  constructor(private readonly prisma: PrismaService, private readonly identity: MyInboxIdentity, private readonly runtime: WorkflowRuntimeService) {}

  async read(actor: WorkflowActor, taskId: string): Promise<AssignedWorkflowTaskDto> {
    return this.prisma.$transaction(async tx => {
      await this.identity.assertInternalActor(actor, tx);
      const brief = await this.runtime.readAssignedBrief(tx, actor, taskId);
      return { id: brief.id, reportNumber: brief.reportNumber, nodeName: brief.nodeName, expectedTaskVersion: brief.taskVersion,
        expectedProblemVersion: brief.problemVersion, dueAt: brief.dueAt?.toISOString() ?? null, actions: brief.actions };
    }, { isolationLevel: 'ReadCommitted' });
  }

  async act(actor: WorkflowActor, taskId: string, input: AssignedWorkflowActionDto, key: string, traceId: string) {
    await this.identity.assertInternalActor(actor);
    return this.runtime.submitAssignedBriefAction(actor, taskId, { ...input, idempotencyKey: key, traceId });
  }
}
