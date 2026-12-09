import { randomUUID } from 'node:crypto';
import { jest } from '@jest/globals';
import { lockIncomingBatch as lockRows } from '../../src/modules/supplier-incoming/incoming-facts.store.js';
import type { AdminTransaction } from '../../src/common/security/admin-mutation.service.js';

describe('incoming bulk targets', () => {
  const first = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';
  const organizationId = randomUUID();

  it('locks the complete batch in stable order and rejects an obsolete version', async () => {
    const query = jest.fn().mockResolvedValue([{ id: first, version: 2 }, { id: second, version: 4 }]);
    const transaction = { $queryRaw: query } as unknown as AdminTransaction;
    await expect(lockRows(transaction, 'supplier-incoming-defect', organizationId, [
      { id: second, expectedVersion: 4 }, { id: first, expectedVersion: 1 },
    ])).rejects.toMatchObject({ response: { code: 'CONCURRENCY_CONFLICT' } });
    expect(query.mock.calls[0][0].sql).toMatch(/ORDER BY id FOR UPDATE/);
  });

  it('rejects duplicate IDs before locking any rows', async () => {
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const query = jest.fn();
    const transaction = { $queryRaw: query } as unknown as AdminTransaction;
    await expect(lockRows(transaction, 'supplier-incoming-defect', organizationId, [
      { id, expectedVersion: 1 }, { id: id.toUpperCase(), expectedVersion: 1 },
    ])).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
    expect(query).not.toHaveBeenCalled();
  });
});
