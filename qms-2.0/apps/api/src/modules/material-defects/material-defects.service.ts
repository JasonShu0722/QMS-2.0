import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { adminError, assertAdminAccess, type AdminActor } from '../../common/security/admin-mutation.service.js';
import { assertActiveAuthentication } from '../../common/security/session-security.js';
import { ProblemDomainRegistry } from '../problem-index/problem-domain-registry.js';
import { MATERIAL_DEFECT_READ, materialDefectSources, type MaterialDefectEightDItemDto,
  type MaterialDefectLedgerItemDto, type MaterialDefectQueryDto } from './material-defects.dto.js';
import { sourcePermissions, sourceReadModel } from './material-defect-source.read-model.js';
import { parseMaterialDefectFilters } from './material-defects-filters.js';
import { eightDPageQuery, ledgerPageQuery } from './material-defects.read-model.js';

@Injectable()
export class MaterialDefectsService {
  constructor(private readonly prisma: PrismaService, private readonly registry: ProblemDomainRegistry) {}

  ledger(actor: AdminActor, query: MaterialDefectQueryDto) {
    return this.read<MaterialDefectLedgerItemDto>(actor, query, 'ledger');
  }

  eightD(actor: AdminActor, query: MaterialDefectQueryDto) {
    return this.read<MaterialDefectEightDItemDto>(actor, query, 'eight-d');
  }

  private read<Row>(actor: AdminActor, query: MaterialDefectQueryDto, view: 'ledger' | 'eight-d') {
    const organizationId = actor.scopeOrganizationId ?? actor.organizationId;
    if (actor.accountType !== 'INTERNAL' || query.organizationId && query.organizationId !== organizationId) adminError('ORGANIZATION_SCOPE_DENIED', 403);
    const group = parseMaterialDefectFilters(query.filters, view);
    return this.prisma.$transaction(async tx => {
      await assertActiveAuthentication(tx, actor);
      const granted = await assertAdminAccess(tx, actor, organizationId, MATERIAL_DEFECT_READ);
      const grantedSources = materialDefectSources.filter(source => granted.includes(sourcePermissions[source]) && (!query.source || query.source === source));
      if (view === 'eight-d' && !granted.includes('problem-index:read')) adminError('FEATURE_PERMISSION_DENIED', 403);
      if (!grantedSources.length) return { items: [] as Row[], total: 0, page: query.page, pageSize: query.pageSize };
      const sourceRows = sourceReadModel(organizationId, grantedSources, granted.includes('supplier-quality:profiles:read'));
      const problemRows = granted.includes('problem-index:read') ? this.registry.visibility(actor, organizationId, 'EIGHT_D') : undefined;
      const canReadProjects = granted.includes('new-product-quality:projects:read');
      const sql = view === 'ledger' ? ledgerPageQuery(organizationId, sourceRows, problemRows, query, group, canReadProjects)
        : eightDPageQuery(organizationId, sourceRows, problemRows!, query, group, this.registry, actor, canReadProjects);
      const [result] = await tx.$queryRaw<{ items: Row[]; total: number }[]>(sql);
      return { ...result!, page: query.page, pageSize: query.pageSize };
    }, { isolationLevel: 'RepeatableRead' });
  }
}
