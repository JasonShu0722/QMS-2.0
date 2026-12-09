import { isUUID } from 'class-validator';
import type { ProcessEightDReportSourceDto } from '../process-quality/process-eight-d-report.dto.js';
import type { Prisma } from '../../generated/prisma/client.js';

export async function isInternalIncomingFollowup(tx: Prisma.TransactionClient, organizationId: string, problemId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ found: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM supplier_eight_d_controls control
    JOIN supplier_quality_problems supplier ON supplier.owner_organization_id = control.organization_id
      AND supplier.id = control.supplier_problem_id AND supplier.problem_index_id = control.problem_index_id
    WHERE control.organization_id = ${organizationId}::uuid AND control.problem_index_id = ${problemId}::uuid
      AND control.incoming_source_id IS NOT NULL AND supplier.reply_mode = 'INTERNAL' AND supplier.response_form = 'EIGHT_D'
  ) AS found`;
  return row?.found === true;
}

export async function hasPendingIncomingFollowupApproval(tx: Prisma.TransactionClient, organizationId: string, supplierProblemId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ pending: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM supplier_eight_d_deadline_requests
    WHERE organization_id = ${organizationId}::uuid AND supplier_problem_id = ${supplierProblemId}::uuid AND status IN ('MANAGER_PENDING', 'QUALITY_PENDING')
  ) AS pending`;
  return row?.pending === true;
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export async function readIncomingReportSources(tx: Prisma.TransactionClient, organizationId: string, supplierProblemId: string): Promise<ProcessEightDReportSourceDto[]> {
  const [defect] = await tx.$queryRaw<{ id: string; version: number; snapshot: Prisma.JsonValue; recurrence: string | null; reason: string | null }[]>`SELECT revision.resource_id AS id, revision.version, revision.snapshot,
      control.incoming_recurrence AS recurrence, control.incoming_recurrence_reason AS reason
    FROM supplier_eight_d_controls control JOIN supplier_incoming_fact_revisions revision
      ON revision.owner_organization_id = control.organization_id AND revision.resource_type = 'supplier-incoming-defect'
      AND revision.resource_id = control.incoming_source_id AND revision.version = control.incoming_source_version
    WHERE control.organization_id = ${organizationId}::uuid AND control.supplier_problem_id = ${supplierProblemId}::uuid`;
  if (defect) {
    const facts = object(defect.snapshot), origin = object(facts.source), originFacts = object(origin.snapshot);
    const defectSource: ProcessEightDReportSourceDto = { sourceId: defect.id, sourceVersion: defect.version, sourceDomain: 'supplier-incoming',
      sourceType: 'supplier-incoming-defect', sourceSnapshot: { batchCode: facts.incomingBatch, traceCode: facts.reelCode ?? facts.oaNumber,
        materialCode: facts.materialCode, materialName: facts.materialName, supplierName: facts.supplierName, description: facts.defectDescription,
        defectQuantity: facts.defectQuantity, recurrence: defect.recurrence, recurrenceReason: defect.reason, evidenceFileIds: fileIds(facts.evidenceFileIds) } };
    if (typeof origin.id !== 'string' || !isUUID(origin.id) || typeof origin.version !== 'number' || !['IQC', 'KEY_MATERIAL_CHECK'].includes(String(origin.type))) return [defectSource];
    const evidence = fileIds(origin.evidenceFileIds);
    return [defectSource, { sourceId: origin.id, sourceVersion: origin.version, sourceDomain: 'supplier-incoming',
      sourceType: origin.type === 'IQC' ? 'supplier-incoming' : 'supplier-key-material-check',
      sourceSnapshot: origin.type === 'IQC' ? inspectionFacts(originFacts, evidence) : keyMaterialFacts(originFacts, evidence) }];
  }
  const [legacy] = await tx.$queryRaw<{ id: string; snapshot: Prisma.JsonValue; fileIds: string[] }[]>`SELECT link.inspection_id AS id, link.source_snapshot AS snapshot,
    ARRAY(SELECT photo.file_id::text FROM supplier_incoming_photos photo WHERE photo.inspection_id = link.inspection_id
      AND photo.created_at <= link.created_at ORDER BY photo.file_id) AS "fileIds"
    FROM supplier_incoming_problem_links link WHERE link.owner_organization_id = ${organizationId}::uuid AND link.problem_id = ${supplierProblemId}::uuid`;
  if (!legacy) return [];
  const snapshot = object(legacy.snapshot), inspection = object(snapshot.inspection);
  if (typeof inspection.version !== 'number') return [];
  return [{ sourceId: legacy.id, sourceVersion: inspection.version, sourceDomain: 'supplier-incoming', sourceType: 'supplier-incoming',
    sourceSnapshot: inspectionFacts({ ...inspection, items: snapshot.items }, fileIds(snapshot.evidenceFileIds ?? legacy.fileIds)) }];
}

function keyMaterialFacts(facts: Record<string, unknown>, evidenceFileIds: string[]) {
  const requirements = Array.isArray(facts.requirements) ? facts.requirements.map(object) : [];
  const evidence = Array.isArray(facts.evidence) ? facts.evidence.map(object) : [];
  const kinds = [...new Set([...requirements, ...evidence].map(item => item.kind).filter(kind => typeof kind === 'string'))];
  return { ...inspectionFacts(facts, evidenceFileIds), occurredAt: facts.inspectedOn, requirementVersion: facts.requirementVersion,
    inspectionItems: kinds.map(kind => ({ name: kind, parameters: requirements.find(item => item.kind === kind)?.parameters,
      measuredValue: evidence.filter(item => item.kind === kind && typeof item.observation === 'string').map(item => item.observation).join('；') || undefined })) };
}

function inspectionFacts(facts: Record<string, unknown>, evidenceFileIds: string[]) {
  return { batchCode: facts.incoming_batch ?? facts.incomingBatch, traceCode: facts.external_record_key ?? facts.externalRecordKey ?? facts.mesInspectionCode ?? facts.barcode,
    occurredAt: facts.inspected_at ?? facts.inspectedAt, materialCode: facts.material_code ?? facts.materialCode,
    materialName: object(facts.source_snapshot).materialName ?? facts.materialName, supplierName: facts.supplier_name ?? facts.supplierName, conclusion: facts.conclusion,
    evidenceFileIds, inspectionItems: (Array.isArray(facts.items) ? facts.items : []).map(value => {
      const item = object(value);
      return { name: item.name ?? item.item_name, measuredValue: item.measuredValue ?? item.measured_value, result: item.result };
    }) };
}

export function incomingSourceEvidence(sources: ProcessEightDReportSourceDto[]) {
  return sources.filter(source => source.sourceDomain === 'supplier-incoming' && ['supplier-incoming', 'supplier-incoming-defect', 'supplier-key-material-check'].includes(source.sourceType))
    .flatMap(source => fileIds(source.sourceSnapshot.evidenceFileIds).map(id => ({ id, resourceType: source.sourceType, resourceId: source.sourceId })));
}

function fileIds(value: unknown): string[] {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && isUUID(id)))] : [];
}
