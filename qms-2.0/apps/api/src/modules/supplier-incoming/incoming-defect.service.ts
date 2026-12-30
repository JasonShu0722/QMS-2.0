import { defectUpdates, stringList, type IncomingRevision } from './incoming-update-history.js';
import { analysisReferences, materialSync, type SharedMaterialPatch } from '../../common/material-sync.js';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { allowedProblemWorkflowStages, assertProblemWorkflowPosition } from '../../common/problem-workflow/problem-workflow-access.js';
import { AdminMutationService, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { FileLifecycleService } from '../file-management/file-lifecycle.service.js';
import { MaterialMasterService } from '../material-master/material-master.service.js';
import { SupplierQualityService } from '../supplier-quality/supplier-quality.service.js';
import { OutboxService } from '../task-notification/outbox.service.js';
import { DEFECT_READ, DEFECT_WRITE, KEY_READ, assertVersion, deleteIncomingBatch, factIdentity, factPage, findFact, hasIssuedInspectionProblem, incomingSqeAssignment, lockIncomingBatch, requireMaterialName, scope, snapshotFact, type FactRow } from './incoming-facts.store.js';
import type { CreateIncomingDefectDto, IncomingBulkDispositionDto, IncomingDefectFieldsDto, IncomingDefectQueryDto, IncomingDefectSourceDto, IncomingSourceRefreshDto, IncomingSourceRefDto, IncomingVersionDto, UpdateIncomingDefectDto } from './incoming-defect.dto.js';
import type { IncomingBulkDeleteDto } from './supplier-incoming.dto.js';
import { assertDefectQuantities, fail, incomingCalendarDate, READ_PERMISSION } from './supplier-incoming.rules.js';
import { INCOMING_AUTO_ISSUE, INCOMING_ISSUE_PERMISSION, incomingAutoIssueKey, qualifiesForAutomaticIssue } from './incoming-issue-policy.js';

const resource = 'supplier-incoming-defect';
const eligibleSourceStatuses = { IQC: ['COMPLETED', 'CORRECTED'], KEY_MATERIAL_CHECK: ['PENDING_REVIEW', 'CONFIRMED', 'AWAITING_ASSIGNMENT'] };
type DefectFacts = Required<IncomingDefectFieldsDto> & { materialName?: string | null; supplierName: string | null; supplierBusinessCode: string | null; source: IncomingDefectSourceDto | null };
const emptyFacts: DefectFacts = { profileId: null, oaNumber: null, materialCode: null, incomingBatch: null, reelCode: null, arrivalCategory: null, materialCategory: null, defectDescription: null, severity: null, responsibleSqeId: null, reportReplyDueOn: null, receivedQuantity: null, sampledQuantity: null, defectQuantity: null, disposition: 'OPEN', evidenceFileIds: [], supplierName: null, supplierBusinessCode: null, source: null };

function serialize(row: FactRow<DefectFacts>) {
  return { ...row.facts, materialName: row.facts.materialName ?? null, ...factIdentity(row), status: row.status as 'DRAFT' | 'SUBMITTED', problemId: row.problem_id ?? null,
    legacyProblemId: row.legacy_problem_id ?? null, submittedAt: row.submitted_at?.toISOString() ?? null };
}
export type IncomingDefectIssueFact = ReturnType<typeof serialize>;

@Injectable()
export class IncomingDefectService {
  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService, private readonly audit: AuditLogService,
    private readonly files: FileLifecycleService, private readonly supplierProblems: SupplierQualityService, private readonly outbox: OutboxService, private readonly materials: MaterialMasterService) {}

  async lockForIssue(tx: AdminTransaction, organizationId: string, id: string): Promise<IncomingDefectIssueFact> {
    return serialize(await findFact<DefectFacts>(tx, resource, organizationId, id, true));
  }

  async lockForAutomaticIssue(tx: AdminTransaction, organizationId: string, id: string) {
    const [row] = await tx.$queryRaw<FactRow<DefectFacts>[]>`SELECT * FROM supplier_incoming_defects
      WHERE id = ${id}::uuid AND owner_organization_id = ${organizationId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    return row ? serialize(row) : null;
  }

  async assertIssueSource(tx: AdminTransaction, fact: IncomingDefectIssueFact, mode: 'issue' | 'status' = 'issue'): Promise<void> {
    if (fact.legacyProblemId) fail('SUPPLIER_INCOMING_ISSUE_SOURCE_LINKED', 409);
    const { source, organizationId } = fact;
    if (!source) return;
    if (source.organizationId.toLowerCase() !== organizationId) fail('SUPPLIER_INCOMING_ISSUE_SOURCE_CHANGED', 409);
    const inspectionLock = mode === 'issue' ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.sql`FOR SHARE`;
    const directIqc = source.type === 'IQC';
    const [current] = await tx.$queryRaw<{ version: number; status: string; conclusion: string | null; inspection_id: string | null }[]>(Prisma.sql`
      SELECT version, status, ${directIqc ? Prisma.sql`conclusion, id AS inspection_id` : Prisma.sql`facts->>'conclusion' AS conclusion, inspection_id`}
      FROM ${this.sourceTable(source.type)} WHERE owner_organization_id = ${organizationId}::uuid AND id = ${source.id}::uuid
      ${directIqc ? inspectionLock : Prisma.sql`FOR SHARE`}`);
    if (!current || current.version !== source.version) fail('SUPPLIER_INCOMING_ISSUE_SOURCE_CHANGED', 409);
    if (current.conclusion !== 'NG' || !eligibleSourceStatuses[source.type].includes(current.status)) fail('SUPPLIER_INCOMING_PROBLEM_REQUIRES_NG', 409);
    const inspectionId = current.inspection_id;
    if (!inspectionId) return;
    if (!directIqc) {
      const [inspection] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM supplier_incoming_inspections
        WHERE id = ${inspectionId}::uuid AND owner_organization_id = ${organizationId}::uuid ${inspectionLock}`);
      if (!inspection) fail('SUPPLIER_INCOMING_ISSUE_SOURCE_CHANGED', 409);
    }
    if (await this.legacyProblem(tx, organizationId, inspectionId) || await hasIssuedInspectionProblem(tx, organizationId, inspectionId)) {
      fail('SUPPLIER_INCOMING_ISSUE_SOURCE_LINKED', 409);
    }
  }

  async linkIssuedProblem(tx: AdminTransaction, organizationId: string, id: string, expectedVersion: number, problemId: string) {
    const fact = await this.lockForIssue(tx, organizationId, id);
    if (fact.problemId === problemId) return fact;
    if (fact.version !== expectedVersion || fact.problemId || (fact.legacyProblemId && fact.legacyProblemId !== problemId) || fact.status !== 'SUBMITTED') fail('CONCURRENCY_CONFLICT', 409);
    const [row] = await tx.$queryRaw<FactRow<DefectFacts>[]>`UPDATE supplier_incoming_defects SET problem_id = ${problemId}::uuid, updated_at = CURRENT_TIMESTAMP WHERE id = ${id}::uuid AND owner_organization_id = ${organizationId}::uuid RETURNING *`;
    return serialize(row);
  }

  async list(actor: AdminActor, query: IncomingDefectQueryDto) {
    const organizationId = scope(actor, query.organizationId);
    return this.prisma.$transaction(async tx => {
      await assertAdminAccess(tx, actor, organizationId, DEFECT_READ);
      const filters: Prisma.Sql[] = [];
      for (const field of ['profileId', 'oaNumber', 'materialCode', 'incomingBatch', 'reelCode', 'arrivalCategory', 'materialCategory', 'severity', 'responsibleSqeId', 'reportReplyDueOn', 'disposition'] as const) {
        if (query[field]) filters.push(Prisma.sql`facts->>${field}::text = ${query[field]}`);
      }
      for (const field of ['materialName', 'defectDescription'] as const) {
        const value = query[field]?.trim();
        if (value) filters.push(Prisma.sql`strpos(lower(facts->>${field}::text), lower(${value})) > 0`);
      }
      if (query.defectQuantity !== undefined) filters.push(Prisma.sql`facts->'defectQuantity' = to_jsonb(${query.defectQuantity}::integer)`);
      if (query.createdOn) filters.push(Prisma.sql`(created_at AT TIME ZONE 'Asia/Shanghai')::date = ${incomingCalendarDate(query.createdOn)}::date`);
      if (query.status) filters.push(Prisma.sql`status = ${query.status}`);
      if (query.problemId) filters.push(Prisma.sql`(problem_id = ${query.problemId}::uuid OR legacy_problem_id = ${query.problemId}::uuid)`);
      if (query.search?.trim()) filters.push(Prisma.sql`strpos(lower(concat_ws(' ', facts->>'oaNumber', facts->>'supplierName', facts->>'supplierBusinessCode', facts->>'materialCode', facts->>'incomingBatch', facts->>'reelCode', facts->>'defectDescription', facts->'source'->>'id')), lower(${query.search.trim()})) > 0`);
      const { rows, ...page } = await factPage<DefectFacts>(tx, resource, organizationId, query, filters);
      return { ...page, items: rows.map(serialize) };
    });
  }

  async detail(actor: AdminActor, id: string, organizationId?: string) {
    const owner = scope(actor, organizationId);
    return this.prisma.$transaction(async tx => {
      await assertAdminAccess(tx, actor, owner, DEFECT_READ);
      const record = serialize(await findFact<DefectFacts>(tx, resource, owner, id));
      const references = await analysisReferences(tx, { ...actor, scopeOrganizationId: owner }, 'INCOMING', record.id, [record.id]);
      const revisions = await tx.$queryRaw<IncomingRevision[]>`SELECT version,
        (snapshot - 'source') || jsonb_build_object('source', jsonb_build_object('version', snapshot->'source'->'version')) AS snapshot,
        actor_id AS "actorId", created_at AS "createdAt"
        FROM supplier_incoming_fact_revisions WHERE resource_type = ${resource} AND resource_id = ${record.id}::uuid
        AND owner_organization_id = ${owner}::uuid AND version <= ${record.version} ORDER BY version DESC`;
      const ids = new Set(revisions.map(row => row.actorId));
      for (const { snapshot } of revisions) if (typeof snapshot.responsibleSqeId === 'string' && isUUID(snapshot.responsibleSqeId)) ids.add(snapshot.responsibleSqeId);
      const people = await tx.user.findMany({ where: { id: { in: [...ids] }, organizationId: owner, accountType: 'INTERNAL' }, select: { id: true, fullName: true } });
      const files = await this.files.readHistoryFiles(tx, actor, { resourceType: resource, resourceId: record.id }, revisions.flatMap(row => stringList(row.snapshot.evidenceFileIds)));
      return { ...record, analysisReferences: references, updateRecords: defectUpdates(revisions,
        new Map(people.map(person => [person.id, person.fullName?.trim() || ''])), files, record.evidenceFileIds, references.map(ref => ref.number)) };
    });
  }

  async materialAnalysisFacts(tx: AdminTransaction, actor: AdminActor, id: string, lock: boolean) {
    const organizationId = scope(actor);
    await assertAdminAccess(tx, actor, organizationId, DEFECT_READ);
    const row = await findFact<DefectFacts>(tx, resource, organizationId, id, lock) as FactRow<DefectFacts> & { analysis_revision: number };
    const fact = serialize(row);
    if (lock) await assertAdminAccess(tx, actor, organizationId, DEFECT_READ);
    return {
      version: fact.version, eligible: fact.status === 'SUBMITTED', sourceLabel: fact.oaNumber ?? fact.id,
      analysisRevision: row.analysis_revision,
      materialCode: fact.materialCode, materialName: fact.materialName, materialBatch: fact.incomingBatch,
      supplierId: fact.profileId, supplierName: fact.supplierName, responsibleSqeId: fact.responsibleSqeId,
      defectDescription: fact.defectDescription, traceCode: fact.reelCode,
    };
  }

  async authorizeMaterialAnalysisConfirmation(tx: AdminTransaction, actor: AdminActor) {
    const organizationId = scope(actor);
    await assertAdminAccess(tx, actor, organizationId, DEFECT_WRITE);
    await assertProblemWorkflowPosition(tx, actor, organizationId, 'INCOMING_LEDGER', 'REGISTRATION');
  }

  async capabilities(actor: AdminActor) {
    const organizationId = scope(actor);
    return this.prisma.$transaction(async tx => {
      const permissions = await assertAdminAccess(tx, actor, organizationId, DEFECT_READ);
      const registration = permissions.includes(DEFECT_WRITE) && await allowedProblemWorkflowStages(tx, actor, organizationId, 'INCOMING_LEDGER', ['REGISTRATION']);
      const issue = permissions.includes(INCOMING_ISSUE_PERMISSION) && await allowedProblemWorkflowStages(tx, actor, organizationId, 'INCOMING_EIGHT_D', ['ISSUE']);
      const canRegister = !!registration && registration.length > 0;
      return { canRegister, canIssue: !!issue && issue.length > 0, canDelete: canRegister, canBulkDisposition: canRegister };
    });
  }

  async bulkDelete(actor: AdminActor, input: IncomingBulkDeleteDto, traceId: string, key?: string) {
    const organizationId = scope(actor, input.organizationId);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'SUPPLIER_INCOMING_DEFECTS_DELETED', payload: input,
      permission: DEFECT_WRITE, isolationLevel: 'ReadCommitted' },
    tx => deleteIncomingBatch(tx, this.audit, actor, resource, organizationId, input.items, traceId),
    tx => assertProblemWorkflowPosition(tx, actor, organizationId, 'INCOMING_LEDGER', 'REGISTRATION'));
  }

  async bulkDisposition(actor: AdminActor, input: IncomingBulkDispositionDto, traceId: string, key?: string) {
    const organizationId = scope(actor, input.organizationId);
    const action = 'SUPPLIER_INCOMING_DEFECT_DISPOSITION_UPDATED';
    return this.mutations.run({ actor, organizationId, key, traceId, action, payload: input,
      permission: DEFECT_WRITE, isolationLevel: 'ReadCommitted' }, async tx => {
      const rows = await lockIncomingBatch<FactRow<DefectFacts>>(tx, resource, organizationId, input.items);
      const results = new Map<string, IncomingDefectIssueFact>();
      for (const current of rows) {
        const facts = { ...current.facts, disposition: input.disposition };
        const [row] = await tx.$queryRaw<FactRow<DefectFacts>[]>`UPDATE supplier_incoming_defects SET facts = ${JSON.stringify(facts)}::jsonb,
          version = version + 1, updated_at = CURRENT_TIMESTAMP
          WHERE id = ${current.id}::uuid AND owner_organization_id = ${organizationId}::uuid RETURNING *`;
        results.set(row.id, await this.record(tx, actor, row, action, traceId));
      }
      return input.items.map(item => results.get(item.id.toLowerCase())!);
    }, tx => assertProblemWorkflowPosition(tx, actor, organizationId, 'INCOMING_LEDGER', 'REGISTRATION'));
  }

  async create(actor: AdminActor, input: CreateIncomingDefectDto, traceId: string, key?: string) {
    const organizationId = scope(actor, input.organizationId);
    return this.mutations.run({ actor, organizationId, traceId, key, action: 'SUPPLIER_INCOMING_DEFECT_CREATED', payload: input, permission: DEFECT_WRITE, isolationLevel: 'ReadCommitted',
      additionalAccess: input.source ? [{ organizationId, permission: input.source.type === 'IQC' ? READ_PERMISSION : KEY_READ }] : [] }, async tx => {
      if (input.source) {
        const table = this.sourceTable(input.source.type);
        const [source] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM ${table} WHERE owner_organization_id = ${organizationId}::uuid AND id = ${input.source.id}::uuid AND deleted_at IS NULL FOR UPDATE`);
        if (!source) fail('SUPPLIER_INCOMING_NOT_FOUND', 404);
        const [existing] = await tx.$queryRaw<(FactRow<DefectFacts> & { deleted_at: Date | null })[]>`SELECT * FROM supplier_incoming_defects
          WHERE owner_organization_id = ${organizationId}::uuid AND source_type = ${input.source.type} AND source_id = ${input.source.id}::uuid
            AND (deleted_at IS NULL OR problem_id IS NOT NULL OR legacy_problem_id IS NOT NULL)`;
        if (existing?.deleted_at) fail('SUPPLIER_INCOMING_ISSUE_SOURCE_LINKED', 409);
        if (existing) return serialize(existing);
      }
      const origin = input.source ? await this.readSource(tx, organizationId, input.source) : null;
      const id = randomUUID();
      const facts = await this.fields(tx, organizationId, { ...emptyFacts, ...origin?.fields, source: origin?.source ?? null }, input);
      const [row] = await tx.$queryRaw<FactRow<DefectFacts>[]>`INSERT INTO supplier_incoming_defects (id, owner_organization_id, source_type, source_id, source_version, facts, legacy_problem_id, created_by_id)
        VALUES (${id}::uuid, ${organizationId}::uuid, ${origin?.source.type ?? null}, ${origin?.source.id ?? null}::uuid, ${origin?.source.version ?? null}, ${JSON.stringify(facts)}::jsonb, ${origin?.legacyProblemId ?? null}::uuid, ${actor.id}::uuid) RETURNING *`;
      await this.checkEvidence(tx, actor, row);
      return this.record(tx, actor, row, 'SUPPLIER_INCOMING_DEFECT_CREATED', traceId);
    }, tx => assertProblemWorkflowPosition(tx, actor, organizationId, 'INCOMING_LEDGER', 'REGISTRATION'));
  }

  async applyAnalysisMaterial(tx: AdminTransaction, actor: AdminActor, id: string, patch: SharedMaterialPatch, number: string, traceId: string) {
    const organizationId = scope(actor);
    if (Object.keys(patch).some(key => !['materialCode', 'supplierId', 'materialBatch', 'responsibleSqeId'].includes(key))) fail('CONCURRENCY_CONFLICT', 409);
    const current = await findFact<DefectFacts>(tx, resource, organizationId, id, true);
    const facts = await this.fields(tx, organizationId, current.facts, { materialCode: patch.materialCode,
      profileId: patch.supplierId, incomingBatch: patch.materialBatch, responsibleSqeId: patch.responsibleSqeId });
    if (current.status === 'SUBMITTED') this.assertSubmission(facts);
    const [row] = await tx.$queryRaw`UPDATE supplier_incoming_defects SET facts = ${JSON.stringify(facts)}::jsonb,
      version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ${id}::uuid AND owner_organization_id = ${organizationId}::uuid RETURNING *` as FactRow<DefectFacts>[];
    await snapshotFact(tx, resource, row, actor, { ...serialize(row), syncDirection: 'FROM', syncNumbers: [number] });
    await this.audit.record({ organizationId, actorUserId: actor.id, action: 'SUPPLIER_INCOMING_DEFECT_UPDATED', resourceType: 'SupplierIncomingDefect', resourceId: id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: row.version } }, tx);
  }

  async update(actor: AdminActor, id: string, input: UpdateIncomingDefectDto, traceId: string, key?: string) {
    return this.mutate(actor, id, input, traceId, key, 'SUPPLIER_INCOMING_DEFECT_UPDATED', async (tx, row) => {
      const facts = await this.fields(tx, row.owner_organization_id, row.facts, input);
      if (row.status === 'SUBMITTED') this.assertSubmission(facts);
      return { facts, status: row.status! };
    });
  }

  async submit(actor: AdminActor, id: string, input: IncomingVersionDto, traceId: string, key?: string) {
    return this.mutate(actor, id, input, traceId, key, 'SUPPLIER_INCOMING_DEFECT_SUBMITTED', async (_tx, row) => {
      if (row.status !== 'DRAFT') fail('CONCURRENCY_CONFLICT', 409);
      this.assertSubmission(row.facts);
      return { facts: row.facts, status: 'SUBMITTED' };
    });
  }

  async refreshSource(actor: AdminActor, id: string, input: IncomingSourceRefreshDto, traceId: string, key?: string) {
    const organizationId = scope(actor);
    const action = 'SUPPLIER_INCOMING_DEFECT_SOURCE_REFRESHED';
    return this.mutations.run({ actor, organizationId, key, traceId, action, payload: { id, ...input }, permission: DEFECT_WRITE, isolationLevel: 'ReadCommitted' }, async tx => {
      const current = await findFact<DefectFacts>(tx, resource, organizationId, id, true);
      assertVersion(current, input.expectedVersion);
      if (current.problem_id || current.legacy_problem_id || current.facts.disposition === 'CLOSED') fail('SUPPLIER_INCOMING_SOURCE_REFRESH_NOT_ALLOWED', 409);
      const source = await this.authorizeRefreshSource(tx, actor, current);
      if (input.source.version <= source.version) fail('SUPPLIER_INCOMING_SOURCE_VERSION_STALE', 409);
      const origin = await this.readSource(tx, current.owner_organization_id, { type: source.type, id: source.id, version: input.source.version }, true);
      if (origin.legacyProblemId) fail('SUPPLIER_INCOMING_ISSUE_SOURCE_LINKED', 409);
      const facts = { ...current.facts, source: origin.source };
      const [row] = await tx.$queryRaw<FactRow<DefectFacts>[]>`UPDATE supplier_incoming_defects SET source_version = ${input.source.version}, facts = ${JSON.stringify(facts)}::jsonb,
        version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ${id}::uuid AND owner_organization_id = ${organizationId}::uuid RETURNING *`;
      return this.record(tx, actor, row, action, traceId);
    }, tx => assertProblemWorkflowPosition(tx, actor, organizationId, 'INCOMING_LEDGER', 'REGISTRATION'), async tx => {
      await assertProblemWorkflowPosition(tx, actor, organizationId, 'INCOMING_LEDGER', 'REGISTRATION');
      await this.authorizeRefreshSource(tx, actor, await findFact<DefectFacts>(tx, resource, organizationId, id));
    });
  }

  private async authorizeRefreshSource(tx: AdminTransaction, actor: AdminActor, row: FactRow<DefectFacts>) {
    const source = row.facts.source;
    if (!source || source.organizationId.toLowerCase() !== row.owner_organization_id) fail('SUPPLIER_INCOMING_SOURCE_REFRESH_NOT_ALLOWED', 409);
    await assertAdminAccess(tx, actor, row.owner_organization_id, source.type === 'IQC' ? READ_PERMISSION : KEY_READ);
    return source;
  }

  private async mutate(actor: AdminActor, id: string, input: IncomingVersionDto, traceId: string, key: string | undefined, action: string,
    change: (tx: AdminTransaction, row: FactRow<DefectFacts>) => Promise<{ facts: DefectFacts; status: string }>) {
    const organizationId = scope(actor);
    return this.mutations.run({ actor, organizationId, key, traceId, action, payload: { id, ...input }, permission: DEFECT_WRITE, isolationLevel: 'ReadCommitted' }, async tx => {
      const current = await findFact<DefectFacts>(tx, resource, organizationId, id, true);
      assertVersion(current, input.expectedVersion);
      const { facts, status } = await change(tx, current);
      const [row] = await tx.$queryRaw<FactRow<DefectFacts>[]>`UPDATE supplier_incoming_defects SET facts = ${JSON.stringify(facts)}::jsonb, status = ${status},
        version = version + 1, updated_at = CURRENT_TIMESTAMP, submitted_at = CASE WHEN ${status} = 'SUBMITTED' THEN COALESCE(submitted_at, CURRENT_TIMESTAMP) ELSE NULL END
        WHERE id = ${id}::uuid AND owner_organization_id = ${organizationId}::uuid RETURNING *`;
      await this.checkEvidence(tx, actor, row);
      const shared: SharedMaterialPatch = {};
      if (current.facts.materialCode !== facts.materialCode) Object.assign(shared, { materialCode: facts.materialCode, materialName: facts.materialName });
      if (current.facts.incomingBatch !== facts.incomingBatch) shared.materialBatch = facts.incomingBatch;
      if (current.facts.profileId !== facts.profileId) shared.supplierId = facts.profileId;
      if (current.facts.responsibleSqeId !== facts.responsibleSqeId) shared.responsibleSqeId = facts.responsibleSqeId;
      const numbers = await materialSync(tx, actor, 'INCOMING', id, id, shared, traceId, (input as UpdateIncomingDefectDto).confirmMaterialSync);
      return this.record(tx, actor, row, action, traceId, numbers);
    }, tx => assertProblemWorkflowPosition(tx, actor, organizationId, 'INCOMING_LEDGER', 'REGISTRATION'));
  }

  private assertSubmission(facts: DefectFacts) {
    if (!facts.materialCode || !facts.defectDescription) fail('SUPPLIER_INCOMING_DEFECT_INCOMPLETE', 409);
  }

  private async checkEvidence(tx: AdminTransaction, actor: AdminActor, row: FactRow<DefectFacts>) {
    if (row.facts.evidenceFileIds.length) await this.files.assertAttachable(tx, actor, { resourceType: resource, resourceId: row.id }, row.facts.evidenceFileIds);
  }

  private async fields(tx: AdminTransaction, organizationId: string, current: DefectFacts, input: IncomingDefectFieldsDto): Promise<DefectFacts> {
    const facts = { ...current };
    for (const key of Object.keys(emptyFacts) as (keyof Omit<DefectFacts, 'materialName'>)[]) {
      if (key === 'source' || key === 'supplierName' || key === 'supplierBusinessCode') continue;
      const value = input[key];
      if (value !== undefined) Object.assign(facts, { [key]: typeof value === 'string' ? value.trim() || null : value });
    }
    if (facts.reportReplyDueOn) incomingCalendarDate(facts.reportReplyDueOn);
    facts.evidenceFileIds ??= [];
    facts.disposition ??= 'OPEN';
    assertDefectQuantities(facts.receivedQuantity, facts.sampledQuantity, facts.defectQuantity);
    if (facts.materialCode !== current.materialCode) {
      facts.materialName = facts.materialCode ? await requireMaterialName(this.materials, tx, organizationId, facts.materialCode) : null;
    }
    if (facts.profileId && (facts.profileId !== current.profileId || !facts.supplierName)) {
      const profile = await this.supplierProblems.performanceProfile(tx, organizationId, facts.profileId);
      facts.supplierName = profile.displayName;
      facts.supplierBusinessCode = profile.businessCode;
    } else if (!facts.profileId) { facts.supplierName = null; facts.supplierBusinessCode = null; }
    if (facts.responsibleSqeId) {
      const changed = facts.responsibleSqeId !== current.responsibleSqeId;
      const user = await tx.user.findUnique({ where: { id: facts.responsibleSqeId,
        ...(changed ? { organizationId, deletedAt: null, configurationRequired: false, mustChangePassword: false,
          positions: { some: await incomingSqeAssignment(tx, organizationId) } } : {}),
      }, select: { accountType: true, status: true, organizationId: true } });
      if (!user || user.accountType !== 'INTERNAL' || user.status !== 'ACTIVE') fail('SUPPLIER_INCOMING_SQE_INVALID', 409);
      await assertAdminAccess(tx, { id: facts.responsibleSqeId, sessionId: '', accountType: 'INTERNAL', organizationId: user.organizationId }, organizationId, 'supplier-quality:responses:write');
    }
    return facts;
  }

  private sourceTable(type: IncomingSourceRefDto['type']) {
    return type === 'IQC' ? Prisma.sql`supplier_incoming_inspections` : Prisma.sql`supplier_key_material_checks`;
  }

  private async legacyProblem(tx: AdminTransaction, organizationId: string, id: string) {
    const [link] = await tx.$queryRaw<{ problem_id: string }[]>`SELECT problem_id FROM supplier_incoming_problem_links WHERE inspection_id = ${id}::uuid AND owner_organization_id = ${organizationId}::uuid`;
    return link?.problem_id ?? null;
  }

  private async readSource(tx: AdminTransaction, organizationId: string, input: IncomingSourceRefDto, refresh = false) {
    if (refresh) {
      const [current] = await tx.$queryRaw<{ version: number }[]>(Prisma.sql`SELECT version FROM ${this.sourceTable(input.type)}
        WHERE id = ${input.id}::uuid AND owner_organization_id = ${organizationId}::uuid AND deleted_at IS NULL FOR SHARE`);
      if (!current || current.version !== input.version) fail('SUPPLIER_INCOMING_ISSUE_SOURCE_CHANGED', 409);
    }
    if (input.type === 'IQC') {
      const [row] = await tx.$queryRaw<{ id: string; version: number; conclusion: string; status: string; profile_id: string; supplier_name: string; supplier_business_code: string; material_code: string; source_snapshot: { materialName?: unknown }; incoming_batch: string; received_quantity: number; sampled_quantity: number }[]>`SELECT id, version, conclusion, status, profile_id, supplier_name, supplier_business_code, material_code, source_snapshot, incoming_batch, received_quantity, sampled_quantity, inspector_id, inspected_at, source_system, external_record_key, external_batch_key, observed_at, correction_reason, owner_organization_id, supplier_organization_id, created_at, updated_at, created_by_id FROM supplier_incoming_inspections WHERE owner_organization_id = ${organizationId}::uuid AND id = ${input.id}::uuid AND deleted_at IS NULL`;
      if (!row) fail('SUPPLIER_INCOMING_NOT_FOUND', 404);
      if (row.version !== input.version) fail('CONCURRENCY_CONFLICT', 409);
      if (row.conclusion !== 'NG' || !eligibleSourceStatuses.IQC.includes(row.status)) fail('SUPPLIER_INCOMING_PROBLEM_REQUIRES_NG', 409);
      const photos = await tx.$queryRaw<{ file_id: string }[]>`SELECT file_id FROM supplier_incoming_photos WHERE inspection_id = ${input.id}::uuid ORDER BY file_id`;
      const items = await tx.$queryRaw<Record<string, unknown>[]>`SELECT item_order, item_name, measured_value, result FROM supplier_incoming_items WHERE inspection_id = ${input.id}::uuid ORDER BY item_order`;
      const source: IncomingDefectSourceDto = { ...input, id: row.id, organizationId: organizationId.toLowerCase(), snapshot: { ...row, items }, evidenceFileIds: photos.map(photo => photo.file_id) };
      return { source, legacyProblemId: await this.legacyProblem(tx, organizationId, input.id), fields: { profileId: row.profile_id, supplierName: row.supplier_name, supplierBusinessCode: row.supplier_business_code,
        materialCode: row.material_code, materialName: typeof row.source_snapshot?.materialName === 'string' ? row.source_snapshot.materialName : null,
        incomingBatch: row.incoming_batch, receivedQuantity: row.received_quantity, sampledQuantity: row.sampled_quantity } };
    }
    const row = await findFact<{ conclusion: string | null; profileId: string | null; materialName?: string | null; evidence: { fileIds: string[] }[]; barcode: string | null; mesInspectionCode: string | null }>(tx, 'supplier-key-material-check', organizationId, input.id);
    assertVersion(row, input.version);
    if (row.facts.conclusion !== 'NG' || !eligibleSourceStatuses.KEY_MATERIAL_CHECK.includes(row.status!)) fail('SUPPLIER_INCOMING_PROBLEM_REQUIRES_NG', 409);
    if (refresh && row.inspection_id) {
      await tx.$queryRaw`SELECT id FROM supplier_incoming_inspections WHERE id = ${row.inspection_id}::uuid AND owner_organization_id = ${organizationId}::uuid FOR SHARE`;
    }
    const source: IncomingDefectSourceDto = { ...input, id: row.id, organizationId: organizationId.toLowerCase(), snapshot: { ...row.facts, requirementId: row.requirement_id, requirementVersion: row.requirement_version }, evidenceFileIds: [...new Set(row.facts.evidence.flatMap(item => item.fileIds))] };
    return { source, legacyProblemId: row.inspection_id ? await this.legacyProblem(tx, organizationId, row.inspection_id) : null,
      fields: { profileId: row.facts.profileId, materialCode: row.material_code!, materialName: row.facts.materialName ?? null, reelCode: row.facts.barcode } };
  }

  private async record(tx: AdminTransaction, actor: AdminActor, row: FactRow<DefectFacts>, action: string, traceId: string, numbers: string[] = []) {
    const result = serialize(row);
    await snapshotFact(tx, resource, row, actor, numbers.length ? { ...result, syncDirection: 'TO', syncNumbers: numbers } : result);
    await this.audit.record({ organizationId: row.owner_organization_id, actorUserId: actor.id, action, resourceType: 'SupplierIncomingDefect', resourceId: row.id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: row.version } }, tx);
    if (qualifiesForAutomaticIssue(result)) {
      await this.outbox.enqueue({ aggregateType: 'SupplierIncomingDefect', aggregateId: row.id, eventType: INCOMING_AUTO_ISSUE,
        eventKey: incomingAutoIssueKey(row.id, row.version),
        payload: { organizationId: row.owner_organization_id, defectId: row.id, sourceVersion: row.version, traceId } }, tx);
    }
    return result;
  }
}
