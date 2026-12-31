import type { SharedMaterialPatch } from '../../common/material-sync.js';
import type { AdminActor, AdminTransaction } from '../../common/security/admin-mutation.service.js';

export const MATERIAL_ANALYSIS_SOURCES = ['PROCESS', 'CUSTOMER', 'INCOMING'] as const;
export type MaterialAnalysisSourceDomain = (typeof MATERIAL_ANALYSIS_SOURCES)[number];

export interface MaterialAnalysisSourceRef {
  domain: MaterialAnalysisSourceDomain;
  id: string;
  materialId?: string;
}

export interface MaterialAnalysisSourceFacts {
  version: number;
  eligible: boolean;
  analysisCompleted: boolean;
  sourceLabel: string;
  materialCode: string | null;
  materialName: string | null;
  materialAvailable?: boolean;
  materialBatch: string | null;
  supplierId: string | null;
  supplierName: string | null;
  manufacturer?: string | null;
  responsibleSqeId: string | null;
  defectDescription: string | null;
  traceCode?: string | null;
  productCode?: string | null;
  pcbaNumber?: string | null; pcbaNumbers?: string[]; pcbaMaterialIds?: string[]; pcbaMaterialCodes?: string[]; pcbaConfirmed?: boolean;
  operationSector?: string | null; failurePosition?: string | null; failureQuantity?: number | null;
  analysisUserName?: string | null; notes?: string | null;
}

export interface MaterialAnalysisSourceAccess {
  apply?(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef, patch: SharedMaterialPatch, number: string, traceId: string): Promise<void>;
  read(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef, lock: boolean): Promise<MaterialAnalysisSourceFacts | null>;
  readMany(tx: AdminTransaction, actor: AdminActor, refs: readonly MaterialAnalysisSourceRef[]): Promise<Map<string, MaterialAnalysisSourceFacts>>;
  canConfirm?(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef): Promise<boolean>;
  confirm(tx: AdminTransaction, actor: AdminActor, ref: MaterialAnalysisSourceRef, expectedVersion: number, conclusion?: string): Promise<void>;
}

export const materialAnalysisSourceKey = ({ domain, id, materialId }: MaterialAnalysisSourceRef) => [domain, id, materialId ?? ''].join(':');

export const MATERIAL_ANALYSIS_SOURCE_ACCESS = Symbol('MATERIAL_ANALYSIS_SOURCE_ACCESS');

export const MATERIAL_ANALYSIS_PATH = 'api/v1/material-analysis';
