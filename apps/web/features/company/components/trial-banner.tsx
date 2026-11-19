'use client';

import type { MemberRole } from '@pilotbin/shared';

import { readPublicEnv } from '../../../lib/env';
import { formatDayDate } from '../../../lib/format/dates';
import type { EntitlementState } from '../entitlement-context';

const DAY_MS = 24 * 60 * 60 * 1000;

/** The trial banner's link to the billing page, managers only (D-178). */
export const CHOOSE_A_PLAN = 'Choose a plan';
/** Read-only after a failed payment's grace period (D-178 slice 6). */
export const PAST_DUE_READ_ONLY = 'A payment failed and the grace period is over.';
export const UPDATE_YOUR_CARD = 'Update your card';

function supportEmail(): string | undefined {
  try {
    return readPublicEnv().supportEmail;
  } catch {
    return undefined;
  }
}

/** "24 days left"; never below 1 while the trial runs (its last hours are "1 day left"). */
function daysLeft(trialEndsAt: number, nowMs: number): string {
  const days = Math.max(1, Math.ceil((trialEndsAt - nowMs) / DAY_MS));
  return days === 1 ? '1 day left' : `${String(days)} days left`;
}

/**
 * Under the /c header (D-065, D-068 §6). From getEntitlement only, never the company's
 * accessMode hint. Read-only: an amber notice, always. Trial ending: a neutral notice from
 * trialBannerDays before the end. On the read-only notice, managers also see "Contact us
 * to extend" when NEXT_PUBLIC_SUPPORT_EMAIL is set (not while the trial runs, 2026-11-18). Nothing while loading, after a read error, or when blocked.
 */
export function TrialBanner({
  entitlement,
  role,
  timeZone,
  billingHref,
  nowMs = Date.now(),
}: {
  entitlement: EntitlementState;
  role: MemberRole;
  timeZone: string | null;
  /** The billing page (D-178): managers get "Choose a plan". */
  billingHref?: string;
  nowMs?: number;
}) {
  if (entitlement.state !== 'ready') return null;
  const { accessMode, showTrialBanner, trialEndsAt, readOnlyReason, subscriptionStatus } =
    entitlement.value;
  // A failed payment after its grace period (D-178 slice 6): the card, not a new plan.
  const pastDue = subscriptionStatus === 'past_due';
  // Deactivated: DeactivatedBanner says so instead (D-120).
  if (readOnlyReason === 'deactivated') return null;
  const email = role === 'manager' ? supportEmail() : undefined;
  const choose =
    role === 'manager' && billingHref !== undefined ? (
      <>
        {' '}
        <a className="font-semibold underline underline-offset-2" href={billingHref}>
          {pastDue ? UPDATE_YOUR_CARD : CHOOSE_A_PLAN}
        </a>
      </>
    ) : null;
  const contact = email ? (
    <>
      {' '}
      Contact us to extend:{' '}
      <a className="font-semibold underline underline-offset-2" href={`mailto:${email}`}>
        {email}
      </a>
      .
    </>
  ) : null;

  if (accessMode === 'read_only') {
    return (
      <div role="status" className="border-b border-border bg-warning-bg px-4 py-3 text-warning-fg">
        <p className="mx-auto max-w-3xl">
          <strong className="font-semibold">
            {pastDue
              ? PAST_DUE_READ_ONLY
              : readOnlyReason === 'billing'
                ? 'Your subscription has ended.'
                : 'Your trial has ended.'}
          </strong>{' '}
          You can still view your data, but changes are turned off.{choose}
          {contact}
        </p>
      </div>
    );
  }
  if (accessMode !== 'full' || !showTrialBanner) return null;
  return (
    <div role="status" className="border-b border-border bg-info-bg px-4 py-3 text-info-fg">
      <p className="mx-auto max-w-3xl">
        {/* Owner, 2026-11-18: "Free trial · Your trial ends Friday 18 Dec · 24 days left". */}
        {/* The theme's orange, as the Billing page's Trial badge (readable on info-bg). */}
        <strong className="font-semibold text-attention-tint-fg">Free trial</strong> · Your trial
        ends {formatDayDate(trialEndsAt, timeZone)} · {daysLeft(trialEndsAt, nowMs)}.{choose}
        {/* No "Contact us to extend" while the trial runs (owner, 2026-11-18); after it, yes. */}
      </p>
    </div>
  );
}
