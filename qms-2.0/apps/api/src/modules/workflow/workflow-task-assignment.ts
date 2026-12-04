import { Prisma, type WorkflowNode } from '../../generated/prisma/client.js';
import { jsonObject } from './workflow-runtime-policy.js';

type TaskAssignment = { claimedByUserId?: string | null; assigneeUserId?: string | null };

export function workflowTaskOwner(task: TaskAssignment | null | undefined, config: unknown): string | null {
  const configured = jsonObject(jsonObject(config).assignment).assigneeUserId;
  return task?.claimedByUserId ?? task?.assigneeUserId ?? (typeof configured === 'string' ? configured : null);
}

export const workflowTaskOwnerSql = Prisma.sql`COALESCE(task.claimed_by_user_id::text, task.assignee_user_id::text, node.config->'assignment'->>'assigneeUserId')`;

const supplierReplyPermission = 'supplier-quality:responses:write';

export function isSupplierReplyNode(node: Pick<WorkflowNode, 'type' | 'config'>) {
  return node.type === 'ACTION' && jsonObject(jsonObject(node.config).assignment).permission === supplierReplyPermission;
}

export const supplierReplyNodeSql = Prisma.sql`COALESCE(problem.domain_code = 'supplier-quality' AND problem.source_type = 'supplier-quality'
  AND node.type = 'ACTION' AND node.config->'assignment'->>'permission' = ${supplierReplyPermission}, FALSE)`;

const briefRules = [
  { domain: 'process-quality', source: 'process-defect', code: 'PROCESS_BRIEF', permission: 'process-quality:defects:read' },
  { domain: 'customer-quality', source: 'customer-complaint', code: 'CUSTOMER_BRIEF', permission: 'customer-quality:complaints:read' },
  { domain: 'new-product-quality', source: 'new-product-issue', code: 'NEW_PRODUCT_BRIEF', permission: 'new-product-quality:projects:read' },
] as const;

export function briefReadPermission(domain: string, source: string, code: string) {
  return briefRules.find(rule => rule.domain === domain && rule.source === source && rule.code === code)?.permission;
}

export const briefReadPermissionSql = Prisma.sql`(CASE ${Prisma.join(briefRules.map(rule => Prisma.sql`
  WHEN problem.domain_code = ${rule.domain} AND problem.source_type = ${rule.source} AND definition.code = ${rule.code}
  THEN ${rule.permission}::text`), ' ')} ELSE NULL::text END)`;

export function workflowTaskDenial(actor: { id: string; accountType: string }, task: TaskAssignment | null | undefined, config: unknown) {
  const owner = actor.accountType === 'INTERNAL' ? workflowTaskOwner(task, config) : task?.claimedByUserId;
  if (owner && owner !== actor.id) return 'TASK_CLAIM_OWNER_REQUIRED';
  return null;
}
