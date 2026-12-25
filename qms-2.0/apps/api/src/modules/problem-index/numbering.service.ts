import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';

const DEFAULT_PATTERN = '{CODE}-{YYMM}-{SEQ3}';
const MAX_SEQUENCE = 999n;
const CODE_PATTERN = /^[A-Z][A-Z0-9_-]{0,63}$/;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

interface NumberRuleVersion {
  id: string;
  version: number;
  pattern: string;
}

interface NumberingClient {
  $transaction<T>(work: (tx: NumberingClient) => Promise<T>): Promise<T>;
  $queryRaw<T = unknown>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
  numberRuleVersion: {
    findFirst(args: { where: Record<string, unknown>; orderBy: Record<string, unknown> }): Promise<NumberRuleVersion | null>;
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
    create(args: { data: Record<string, unknown> }): Promise<NumberRuleVersion>;
  };
}

export interface PublishRuleVersionInput {
  organizationId: string;
  ruleCode: string;
  pattern?: string;
  createdById?: string;
}

export interface AllocateReportNumberInput {
  organizationId: string;
  ruleCode: string;
  classificationCode: string;
  ruleVersionId?: string;
  at?: Date;
  createdById?: string;
}

export interface AllocateProcessEightDReportNumberInput {
  organizationId: string;
  boardCode: '0' | '1';
  at?: Date;
  createdById?: string;
}

const EIGHT_D_SEQUENCE_RULE = {
  PQ0: 'PROCESS_EIGHT_D', PQ1: 'PROCESS_EIGHT_D',
  CQ0: 'CUSTOMER_EIGHT_D', CQ1: 'CUSTOMER_EIGHT_D',
  DQ0: 'CUSTOMER_EIGHT_D', DQ1: 'CUSTOMER_EIGHT_D',
  IQ0: 'INCOMING_EIGHT_D', IQ1: 'INCOMING_EIGHT_D',
} as const;

export type EightDNumberClassification = keyof typeof EIGHT_D_SEQUENCE_RULE;

export interface AllocatedReportNumber {
  reportNumber: string;
  ruleVersionId: string;
  ruleVersion: number;
  sequence: number;
}

@Injectable()
export class NumberingService {
  constructor(@Inject(PrismaService) private readonly prisma: NumberingClient | PrismaService) {}

  async publishRuleVersion(input: PublishRuleVersionInput): Promise<NumberRuleVersion> {
    this.assertCode(input.ruleCode, 'NUMBER_RULE_CODE_INVALID');
    const pattern = input.pattern ?? DEFAULT_PATTERN;
    this.assertPattern(pattern);

    const client = this.prisma as NumberingClient;
    return client.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(
          hashtextextended(${`${input.organizationId}:${input.ruleCode}`}, 0)
        )
      `;
      const previous = await tx.numberRuleVersion.findFirst({
        where: { organizationId: input.organizationId, ruleCode: input.ruleCode },
        orderBy: { version: 'desc' },
      });
      const version = (previous?.version ?? 0) + 1;
      await tx.numberRuleVersion.updateMany({
        where: { organizationId: input.organizationId, ruleCode: input.ruleCode },
        data: { active: false },
      });
      return tx.numberRuleVersion.create({
        data: {
          id: randomUUID(),
          organizationId: input.organizationId,
          ruleCode: input.ruleCode,
          version,
          pattern,
          active: true,
          createdById: input.createdById ?? null,
          updatedById: input.createdById ?? null,
        },
      });
    });
  }

  async allocateReportNumber(
    tx: NumberingClient,
    input: AllocateReportNumberInput,
  ): Promise<AllocatedReportNumber> {
    this.assertCode(input.ruleCode, 'NUMBER_RULE_CODE_INVALID');
    this.assertCode(input.classificationCode, 'NUMBER_CLASSIFICATION_INVALID');
    const period = this.formatPeriod(input.at ?? new Date());
    const rule = input.ruleVersionId
      ? await tx.numberRuleVersion.findFirst({
        where: {
          id: input.ruleVersionId,
          organizationId: input.organizationId,
          ruleCode: input.ruleCode,
        },
        orderBy: { version: 'desc' },
      })
      : await tx.numberRuleVersion.findFirst({
        where: { organizationId: input.organizationId, ruleCode: input.ruleCode, active: true },
        orderBy: { version: 'desc' },
      });
    if (!rule) throw new Error('NUMBER_RULE_NOT_FOUND');
    this.assertPattern(rule.pattern);
    const sequence = await this.allocateSequence(tx, input, `${input.classificationCode}:${period}`);
    return {
      reportNumber: this.render(rule.pattern, input.classificationCode, period, sequence),
      ruleVersionId: rule.id,
      ruleVersion: rule.version,
      sequence,
    };
  }

  async allocateProcessEightDReportNumber(
    tx: Pick<NumberingClient, '$queryRaw'>,
    { organizationId, boardCode, at = new Date(), createdById }: AllocateProcessEightDReportNumberInput,
  ): Promise<{ reportNumber: string; sequence: number }> {
    if (boardCode !== '0' && boardCode !== '1') throw new Error('NUMBER_CLASSIFICATION_INVALID');
    return this.allocateEightDReportNumber(tx, { organizationId, classification: `PQ${boardCode}`, at, createdById });
  }

  async allocateEightDReportNumber(
    tx: Pick<NumberingClient, '$queryRaw'>,
    { organizationId, classification, at = new Date(), createdById }: {
      organizationId: string; classification: EightDNumberClassification; at?: Date; createdById?: string;
    },
  ): Promise<{ reportNumber: string; sequence: number }> {
    if (!Object.hasOwn(EIGHT_D_SEQUENCE_RULE, classification)) throw new Error('NUMBER_CLASSIFICATION_INVALID');
    const period = this.formatPeriod(new Date(at.getTime() + BEIJING_OFFSET_MS));
    const sequence = await this.allocateSequence(tx, { organizationId, ruleCode: EIGHT_D_SEQUENCE_RULE[classification], createdById }, period);
    return {
      reportNumber: this.render(DEFAULT_PATTERN, `ZX8D-${classification}`, period, sequence),
      sequence,
    };
  }

  assertImmutable(original: string, candidate: string): void {
    if (original !== candidate) throw new Error('NUMBER_IMMUTABLE');
  }

  async allocateAnnualBusinessNumber(tx: Pick<NumberingClient, '$queryRaw'>, { organizationId, classification, at = new Date(), createdById }: {
    organizationId: string; classification: 'RMA' | 'MFA'; at?: Date; createdById?: string;
  }) {
    const year = new Date(at.getTime() + BEIJING_OFFSET_MS).getUTCFullYear();
    const ruleCode = classification === 'RMA' ? 'CUSTOMER_RMA' : 'MATERIAL_MFA';
    const sequence = await this.allocateSequence(tx, { organizationId, ruleCode, createdById }, String(year), 9999n);
    return { number: `ZX-${classification}-${year}${String(sequence).padStart(4, '0')}`, year, sequence };
  }

  private async allocateSequence(
    tx: Pick<NumberingClient, '$queryRaw'>,
    input: Pick<AllocateReportNumberInput, 'organizationId' | 'ruleCode' | 'createdById'>,
    scopeKey: string,
    maximum = MAX_SEQUENCE,
  ): Promise<number> {
    const rows = await tx.$queryRaw<Array<{ allocated: bigint }>>`
      INSERT INTO number_sequences
        (id, organization_id, rule_code, scope_key, next_value, version, created_by_id, updated_by_id, created_at, updated_at)
      VALUES
        (${randomUUID()}::uuid, ${input.organizationId}::uuid, ${input.ruleCode}, ${scopeKey}, 2, 1,
         ${input.createdById ?? null}::uuid, ${input.createdById ?? null}::uuid, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT (organization_id, rule_code, scope_key)
      DO UPDATE SET next_value = number_sequences.next_value + 1,
                    version = number_sequences.version + 1,
                    updated_by_id = EXCLUDED.updated_by_id,
                    updated_at = CURRENT_TIMESTAMP
      WHERE number_sequences.next_value <= ${maximum}
      RETURNING next_value - 1 AS allocated
    `;
    if (rows.length !== 1) throw new Error('NUMBER_SEQUENCE_EXHAUSTED');
    const sequence = Number(rows[0].allocated);
    if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > Number(maximum)) {
      throw new Error('NUMBER_SEQUENCE_EXHAUSTED');
    }
    return sequence;
  }

  private formatPeriod(at: Date): string {
    return `${String(at.getUTCFullYear()).slice(-2)}${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  private assertCode(value: string, code: string): void {
    if (!CODE_PATTERN.test(value)) throw new Error(code);
  }

  private assertPattern(pattern: string): void {
    if (!pattern.includes('{CODE}') || !pattern.includes('{YYMM}') || !pattern.includes('{SEQ3}')) {
      throw new Error('NUMBER_PATTERN_INVALID');
    }
  }

  private render(pattern: string, code: string, period: string, sequence: number): string {
    return pattern
      .replaceAll('{CODE}', code)
      .replaceAll('{YYMM}', period)
      .replaceAll('{SEQ3}', String(sequence).padStart(3, '0'));
  }
}
