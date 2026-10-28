import {
  classAllowed,
  companyDocSchema,
  resolveCompanyAccess,
  subscriptionDocSchema,
  systemClock,
  type Clock,
  type OperationClass,
} from '@pilotbin/shared';
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from './company-context';
import { AppError } from './errors';
import { companyCollection, companyDoc } from './repo';

type ReadDoc = (ref: DocumentReference) => Promise<DocumentSnapshot>;

/**
 * Entitlement check for a company-scoped operation (ARCHITECTURE §7.2–7.3, D-059). The access
 * mode is resolved from the company's own status (D-120: deactivated is read-only) and
 * companies/{cid}/billing/subscription, at the current time — never from the request or the
 * company's `accessMode` hint. `account` operations run in every mode. A missing or malformed
 * company or subscription fails closed (INTERNAL; the reason is logged only).
 */
export async function assertEntitlement(
  context: CompanyContext,
  operationClass: OperationClass,
  options: { read?: ReadDoc; clock?: Clock } = {},
): Promise<void> {
  if (operationClass === 'account') return;
  const read = options.read ?? ((ref: DocumentReference) => ref.get());
  const [snapshot, companySnapshot] = await Promise.all([
    read(companyCollection(context, 'billing').doc('subscription')),
    read(companyDoc(context)),
  ]);
  const parsed = subscriptionDocSchema.safeParse(snapshot.exists ? snapshot.data() : undefined);
  if (!parsed.success) throw new AppError('INTERNAL', 'subscription_unavailable');
  const company = companyDocSchema.safeParse(
    companySnapshot.exists ? companySnapshot.data() : undefined,
  );
  if (!company.success) throw new AppError('INTERNAL', 'company_unavailable');
  const sub = parsed.data;
  const { mode } = resolveCompanyAccess(
    company.data.status,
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
