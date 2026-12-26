import { HttpException } from '@nestjs/common';

export const MATERIAL_ANALYSIS_PERMISSIONS = { read: 'material-analysis:requests:read', create: 'material-analysis:requests:create', handle: 'material-analysis:requests:handle', assign: 'material-analysis:requests:assign', delete: 'material-analysis:requests:delete' } as const;
export const MATERIAL_ANALYSIS_ACTIVE = ['PENDING', 'IN_ANALYSIS'] as const;
export const MATERIAL_ANALYSIS_STATUSES = [...MATERIAL_ANALYSIS_ACTIVE, 'COMPLETED', 'REJECTED', 'WITHDRAWN', 'TERMINATED'] as const;
export const MATERIAL_ANALYSIS_ACTIONS = ['ASSIGN', 'START', 'REJECT', 'WITHDRAW', 'SUPPLEMENT', 'UPDATE', 'COMPLETE', 'TERMINATE', 'REOPEN', 'DELETE'] as const;
export const MATERIAL_ANALYSIS_CONCLUSIONS = ['CONFIRMED_DEFECT', 'NOT_REPRODUCED', 'NOT_MATERIAL', 'INSUFFICIENT_EVIDENCE'] as const;
export const MATERIAL_ANALYSIS_FILE_TYPES = ['material-analysis-photo', 'material-analysis-record', 'material-analysis-report'] as const;

export type MaterialAnalysisStatus = (typeof MATERIAL_ANALYSIS_STATUSES)[number];
export type MaterialAnalysisAction = (typeof MATERIAL_ANALYSIS_ACTIONS)[number];
export type MaterialAnalysisConclusion = (typeof MATERIAL_ANALYSIS_CONCLUSIONS)[number];
export type MaterialAnalysisFileType = (typeof MATERIAL_ANALYSIS_FILE_TYPES)[number];

const transitions: Partial<Record<MaterialAnalysisStatus, Partial<Record<Exclude<MaterialAnalysisAction, 'DELETE'>, MaterialAnalysisStatus>>>> = {
  PENDING: { ASSIGN: 'PENDING', START: 'IN_ANALYSIS', REJECT: 'REJECTED', WITHDRAW: 'WITHDRAWN', UPDATE: 'PENDING', SUPPLEMENT: 'PENDING' },
  IN_ANALYSIS: { ASSIGN: 'IN_ANALYSIS', SUPPLEMENT: 'IN_ANALYSIS', UPDATE: 'IN_ANALYSIS', COMPLETE: 'COMPLETED', TERMINATE: 'TERMINATED' },
  TERMINATED: { REOPEN: 'IN_ANALYSIS' },
};

type AnalysisAssignment = { status: string; submittedById: string; assigneeUserId: string | null };

export function materialAnalysisActive(status: string) { return status === 'PENDING' || status === 'IN_ANALYSIS'; }

export function canSupplementMaterialAnalysis(row: AnalysisAssignment, userId: string, granted: readonly string[]) {
  return materialAnalysisActive(row.status) && row.submittedById === userId && granted.includes(MATERIAL_ANALYSIS_PERMISSIONS.create);
}

export function canHandleMaterialAnalysis(row: AnalysisAssignment, userId: string, granted: readonly string[]) {
  return materialAnalysisActive(row.status) && row.assigneeUserId === userId && granted.includes(MATERIAL_ANALYSIS_PERMISSIONS.handle);
}

export function hasMaterialAnalysisReopenAccess(row: AnalysisAssignment, userId: string, granted: readonly string[]) {
  return (row.submittedById === userId && granted.includes(MATERIAL_ANALYSIS_PERMISSIONS.create))
    || (row.assigneeUserId === userId && granted.includes(MATERIAL_ANALYSIS_PERMISSIONS.handle));
}

export function analysisError(code: string, status: number, requestNumber?: string): never {
  throw new HttpException({ code, message: code, ...(requestNumber ? { requestNumber } : {}) }, status);
}

export function materialAnalysisTransition(status: MaterialAnalysisStatus, action: Exclude<MaterialAnalysisAction, 'DELETE'>): MaterialAnalysisStatus {
  const next = transitions[status]?.[action];
  if (!next) analysisError('MATERIAL_ANALYSIS_ACTION_UNAVAILABLE', 409);
  return next;
}
