import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { SessionService } from '../../src/modules/identity/session.service.js';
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
    const firstId = await fixture.issue([fixture.chainSource]);
    const secondId = await fixture.issue([fixture.extra]);
    const { prisma } = fixture;
    const permission = await prisma.permission.findUniqueOrThrow({ where: { code: 'problem-index:read' } });
    await prisma.rolePermission.createMany({ data: [{ roleId: fixture.role.id, permissionId: permission.id }], skipDuplicates: true });
    const oldDeadline = new Date('2026-11-03T00:00:00.000Z');
    const nextDeadline = new Date('2026-11-08T00:00:00.000Z');
    await prisma.$executeRaw`UPDATE customer_eight_d_reports SET document = document || ${JSON.stringify({ title: '客户跟进检索甲', description: '真实描述甲' })}::jsonb,
      analysis_due_at = ${oldDeadline} WHERE problem_id = ${firstId}::uuid`;
    await prisma.$executeRaw`UPDATE customer_eight_d_reports SET document = document || ${JSON.stringify({ title: '客户跟进检索乙', description: '真实描述乙' })}::jsonb,
      analysis_due_at = ${oldDeadline}, analysis_completed_at = ${oldDeadline}, submission_due_at = ${nextDeadline} WHERE problem_id = ${secondId}::uuid`;
    const sessions = app.get(SessionService);
    const session = async (userId: string) => `qms_session=${await sessions.create(userId, prisma, { reauthenticated: true, mfaVerified: true })}`;
    const cookie = await session(fixture.owner.user.id);
    const followup = '/api/v1/problem-index/customer-followup';
    const query = { search: '客户跟进检索', sortBy: 'dueAt', sortDirection: 'asc', pageSize: 1 };
    const first = await request(app.getHttpServer()).get(followup).set('Cookie', cookie).query(query).expect(200);
    expect(first.body).toMatchObject({ total: 2, items: [{ id: firstId, summary: { title: '客户跟进检索甲', description: '真实描述甲' }, stage: 'ANALYSIS', dueAt: oldDeadline.toISOString() }] });
    const second = await request(app.getHttpServer()).get(followup).set('Cookie', cookie).query({ ...query, page: 2 }).expect(200);
    expect(second.body).toMatchObject({ total: 2, items: [{ id: secondId, stage: 'SUBMISSION', dueAt: nextDeadline.toISOString() }] });
    const overdue = await request(app.getHttpServer()).get(followup).set('Cookie', cookie).query({ ...query, overdueAt: '2026-11-05T00:00:00.000Z' }).expect(200);
    expect(overdue.body).toMatchObject({ total: 1, items: [{ id: firstId }] });
    await request(app.getHttpServer()).get(followup).set('Cookie', await session(fixture.ungranted.user.id)).expect(403);
  } finally { await app.close(); }
}, 120_000);
