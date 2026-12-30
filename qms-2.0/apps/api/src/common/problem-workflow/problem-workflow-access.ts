import { adminError, type AdminActor, type AdminTransaction } from '../security/admin-mutation.service.js';
import { hasPlatformAdministrator } from '../security/platform-administrator.js';
import { listEffectiveUserPositionIds, readOrganizationRuntime } from '../../modules/organization/organization-runtime.read-model.js';

export const PROBLEM_WORKFLOW_STAGES = ['REGISTRATION', 'ANALYSIS', 'RESPONSIBILITY', 'DISPOSITION', 'CLOSURE', 'ISSUE', 'QUALITY_ENGINEER', 'FOLLOWER', 'FAE', 'SQE'] as const;
export type ProblemWorkflowStage = (typeof PROBLEM_WORKFLOW_STAGES)[number];
export const PROBLEM_WORKFLOW_SCOPES = {
  BUSINESS_PEOPLE: ['QUALITY_ENGINEER', 'FOLLOWER', 'FAE', 'SQE'],
  CUSTOMER_LEDGER: ['REGISTRATION', 'ANALYSIS', 'RESPONSIBILITY', 'DISPOSITION', 'CLOSURE'],
  CUSTOMER_EIGHT_D: ['ISSUE'],
  INCOMING_LEDGER: ['REGISTRATION'],
  INCOMING_EIGHT_D: ['ISSUE'],
} as const satisfies Record<string, readonly ProblemWorkflowStage[]>;
export type ProblemWorkflowScope = keyof typeof PROBLEM_WORKFLOW_SCOPES;
export type ProblemWorkflowRevision = { version: number; stages: Partial<Record<ProblemWorkflowStage, string[]>> };

export async function readProblemWorkflowRevision(tx: AdminTransaction, organizationId: string, scope: ProblemWorkflowScope): Promise<ProblemWorkflowRevision> {
  const [record] = await tx.$queryRaw<ProblemWorkflowRevision[]>`SELECT version, stages FROM problem_workflow_configuration_revisions
    WHERE organization_id = ${organizationId}::uuid AND scope = ${scope} ORDER BY version DESC LIMIT 1`;
  return record ?? { version: 0, stages: {} };
}

export async function lockProblemWorkflow(tx: AdminTransaction, organizationId: string, scope: ProblemWorkflowScope, shared: boolean) {
  const key = `problem-workflow:${organizationId}:${scope}`;
  if (shared) await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))::text`;
  else await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
}

export async function assertProblemWorkflowScope(tx: AdminTransaction, actor: AdminActor, organizationId: string) {
  if (actor.accountType !== 'INTERNAL' || organizationId !== (actor.scopeOrganizationId ?? actor.organizationId)) adminError('ORGANIZATION_SCOPE_DENIED', 403);
  for (const id of new Set([actor.organizationId, organizationId])) {
    const organization = await readOrganizationRuntime(tx, id);
    if (organization?.type !== 'INTERNAL') adminError('ORGANIZATION_SCOPE_DENIED', 403);
    if (organization.status !== 'ACTIVE' || organization.deletedAt || organization.configurationRequired) adminError('ORGANIZATION_DISABLED', 403);
  }
}

export async function allowedProblemWorkflowStages(tx: AdminTransaction, actor: AdminActor, organizationId: string, scope: ProblemWorkflowScope, stages: readonly ProblemWorkflowStage[]): Promise<ProblemWorkflowStage[]> {
  await assertProblemWorkflowScope(tx, actor, organizationId);
  const configuration = await readProblemWorkflowRevision(tx, organizationId, scope);
  if (!configuration.version || await hasPlatformAdministrator(tx, actor.id)) return [...stages];
  if (actor.organizationId !== organizationId) return [];
  const configured = [...new Set(stages.flatMap(stage => configuration.stages[stage] ?? []))];
  if (!configured.length) return [];
  const effective = new Set(await listEffectiveUserPositionIds(tx, organizationId, actor.id, configured));
  return stages.filter(stage => configuration.stages[stage]?.some(positionId => effective.has(positionId)));
}

export async function assertProblemWorkflowPosition(tx: AdminTransaction, actor: AdminActor, organizationId: string, scope: ProblemWorkflowScope, stage: ProblemWorkflowStage) {
  await lockProblemWorkflow(tx, organizationId, scope, true);
  if (!(await allowedProblemWorkflowStages(tx, actor, organizationId, scope, [stage])).length) adminError('FEATURE_PERMISSION_DENIED', 403);
}
