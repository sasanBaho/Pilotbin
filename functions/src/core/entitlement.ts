import {
  classAllowed,
  companyDocSchema,
  employeeSwitches,
  isSwitchableCapability,
  resolveCapability,
  resolveCompanyAccess,
  subscriptionDocSchema,
  systemClock,
  type Clock,
  type EmployeeSwitches,
  type OperationClass,
} from '@pilotbin/shared';
import type { DocumentReference, DocumentSnapshot } from 'firebase-admin/firestore';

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
 *
 * **Employee switches (D-135):** the company document read here also holds the company's switches,
 * so a switchable capability is decided here, with no extra read: an employee whose switch is off
 * gets PERMISSION_DENIED, the same as any role denial (the reason is logged only). Permission is
 * decided before the access mode, as the membership check always was. `account` operations skip
 * these reads, so they may never hold a switchable capability (INTERNAL; a manifest test guards
 * it). Returns the switches for the operation's own checks; `null` for `account`.
 */
export async function checkCompanyAccess(
  context: CompanyContext,
  operationClass: OperationClass,
  options: { read?: ReadDoc; clock?: Clock } = {},
): Promise<EmployeeSwitches | null> {
  if (operationClass === 'account') {
    if (isSwitchableCapability(context.capability)) {
      throw new AppError('INTERNAL', 'switchable_account_operation');
    }
    return null;
  }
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
  const switches = employeeSwitches(company.data.settings);
  if (
    isSwitchableCapability(context.capability) &&
    !resolveCapability(context.role, context.capability, switches)
  ) {
    throw new AppError('PERMISSION_DENIED', 'switch_off');
  }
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
  return switches;
}

/** The pipeline's entitlement step: `checkCompanyAccess`, switches included. */
export async function assertEntitlement(
  context: CompanyContext,
  operationClass: OperationClass,
  options: { read?: ReadDoc; clock?: Clock } = {},
): Promise<void> {
  await checkCompanyAccess(context, operationClass, options);
}
