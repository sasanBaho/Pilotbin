'use client';

import { trialDaysLeft, type SubscriptionDoc } from '@pilotbin/shared';

import {
  BILLING_MESSAGES as M,
  coveredLine,
  coversLine,
  daysLeftText,
  planName,
  scheduledChangeLine,
  statusBadge,
  summaryLine,
  trialEndMs,
  type BadgeTone,
} from '../billing-text';

const TONES: Record<BadgeTone, string> = {
  // The trial's badge (2026-11-14): its words in the dark orange (6.1:1 on its grey); small text
  // can't take the brighter tangerine (3:1).
  trial: 'bg-info-bg text-attention-tint-fg',
  info: 'bg-info-bg text-info-fg',
  success: 'bg-success-bg text-success-fg',
  warning: 'bg-warning-bg text-warning-fg',
  danger: 'bg-danger-bg text-danger-fg',
  neutral: 'bg-disabled-bg text-fg-muted',
};

/**
 * The plan card at the top of the billing page (D-178 follow-up): the plan and its period large,
 * a status badge (words, never colour alone), the price, one plain sentence, and the trial's
 * days left while it runs.
 */
export function PlanSummary({
  subscription,
  price,
  timeZone,
  nowMs,
}: {
  subscription: SubscriptionDoc;
  /** "$492 CAD/year", or null (a free trial has none). */
  price: string | null;
  timeZone: string | null;
  nowMs: number;
}) {
  const badge = statusBadge(subscription);
  const trialEnd = trialEndMs(subscription, nowMs);
  const changeLine = scheduledChangeLine(subscription, timeZone, nowMs);
  // D-200: included in another company's Premium, or including others.
  const premiumLine = coveredLine(subscription) ?? coversLine(subscription, timeZone, nowMs);
  const interval = subscription.planInterval;
  return (
    <section
      aria-labelledby="billing-current"
      className="flex flex-col gap-3 rounded-card border border-border bg-surface p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm font-semibold text-fg-muted">{M.currentPlan}</p>
          <h2 id="billing-current" className="text-2xl font-extrabold text-fg sm:text-3xl">
            {/* The plan's name in tangerine: large text, 3:1 on the card in both themes. */}
            <span className="text-attention">{planName(subscription.planId)}</span>
            {interval === undefined ? null : (
              <span className="font-bold text-fg-muted">
                {' · '}
                {interval === 'month' ? M.monthly : M.yearly}
              </span>
            )}
          </h2>
        </div>
        <span
          className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-extrabold whitespace-nowrap ${TONES[badge.tone]}`}
        >
          {badge.label}
        </span>
      </div>
      {price === null || subscription.status === 'trialing' ? null : (
        <p className="text-xl font-bold text-fg">{price}</p>
      )}
      <p className="text-fg">{summaryLine(subscription, timeZone, nowMs, price)}</p>
      {changeLine === null ? null : (
        <p className="rounded-md bg-info-bg px-3 py-2 text-sm font-semibold text-info-fg">
          {changeLine}
        </p>
      )}
      {premiumLine === null ? null : (
        <p className="rounded-md bg-info-bg px-3 py-2 text-sm font-semibold text-info-fg">
          {premiumLine}
        </p>
      )}
      {trialEnd === null ? null : (
        <p className="text-sm font-semibold text-fg-muted">
          {daysLeftText(trialDaysLeft(trialEnd, nowMs))}
        </p>
      )}
    </section>
  );
}
