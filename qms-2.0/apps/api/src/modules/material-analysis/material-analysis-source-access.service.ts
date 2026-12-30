import type { SharedMaterialPatch } from '../../common/material-sync.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { HttpException, Injectable } from '@nestjs/common';
import { adminError, type AdminActor, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { AuditLogService } from '../audit-log/audit-log.service.js';
import { CustomerComplaintLedgerService } from '../customer-quality/customer-complaint-ledger.service.js';
import { ProcessDefectLedgerService } from '../process-quality/process-defect-ledger.service.js';
import { IncomingDefectService } from '../supplier-incoming/incoming-defect.service.js';
import { analysisError } from './material-analysis-policy.js';
import { materialAnalysisSourceKey, type MaterialAnalysisSourceAccess, type MaterialAnalysisSourceFacts, type MaterialAnalysisSourceRef } from './material-analysis-source.js';

@Injectable()
export class MaterialAnalysisSourceAccessService implements MaterialAnalysisSourceAccess {
  constructor(
    private readonly process: ProcessDefectLedgerService,
    private readonly customer: CustomerComplaintLedgerService,
    private readonly incoming: IncomingDefectService,
    private readonly audit: AuditLogService,
  ) {}

  async apply(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef, patch: SharedMaterialPatch, number: string, traceId: string) {
    if (ref.domain === 'INCOMING') return this.incoming.applyAnalysisMaterial(tx, actor, ref.id, patch, number, traceId);
    if (!ref.materialId) analysisError('MATERIAL_ANALYSIS_SOURCE_INVALID', 400);
    const service = ref.domain === 'CUSTOMER' ? this.customer : this.process;
    await service.applyAnalysisMaterial(tx, actor, ref.id, ref.materialId, patch, number, traceId);
  }

  async read(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef, lock: boolean): Promise<MaterialAnalysisSourceFacts | null> {
    if (ref.domain === 'CUSTOMER') return this.customer.materialAnalysisFacts(tx, actor, ref.id, ref.materialId, lock);
    const source = await this.confirmableFacts(tx, actor, ref, lock);
    if (!source) return null;
    const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
    const previous = await tx.materialAnalysisSourceCompletion.findUnique({ where: { organizationId_sourceDomain_sourceId: {
      organizationId, sourceDomain: ref.domain, sourceId: ref.id,
    } } });
    return { ...source.facts, analysisCompleted: !!previous && isDeepStrictEqual(previous.basis, source.basis) };
  }

  async readMany(tx: AdminTransaction, actor: AdminActor, refs: readonly MaterialAnalysisSourceRef[]) {
    const unique = [...new Map(refs.map(ref => [materialAnalysisSourceKey(ref), ref])).values()];
    const result = new Map<string, MaterialAnalysisSourceFacts>();
    for (const domain of ['PROCESS', 'CUSTOMER', 'INCOMING'] as const) {
      const selected = unique.filter(ref => ref.domain === domain);
      if (!selected.length) continue;
      try {
        if (domain === 'INCOMING') {
          for (const ref of selected) {
            try {
              const facts = await this.read(tx, actor, ref, false);
              if (facts) result.set(materialAnalysisSourceKey(ref), facts);
            } catch (error) {
              if (!(error instanceof HttpException) || error.getStatus() !== 404) throw error;
            }
          }
          continue;
        }
        if (domain === 'CUSTOMER') {
          for (const [key, facts] of await this.customer.materialAnalysisFactsMany(tx, actor, selected)) result.set(key, facts);
          continue;
        }
        const process = await this.process.materialAnalysisFactsMany(tx, actor, selected);
        const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
        const completions = await tx.materialAnalysisSourceCompletion.findMany({ where: {
          organizationId, sourceDomain: 'PROCESS', sourceId: { in: [...new Set(selected.map(ref => ref.id))] },
        } });
        const completionById = new Map(completions.map(entry => [entry.sourceId, entry.basis]));
        for (const ref of selected) {
          const key = materialAnalysisSourceKey(ref);
          const source = process.get(key);
          if (!source) continue;
          const { analysisProgress, analysisRevision, ...facts } = source;
          result.set(key, { ...facts, analysisCompleted: isDeepStrictEqual(completionById.get(ref.id), { analysisProgress, analysisRevision }) });
        }
      } catch (error) {
        if (!(error instanceof HttpException) || error.getStatus() !== 403) throw error;
      }
    }
    return result;
  }

  async confirm(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef, expectedVersion: number, rawConclusion?: string): Promise<void> {
    if (ref.domain === 'CUSTOMER') analysisError('MATERIAL_ANALYSIS_USE_CUSTOMER_LEDGER', 409);
    await this.authorizeConfirmation(tx, actor, ref);
    const source = await this.confirmableFacts(tx, actor, ref, true);
    if (!source?.facts.eligible) analysisError('MATERIAL_ANALYSIS_SOURCE_NOT_ELIGIBLE', 409);
    await this.authorizeConfirmation(tx, actor, ref);
    if (source.facts.version !== expectedVersion) adminError('CONCURRENCY_CONFLICT', 409);
    const conclusion = rawConclusion?.trim() || ('analysisProgress' in source.basis ? source.basis.analysisProgress : null)?.trim();
    if (!conclusion || conclusion.length > 10_000) analysisError('MATERIAL_ANALYSIS_CONCLUSION_REQUIRED', 400);
    const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
    const key = { organizationId, sourceDomain: ref.domain, sourceId: ref.id };
    const completion = { sourceVersion: expectedVersion, basis: source.basis, conclusion, confirmedById: actor.id, confirmedAt: new Date() };
    await tx.materialAnalysisSourceCompletion.upsert({ where: { organizationId_sourceDomain_sourceId: key },
      create: { ...key, ...completion }, update: completion });
    await this.audit.record({ organizationId, actorUserId: actor.id, action: 'MATERIAL_ANALYSIS_SOURCE_CONFIRMED',
      resourceType: ref.domain === 'PROCESS' ? 'ProcessDefect' : 'supplier-incoming-defect', resourceId: ref.id,
      outcome: 'SUCCESS', traceId: randomUUID(), metadata: { resourceVersion: expectedVersion } }, tx);
  }

  async canConfirm(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef): Promise<boolean> {
    if (ref.domain === 'CUSTOMER') return false;
    try {
      await this.authorizeConfirmation(tx, actor, ref);
      return true;
    } catch (cause) {
      if (cause instanceof HttpException && cause.getStatus() === 403) return false;
      throw cause;
    }
  }

  private authorizeConfirmation(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef) {
    return ref.domain === 'PROCESS' ? this.process.authorizeMaterialAnalysisConfirmation(tx, actor)
      : this.incoming.authorizeMaterialAnalysisConfirmation(tx, actor);
  }

  private async confirmableFacts(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef, lock: boolean) {
    if (ref.domain === 'PROCESS') {
      const result = await this.process.materialAnalysisFacts(tx, actor, ref.id, ref.materialId, lock);
      if (!result) return null;
      const { analysisProgress, analysisRevision, ...facts } = result;
      return { facts, basis: { analysisProgress, analysisRevision } };
    }
    const { analysisRevision, ...facts } = await this.incoming.materialAnalysisFacts(tx, actor, ref.id, lock);
    return { facts, basis: { analysisRevision, materialCode: facts.materialCode, supplierId: facts.supplierId,
      materialBatch: facts.materialBatch, defectDescription: facts.defectDescription, traceCode: facts.traceCode } };
  }
}
