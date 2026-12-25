import { HttpException } from '@nestjs/common';

export const MATERIAL_ANALYSIS_PERMISSIONS = { read: 'material-analysis:requests:read', create: 'material-analysis:requests:create', handle: 'material-analysis:requests:handle' } as const;
export const MATERIAL_ANALYSIS_ACTIVE = ['PENDING', 'IN_ANALYSIS'] as const;
export const MATERIAL_ANALYSIS_STATUSES = [...MATERIAL_ANALYSIS_ACTIVE, 'COMPLETED', 'REJECTED', 'WITHDRAWN', 'TERMINATED'] as const;
export const MATERIAL_ANALYSIS_ACTIONS = ['CLAIM', 'ACCEPT', 'REJECT', 'WITHDRAW', 'UPDATE', 'COMPLETE', 'TERMINATE'] as const;
export const MATERIAL_ANALYSIS_CONCLUSIONS = ['CONFIRMED_DEFECT', 'NOT_REPRODUCED', 'NOT_MATERIAL', 'INSUFFICIENT_EVIDENCE'] as const;
export const MATERIAL_ANALYSIS_FILE_TYPES = ['material-analysis-photo', 'material-analysis-record', 'material-analysis-report'] as const;

export type MaterialAnalysisStatus = (typeof MATERIAL_ANALYSIS_STATUSES)[number];
export type MaterialAnalysisAction = (typeof MATERIAL_ANALYSIS_ACTIONS)[number];
export type MaterialAnalysisConclusion = (typeof MATERIAL_ANALYSIS_CONCLUSIONS)[number];
export type MaterialAnalysisFileType = (typeof MATERIAL_ANALYSIS_FILE_TYPES)[number];

const transitions: Partial<Record<MaterialAnalysisStatus, Partial<Record<MaterialAnalysisAction, MaterialAnalysisStatus>>>> = {
  PENDING: { CLAIM: 'PENDING', ACCEPT: 'IN_ANALYSIS', REJECT: 'REJECTED', WITHDRAW: 'WITHDRAWN' },
  IN_ANALYSIS: { UPDATE: 'IN_ANALYSIS', COMPLETE: 'COMPLETED', TERMINATE: 'TERMINATED' },
};

export function analysisError(code: string, status: number): never {
  throw new HttpException({ code, message: code }, status);
}

export function materialAnalysisTransition(status: MaterialAnalysisStatus, action: MaterialAnalysisAction): MaterialAnalysisStatus {
  const next = transitions[status]?.[action];
  if (!next) analysisError('MATERIAL_ANALYSIS_ACTION_UNAVAILABLE', 409);
  return next;
}
