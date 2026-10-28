import {
  companyDocSchema,
  companyLifecycleEventId,
  resolveCompanyAccess,
  subscriptionDocSchema,
  systemClock,
  type Clock,
  type CompanyLifecycleResult,
} from '@pilotbin/shared';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';
import { writeAudit } from '../../../core/audit';
import { reverifyInTransaction, type CompanyContext } from '../../../core/company-context';
import { reverifyEntitlementInTransaction } from '../../../core/entitlement';
import { AppError } from '../../../core/errors';
import { companyCollection } from '../../../core/repo';
import { activeMemberMirrors, readCompany, updateCompanyDoc } from '../repo/company-profile-repo';

export interface CompanyLifecycleDeps {
  clock: Clock;
  writeAudit: typeof writeAudit;
}

const defaultDeps: CompanyLifecycleDeps = { clock: systemClock, writeAudit };

const AUDIT = {
  deactivated: { action: 'company.deactivated', summary: 'Deactivated the company' },
  active: { action: 'company.reactivated', summary: 'Reactivated the company' },
} as const;

/**
 * Deactivates (`target: 'deactivated'`) or reactivates (`'active'`) the company (D-120). Any
 * manager (`deactivate_company`, checked by the wrapper and again in the transaction); class
 * `lifecycle`, so it runs in a full or read-only company and is refused while an operator has
 * suspended it (ENTITLEMENT_BLOCKED, re-checked in the transaction) or while it is being deleted.
 *
 * Idempotent by state: already so returns `changed: false` and writes nothing. Otherwise, in one
 * transaction: the company's status (and who deactivated it, removed on reactivation), the access
 * hint from the resolver, every active member's membership mirror (`companyStatus`, for the
 * company list), one audit entry and one event (for the other managers, Phase 9). Reactivating
 * gives whatever the subscription now says: a trial that ended meanwhile is read-only.
 */
export async function setCompanyStatus(
  context: CompanyContext,
  target: 'deactivated' | 'active',
  requestId: string,
  deps: CompanyLifecycleDeps = defaultDeps,
): Promise<CompanyLifecycleResult> {
  return db().runTransaction(async (tx) => {
    await reverifyInTransaction(tx, context);
    await reverifyEntitlementInTransaction(tx, context, 'lifecycle', deps.clock);
    const [snapshot, subscription] = await Promise.all([
      readCompany(tx, context),
      tx.get(companyCollection(context, 'billing').doc('subscription')),
    ]);
    const parsed = companyDocSchema.safeParse(snapshot.exists ? snapshot.data() : undefined);
    if (!parsed.success) throw new AppError('INTERNAL', 'company_unreadable');
    const sub = subscriptionDocSchema.safeParse(
      subscription.exists ? subscription.data() : undefined,
    );
    if (!sub.success) throw new AppError('INTERNAL', 'subscription_unavailable');
    const current = parsed.data;
    // Phase 8's deletion is blocked by the entitlement check above; this keeps it so if that moves.
    if (current.status === 'deletion_pending') throw new AppError('ENTITLEMENT_BLOCKED');
    if (current.status === target) return { status: target, changed: false };

    // All reads before any write (Firestore transactions).
    const mirrors = await activeMemberMirrors(tx, context);
    const now = deps.clock.now();
    const stamp = Timestamp.fromDate(now);
    const access = resolveCompanyAccess(
      target,
      {
        status: sub.data.status,
        trialEndsAtMs: sub.data.trialEndsAt.toMillis(),
        currentPeriodEndMs: sub.data.currentPeriodEnd?.toMillis(),
        graceEndsAtMs: sub.data.graceEndsAt?.toMillis(),
      },
      now.getTime(),
    );
    const deactivation =
      target === 'deactivated'
        ? {
            by: context.uid,
            ...(context.displayName === null ? {} : { byName: context.displayName.slice(0, 80) }),
            at: stamp,
          }
        : undefined;
    // Write-side validation: the result must still be a valid company.
    const rest = Object.fromEntries(Object.entries(current).filter(([k]) => k !== 'deactivation'));
    const next = {
      ...rest,
      status: target,
      ...(deactivation === undefined ? {} : { deactivation }),
      accessMode: access.mode,
      accessModeUpdatedAt: stamp,
      updatedAt: stamp,
      version: current.version + 1,
    };
    if (!companyDocSchema.safeParse(next).success)
      throw new AppError('INTERNAL', 'company_invalid');

    updateCompanyDoc(tx, context, {
      status: target,
      deactivation: deactivation ?? FieldValue.delete(),
      accessMode: access.mode,
      accessModeUpdatedAt: stamp,
      updatedAt: stamp,
      version: next.version,
    });
    for (const mirror of mirrors) tx.update(mirror, { companyStatus: target });
    deps.writeAudit(tx, context, {
      ...AUDIT[target],
      targetType: 'company',
      targetId: context.companyId,
      metadata: { accessModeTo: access.mode },
      requestId,
    });
    const kind = target === 'deactivated' ? 'deactivated' : 'reactivated';
    const eventId = companyLifecycleEventId(kind, now.getTime());
    tx.create(companyCollection(context, 'events').doc(eventId), {
      type: `company.${kind}`,
      dedupeKey: eventId,
      payload: { companyId: context.companyId, byUid: context.uid },
      createdAt: stamp,
      processing: 'pending',
    });
    return { status: target, changed: true };
  });
}
