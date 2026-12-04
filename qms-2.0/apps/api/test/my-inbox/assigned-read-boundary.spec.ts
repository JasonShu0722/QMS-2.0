import { readFileSync } from 'node:fs';

it.each([
  ['supplier-quality/supplier-quality.service.ts', 'async listAssignedBriefReplies(', 'private internal(', /\.(?:problemIndex|workflowTask|workflowNode|workflowInstance)\s*\.(?:find|count)|\b(?:FROM|JOIN)\s+(?:problem_indexes|workflow_tasks|workflow_nodes|workflow_instances)\b/i],
  ['task-notification/task.service.ts', '', undefined, /\bJOIN\s+workflow_definitions\b/i],
  ['task-notification/task.service.ts', 'async listAssignedToMe(', 'async list(', /\b(?:task|node|problem|definition)\.(?:id|name|status|report_number|source_id)\b/i],
  ['task-notification/closure-inbox.service.ts', 'private async pending(', undefined, /\.problemIndex\s*\.(?:find|count)|\b(?:FROM|JOIN)\s+problem_indexes\b/i],
  ['task-notification/workflow-event.handler.ts', 'const explicitAssignee', 'const task =', /\.user\s*\.(?:find|count)|\b(?:FROM|JOIN)\s+users\b/i],
] as const)('keeps private table reads out of %s (%s)', (file, start, end, forbidden) => {
  const source = readFileSync(new URL(`../../src/modules/${file}`, import.meta.url), 'utf8');
  const body = start ? source.split(start)[1] : source;
  expect(body).toBeDefined();
  expect(end ? body!.split(end)[0] : body).not.toMatch(forbidden);
});
