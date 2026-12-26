import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Prisma, type ProblemIndex, type WorkflowInstance } from '../../generated/prisma/client.js';
import type { WorkflowActor } from '../workflow/workflow-access-policy.js';
import { workflowError } from '../workflow/workflow-runtime-policy.js';
import type { DomainSourceResponseForm } from './domain-source-issue.service.js';

export type ProblemReadPurpose = 'overview' | 'report' | 'history';
export interface ProblemDomainSummary { title: string; description: string; domainUiKey: string; fields?: ProblemDomainField[] }
export interface ProblemDomainField { key: string; label: string; value: string | null }
export interface ProblemDomainSection { key: string; title: string; fields: ProblemDomainField[] }
export interface ProblemDomainAction { actionKey: string; label: string; enabled: boolean; reasonCode: string | null }
export interface ProblemEvidenceReference { fileId: string; resourceType: string; resourceId: string }
export interface ProblemDomainWorkspace { domainVersion: number; revisionId: string | null; summary: ProblemDomainSummary; sections: ProblemDomainSection[] }
export interface ProblemReportSnapshot {
  problemType: string | null; severity: string | null; status: string | null; responsibleParty: string | null; ownerId: string | null; dueAt: string | null;
}
export interface ProblemDomainReport {
  revisionId: string; instanceId: string; instanceVersion: number; recordedAt: string;
  summary: ProblemDomainSummary; snapshot: ProblemReportSnapshot; sections: ProblemDomainSection[];
}
export interface ProblemDomainReadContext { actor: WorkflowActor; problem: ProblemIndex; purpose: ProblemReadPurpose }
export interface ProblemFollowupSql {
  authorize(tx: Prisma.TransactionClient): Promise<void>;
  joins: Prisma.Sql;
  projection: Prisma.Sql;
  stage: Prisma.Sql;
  sectionId: Prisma.Sql;
  sectionName: Prisma.Sql;
  ownerName: Prisma.Sql;
  dueAt: Prisma.Sql;
  search(pattern: string): Prisma.Sql;
  summarize(facts: ProblemFollowupFacts): ProblemDomainSummary;
}
export interface ProblemFollowupFacts {
  title: string; description: string; sectionName: string | null; ownerName: string | null;
}
export interface ProblemDomainReadAdapter {
  readonly domainCode: string;
  readonly sourceType: string;
  readonly revisionResourceType?: string;
  listRevisionIds?(tx: Prisma.TransactionClient, context: ProblemDomainReadContext): Promise<readonly string[] | null>;
  visibilityPredicate(actor: WorkflowActor, organizationId: string): Prisma.Sql;
  responseFormPredicate?(form: DomainSourceResponseForm): Prisma.Sql;
  followupSql?(actor: WorkflowActor, organizationId: string): ProblemFollowupSql;
  boardFactsSql?(): Prisma.Sql;
  authorizeRead(tx: Prisma.TransactionClient, context: ProblemDomainReadContext): Promise<void>;
  readSummaries(tx: Prisma.TransactionClient, actor: WorkflowActor, problems: readonly ProblemIndex[]): Promise<ReadonlyMap<string, ProblemDomainSummary>>;
  readWorkspace(tx: Prisma.TransactionClient, context: ProblemDomainReadContext, instance: WorkflowInstance | null): Promise<ProblemDomainWorkspace | null>;
  readReport(tx: Prisma.TransactionClient, context: ProblemDomainReadContext, instance: WorkflowInstance): Promise<ProblemDomainReport | null>;
  listEvidenceReferences(tx: Prisma.TransactionClient, context: ProblemDomainReadContext, revisionId: string | null): Promise<readonly ProblemEvidenceReference[]>;
  describeActions(tx: Prisma.TransactionClient, context: ProblemDomainReadContext): Promise<readonly ProblemDomainAction[]>;
}
export const PROBLEM_DOMAIN_READ_ADAPTERS = Symbol('PROBLEM_DOMAIN_READ_ADAPTERS');

function validateAdapters(adapters: readonly ProblemDomainReadAdapter[]): void {
    const keys = adapters.map((adapter) => `${adapter.domainCode}\0${adapter.sourceType}`);
    if (new Set(keys).size !== keys.length || adapters.some((adapter) => !adapter.domainCode || !adapter.sourceType)) throw new Error('PROBLEM_DOMAIN_REGISTRATION_INVALID');
    const reserved = new Set(['User', 'Session', 'Organization', 'Role', 'Permission', 'ProblemIndex', 'WorkflowInstance', 'WorkflowTask', 'WorkflowMutation', 'WorkflowVersion', 'WorkflowNode', 'WorkflowDefinition', 'WorkflowUpgrade', 'FileObject', 'Notification', 'OutboxEvent', 'AuditEvent']);
    for (const adapter of adapters) {
      if (!!adapter.revisionResourceType !== !!adapter.listRevisionIds || adapter.revisionResourceType && (!/^[A-Za-z][A-Za-z0-9._:-]{0,99}$/.test(adapter.revisionResourceType) || reserved.has(adapter.revisionResourceType))) throw new Error('PROBLEM_DOMAIN_REGISTRATION_INVALID');
    }
}

@Injectable()
export class ProblemDomainRegistry implements OnApplicationBootstrap {
  private readonly adapters: ProblemDomainReadAdapter[];
  private readonly overridden = new Set<string>();
  private bootstrapped = false;

  constructor(@Inject(PROBLEM_DOMAIN_READ_ADAPTERS) adapters: readonly ProblemDomainReadAdapter[]) {
    validateAdapters(adapters);
    this.adapters = [...adapters];
  }

  registerOverride(adapter: ProblemDomainReadAdapter): void {
    if (this.bootstrapped) throw new Error('PROBLEM_DOMAIN_REGISTRY_FROZEN');
    validateAdapters([adapter]);
    const key = `${adapter.domainCode}\0${adapter.sourceType}`;
    const index = this.adapters.findIndex(entry => entry.domainCode === adapter.domainCode && entry.sourceType === adapter.sourceType);
    if (index < 0 || this.overridden.has(key)) throw new Error('PROBLEM_DOMAIN_REGISTRATION_INVALID');
    this.adapters[index] = adapter;
    this.overridden.add(key);
  }

  onApplicationBootstrap(): void { this.bootstrapped = true; }
  visibility(actor: WorkflowActor, organizationId: string, responseForm?: DomainSourceResponseForm): Prisma.Sql {
    const predicates = this.adapters.map((adapter) => Prisma.sql`(p.domain_code = ${adapter.domainCode} AND p.source_type = ${adapter.sourceType} AND p.source_id IS NOT NULL AND (${adapter.visibilityPredicate(actor, organizationId)})
      ${responseForm ? Prisma.sql`AND (${adapter.responseFormPredicate?.(responseForm) ?? Prisma.sql`FALSE`})` : Prisma.empty})`);
    return predicates.length ? Prisma.sql`(${Prisma.join(predicates, ' OR ')})` : Prisma.sql`FALSE`;
  }
  followup(domainCode: string, sourceType: string, actor: WorkflowActor, organizationId: string) {
    const adapter = this.adapters.find((entry) => entry.domainCode === domainCode && entry.sourceType === sourceType);
    if (!adapter?.followupSql) throw new Error('PROBLEM_FOLLOWUP_UNAVAILABLE');
    return {
      sql: adapter.followupSql(actor, organizationId),
      predicate: Prisma.sql`p.domain_code = ${domainCode} AND p.source_type = ${sourceType} AND p.source_id IS NOT NULL`,
    };
  }
  boardFacts(actor: WorkflowActor, organizationId: string): Prisma.Sql {
    const branches = this.adapters.flatMap(adapter => {
      const source = Prisma.sql`p.domain_code = ${adapter.domainCode} AND p.source_type = ${adapter.sourceType}`;
      const followup = adapter.followupSql?.(actor, organizationId);
      const facts = adapter.boardFactsSql?.() ?? (followup ? Prisma.sql`SELECT ${followup.projection} FROM (VALUES (1)) AS scope(seed) ${followup.joins}` : undefined);
      return facts ? [Prisma.sql`SELECT title, description, "sectionName", "ownerName" FROM (${facts}) facts WHERE ${source}`] : [];
    });
    return branches.length ? Prisma.sql`LEFT JOIN LATERAL (${Prisma.join(branches, ' UNION ALL ')}) board ON TRUE`
      : Prisma.sql`LEFT JOIN LATERAL (SELECT NULL::text AS title, NULL::text AS description, NULL::text AS "sectionName", NULL::text AS "ownerName") board ON TRUE`;
  }
  forProblem(problem: Pick<ProblemIndex, 'domainCode' | 'sourceType' | 'sourceId'>): ProblemDomainReadAdapter {
    const adapter = this.adapters.find((entry) => entry.domainCode === problem.domainCode && entry.sourceType === problem.sourceType);
    if (!problem.sourceId || !adapter) workflowError('PROBLEM_NOT_FOUND', 404);
    return adapter;
  }
}
