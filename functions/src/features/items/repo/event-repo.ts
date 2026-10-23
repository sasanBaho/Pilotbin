import { eventDocSchema, type EventDoc } from '@pilotbin/shared';
import type { Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection } from '../../../core/repo';

/**
 * A domain event in the stock change's own transaction (D-083). Created, never overwritten: the
 * ID is deterministic, and a second create of it fails the transaction.
 */
export function createEvent(
  tx: Transaction,
  context: CompanyContext,
  id: string,
  event: EventDoc,
): void {
  const parsed = eventDocSchema.safeParse(event);
  if (!parsed.success) throw new AppError('INTERNAL', 'event_invalid');
  tx.create(companyCollection(context, 'events').doc(id), parsed.data);
}
