'use client';

import type { CompanyId, MemberRole } from '@pilotbin/shared';

import { formatShortDate } from '../../../lib/format/dates';
import type { EntitlementState } from '../../company/entitlement-context';
import { PAST_DUE_MESSAGES as M } from '../billing-text';
import { useSubscription } from '../queries/use-subscription';

/**
 * Under the /c header (D-178 slice 6), managers only: a payment failed and the company is in its
 * grace period, so changes still work until the date. From getEntitlement's status; the date comes
 * from the subscription document (managers may read it), read only while past due. After the
 * grace period the company is read-only and the trial banner says so instead.
 */
export function PastDueBanner({
  companyId,
  entitlement,
  role,
  timeZone,
  billingHref,
}: {
  companyId: CompanyId;
  entitlement: EntitlementState;
  role: MemberRole;
  timeZone: string | null;
  billingHref: string;
}) {
  const show =
    role === 'manager' &&
    entitlement.state === 'ready' &&
    entitlement.value.subscriptionStatus === 'past_due' &&
    entitlement.value.accessMode === 'full';
  const sub = useSubscription(companyId, show);
  // Wait for the subscription before saying anything: shown at once, the sentence without a date
  // would change under the reader a moment later. No date only when there is none (or the read
  // failed).
  if (!show || sub.state === 'loading') return null;
  const graceEndsAt = sub.state === 'ready' ? sub.subscription.graceEndsAt?.toMillis() : undefined;
  // D-200: included in another company's Premium: its managers update the card, not ours.
  const sponsor = sub.state === 'ready' ? sub.subscription.coveredBy?.companyName : undefined;
  if (sponsor !== undefined) {
    return (
      <div role="status" className="border-b border-border bg-warning-bg px-4 py-3 text-warning-fg">
        <p className="mx-auto max-w-3xl">
          <strong className="font-semibold">{M.coveredTitle(sponsor)}</strong>{' '}
          {M.coveredBody(
            sponsor,
            graceEndsAt === undefined ? null : formatShortDate(graceEndsAt, timeZone),
          )}
        </p>
      </div>
    );
  }
  return (
    <div role="status" className="border-b border-border bg-warning-bg px-4 py-3 text-warning-fg">
      <p className="mx-auto max-w-3xl">
        <strong className="font-semibold">{M.title}</strong>{' '}
        {graceEndsAt === undefined ? (
          M.updateCard
        ) : (
          <>
            {M.updateCardBy}{' '}
            <strong className="font-semibold">{formatShortDate(graceEndsAt, timeZone)}</strong>{' '}
            {M.toKeepChanges}
          </>
        )}{' '}
        <a className="font-semibold underline underline-offset-2" href={billingHref}>
          {M.link}
        </a>
      </p>
    </div>
  );
}
