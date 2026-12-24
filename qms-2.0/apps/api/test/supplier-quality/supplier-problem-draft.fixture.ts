import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../../src/database/prisma.service.js';
import type { Prisma } from '../../src/generated/prisma/client.js';

type DraftFacts = Pick<Prisma.SupplierQualityProblemUncheckedCreateInput,
  'profileId' | 'title' | 'materialCode' | 'defectDescription' | 'defectQuantity' | 'severity' | 'responseForm' | 'replyMode' | 'internalResponderId'>;

export function seedSupplierProblemDraft(database: PrismaService, createdById: string, facts: DraftFacts, fromIncoming = false) {
  return database.$transaction(async transaction => {
    const profile = await transaction.supplierBusinessProfile.findUniqueOrThrow({ where: { id: facts.profileId } });
    const record = await transaction.supplierQualityProblem.create({ data: { ...facts, createdById,
      ownerOrganizationId: profile.ownerOrganizationId, supplierOrganizationId: profile.supplierOrganizationId } });
    if (fromIncoming) {
      const inspectionId = randomUUID();
      await transaction.$executeRaw`INSERT INTO supplier_incoming_inspections (id, owner_organization_id, profile_id, supplier_organization_id,
        supplier_business_code, supplier_name, material_code, incoming_batch, received_quantity, sampled_quantity, conclusion, status,
        inspector_id, source_system, source_snapshot, inspected_at, created_by_id)
      VALUES (${inspectionId}::uuid, ${profile.ownerOrganizationId}::uuid, ${profile.id}::uuid, ${profile.supplierOrganizationId}::uuid,
        ${profile.businessCode}, ${profile.displayName}, ${facts.materialCode}, ${inspectionId}, 100, 10, 'NG', 'COMPLETED',
        ${createdById}::uuid, 'MANUAL', '{}'::jsonb, CURRENT_TIMESTAMP, ${createdById}::uuid)`;
      await transaction.$executeRaw`INSERT INTO supplier_incoming_problem_links (id, owner_organization_id, inspection_id,
        problem_id, conclusion_snapshot, source_snapshot, created_by_id)
      VALUES (${randomUUID()}::uuid, ${profile.ownerOrganizationId}::uuid, ${inspectionId}::uuid, ${record.id}::uuid, 'NG',
        '{"inspection":{"version":1},"items":[]}'::jsonb, ${createdById}::uuid)`;
    }
    return record;
  });
}
