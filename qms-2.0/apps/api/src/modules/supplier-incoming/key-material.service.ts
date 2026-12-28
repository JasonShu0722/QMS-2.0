import { HttpException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AdminMutationService, assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { FileLifecycleService } from '../file-management/file-lifecycle.service.js';
import { MaterialMasterService } from '../material-master/material-master.service.js';
import { SupplierQualityService } from '../supplier-quality/supplier-quality.service.js';
import { KEY_CONFIGURE, KEY_INSPECT, KEY_READ, KEY_REVIEW, assertReviewer, assertVersion, deleteIncomingBatch, factIdentity, factPage, factTable, findFact, requireMaterialName, scope, snapshotFact, type FactResource, type FactRow } from './incoming-facts.store.js';
import type { AssignKeyMaterialCheckDto, BulkConfigureKeyMaterialRequirementsDto, CreateKeyMaterialCheckDto, CreateKeyMaterialRequirementDto, CreateSolderabilityRecordDto, KeyMaterialEvidenceDto, KeyMaterialQueryDto, KeyMaterialRequirementItemDto, ReviewKeyMaterialCheckDto, UpdateKeyMaterialCheckDto, UpdateKeyMaterialRequirementDto, UpdateSolderabilityRecordDto } from './key-material.dto.js';
import type { IncomingVersionDto } from './incoming-defect.dto.js';
import type { IncomingBulkDeleteDto } from './supplier-incoming.dto.js';
import { canonicalUuid, checkReadiness, fail, incomingCalendarDate, READ_PERMISSION, text } from './supplier-incoming.rules.js';

const requirementResource = 'supplier-key-material-requirement';
const checkResource = 'supplier-key-material-check';
const solderResource = 'supplier-solderability';
type MaterialSnapshot = { materialName?: string | null };
type RequirementFacts = MaterialSnapshot & { requirements: KeyMaterialRequirementItemDto[]; responsibleSqeId: string | null };
type CheckFacts = RequirementFacts & { profileId: string | null; inspectedOn: string | null; mesInspectionCode: string | null; barcode: string | null; expectedBarcode: string | null; conclusion: 'PASS' | 'NG' | null; evidence: KeyMaterialEvidenceDto[]; reviewNote: string | null };
type SolderFacts = Omit<CreateSolderabilityRecordDto, 'organizationId' | 'materialCode'>;

@Injectable()
export class KeyMaterialService {
  constructor(private readonly prisma: PrismaService, private readonly mutations: AdminMutationService, private readonly audit: AuditLogService,
    private readonly files: FileLifecycleService, private readonly supplierProblems: SupplierQualityService, private readonly materials: MaterialMasterService) {}

  private serialize(resource: FactResource, row: FactRow<MaterialSnapshot>) {
    const base = { ...row.facts, ...factIdentity(row), materialCode: row.material_code, materialName: row.facts.materialName ?? null };
    if (resource === checkResource || resource === requirementResource) {
      const responsibleSqeId = (row.facts as RequirementFacts).responsibleSqeId?.toLowerCase() ?? null;
      if (resource === checkResource) return { ...base, responsibleSqeId, ...checkReadiness(row.facts as CheckFacts), inspectionId: row.inspection_id, requirementId: row.requirement_id, requirementVersion: row.requirement_version, status: row.status };
      return { ...base, responsibleSqeId };
    }
    return base;
  }

  async list(actor: AdminActor, resource: FactResource, query: KeyMaterialQueryDto) {
    const organizationId = scope(actor, query.organizationId);
    return this.prisma.$transaction(async tx => {
      await assertAdminAccess(tx, actor, organizationId, KEY_READ);
      const filters: Prisma.Sql[] = [];
      if (query.materialCode) filters.push(Prisma.sql`material_code = ${query.materialCode.trim()}`);
      if (query.materialName?.trim()) filters.push(Prisma.sql`strpos(lower(facts->>'materialName'), lower(${query.materialName.trim()})) > 0`);
      if (resource === checkResource && query.status) filters.push(Prisma.sql`status = ${query.status}`);
      if (resource !== requirementResource && query.conclusion) filters.push(Prisma.sql`facts->>'conclusion' = ${query.conclusion}`);
      const fields = resource === checkResource ? ['inspectedOn', 'mesInspectionCode'] as const : resource === solderResource ? ['testedOn', 'batch'] as const : [];
      for (const field of fields) if (query[field]?.trim()) filters.push(Prisma.sql`facts->>${field}::text = ${query[field]!.trim()}`);
      const { rows, ...page } = await factPage<MaterialSnapshot>(tx, resource, organizationId, query, filters);
      return { ...page, items: rows.map(row => this.serialize(resource, row)) };
    });
  }

  async detail(actor: AdminActor, resource: FactResource, id: string) {
    const organizationId = scope(actor);
    return this.prisma.$transaction(async tx => {
      await assertAdminAccess(tx, actor, organizationId, KEY_READ);
      return this.serialize(resource, await findFact<MaterialSnapshot>(tx, resource, organizationId, id));
    });
  }

  async listAssignedToMe(actor: AdminActor): Promise<{ id: string; materialCode: string }[]> {
    if (actor.accountType !== 'INTERNAL' || (actor.scopeOrganizationId && actor.scopeOrganizationId !== actor.organizationId)) fail('ORGANIZATION_SCOPE_DENIED', 403);
    return this.prisma.$transaction(async tx => {
      const { user } = await assertActiveAuthentication(tx, actor, 'SHARE');
      if (user.organizationId !== actor.organizationId || user.accountType !== actor.accountType) fail('AUTH_SESSION_REQUIRED', 401);
      try { await assertReviewer(tx, actor.organizationId, actor.id); }
      catch (error) {
        if (error instanceof HttpException && [403, 409].includes(error.getStatus())) return [];
        throw error;
      }
      return tx.$queryRaw<{ id: string; materialCode: string }[]>`SELECT id, material_code AS "materialCode"
        FROM supplier_key_material_checks WHERE owner_organization_id = ${actor.organizationId}::uuid AND deleted_at IS NULL AND status = 'PENDING_REVIEW'
          AND lower(facts->>'responsibleSqeId') = ${actor.id.toLowerCase()} ORDER BY id`;
    });
  }

  async bulkDelete(actor: AdminActor, resource: typeof requirementResource | typeof checkResource | typeof solderResource, input: IncomingBulkDeleteDto, traceId: string, key?: string) {
    const organizationId = scope(actor, input.organizationId);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'SUPPLIER_KEY_MATERIAL_RECORDS_DELETED', payload: { resource, ...input },
      permission: resource === requirementResource ? KEY_CONFIGURE : KEY_INSPECT, isolationLevel: 'ReadCommitted' },
    tx => deleteIncomingBatch(tx, this.audit, actor, resource, organizationId, input.items, traceId));
  }

  async bulkConfigureRequirements(actor: AdminActor, input: BulkConfigureKeyMaterialRequirementsDto, traceId: string, key?: string) {
    const organizationId = scope(actor, input.organizationId);
    const targets = input.materials.map(item => ({ ...item, materialCode: text(item.materialCode, 100) }));
    if (!targets.length || targets.length > 100 || new Set(targets.map(item => item.materialCode)).size !== targets.length) fail('VALIDATION_FAILED');
    const action = 'SUPPLIER_KEY_MATERIAL_REQUIREMENTS_BULK_CONFIGURED';
    return this.mutations.run({ actor, organizationId, key, traceId, action, payload: input, permission: KEY_CONFIGURE, isolationLevel: 'ReadCommitted' }, async tx => {
      const requestedFacts = await this.requirementFacts(tx, organizationId, input);
      const results = new Map<string, Awaited<ReturnType<KeyMaterialService['record']>>>();
      for (const { materialCode, expectedVersion, expectedId } of [...targets].sort((first, second) => first.materialCode < second.materialCode ? -1 : 1)) {
        const [current] = await tx.$queryRaw<FactRow<RequirementFacts>[]>`SELECT * FROM supplier_key_material_requirements
          WHERE owner_organization_id = ${organizationId}::uuid AND material_code = ${materialCode} AND deleted_at IS NULL FOR UPDATE`;
        if (current?.version !== expectedVersion || current?.id !== expectedId?.toLowerCase()) fail('CONCURRENCY_CONFLICT', 409);
        const facts: RequirementFacts = {
          ...requestedFacts,
          responsibleSqeId: input.responsibleSqeId === undefined ? current?.facts.responsibleSqeId ?? null : requestedFacts.responsibleSqeId,
          requirements: requestedFacts.requirements.map((item, index) => {
            if (input.requirements[index].guidanceFileIds != null) return item;
            const previous = current?.facts.requirements.find(({ kind, parameters }) => kind === item.kind && parameters === item.parameters);
            return { ...item, guidanceFileIds: previous?.guidanceFileIds ?? [] };
          }),
        };
        const row = await this.saveRequirementRow(tx, actor, organizationId, materialCode, facts, current?.id, expectedVersion);
        results.set(materialCode, await this.record(tx, actor, requirementResource, row, traceId, action));
      }
      return targets.map(({ materialCode }) => results.get(materialCode)!);
    });
  }

  async saveRequirement(actor: AdminActor, input: CreateKeyMaterialRequirementDto | UpdateKeyMaterialRequirementDto, traceId: string, key?: string, id?: string) {
    const organizationId = scope(actor, input.organizationId);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'SUPPLIER_KEY_MATERIAL_REQUIREMENT_SAVED', payload: { id, ...input }, permission: KEY_CONFIGURE, isolationLevel: 'ReadCommitted' }, async tx => {
      const facts = await this.requirementFacts(tx, organizationId, input);
      const row = await this.saveRequirementRow(tx, actor, organizationId, text(input.materialCode, 100), facts, id, 'expectedVersion' in input ? input.expectedVersion : undefined);
      return this.record(tx, actor, requirementResource, row, traceId, 'SUPPLIER_KEY_MATERIAL_REQUIREMENT_SAVED');
    });
  }

  private async requirementFacts(tx: AdminTransaction, organizationId: string, input: Pick<CreateKeyMaterialRequirementDto, 'requirements' | 'responsibleSqeId'>) {
    if (!input.requirements.length || new Set(input.requirements.map(item => item.kind)).size !== input.requirements.length) fail('SUPPLIER_KEY_MATERIAL_REQUIREMENTS_INVALID');
    const facts: RequirementFacts = { requirements: input.requirements.map(item => ({ ...item, parameters: text(item.parameters, 4000), guidanceFileIds: item.guidanceFileIds ?? [] })), responsibleSqeId: input.responsibleSqeId ? canonicalUuid(input.responsibleSqeId) : null };
    if (facts.responsibleSqeId) await assertReviewer(tx, organizationId, facts.responsibleSqeId);
    return facts;
  }

  private async saveRequirementRow(tx: AdminTransaction, actor: AdminActor, organizationId: string, materialCode: string, facts: RequirementFacts, id?: string, expectedVersion?: number) {
    const row = await this.save(tx, actor, requirementResource, organizationId, materialCode, facts, id, expectedVersion);
    const fileIds = [...new Set(facts.requirements.flatMap(item => item.guidanceFileIds ?? []))];
    if (fileIds.length) await this.files.assertAttachable(tx, actor, { resourceType: requirementResource, resourceId: row.id }, fileIds);
    return row;
  }

  async createCheck(actor: AdminActor, input: CreateKeyMaterialCheckDto, traceId: string, key?: string) {
    const organizationId = scope(actor, input.organizationId);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'SUPPLIER_KEY_MATERIAL_CHECK_CREATED', payload: input, permission: KEY_INSPECT, isolationLevel: 'ReadCommitted' }, async tx => {
      const materialCode = text(input.materialCode, 100);
      const [requirement] = await tx.$queryRaw<FactRow<RequirementFacts>[]>`SELECT * FROM supplier_key_material_requirements WHERE owner_organization_id = ${organizationId}::uuid AND material_code = ${materialCode} AND deleted_at IS NULL FOR SHARE`;
      if (!requirement) fail('SUPPLIER_KEY_MATERIAL_NOT_CONFIGURED', 409);
      let profileId = input.profileId ?? null;
      let materialName: string | null;
      if (input.inspectionId) {
        await assertAdminAccess(tx, actor, organizationId, READ_PERMISSION);
        const [inspection] = await tx.$queryRaw<{ material_code: string; profile_id: string; material_name: string | null }[]>`SELECT material_code, profile_id,
          CASE WHEN jsonb_typeof(source_snapshot->'materialName') = 'string' THEN source_snapshot->>'materialName' END AS material_name
          FROM supplier_incoming_inspections WHERE id = ${input.inspectionId}::uuid AND owner_organization_id = ${organizationId}::uuid AND deleted_at IS NULL FOR SHARE`;
        if (!inspection || inspection.material_code !== materialCode || (profileId && profileId !== inspection.profile_id)) fail('SUPPLIER_INCOMING_SOURCE_INVALID', 409);
        profileId = inspection.profile_id;
        materialName = inspection.material_name;
      } else {
        materialName = await requireMaterialName(this.materials, tx, organizationId, materialCode);
      }
      if (profileId) await this.supplierProblems.performanceProfile(tx, organizationId, profileId);
      const facts: CheckFacts = { ...requirement.facts, materialName, responsibleSqeId: requirement.facts.responsibleSqeId?.toLowerCase() ?? null,
        profileId, inspectedOn: null, mesInspectionCode: null, barcode: null, expectedBarcode: null, conclusion: null, evidence: [], reviewNote: null };
      const id = randomUUID();
      const [row] = await tx.$queryRaw<FactRow<CheckFacts>[]>`INSERT INTO supplier_key_material_checks (id, owner_organization_id, material_code, inspection_id, requirement_id, requirement_version, facts, created_by_id)
        VALUES (${id}::uuid, ${organizationId}::uuid, ${materialCode}, ${input.inspectionId ?? null}::uuid, ${requirement.id}::uuid, ${requirement.version}, ${JSON.stringify(facts)}::jsonb, ${actor.id}::uuid) RETURNING *`;
      return this.record(tx, actor, checkResource, row, traceId, 'SUPPLIER_KEY_MATERIAL_CHECK_CREATED');
    });
  }

  async updateCheck(actor: AdminActor, id: string, input: UpdateKeyMaterialCheckDto, traceId: string, key?: string) {
    return this.changeCheck(actor, id, input, traceId, key, KEY_INSPECT, 'SUPPLIER_KEY_MATERIAL_CHECK_UPDATED', async (tx, row) => {
      if (!['DRAFT', 'SUPPLEMENT_REQUIRED'].includes(row.status!)) fail('CONCURRENCY_CONFLICT', 409);
      const facts = { ...row.facts };
      let requirementVersion = row.requirement_version!;
      if (input.confirmRequirementVersion !== undefined) {
        if (input.evidence !== undefined) fail('SUPPLIER_KEY_MATERIAL_EVIDENCE_INVALID', 400);
        if (row.status !== 'DRAFT' || input.confirmRequirementVersion <= requirementVersion) fail('CONCURRENCY_CONFLICT', 409);
        const requirement = await findFact<RequirementFacts>(tx, requirementResource, row.owner_organization_id, row.requirement_id!, true);
        if (requirement.version !== input.confirmRequirementVersion) fail('SUPPLIER_KEY_MATERIAL_REQUIREMENT_CHANGED', 409);
        requirementVersion = requirement.version;
        facts.requirements = requirement.facts.requirements;
        facts.responsibleSqeId = requirement.facts.responsibleSqeId?.toLowerCase() ?? null;
        facts.evidence = facts.evidence.filter(({ kind }) => {
          const previous = row.facts.requirements.find(item => item.kind === kind);
          const next = facts.requirements.find(item => item.kind === kind);
          if (!previous || !next || previous.parameters !== next.parameters) return false;
          const previousGuidance = new Set(previous.guidanceFileIds ?? []);
          const nextGuidance = new Set(next.guidanceFileIds ?? []);
          return previousGuidance.size === nextGuidance.size && [...previousGuidance].every(fileId => nextGuidance.has(fileId));
        });
      }
      for (const field of ['inspectedOn', 'mesInspectionCode', 'barcode', 'expectedBarcode', 'conclusion', 'evidence'] as const) {
        if (input[field] !== undefined) Object.assign(facts, { [field]: typeof input[field] === 'string' ? input[field].trim() || null : input[field] });
      }
      if (facts.inspectedOn) incomingCalendarDate(facts.inspectedOn);
      if (!Array.isArray(facts.evidence) || new Set(facts.evidence.map(item => item.kind)).size !== facts.evidence.length || facts.evidence.some(item => !facts.requirements.some(requirement => requirement.kind === item.kind))) fail('SUPPLIER_KEY_MATERIAL_EVIDENCE_INVALID');
      return { facts, status: row.status!, requirementVersion };
    });
  }

  async submitCheck(actor: AdminActor, id: string, input: IncomingVersionDto, traceId: string, key?: string) {
    return this.changeCheck(actor, id, input, traceId, key, KEY_INSPECT, 'SUPPLIER_KEY_MATERIAL_CHECK_SUBMITTED', async (tx, row) => {
      if (!['DRAFT', 'SUPPLEMENT_REQUIRED'].includes(row.status!)) fail('CONCURRENCY_CONFLICT', 409);
      const facts = { ...row.facts };
      if (!facts.inspectedOn || !facts.mesInspectionCode || !facts.barcode || !facts.conclusion) fail('SUPPLIER_KEY_MATERIAL_CHECK_INCOMPLETE', 409);
      if (row.status === 'DRAFT') {
        const [requirement] = await tx.$queryRaw<{ version: number; deleted_at: Date | null }[]>`SELECT version, deleted_at FROM supplier_key_material_requirements
          WHERE id = ${row.requirement_id}::uuid AND owner_organization_id = ${row.owner_organization_id}::uuid FOR SHARE`;
        if (!requirement || !requirement.deleted_at && requirement.version !== row.requirement_version) fail('SUPPLIER_KEY_MATERIAL_REQUIREMENT_CHANGED', 409);
      }
      if (facts.responsibleSqeId) {
        try { await assertReviewer(tx, row.owner_organization_id, facts.responsibleSqeId); }
        catch (error) {
          if (!(error instanceof HttpException) || ![401, 403, 409].includes(error.getStatus())) throw error;
          facts.responsibleSqeId = null;
        }
      }
      return { facts, status: facts.responsibleSqeId ? 'PENDING_REVIEW' : 'AWAITING_ASSIGNMENT' };
    });
  }

  async assignCheck(actor: AdminActor, id: string, input: AssignKeyMaterialCheckDto, traceId: string, key?: string) {
    return this.changeCheck(actor, id, input, traceId, key, KEY_CONFIGURE, 'SUPPLIER_KEY_MATERIAL_CHECK_ASSIGNED', async (tx, row) => {
      if (!['AWAITING_ASSIGNMENT', 'PENDING_REVIEW'].includes(row.status!)) fail('CONCURRENCY_CONFLICT', 409);
      const responsibleSqeId = canonicalUuid(input.responsibleSqeId);
      await assertReviewer(tx, row.owner_organization_id, responsibleSqeId);
      return { facts: { ...row.facts, responsibleSqeId }, status: 'PENDING_REVIEW' };
    });
  }

  async reviewCheck(actor: AdminActor, id: string, input: ReviewKeyMaterialCheckDto, traceId: string, key?: string) {
    return this.changeCheck(actor, id, input, traceId, key, KEY_REVIEW, 'SUPPLIER_KEY_MATERIAL_CHECK_REVIEWED', async (tx, row) => {
      if (row.status !== 'PENDING_REVIEW' || row.facts.responsibleSqeId?.toLowerCase() !== actor.id.toLowerCase()) fail('SUPPLIER_KEY_MATERIAL_REVIEW_DENIED', 403);
      await assertReviewer(tx, row.owner_organization_id, actor.id);
      const readiness = checkReadiness(row.facts);
      if (input.decision === 'CONFIRM' && (readiness.barcodeStatus !== 'MATCH' || readiness.missingEvidence.length)) fail('SUPPLIER_KEY_MATERIAL_CHECK_INCOMPLETE', 409);
      const reviewNote = input.decision === 'SUPPLEMENT' ? text(input.note, 4000) : input.note?.trim() || null;
      return { facts: { ...row.facts, reviewNote }, status: input.decision === 'CONFIRM' ? 'CONFIRMED' : 'SUPPLEMENT_REQUIRED' };
    });
  }

  private async changeCheck(actor: AdminActor, id: string, input: IncomingVersionDto, traceId: string, key: string | undefined, permission: string, action: string,
    change: (tx: AdminTransaction, row: FactRow<CheckFacts>) => Promise<{ facts: CheckFacts; status: string; requirementVersion?: number }>) {
    const organizationId = scope(actor);
    return this.mutations.run({ actor, organizationId, key, traceId, action, payload: { id, ...input }, permission, isolationLevel: 'ReadCommitted' }, async tx => {
      const current = await findFact<CheckFacts>(tx, checkResource, organizationId, id, true);
      assertVersion(current, input.expectedVersion);
      const { facts, status, requirementVersion = current.requirement_version! } = await change(tx, current);
      const ids = [...new Set(facts.evidence.flatMap(item => item.fileIds))];
      if (ids.length) {
        if (permission === KEY_INSPECT) await this.files.assertAttachable(tx, actor, { resourceType: checkResource, resourceId: id }, ids);
        else if (permission === KEY_REVIEW) {
          const available = await this.files.reportEvidenceAvailableIds(tx, actor, { resourceType: checkResource, resourceId: id }, ids);
          if (available.size !== ids.length) fail('SUPPLIER_KEY_MATERIAL_EVIDENCE_INVALID', 409);
        }
      }
      const [row] = await tx.$queryRaw<FactRow<CheckFacts>[]>`UPDATE supplier_key_material_checks SET facts = ${JSON.stringify(facts)}::jsonb,
        status = ${status}, requirement_version = ${requirementVersion}, version = version + 1, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${id}::uuid AND owner_organization_id = ${organizationId}::uuid RETURNING *`;
      return this.record(tx, actor, checkResource, row, traceId, action);
    }, undefined, permission === KEY_REVIEW ? async tx => {
      const row = await findFact<CheckFacts>(tx, checkResource, organizationId, id, true);
      if (row.facts.responsibleSqeId?.toLowerCase() !== actor.id.toLowerCase()) fail('SUPPLIER_KEY_MATERIAL_REVIEW_DENIED', 403);
      await assertReviewer(tx, organizationId, actor.id);
    } : undefined);
  }

  async saveSolderability(actor: AdminActor, input: CreateSolderabilityRecordDto | UpdateSolderabilityRecordDto, traceId: string, key?: string, id?: string) {
    const organizationId = scope(actor, input.organizationId);
    return this.mutations.run({ actor, organizationId, key, traceId, action: 'SUPPLIER_SOLDERABILITY_SAVED', payload: { id, ...input }, permission: KEY_INSPECT, isolationLevel: 'ReadCommitted' }, async tx => {
      const facts: SolderFacts = { profileId: input.profileId, testedOn: incomingCalendarDate(input.testedOn), batch: input.batch?.trim(), conclusion: input.conclusion, observation: input.observation?.trim(), evidenceFileIds: input.evidenceFileIds ?? [] };
      if (facts.profileId) await this.supplierProblems.performanceProfile(tx, organizationId, facts.profileId);
      const row = await this.save(tx, actor, solderResource, organizationId, text(input.materialCode, 100), facts, id, 'expectedVersion' in input ? input.expectedVersion : undefined);
      if (facts.evidenceFileIds?.length) await this.files.assertAttachable(tx, actor, { resourceType: solderResource, resourceId: row.id }, facts.evidenceFileIds);
      return this.record(tx, actor, solderResource, row, traceId, 'SUPPLIER_SOLDERABILITY_SAVED');
    });
  }

  private async save(tx: AdminTransaction, actor: AdminActor, resource: typeof requirementResource | typeof solderResource, organizationId: string, materialCode: string, facts: object, id?: string, expectedVersion?: number) {
    const table = factTable(resource);
    if (id) {
      const row = await findFact<MaterialSnapshot>(tx, resource, organizationId, id, true);
      assertVersion(row, expectedVersion!);
      if (resource === requirementResource && row.material_code !== materialCode) fail('SUPPLIER_KEY_MATERIAL_CODE_IMMUTABLE', 409);
      const materialName = row.material_code === materialCode ? row.facts.materialName ?? null : await requireMaterialName(this.materials, tx, organizationId, materialCode);
      const [updated] = await tx.$queryRaw<FactRow<MaterialSnapshot>[]>(Prisma.sql`UPDATE ${table} SET material_code = ${materialCode}, facts = ${JSON.stringify({ ...facts, materialName })}::jsonb, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ${id}::uuid AND owner_organization_id = ${organizationId}::uuid RETURNING *`);
      return updated;
    }
    const materialName = await requireMaterialName(this.materials, tx, organizationId, materialCode);
    const [created] = await tx.$queryRaw<FactRow<MaterialSnapshot>[]>(Prisma.sql`INSERT INTO ${table} (id, owner_organization_id, material_code, facts, created_by_id) VALUES (${randomUUID()}::uuid, ${organizationId}::uuid, ${materialCode}, ${JSON.stringify({ ...facts, materialName })}::jsonb, ${actor.id}::uuid) RETURNING *`);
    return created;
  }

  private async record(tx: AdminTransaction, actor: AdminActor, resource: FactResource, row: FactRow<MaterialSnapshot>, traceId: string, action: string) {
    const result = this.serialize(resource, row);
    await snapshotFact(tx, resource, row, actor, result);
    await this.audit.record({ organizationId: row.owner_organization_id, actorUserId: actor.id, action, resourceType: resource, resourceId: row.id, outcome: 'SUCCESS', traceId, metadata: { resourceVersion: row.version } }, tx);
    return result;
  }
}
