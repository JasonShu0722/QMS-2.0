import { Injectable, type OnModuleInit } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { assertProblemWorkflowScope } from '../../common/problem-workflow/problem-workflow-access.js';
import { assertAdminAccess, type AdminTransaction } from '../../common/security/admin-mutation.service.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { FileResourceAccess, type FileActor, type FileResourceAction, type FileResourceRef } from '../file-management/file-resource-access.js';
import { analysisError, MATERIAL_ANALYSIS_FILE_TYPES, MATERIAL_ANALYSIS_PERMISSIONS, type MaterialAnalysisFileType } from './material-analysis-policy.js';
import { lockMaterialAnalysis } from './material-analysis.service.js';

const fields = { 'material-analysis-photo': 'photoFileIds', 'material-analysis-record': 'recordFileIds', 'material-analysis-report': 'reportFileIds' } as const;

@Injectable()
export class MaterialAnalysisFileAdapter implements OnModuleInit {
  constructor(private readonly files: FileResourceAccess) {}

  onModuleInit() {
    for (const resourceType of MATERIAL_ANALYSIS_FILE_TYPES) {
      this.files.register({ resourceType, authorizeAndLock: (tx, actor, resource, action) => this.authorizeAndLock(tx, actor, resource, action, resourceType) });
    }
  }

  private async authorizeAndLock(tx: AdminTransaction, actor: FileActor, resource: FileResourceRef, action: FileResourceAction, resourceType: MaterialAnalysisFileType) {
    if (resource.resourceType !== resourceType || !isUUID(resource.resourceId) || actor.accountType !== 'INTERNAL') analysisError('FILE_RESOURCE_DENIED', 403);
    await assertActiveAuthentication(tx, actor);
    const target = await tx.materialAnalysis.findUnique({ where: { id: resource.resourceId }, select: { organizationId: true } });
    if (!target) analysisError('FILE_RESOURCE_DENIED', 403);
    const { organizationId } = target;
    await assertProblemWorkflowScope(tx, { ...actor, scopeOrganizationId: organizationId }, organizationId);
    const permissions = MATERIAL_ANALYSIS_PERMISSIONS;
    const granted = await assertAdminAccess(tx, actor, organizationId, permissions.read);
    const row = await lockMaterialAnalysis(tx, organizationId, resource.resourceId, action === 'read');
    const field = fields[resourceType];
    const stored = row.details && typeof row.details === 'object' && !Array.isArray(row.details) ? row.details[field] : undefined;
    const attached = Array.isArray(stored) ? stored.filter((value): value is string => typeof value === 'string') : [];
    const canHandle = granted.includes(permissions.handle) && row.assigneeUserId === actor.id && row.status === 'IN_ANALYSIS';
    const canUploadInitialPhoto = resourceType === 'material-analysis-photo' && granted.includes(permissions.create)
      && row.submittedById === actor.id && row.status === 'PENDING' && action !== 'attach';
    if (action !== 'read' && !canHandle && !canUploadInitialPhoto) analysisError('FILE_RESOURCE_DENIED', 403);
    const restrictRead = action === 'read' && !canHandle && !canUploadInitialPhoto;
    return { organizationId, version: row.version, ...(restrictRead ? { readableFileIds: attached } : {}),
      ...(action === 'delete' ? { requiredEvidenceRows: [{ path: field, fileIds: attached }] } : {}) };
  }
}
