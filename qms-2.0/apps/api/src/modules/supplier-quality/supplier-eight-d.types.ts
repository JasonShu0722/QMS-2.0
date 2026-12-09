import type { Prisma, ProblemIndex, SupplierQualityProblem, SupplierResponseDraft, WorkflowInstance, WorkflowNode } from '../../generated/prisma/client.js';
import type { WorkflowActor } from '../workflow/workflow-access-policy.js';
import type { ManagementResponsibilitiesDto } from '../organization/organization-responsibility.dto.js';
import type { SupplierDeadlineStage } from './supplier-eight-d-deadline.policy.js';
import type { ProblemStatus } from '../problem-index/problem.types.js';
import type { ProcessFollowupStage } from '../problem-index/problem-index.dto.js';

export type SupplierEightDActor = WorkflowActor & { scopeOrganizationId?: string };

export interface IncomingFollowupQuery {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: ProblemStatus;
  stage?: ProcessFollowupStage;
  responsibleSqeId?: string;
  dueFrom?: string;
  dueTo?: string;
}

export interface IncomingIssueReceipt {
  id: string;
  problemIndexId: string;
  reportNumber: string;
}

export interface SupplierEightDIncomingIssueInput {
  organizationId: string;
  defectId: string;
  sourceVersion: number;
  profileId: string;
  materialCode: string;
  materialCategory: 'STRUCTURE' | 'ELECTRONIC';
  defectDescription: string;
  defectQuantity: number;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  responsibleSqeId: string;
  professionalUserId: string;
  analysisDueAt: Date;
  issuerId?: string;
  issueTitle?: string;
  recurrence?: 'RECURRENCE' | 'NOT_RECURRENCE';
  reason?: string;
  traceId: string;
}
export interface SupplierEightDControl {
  supplierProblemId: string;
  organizationId: string;
  problemIndexId: string;
  sqeUserId: string;
  sqeAssignmentId: string;
  responsibleSectionDepartmentId: string;
  incomingSourceId: string | null;
  professionalUserId: string | null;
  collaboratorUserIds: string[];
  rowVersion: number;
  analysisDueAt: Date | null;
  analysisCompletedAt: Date | null;
  submissionDueAt: Date | null;
  closureDueAt: Date | null;
  submittedRevisionId: string | null;
  approvedRevisionId: string | null;
  approvedSnapshot: Prisma.JsonValue | null;
  closedAt: Date | null;
}
export interface SupplierEightDRecord {
  supplier: SupplierQualityProblem & { responseDraft: SupplierResponseDraft | null };
  control: SupplierEightDControl;
  problem: ProblemIndex;
  instance: WorkflowInstance;
  node: WorkflowNode;
}

export interface SupplierEightDDisclosureContext {
  organizationId: string;
  supplierProblemId: string;
  problemId: string;
  profileId: string;
  supplierOrganizationId: string | null;
  rowVersion: number;
  contentVersion: number;
  instanceVersion: number;
  releasedToSupplierAt: Date | null;
  publicFacts: {
    title: string;
    materialCode: string;
    materialCategory?: string;
    defectDescription: string;
    defectQuantity: number;
    severity: string;
    reportNumber: string;
  };
}

export interface SupplierEightDDeadlineContext {
  organizationId: string;
  supplierProblemId: string;
  problemId: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  stage: SupplierDeadlineStage;
  originalDueAt: Date;
  rowVersion: number;
  contentVersion: number;
  instanceVersion: number;
  sqeUserId: string;
  incomingReviewerId?: string;
  sqeAssignmentId: string;
  responsibleSectionDepartmentId: string;
  sqeFingerprint: string;
  management: ManagementResponsibilitiesDto | null;
}
