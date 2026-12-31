import { completedFileResourceIds } from '../../src/modules/file-management/file-resource-access.js';
import type { Prisma } from '../../src/generated/prisma/client.js';
import { validateSync } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CustomerLedgerCreateDto } from '../../src/modules/customer-quality/customer-complaint-ledger.dto.js';
import { CustomerLedgerMaintenanceUpdateDto } from '../../src/modules/customer-quality/customer-ledger-maintenance.dto.js';
import { complaintProgress, complaintPcbaNumbers, resolveMaterialPcba, validateAnalysisOpening } from '../../src/modules/customer-quality/customer-failure-analysis.js';
const person = '4b9b9d44-9345-4473-a1ed-254b9ee2111a';
const options = { whitelist: true, forbidNonWhitelisted: true };
describe('customer ledger registration and progress', () => {
  it('checks completed and undeleted analysis attachments within the specified organization in one query', async () => {
    let where: Prisma.FileObjectWhereInput | undefined;
    const tx = { fileObject: { findMany: async (query: Prisma.FileObjectFindManyArgs) => { where = query.where; return [{ resourceId: 'R1' }]; } } } as unknown as Prisma.TransactionClient;
    expect(await completedFileResourceIds(tx, 'org', 'CustomerComplaintFailureAnalysis', ['R1', 'R2'])).toEqual(new Set(['R1']));
    expect(where).toMatchObject({ organizationId: 'org', resourceType: 'CustomerComplaintFailureAnalysis', resourceId: { in: ['R1', 'R2'] },
      deletedAt: null, status: { not: 'DELETED' }, objectVersionId: { not: null } });
  });
  it('accepts the return and FAE fields, validates the new material fields', () => {
    expect(validateSync(plainToInstance(CustomerLedgerCreateDto, { fields: {}, returnRequired: true, courierNumber: 'YT1', faOpen: true,
      analysisUserId: person, analysisDueOn: '2026-12-31', followerUserId: person, qualityEngineerId: person }), options)).toHaveLength(0);
    const material = { pcbaNumber: 'A', materialCode: 'M', materialBatch: 'B', failureQuantity: 1, responsibleSqeId: person };
    const fields = { stage: 'ANALYSIS', expectedVersion: 1, pcbaNumbers: ['A'], materials: [material] };
    expect(validateSync(plainToInstance(CustomerLedgerMaintenanceUpdateDto, fields), options)).toHaveLength(0);
    expect(validateSync(plainToInstance(CustomerLedgerMaintenanceUpdateDto, { ...fields, materials: [{ ...material, failureQuantity: 0 }] }), options)).toHaveLength(1);
  });
  it('keeps closure facts, infers historical returns and applies receipt before analysis', () => {
    const row = { ledger_status: 'FOLLOWING', ledger_maintenance: { faOpen: true, analysisStatus: 'COMPLETED' }, courier_number: 'YY1' };
    expect(complaintProgress({ ...row, ledger_status: 'CLOSED' })).toBe('CLOSED');
    expect(complaintProgress(row)).toBe('RETURNING');
    expect(complaintProgress({ ...row, received_on: '2026-12-27' })).toBe('COMPLETED');
    expect(complaintProgress({ ...row, ledger_maintenance: { returnRequired: false, faOpen: true } })).toBe('ANALYSING');
    expect(complaintProgress({ ...row, ledger_maintenance: { returnRequired: false, faOpen: false } })).toBe('FOLLOW_UP');
    expect(complaintProgress({})).toBe('FOLLOW_UP');
  });
  it('requires both FAE and a real due date on opening', () => {
    expect(() => validateAnalysisOpening({})).toThrow();
    expect(() => validateAnalysisOpening({ analysisUserId: person, analysisDueOn: '2026-02-29' })).toThrow();
    expect(() => validateAnalysisOpening({ analysisUserId: person, analysisDueOn: '2026-12-29' })).not.toThrow();
  });
  it('keeps a historical PCBA as one choice and requires a choice on new materials only', () => {
    expect(complaintPcbaNumbers({ pcbaNumber: 'A' })).toEqual(['A']);
    expect(complaintPcbaNumbers({ pcbaNumber: 'A', pcbaNumbers: [] })).toEqual([]);
    expect(resolveMaterialPcba([], undefined, true)).toBeNull();
    expect(resolveMaterialPcba(['A'], undefined, true)).toBe('A');
    expect(resolveMaterialPcba(['A'], undefined, false)).toBeNull();
    expect(() => resolveMaterialPcba(['A', 'B'], null, true)).toThrow();
    expect(() => resolveMaterialPcba(['A'], 'B', false)).toThrow();
  });
});
