import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { jest } from '@jest/globals';
import { ValidationPipe } from '@nestjs/common';
import { MyInboxService } from '../../src/modules/my-inbox/my-inbox.service.js';
import { MyAssignedTaskQueryDto } from '../../src/modules/my-inbox/my-inbox.dto.js';
import type { WorkflowActor } from '../../src/modules/workflow/workflow-access-policy.js';

const actor = { id: 'assignee', sessionId: 'session', organizationId: 'org', accountType: 'INTERNAL' } as WorkflowActor;
const overdue = '2000-01-01T00:00:00.000Z';
const future = '2099-01-01T00:00:00.000Z';

it('keeps Workflow and Problem Index table access out of the assigned inbox adapter', () => {
  const source = readFileSync(new URL('../../src/modules/my-inbox/assigned-workflow.service.ts', import.meta.url), 'utf8');
  expect(source).not.toMatch(/\.\s*(?:workflowTask|workflowInstance|problemIndex)\s*\.|\b(?:workflow_tasks|workflow_instances|problem_indexes)\b/);
});

it('keeps Problem Index table access out of Workflow brief and capability reads', () => {
  for (const file of ['workflow-runtime.service.ts', 'workflow-capabilities.ts']) {
    const source = readFileSync(new URL(`../../src/modules/workflow/${file}`, import.meta.url), 'utf8');
    expect(source).not.toMatch(/\.\s*problemIndex\s*\.|\bproblem_indexes\b/);
  }
});

function fixture() {
  const identity = { assertInternalActor: jest.fn<(actor: WorkflowActor) => Promise<void>>().mockResolvedValue(undefined) };
  const fae = { listAssignedFAETasks: jest.fn(async () => [{ id: 'fae', complaintId: 'case', complaintNumber: 'CC-1' }]) };
  const process = { listAssignedToMe: jest.fn(async () => [
    { id: 'handling:problem', problemId: 'problem', reportNumber: '8D-1', kind: 'HANDLING', stage: 'ANALYSIS', dueAt: overdue },
    { id: 'extension:request', problemId: 'problem', reportNumber: '8D-1', kind: 'EXTENSION', stage: 'ANALYSIS', status: 'LEADER_PENDING', dueAt: future },
  ]) };
  const customer = { tasks: { listAssignedToMe: jest.fn(async () => []) } };
  const newProduct = { tasks: { listAssignedToMe: jest.fn(async () => []) } };
  const supplier = { listAssignedToMe: jest.fn(async () => [
    { id: 'handling:source', supplierProblemId: 'source', reportNumber: 'SQ-1', kind: 'HANDLING', stage: 'SUBMISSION', dueAt: future },
  ]) };
  const closure = { listAssignedToMe: jest.fn(async () => [
    { id: 'duty-1', reportNumber: '8D-1', duty: 'SECTION_MANAGER', dueAt: null, href: null },
    { id: 'duty-2', reportNumber: 'SQ-1', duty: 'PROFESSIONAL', dueAt: future, href: '/app/supplier-quality/eight-d/source' },
  ]) };
  const workflows = { listAssignedToMe: jest.fn(async (_actor: WorkflowActor, _query?: object) => ({ total: 1, items: [
    { id: 'workflow', problemId: 'generic', instanceId: 'instance', organizationId: 'org', reportNumber: 'W-1', name: 'Verify', status: 'IN_PROGRESS', dueAt: null as string | null,
      supplierSourceId: null as string | null, retryVersion: null as number | null },
  ] })) };
  const keyMaterials = { listAssignedToMe: jest.fn<() => Promise<{ id: string; materialCode: string }[]>>().mockResolvedValue([]) };
  const materialAnalysis = { listAssignedToMe: jest.fn<() => Promise<{ id: string; number: string; status: string; dueAt: string }[]>>().mockResolvedValue([]) };
  const processReviews = { listAssignedMaterialReviews: jest.fn<() => Promise<{ id: string; defectId: string; materialCode: string }[]>>().mockResolvedValue([]) };
  return { service: new MyInboxService(identity as never, fae as never, process as never, customer as never, newProduct as never, supplier as never,
    closure as never, workflows as never, { listAssignedBriefReplies: async () => [] } as never, keyMaterials as never, materialAnalysis as never, processReviews as never),
    identity, fae, process, customer, newProduct, supplier, closure, workflows, keyMaterials, materialAnalysis, processReviews };
}

it('paginates assigned process reviews by line and links to that exact material', async () => {
  const { service, processReviews } = fixture();
  processReviews.listAssignedMaterialReviews.mockResolvedValue(['z', 'a'].map(id => ({ id, defectId: 'defect', materialCode: 'PART' })));
  await expect(service.list(actor, { kind: 'PROCESS_MATERIAL_REVIEW', pageSize: 1, offset: 1 })).resolves.toEqual({ total: 2, items: [{
    id: 'PROCESS_MATERIAL_REVIEW:z', kind: 'PROCESS_MATERIAL_REVIEW', title: 'PART', stage: 'PROCESS_MATERIAL_REVIEW',
    status: 'PENDING', dueAt: null, href: '/app/process-quality?defectId=defect&materialId=z',
  }] });
});

it('links assigned SQE review to the corresponding key material check', async () => {
  const { service, keyMaterials } = fixture();
  keyMaterials.listAssignedToMe.mockResolvedValue([{ id: 'check', materialCode: 'M-001' }]);
  await expect(service.list(actor, { kind: 'KEY_MATERIAL_REVIEW' })).resolves.toEqual({ total: 1, items: [{
    id: 'KEY_MATERIAL_REVIEW:check', kind: 'KEY_MATERIAL_REVIEW', title: 'M-001', stage: 'KEY_MATERIAL_REVIEW',
    status: 'PENDING', dueAt: null, href: '/app/supplier-incoming/key-materials?recordId=check',
  }] });
  expect(keyMaterials.listAssignedToMe).toHaveBeenCalledWith(actor);
});

it('sorts globally, keeps distinct duties, and returns only the public fields', async () => {
  const { service } = fixture();
  const first = await service.list(actor, { pageSize: 2 });
  const next = await service.list(actor, { pageSize: 2, offset: 2 });
  const last = await service.list(actor, { pageSize: 3, offset: 4 });
  expect([first.total, next.total, last.total]).toEqual([7, 7, 7]);
  expect(first.items[0]).toEqual({ id: 'PROCESS_EIGHT_D:handling:problem', kind: 'PROCESS_EIGHT_D', title: '8D-1', stage: 'ANALYSIS',
    status: 'OVERDUE', dueAt: overdue, href: '/app/my-tasks?eightD=PROCESS_EIGHT_D%3Ahandling%3Aproblem&problemId=problem' });
  expect([...first.items, ...next.items, ...last.items].map(item => item.id)).toEqual([
    'PROCESS_EIGHT_D:handling:problem', 'CLOSURE:duty-2', 'PROCESS_EIGHT_D:extension:request', 'SUPPLIER_EIGHT_D:handling:source',
    'CLOSURE:duty-1', 'CUSTOMER_FAE:fae', 'WORKFLOW:workflow',
  ]);
  expect(first.items[1]?.href).toBe('/app/supplier-quality/eight-d/source');
  expect(last.items[0]?.href).toBeNull();
  await expect(service.list(actor, { kind: 'PROCESS_EIGHT_D', status: 'PENDING' })).resolves.toMatchObject({ total: 1,
    items: [{ id: 'PROCESS_EIGHT_D:extension:request', stage: 'LEADER_PENDING' }] });
});

it('links supplier verification to its authorized existing page and does not link to the generic workspace without it', async () => {
  const { service, workflows } = fixture();
  const { items: [workflow] } = await workflows.listAssignedToMe(actor);
  workflows.listAssignedToMe.mockResolvedValueOnce({ total: 1, items: [{ ...workflow!, supplierSourceId: 'source' }] });
  await expect(service.list(actor, { kind: 'WORKFLOW' })).resolves.toMatchObject({ items: [{ href: '/app/supplier-quality/problems/source' }] });
  workflows.listAssignedToMe.mockResolvedValueOnce({ total: 1, items: [workflow!] });
  await expect(service.list(actor, { kind: 'WORKFLOW' })).resolves.toMatchObject({ items: [{ href: null }] });
});

it('preserves FAILED for assigned workflow tasks past their deadlines', async () => {
  const { service, workflows } = fixture();
  const { items: [workflow] } = await workflows.listAssignedToMe(actor);
  workflows.listAssignedToMe.mockResolvedValue({ total: 1, items: [{ ...workflow!, status: 'FAILED', dueAt: overdue, retryVersion: 2 }] });
  await expect(service.list(actor, { kind: 'WORKFLOW' })).resolves.toMatchObject({ total: 1, items: [{ status: 'FAILED', dueAt: overdue, retryVersion: 2, href: null }] });
  await expect(service.list(actor, { kind: 'WORKFLOW', status: 'OVERDUE' })).resolves.toEqual({ total: 0, items: [] });
});

it('does not turn failed sources into successful empty results', async () => {
  const { service, supplier, fae } = fixture();
  supplier.listAssignedToMe.mockRejectedValueOnce(new Error('supplier read failed'));
  await expect(service.list(actor, { kind: 'SUPPLIER_EIGHT_D' })).rejects.toThrow('supplier read failed');
  expect(fae.listAssignedFAETasks).not.toHaveBeenCalled();
});

it('authenticates before discovery and rechecks before returning', async () => {
  const { service, identity, fae } = fixture();
  identity.assertInternalActor.mockRejectedValueOnce(new Error('expired'));
  await expect(service.list(actor, {})).rejects.toThrow('expired');
  expect(fae.listAssignedFAETasks).not.toHaveBeenCalled();
  identity.assertInternalActor.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('revoked'));
  await expect(service.list(actor, { kind: 'CUSTOMER_FAE' })).rejects.toThrow('revoked');
  expect(fae.listAssignedFAETasks).toHaveBeenCalledWith(actor);
});

it('validates the enum filters and bounded HTTP pagination without accepting identity input', async () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const query = (value: object) => pipe.transform(value, { type: 'query', metatype: MyAssignedTaskQueryDto });
  await expect(query({ kind: 'WORKFLOW', status: 'IN_PROGRESS', pageSize: '25', offset: '2' })).resolves.toEqual({ kind: 'WORKFLOW', status: 'IN_PROGRESS', pageSize: 25, offset: 2 });
  await expect(query({ kind: 'WORKFLOW', status: 'FAILED' })).resolves.toEqual({ kind: 'WORKFLOW', status: 'FAILED' });
  for (const input of [{ userId: 'another' }, { organizationId: 'another' }, { status: 'COMPLETED' }, { kind: 'wrong' }, { pageSize: '101' }, { offset: '' }, { offset: '-1' }]) {
    await expect(query(input)).rejects.toMatchObject({ status: 400 });
  }
});
