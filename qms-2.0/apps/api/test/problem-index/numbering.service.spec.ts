import { jest } from '@jest/globals';
import { NumberingService } from '../../src/modules/problem-index/numbering.service.js';

describe('NumberingService', () => {
  it.each([['RMA', 'CUSTOMER_RMA'], ['MFA', 'MATERIAL_MFA']] as const)('allocates %s in a separate Beijing-year scope', async (classification, ruleCode) => {
    const service = new NumberingService({} as never);
    const tx = { $queryRaw: jest.fn().mockResolvedValue([{ allocated: 1001n }]) };
    await expect(service.allocateAnnualBusinessNumber(tx as never, {
      organizationId: 'org-1', classification, at: new Date('2026-12-31T16:00:00.000Z'),
    })).resolves.toEqual({ number: 'ZX-' + classification + '-20271001', year: 2027, sequence: 1001 });
    expect(tx.$queryRaw).toHaveBeenCalledWith(expect.any(Array), expect.any(String), 'org-1', ruleCode, '2027', null, null, 9999n);
  });

  it('allocates a stable classification, YYMM and three-digit sequence', async () => {
    const service = new NumberingService({} as never);
    const tx = {
      numberRuleVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'rule-1',
          version: 1,
          pattern: '{CODE}-{YYMM}-{SEQ3}',
        }),
      },
      $queryRaw: jest.fn().mockResolvedValue([{ allocated: 7n }]),
    };

    await expect(service.allocateReportNumber(tx as never, {
      organizationId: 'org-1',
      ruleCode: 'PROBLEM',
      classificationCode: 'QA',
      at: new Date('2026-09-18T00:00:00.000Z'),
    })).resolves.toEqual({
      reportNumber: 'QA-2609-007',
      ruleVersionId: 'rule-1',
      ruleVersion: 1,
      sequence: 7,
    });
  });

  it('rejects an invalid classification code and an exhausted sequence', async () => {
    const service = new NumberingService({} as never);
    await expect(service.allocateReportNumber({} as never, {
      organizationId: 'org-1', ruleCode: 'PROBLEM', classificationCode: 'bad',
    })).rejects.toThrow('NUMBER_CLASSIFICATION_INVALID');

    const tx = {
      numberRuleVersion: { findFirst: jest.fn().mockResolvedValue({ id: 'rule-1', version: 1, pattern: '{CODE}-{YYMM}-{SEQ3}' }) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    await expect(service.allocateReportNumber(tx as never, {
      organizationId: 'org-1', ruleCode: 'PROBLEM', classificationCode: 'QA',
    })).rejects.toThrow('NUMBER_SEQUENCE_EXHAUSTED');
  });

  it('allocates a process 8D number without looking up a rule version', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const tx = {
      numberRuleVersion: { findFirst },
      $queryRaw: jest.fn().mockResolvedValue([{ allocated: 7n }]),
    };
    const service = new NumberingService({} as never);

    await expect(service.allocateProcessEightDReportNumber(tx as never, {
      organizationId: 'org-1', boardCode: '0', at: new Date('2026-11-25T00:00:00.000Z'),
    })).resolves.toEqual({ reportNumber: 'ZX8D-PQ0-2611-007', sequence: 7 });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('keeps a generated number immutable', () => {
    const service = new NumberingService({} as never);
    expect(() => service.assertImmutable('QA-2609-001', 'QA-2609-001')).not.toThrow();
    expect(() => service.assertImmutable('QA-2609-001', 'QA-2609-002')).toThrow('NUMBER_IMMUTABLE');
  });

  it.each([
    ['CQ0', 'CUSTOMER_EIGHT_D'], ['CQ1', 'CUSTOMER_EIGHT_D'],
    ['DQ0', 'CUSTOMER_EIGHT_D'], ['DQ1', 'CUSTOMER_EIGHT_D'],
    ['IQ0', 'INCOMING_EIGHT_D'], ['IQ1', 'INCOMING_EIGHT_D'],
  ] as const)('uses the business sequence and Beijing issue month for %s', async (classification, rule) => {
    const service = new NumberingService({} as never);
    const tx = { $queryRaw: jest.fn().mockResolvedValue([{ allocated: 7n }]) };

    await expect(service.allocateEightDReportNumber(tx as never, {
      organizationId: 'org-1', classification, at: new Date('2026-11-30T16:00:00.000Z'),
    })).resolves.toEqual({ reportNumber: `ZX8D-${classification}-2612-007`, sequence: 7 });
    expect(tx.$queryRaw).toHaveBeenCalledWith(expect.any(Array), expect.any(String), 'org-1', rule, '2612', null, null, 999n);
  });

  it('scopes an explicit rule version to the requested organization and rule code', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    const tx = {
      numberRuleVersion: { findFirst },
      $queryRaw: jest.fn(),
    };
    const service = new NumberingService({} as never);

    await expect(service.allocateReportNumber(tx as never, {
      organizationId: 'org-2',
      ruleCode: 'PROBLEM',
      classificationCode: 'QA',
      ruleVersionId: 'rule-1',
    })).rejects.toThrow('NUMBER_RULE_NOT_FOUND');
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'rule-1', organizationId: 'org-2', ruleCode: 'PROBLEM' },
    }));
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('takes a transaction advisory lock before publishing a rule version', async () => {
    const tx = {
      numberRuleVersion: {
        findFirst: jest.fn().mockResolvedValue(null),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockResolvedValue({ id: 'rule-1', version: 1, pattern: '{CODE}-{YYMM}-{SEQ3}' }),
      },
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const service = new NumberingService({
      $transaction: jest.fn(async (work: (client: typeof tx) => Promise<unknown>) => work(tx)),
    } as never);

    await service.publishRuleVersion({ organizationId: 'org-1', ruleCode: 'PROBLEM' });
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  });
});
