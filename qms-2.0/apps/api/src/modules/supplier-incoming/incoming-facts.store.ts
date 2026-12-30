import { Prisma } from '../../generated/prisma/client.js';
import { assertAdminAccess, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { lockProblemWorkflow, readProblemWorkflowRevision } from '../../common/problem-workflow/problem-workflow-access.js';
import { effectivePositionAssignmentWhere } from '../../common/security/effective-role-grants.js';
import type { MaterialMasterService } from '../material-master/material-master.service.js';
import type { AuditLogService } from '../audit-log/audit-log.service.js';
import type { IncomingBatchTargetDto } from './supplier-incoming.dto.js';
import { fail } from './supplier-incoming.rules.js';

export const DEFECT_READ = 'supplier-incoming:defects:read';
export const DEFECT_WRITE = 'supplier-incoming:defects:write';
export const KEY_READ = 'supplier-incoming:key-materials:read';
export const KEY_CONFIGURE = 'supplier-incoming:key-materials:configure';
export const KEY_INSPECT = 'supplier-incoming:key-materials:inspect';
export const KEY_REVIEW = 'supplier-incoming:key-materials:review';

export async function hasIssuedInspectionProblem(tx: AdminTransaction, organizationId: string, inspectionId: string) {
  const [linked] = await tx.$queryRaw<{ id: string }[]>`
    SELECT defect.id FROM supplier_incoming_defects AS defect
    LEFT JOIN supplier_key_material_checks AS material_check ON defect.source_type = 'KEY_MATERIAL_CHECK'
      AND material_check.id = defect.source_id AND material_check.owner_organization_id = defect.owner_organization_id
    WHERE defect.owner_organization_id = ${organizationId}::uuid AND defect.problem_id IS NOT NULL
      AND ((defect.source_type = 'IQC' AND defect.source_id = ${inspectionId}::uuid) OR material_check.inspection_id = ${inspectionId}::uuid)
    LIMIT 1`;
  return Boolean(linked);
}

export async function requireMaterialName(materials: MaterialMasterService, tx: AdminTransaction, organizationId: string, code: string) {
  const material = await materials.findActiveByCode(tx, organizationId, code);
  if (!material) fail('SUPPLIER_INCOMING_MATERIAL_NOT_FOUND', 409);
  return material.materialName;
}

export const factTables = {
  'supplier-incoming-defect': 'supplier_incoming_defects',
  'supplier-key-material-requirement': 'supplier_key_material_requirements',
  'supplier-key-material-check': 'supplier_key_material_checks',
  'supplier-solderability': 'supplier_solderability_records',
} as const;
export type FactResource = keyof typeof factTables;
export type FactRow<F extends object = Record<string, unknown>> = {
  id: string; owner_organization_id: string; facts: F; version: number; created_at: Date; updated_at: Date;
  status?: string; material_code?: string; inspection_id?: string | null; requirement_id?: string; requirement_version?: number;
  problem_id?: string | null; legacy_problem_id?: string | null; submitted_at?: Date | null;
};

export function scope(actor: AdminActor, organizationId?: string) {
  if (actor.accountType !== 'INTERNAL') fail('ORGANIZATION_SCOPE_DENIED', 403);
  return organizationId ?? actor.scopeOrganizationId ?? actor.organizationId;
}

export function factTable(resource: FactResource) { return Prisma.raw(factTables[resource]); }

type BatchResource = FactResource | 'supplier-incoming';
const batchTable = (resource: BatchResource) => resource === 'supplier-incoming' ? Prisma.sql`supplier_incoming_inspections` : factTable(resource);

export async function lockIncomingBatch<Row extends { id: string; version: number }>(tx: AdminTransaction, resource: BatchResource, organizationId: string, items: IncomingBatchTargetDto[]) {
  const versions = new Map(items.map(item => [item.id.toLowerCase(), item.expectedVersion]));
  if (!items.length || items.length > 100 || versions.size !== items.length) fail('VALIDATION_FAILED');
  const rows = await tx.$queryRaw<Row[]>(Prisma.sql`SELECT * FROM ${batchTable(resource)}
    WHERE owner_organization_id = ${organizationId}::uuid AND id IN (${Prisma.join([...versions.keys()].map(id => Prisma.sql`${id}::uuid`))})
      AND deleted_at IS NULL ORDER BY id FOR UPDATE`);
  if (rows.length !== items.length) fail(resource === 'supplier-incoming' ? 'SUPPLIER_INCOMING_NOT_FOUND' : 'SUPPLIER_INCOMING_FACT_NOT_FOUND', 404);
  if (rows.some(row => versions.get(row.id) !== row.version)) fail('CONCURRENCY_CONFLICT', 409);
  return rows;
}

export async function deleteIncomingBatch(tx: AdminTransaction, audit: AuditLogService, actor: AdminActor, resource: BatchResource, organizationId: string, items: IncomingBatchTargetDto[], traceId: string) {
  const rows = await lockIncomingBatch(tx, resource, organizationId, items);
  const deletedIds = rows.map(row => row.id);
  await tx.$executeRaw(Prisma.sql`UPDATE ${batchTable(resource)} SET deleted_at = CURRENT_TIMESTAMP
    WHERE owner_organization_id = ${organizationId}::uuid AND id IN (${Prisma.join(deletedIds.map(id => Prisma.sql`${id}::uuid`))})`);
  for (const row of rows) await audit.record({ organizationId, actorUserId: actor.id, action: 'SUPPLIER_INCOMING_RECORD_DELETED',
    resourceType: resource === 'supplier-incoming' ? 'SupplierIncomingInspection' : resource, resourceId: row.id, outcome: 'SUCCESS', traceId,
    metadata: { resourceVersion: row.version } }, tx);
  return { deletedIds };
}

export async function findFact<F extends object>(tx: AdminTransaction, resource: FactResource, organizationId: string, id: string, lock = false) {
  const rows = await tx.$queryRaw<FactRow<F>[]>(Prisma.sql`SELECT * FROM ${factTable(resource)} WHERE id = ${id}::uuid AND owner_organization_id = ${organizationId}::uuid AND deleted_at IS NULL ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`);
  if (!rows[0]) fail('SUPPLIER_INCOMING_FACT_NOT_FOUND', 404);
  return rows[0];
}

export function assertVersion(row: FactRow<object>, version: number) {
  if (row.version !== version) fail('CONCURRENCY_CONFLICT', 409);
}

export async function factPage<F extends object>(tx: AdminTransaction, resource: FactResource, organizationId: string, query: { page: number; pageSize: number }, filters: Prisma.Sql[]) {
  const where = Prisma.join([Prisma.sql`owner_organization_id = ${organizationId}::uuid AND deleted_at IS NULL`, ...filters], ' AND ');
  const rows = await tx.$queryRaw<FactRow<F>[]>(Prisma.sql`SELECT * FROM ${factTable(resource)} WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`);
  const [{ count }] = await tx.$queryRaw<{ count: bigint }[]>(Prisma.sql`SELECT count(*)::bigint AS count FROM ${factTable(resource)} WHERE ${where}`);
  return { rows, page: query.page, pageSize: query.pageSize, total: Number(count) };
}

export async function snapshotFact(tx: AdminTransaction, resource: BatchResource, row: Pick<FactRow, 'id' | 'owner_organization_id' | 'version'>, actor: AdminActor, snapshot: object) {
  await tx.$executeRaw`INSERT INTO supplier_incoming_fact_revisions (resource_type, resource_id, owner_organization_id, version, snapshot, actor_id)
    VALUES (${resource}, ${row.id}::uuid, ${row.owner_organization_id}::uuid, ${row.version}, ${JSON.stringify(snapshot)}::jsonb, ${actor.id}::uuid)`;
}

export function factIdentity(row: FactRow<object>) {
  return { id: row.id, organizationId: row.owner_organization_id, version: row.version, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}

export async function incomingSqeAssignment(tx: AdminTransaction, organizationId: string): Promise<Prisma.UserPositionWhereInput> {
  await lockProblemWorkflow(tx, organizationId, 'BUSINESS_PEOPLE', true);
  const configured = (await readProblemWorkflowRevision(tx, organizationId, 'BUSINESS_PEOPLE')).stages.SQE ?? [];
  return { organizationId, ...(configured.length ? { positionId: { in: configured } } : {}),
    AND: [effectivePositionAssignmentWhere(), { position: { departmentId: { not: null } } }] };
}

export async function assertReviewer(tx: AdminTransaction, organizationId: string, userId: string) {
  const appointment = await tx.userPosition.findFirst({ where: {
    ...effectivePositionAssignmentWhere(), organizationId, userId,
    user: { organizationId, accountType: 'INTERNAL', status: 'ACTIVE', deletedAt: null, configurationRequired: false },
  }, select: { id: true } });
  if (!appointment) fail('SUPPLIER_INCOMING_REVIEWER_INVALID', 409);
  await assertAdminAccess(tx, { id: userId, organizationId, accountType: 'INTERNAL', sessionId: '' }, organizationId, [KEY_READ, KEY_REVIEW]);
}
