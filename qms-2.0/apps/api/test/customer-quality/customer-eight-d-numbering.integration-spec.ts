import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { CustomerEightDService } from '../../src/modules/customer-quality/customer-eight-d.service.js';
import { domainFixture } from '../common/internal-eight-d-domains.fixture.js';
import { isDisposableLoopbackPostgres } from '../disposable-postgres.js';

if (process.env.QMS_DISPOSABLE_TEST_DB !== 'true' || !isDisposableLoopbackPostgres(process.env.DATABASE_URL)) {
  throw new Error('Customer 8D numbering requires disposable loopback PostgreSQL.');
}

it('allocates customer classifications in one series, selects the confirmed source, and replays its original number', async () => {
  const app = (await Test.createTestingModule({ imports: [AppModule] }).compile()).createNestApplication();
  try {
    await app.init();
    const fixture = await domainFixture(app, 'customer-quality');
    const service = app.get(CustomerEightDService);
    const actor = fixture.professional.actor;
    const customer = await fixture.prisma.customerQualityCustomer.create({ data: {
      organizationId: fixture.org.id, code: randomUUID(), name: 'Numbering customer', active: true, createdById: actor.id, updatedById: actor.id,
    } });
    const source = async (complaintType: 'ZERO_KM' | 'AFTER_SALES', stage: 'MASS_PRODUCTION' | 'NEW_PRODUCT' | 'DISCONTINUED') => {
      const componentCode = randomUUID();
      const project = await fixture.mappings.createProject(actor, fixture.org.id, { code: componentCode, name: stage, stage }, randomUUID(), randomUUID());
      await fixture.mappings.createMapping(actor, fixture.org.id, { componentCode, projectRecordId: project.id, productCategory: 'controller' }, randomUUID(), randomUUID());
      const row = await fixture.customer.create(actor, {
        customerId: customer.id, fields: { componentCode, complaintType, defectDescription: stage, quantity: 1, occurredOn: '2026-12-08' },
      }, randomUUID(), randomUUID());
      return { sourceId: row.id, expectedVersion: row.version, factId: row.id, projectId: project.id, projectVersion: project.version };
    };
    const massZero = await source('ZERO_KM', 'MASS_PRODUCTION');
    const newAfter = await source('AFTER_SALES', 'NEW_PRODUCT');
    const mixed = fixture.input([massZero, newAfter]);
    await expect(service.issue(actor, mixed, randomUUID(), randomUUID())).rejects.toMatchObject({ response: { code: 'CUSTOMER_EIGHT_D_PRIMARY_SOURCE_REQUIRED' } });
    expect(await service.previewSources(actor, { sources: mixed.sources })).toMatchObject([{ numberClassification: 'CQ0' }, { numberClassification: 'DQ1' }]);
    const key = randomUUID();
    await expect(service.issue(actor, { ...mixed, primarySourceId: newAfter.sourceId }, randomUUID(), randomUUID()))
      .rejects.toMatchObject({ response: { code: 'PROCESS_EIGHT_D_TITLE_REQUIRED' } });
    const confirmed = { ...mixed, primarySourceId: newAfter.sourceId, issueTitle: '  联合分析同类客诉  ' };
    const configureIssue = (version: number, positionId: string) => fixture.prisma.$executeRaw`
      INSERT INTO problem_workflow_configuration_revisions (organization_id, scope, version, stages, updated_by_id)
      VALUES (${fixture.org.id}::uuid, 'CUSTOMER_EIGHT_D', ${version}, ${JSON.stringify({ ISSUE: [positionId] })}::jsonb, ${actor.id}::uuid)`;
    await configureIssue(1, fixture.owner.assignment.positionId);
    await expect(service.issue(actor, confirmed, randomUUID(), key)).rejects.toMatchObject({ response: { code: 'FEATURE_PERMISSION_DENIED' } });
    await configureIssue(2, fixture.professional.assignment.positionId);
    const issued = await service.issue(actor, confirmed, randomUUID(), key);
    expect(issued.problem).toMatchObject({ sourceId: newAfter.sourceId, reportNumber: expect.stringMatching(/^ZX8D-DQ1-\d{4}-001$/) });
    expect((await service.read(fixture.owner.actor, String(issued.problem.id))).sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceId: massZero.sourceId, primary: false }), expect.objectContaining({ sourceId: newAfter.sourceId, primary: true }),
    ]));
    await expect(service.issue(actor, confirmed, randomUUID(), key)).resolves.toMatchObject({ replayed: true, problem: issued.problem });
    await expect(service.issue(actor, { ...confirmed, issueTitle: '同一请求改标题' }, randomUUID(), key)).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_REPLAY' } });
    await expect(service.issue(actor, { ...confirmed, primarySourceId: massZero.sourceId }, randomUUID(), key)).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_REPLAY' } });
    for (const [kind, stage, classification, sequence] of [
      ['ZERO_KM', 'MASS_PRODUCTION', 'CQ0', '002'], ['AFTER_SALES', 'MASS_PRODUCTION', 'CQ1', '003'], ['ZERO_KM', 'NEW_PRODUCT', 'DQ0', '004'],
      ['ZERO_KM', 'DISCONTINUED', 'CQ0', '005'], ['AFTER_SALES', 'DISCONTINUED', 'CQ1', '006'],
    ] as const) {
      const row = await source(kind, stage);
      const result = await service.issue(actor, fixture.input([row]), randomUUID(), randomUUID());
      expect(result.problem.reportNumber).toMatch(new RegExp(`^ZX8D-${classification}-\\d{4}-${sequence}$`));
      expect(await fixture.prisma.$queryRaw`SELECT issue_title FROM customer_eight_d_reports WHERE problem_id = ${result.problem.id}::uuid`)
        .toEqual([{ issue_title: stage }]);
    }
    const retired = await source('AFTER_SALES', 'NEW_PRODUCT');
    await fixture.mappings.updateProject(actor, fixture.org.id, retired.projectId,
      { expectedVersion: retired.projectVersion, stage: 'DISCONTINUED' }, randomUUID(), randomUUID());
    const latest = await service.issue(actor, fixture.input([retired]), randomUUID(), randomUUID());
    expect(latest.problem.reportNumber).toMatch(/^ZX8D-CQ1-\d{4}-007$/);
    await fixture.mappings.updateProject(actor, fixture.org.id, newAfter.projectId,
      { expectedVersion: newAfter.projectVersion, stage: 'DISCONTINUED' }, randomUUID(), randomUUID());
    await expect(service.issue(actor, confirmed, randomUUID(), key)).resolves.toMatchObject({ replayed: true, problem: issued.problem });
  } finally { await app.close(); }
}, 120_000);
