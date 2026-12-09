import { randomUUID } from 'node:crypto';
import type { AdminActor } from '../../src/common/security/admin-mutation.service.js';
import type { CustomerComplaintLedgerService } from '../../src/modules/customer-quality/customer-complaint-ledger.service.js';
import type { ComplaintFields } from '../../src/modules/customer-quality/customer-complaint-ledger.types.js';

export async function importLedgerComplaint(ledger: CustomerComplaintLedgerService, actor: AdminActor, fields: ComplaintFields, customerId?: string | null) {
  const result = await ledger.commit(actor, { mode: 'CONTINUE', rows: [{ rowNumber: 1, action: 'ADD', fields, customerId }] }, randomUUID(), randomUUID());
  const item = result.items[0]!;
  if (!item.record) throw new Error(`Unable to import complaint fixture: ${item.errorCode ?? item.outcome}`);
  return item.record;
}
