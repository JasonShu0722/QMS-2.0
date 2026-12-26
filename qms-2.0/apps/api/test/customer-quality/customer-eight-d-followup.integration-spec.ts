import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { SessionService } from '../../src/modules/identity/session.service.js';
import { CustomerEightDService } from '../../src/modules/customer-quality/customer-eight-d.service.js';
import { ProblemIndexService } from '../../src/modules/problem-index/problem-index.service.js';
import { domainFixture } from '../common/internal-eight-d-domains.fixture.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) {
  throw new Error('Customer 8D followup requires disposable loopback PostgreSQL.');
}

it('filters and orders authorized customer 8D by effective stage deadlines before paging', async () => {
  const app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  try {
    await app.init();
    const fixture = await domainFixture(app, 'customer-quality');
    const title = '客户跟进检索甲';
    const service = app.get(CustomerEightDService);
    const { problem } = await service.issue(fixture.professional.actor, { ...fixture.input(fixture.matrixSources), issueTitle: title }, randomUUID(), randomUUID());
    const firstId = String(problem.id);
    const secondId = await fixture.issue([fixture.extra]);
    const { prisma } = fixture;
    const permission = await prisma.permission.findUniqueOrThrow({ where: { code: 'problem-index:read' } });
    await prisma.rolePermission.createMany({ data: [{ roleId: fixture.role.id, permissionId: permission.id }], skipDuplicates: true });
    const oldDeadline = new Date('2026-11-03T00:00:00.000Z');
    const nextDeadline = new Date('2026-11-08T00:00:00.000Z');
    await prisma.$executeRaw`UPDATE customer_eight_d_reports SET document = document || ${JSON.stringify({ title: '原报告标题甲', description: '真实描述甲' })}::jsonb,
      analysis_due_at = ${oldDeadline} WHERE problem_id = ${firstId}::uuid`;
    await prisma.$executeRaw`UPDATE customer_eight_d_reports SET issue_title = NULL, document = document || ${JSON.stringify({ description: '客户跟进检索乙' })}::jsonb,
      analysis_due_at = ${oldDeadline}, analysis_completed_at = ${oldDeadline}, submission_due_at = ${nextDeadline} WHERE problem_id = ${secondId}::uuid`;
    const sessions = app.get(SessionService);
    const session = async (userId: string) => `qms_session=${await sessions.create(userId, prisma, { reauthenticated: true, mfaVerified: true })}`;
    const cookie = await session(fixture.owner.user.id);
    const defaultTitle = 'Original unanalysed customer fact';
    for (const [id, expectedTitle] of [[firstId, title], [secondId, defaultTitle]]) {
      const workspace = await request(app.getHttpServer()).get(`/api/v1/problem-index/${id}/workspace`).set('Cookie', cookie).expect(200);
      expect(workspace.body.problem.summary.title).toBe(expectedTitle);
      expect(workspace.body.domain.summary.title).toBe(expectedTitle);
      const report = await request(app.getHttpServer()).get(`/api/v1/customer-quality/eight-d/${id}/report`).set('Cookie', cookie).expect(200);
      expect(report.body.snapshot.issueTitle).toBe(expectedTitle);
    }
    const followup = '/api/v1/problem-index/customer-followup';
    const query = { search: '客户跟进检索', sortBy: 'dueAt', sortDirection: 'asc', pageSize: 1 };
    const first = await request(app.getHttpServer()).get(followup).set('Cookie', cookie).query(query).expect(200);
    expect(first.body).toMatchObject({ total: 2, items: [{ id: firstId, summary: { title: '客户跟进检索甲', description: '真实描述甲' }, stage: 'ANALYSIS', dueAt: oldDeadline.toISOString() }] });
    const second = await request(app.getHttpServer()).get(followup).set('Cookie', cookie).query({ ...query, page: 2 }).expect(200);
    expect(second.body).toMatchObject({ total: 2, items: [{ id: secondId, summary: { title: defaultTitle }, stage: 'SUBMISSION', dueAt: nextDeadline.toISOString() }] });
    const overdue = await request(app.getHttpServer()).get(followup).set('Cookie', cookie).query({ ...query, overdueAt: '2026-11-05T00:00:00.000Z' }).expect(200);
    expect(overdue.body).toMatchObject({ total: 1, items: [{ id: firstId }] });
    await request(app.getHttpServer()).get(followup).set('Cookie', await session(fixture.ungranted.user.id)).expect(403);

    const board = '/api/v1/problem-index';
    const ownerName = '客诉简报负责人';
    await prisma.user.update({ where: { id: fixture.owner.user.id }, data: { fullName: ownerName } });
    const problems = app.get(ProblemIndexService);
    const assignedBrief = await prisma.$transaction(tx => problems.createForDomainSourceIssue(tx, { organizationId: fixture.org.id,
      domainCode: 'customer-quality', problemType: 'CUSTOMER_COMPLAINT', sourceType: 'customer-complaint', sourceId: fixture.chainSource.sourceId,
      severity: 'LOW', ownerId: fixture.owner.user.id, createdById: fixture.professional.user.id }));
    const emptyBrief = await prisma.$transaction(tx => problems.createForDomainSourceIssue(tx, { organizationId: fixture.org.id,
      domainCode: 'customer-quality', problemType: 'CUSTOMER_COMPLAINT', sourceType: 'customer-complaint', sourceId: fixture.extra.sourceId,
      severity: 'LOW', createdById: fixture.professional.user.id }));
    const briefs = { responseForm: 'BRIEF', domainCode: 'customer-quality' };
    const ownerField = { key: 'ownerName', label: '负责人', value: ownerName };
    const briefList = await request(app.getHttpServer()).get(board).query(briefs).set('Cookie', cookie).expect(200);
    expect(briefList.body.items).toEqual(expect.arrayContaining([expect.objectContaining({ id: assignedBrief.id,
      summary: expect.objectContaining({ fields: expect.arrayContaining([ownerField]) }) })]));
    for (const [filter, id] of [[{ operator: 'CONTAINS', value: '简报负责人' }, assignedBrief.id], [{ operator: 'EMPTY' }, emptyBrief.id]] as const) {
      const result = await request(app.getHttpServer()).get(board).query({ ...briefs, filters: JSON.stringify({ logic: 'ALL', items: [{ field: 'ownerName', ...filter }] }) })
        .set('Cookie', cookie).expect(200);
      expect(result.body).toMatchObject({ total: 1, items: [{ id }] });
    }
    const boardFilters = { logic: 'ALL', items: [
      { field: 'domainCode', operator: 'EQ', value: 'customer-quality' },
      { field: 'responsibleSectionName', operator: 'CONTAINS', value: fixture.section.name },
    ] };
    const boardResult = await request(app.getHttpServer()).get(board).query({ search: title, filters: JSON.stringify(boardFilters), pageSize: 1 }).set('Cookie', cookie).expect(200);
    expect(boardResult.body).toMatchObject({ total: 1, items: [{ id: firstId, summary: { title, fields: expect.arrayContaining([
      expect.objectContaining({ key: 'responsibleSectionName', value: fixture.section.name }),
      expect.objectContaining({ key: 'stage', value: '分析阶段' }),
    ]) } }] });
    await prisma.rolePermission.deleteMany({ where: { roleId: fixture.role.id, permission: { code: 'customer-quality:issues:read' } } });
    const forbiddenBoard = await request(app.getHttpServer()).get(board).query({ search: title, filters: JSON.stringify(boardFilters) }).set('Cookie', cookie).expect(200);
    expect(forbiddenBoard.body).toMatchObject({ total: 0, items: [] });
    const reportRead = await prisma.permission.findUniqueOrThrow({ where: { code: 'customer-quality:issues:read' } });
    await prisma.rolePermission.create({ data: { roleId: fixture.role.id, permissionId: reportRead.id } });

    const reportPath = `/api/v1/customer-quality/eight-d/${secondId}/report`;
    const saved = (await request(app.getHttpServer()).get(reportPath).set('Cookie', cookie).expect(200)).body.snapshot;
    const revisionId = randomUUID();
    const primarySourceId = randomUUID();
    const pinnedTitle = '关闭时采用的新主来源';
    const { issueTitle: _oldTitle, ...facts } = saved;
    const snapshot = { ...facts, approval: { status: 'APPROVED' }, primarySourceId, sources: [{
      sourceDomain: 'customer-quality', sourceType: 'customer-complaint', sourceId: primarySourceId, sourceVersion: 1,
      sourceSnapshot: { normalized: { defectDescription: pinnedTitle } },
    }] };
    await prisma.$executeRaw`INSERT INTO customer_eight_d_revisions (id, organization_id, problem_id, content_version, snapshot)
      VALUES (${revisionId}::uuid, ${fixture.org.id}::uuid, ${secondId}::uuid, ${saved.contentVersion}, ${JSON.stringify(snapshot)}::jsonb)`;
    await prisma.$executeRaw`UPDATE customer_eight_d_reports SET closed_revision_id = ${revisionId}::uuid WHERE problem_id = ${secondId}::uuid`;
    const current = await request(app.getHttpServer()).get(reportPath).set('Cookie', cookie).expect(200);
    expect(current.body.snapshot.issueTitle).toBe(pinnedTitle);
    const approved = await request(app.getHttpServer()).get(reportPath).query({ view: 'APPROVED' }).set('Cookie', cookie).expect(200);
    expect(approved.body.snapshot.issueTitle).toBe(pinnedTitle);
    const closedList = await request(app.getHttpServer()).get(followup).query({ search: pinnedTitle }).set('Cookie', cookie).expect(200);
    expect(closedList.body.items).toMatchObject([{ id: secondId, summary: { title: pinnedTitle } }]);
  } finally { await app.close(); }
}, 120_000);
