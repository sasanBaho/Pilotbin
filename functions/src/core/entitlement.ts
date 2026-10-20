import {
  classAllowed,
  resolveAccessMode,
  subscriptionDocSchema,
  systemClock,
  type Clock,
  type OperationClass,
} from '@pilotbin/shared';
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from './company-context';
import { AppError } from './errors';
import { companyCollection } from './repo';

type ReadDoc = (ref: DocumentReference) => Promise<DocumentSnapshot>;

/**
 * Entitlement check for a company-scoped operation (ARCHITECTURE §7.2–7.3, D-059). The access
 * mode is resolved from companies/{cid}/billing/subscription and the current time — never from
 * the request or the company's `accessMode` hint. `account` operations run in every mode.
 * A missing or malformed subscription fails closed (INTERNAL; the reason is logged only).
 */
export async function assertEntitlement(
  context: CompanyContext,
  operationClass: OperationClass,
  options: { read?: ReadDoc; clock?: Clock } = {},
): Promise<void> {
  if (operationClass === 'account') return;
  const read = options.read ?? ((ref: DocumentReference) => ref.get());
  const snapshot = await read(companyCollection(context, 'billing').doc('subscription'));
  const parsed = subscriptionDocSchema.safeParse(snapshot.exists ? snapshot.data() : undefined);
  if (!parsed.success) throw new AppError('INTERNAL', 'subscription_unavailable');
  const sub = parsed.data;
  const mode = resolveAccessMode(
    {
      status: sub.status,
      trialEndsAtMs: sub.trialEndsAt.toMillis(),
      currentPeriodEndMs: sub.currentPeriodEnd?.toMillis(),
      graceEndsAtMs: sub.graceEndsAt?.toMillis(),
    },
    (options.clock ?? systemClock).now().getTime(),
  );
  if (!classAllowed(operationClass, mode)) {
    throw new AppError(
      mode === 'blocked' ? 'ENTITLEMENT_BLOCKED' : 'ENTITLEMENT_READ_ONLY',
      `access_${mode}`,
    );
  }
}

/** The same check inside a write transaction, so a trial ending mid-request cannot slip through. */
export function reverifyEntitlementInTransaction(
  tx: Transaction,
  context: CompanyContext,
  operationClass: OperationClass,
  clock?: Clock,
): Promise<void> {
  return assertEntitlement(context, operationClass, {
    read: (ref) => tx.get(ref),
    ...(clock === undefined ? {} : { clock }),
  });
}
