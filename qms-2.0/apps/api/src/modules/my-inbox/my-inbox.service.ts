import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { CUSTOMER_EIGHT_D_RUNTIME, NEW_PRODUCT_EIGHT_D_RUNTIME, type InternalEightDRuntime } from '../../common/eight-d/internal-eight-d-runtime.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { CustomerComplaintAnalysisService } from '../customer-quality/customer-complaint-analysis.service.js';
import { MaterialAnalysisService } from '../material-analysis/material-analysis.service.js';
import { ProcessEightDTaskService } from '../process-quality/process-eight-d-task.service.js';
import { ProcessDefectLedgerService } from '../process-quality/process-defect-ledger.service.js';
import { SupplierEightDTaskService } from '../supplier-quality/supplier-eight-d-task.service.js';
import { SupplierQualityService } from '../supplier-quality/supplier-quality.service.js';
import { KeyMaterialService } from '../supplier-incoming/key-material.service.js';
import { ClosureInboxService } from '../task-notification/closure-inbox.service.js';
import { TaskService } from '../task-notification/task.service.js';
import type { WorkflowActor } from '../workflow/workflow-access-policy.js';
import { workflowError } from '../workflow/workflow-runtime-policy.js';
import { MY_ASSIGNED_TASK_KINDS, type MyAssignedTaskDto, type MyAssignedTaskKind, type MyAssignedTaskPageDto, type MyAssignedTaskQueryDto } from './my-inbox.dto.js';

@Injectable()
export class MyInboxIdentity {
  constructor(private readonly prisma: PrismaService) {}

  async assertInternalActor(actor: WorkflowActor, tx?: Prisma.TransactionClient): Promise<void> {
    if (!tx) return this.prisma.$transaction(transaction => this.assertInternalActor(actor, transaction));
    const { user } = await assertActiveAuthentication(tx, actor, 'SHARE');
    if (user.organizationId !== actor.organizationId || user.accountType !== actor.accountType) workflowError('AUTH_SESSION_REQUIRED', 401);
    if (user.accountType !== 'INTERNAL' || user.organization.type !== 'INTERNAL') workflowError('ORGANIZATION_SCOPE_DENIED', 403);
  }
}

@Injectable()
export class MyInboxService {
  constructor(private readonly identity: MyInboxIdentity, private readonly fae: CustomerComplaintAnalysisService,
    private readonly process: ProcessEightDTaskService, @Inject(CUSTOMER_EIGHT_D_RUNTIME) private readonly customer: InternalEightDRuntime,
    @Inject(NEW_PRODUCT_EIGHT_D_RUNTIME) private readonly newProduct: InternalEightDRuntime, private readonly supplier: SupplierEightDTaskService,
    private readonly closure: ClosureInboxService, private readonly workflows: TaskService, private readonly supplierQuality: SupplierQualityService,
    private readonly keyMaterials: KeyMaterialService, private readonly materialAnalysis: MaterialAnalysisService,
    private readonly processReviews: ProcessDefectLedgerService) {}

  async readEightD(actor: WorkflowActor, key: string, problemId: string) {
    const match = /^(PROCESS_EIGHT_D|CUSTOMER_EIGHT_D|NEW_PRODUCT_EIGHT_D):((?:handling|extension-request|extension):[0-9a-f-]{36})$/.exec(key);
    if (!match) workflowError('TASK_NOT_FOUND', 404);
    await this.identity.assertInternalActor(actor);
    const kind = match[1];
    const source = kind === 'PROCESS_EIGHT_D' ? this.process : kind === 'CUSTOMER_EIGHT_D' ? this.customer.tasks : this.newProduct.tasks;
    const task = (await source.listAssignedToMe(actor, problemId)).find(item => item.id === match[2] && item.problemId === problemId);
    if (!task) workflowError('TASK_NOT_FOUND', 404);
    await this.identity.assertInternalActor(actor);
    return task;
  }

  async list(actor: WorkflowActor, query: MyAssignedTaskQueryDto): Promise<MyAssignedTaskPageDto> {
    await this.identity.assertInternalActor(actor);
    const kinds = query.kind ? [query.kind] : MY_ASSIGNED_TASK_KINDS;
    const items: MyAssignedTaskDto[] = [];
    for (const kind of kinds) items.push(...await this.read(actor, kind));
    await this.identity.assertInternalActor(actor);

    const now = Date.now();
    for (const item of items) if (item.status !== 'FAILED' && item.dueAt && Date.parse(item.dueAt) < now) item.status = 'OVERDUE';
    const selected = (query.status ? items.filter(item => item.status === query.status) : items).sort((first, second) =>
      Number(second.status === 'OVERDUE') - Number(first.status === 'OVERDUE')
      || (first.dueAt ? Date.parse(first.dueAt) : Infinity) - (second.dueAt ? Date.parse(second.dueAt) : Infinity)
      || (first.id < second.id ? -1 : first.id > second.id ? 1 : 0));
    const offset = query.offset ?? 0;
    return { items: selected.slice(offset, offset + (query.pageSize ?? 25)), total: selected.length };
  }

  private async read(actor: WorkflowActor, kind: MyAssignedTaskKind): Promise<MyAssignedTaskDto[]> {
    const item = (id: string, title: string, stage: string, status: MyAssignedTaskDto['status'], dueAt: string | null, href: string | null): MyAssignedTaskDto =>
      ({ id: `${kind}:${id}`, kind, title, stage, status, dueAt, href });
    switch (kind) {
      case 'CUSTOMER_FAE':
        return (await this.fae.listAssignedFAETasks(actor)).map(task => item(task.id, task.complaintNumber, 'FAE', 'PENDING', null,
          `/app/my-tasks?${new URLSearchParams({ fae: task.id })}`));
      case 'PROCESS_EIGHT_D':
      case 'CUSTOMER_EIGHT_D':
      case 'NEW_PRODUCT_EIGHT_D': {
        const source = kind === 'PROCESS_EIGHT_D' ? this.process : kind === 'CUSTOMER_EIGHT_D' ? this.customer.tasks : this.newProduct.tasks;
        return (await source.listAssignedToMe(actor)).map(task => item(task.id, task.reportNumber,
          task.kind === 'EXTENSION' ? task.status : task.kind === 'EXTENSION_REQUEST' ? `EXTENSION_REQUEST_${task.stage}` : task.stage,
          task.kind === 'HANDLING' ? 'IN_PROGRESS' : 'PENDING', task.dueAt,
          `/app/my-tasks?${new URLSearchParams({ eightD: `${kind}:${task.id}`, problemId: task.problemId })}`));
      }
      case 'SUPPLIER_EIGHT_D':
        return (await this.supplier.listAssignedToMe(actor)).map(task => {
          const id = task.requestId ? `extension:${task.requestId}` : `handling:${task.supplierProblemId}`;
          return item(id, task.reportNumber, task.kind === 'EXTENSION' ? task.status : task.stage, task.kind === 'HANDLING' ? 'IN_PROGRESS' : 'PENDING', task.dueAt,
            `/app/my-tasks?${new URLSearchParams({ supplier: `${kind}:${id}`, supplierProblemId: task.supplierProblemId })}`);
        });
      case 'KEY_MATERIAL_REVIEW':
        return (await this.keyMaterials.listAssignedToMe(actor)).map(task => item(task.id, task.materialCode, 'KEY_MATERIAL_REVIEW', 'PENDING', null,
          `/app/supplier-incoming/key-materials?${new URLSearchParams({ recordId: task.id })}`));
      case 'PROCESS_MATERIAL_REVIEW':
        return (await this.processReviews.listAssignedMaterialReviews(actor)).map(task => item(task.id, task.materialCode, kind, 'PENDING', null,
          '/app/process-quality?' + new URLSearchParams({ defectId: task.defectId, materialId: task.id })));
      case 'MATERIAL_ANALYSIS':
        return (await this.materialAnalysis.listAssignedToMe(actor)).map(task => item(task.id, task.number, task.status === 'PENDING' ? 'MATERIAL_ANALYSIS_PENDING' : 'MATERIAL_ANALYSIS_HANDLE',
          task.status === 'PENDING' ? 'PENDING' : 'IN_PROGRESS', task.dueAt, `/app/material-analysis?${new URLSearchParams({ id: task.id })}`));
      case 'CLOSURE':
        return (await this.closure.listAssignedToMe(actor)).map(task => item(task.id, task.reportNumber, task.duty, 'PENDING', task.dueAt, task.href));
      case 'WORKFLOW': {
        const native = await this.supplierQuality.listAssignedBriefReplies(actor);
        const items = native.map(task => item(task.id, task.reportNumber, task.name, task.status, task.dueAt,
          `/app/supplier-quality/problems/${encodeURIComponent(task.sourceId)}`));
        const seen = new Set(native.map(task => task.id));
        const pageSize = 100;
        for (let offset = 0; ; offset += pageSize) {
          if (offset > 10000) throw new ServiceUnavailableException('Assigned workflow task source exceeds its paging limit');
          const page = await this.workflows.listAssignedToMe(actor, { pageSize, offset });
          for (const task of page.items) {
            if (seen.has(task.id)) continue;
            seen.add(task.id);
            items.push({ ...item(task.id, task.reportNumber, task.name, task.status, task.dueAt,
              task.supplierSourceId ? `/app/supplier-quality/problems/${encodeURIComponent(task.supplierSourceId)}`
                : task.isBrief && task.status !== 'FAILED' ? `/app/my-tasks?${new URLSearchParams({ workflow: task.id })}` : null),
              ...(task.retryVersion ? { retryVersion: task.retryVersion } : {}) });
          }
          if (offset + page.items.length >= page.total) return items;
          if (page.items.length !== pageSize) throw new ServiceUnavailableException('Incomplete assigned workflow task source');
        }
      }
    }
  }
}
