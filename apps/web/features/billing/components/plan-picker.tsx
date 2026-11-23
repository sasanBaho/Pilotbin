'use client';

import type {
  BillingCurrency,
  BillingInterval,
  GetBillingPlansResult,
  PaidPlanId,
} from '@pilotbin/shared';
import { Check } from 'lucide-react';

import { Button } from '../../../components/ui/button';
import {
  BILLING_MESSAGES as M,
  formatPrice,
  intervalWord,
  MOST_POPULAR,
  planFeatures,
  yearlySaving,
} from '../billing-text';

/**
 * Choosing a plan (D-178 follow-up): a Monthly / Yearly toggle ("Save about 2 months"; each card
 * says its own yearly saving), then three plan cards, the middle one "Most popular", each with its price, a short
 * checklist and one button. The currency is the server's (automatic): no choice.
 */
export function PlanPicker({
  plans,
  currency,
  interval,
  lockedCurrency,
  chosenPlan,
  busyPlan,
  onInterval,
  onSubscribe,
}: {
  plans: GetBillingPlansResult['plans'];
  currency: BillingCurrency;
  interval: BillingInterval;
  lockedCurrency: BillingCurrency | null;
  chosenPlan: PaidPlanId | null;
  busyPlan: PaidPlanId | null;
  onInterval: (interval: BillingInterval) => void;
  onSubscribe: (planId: PaidPlanId) => void;
}) {
  // The toggle names no amount: each plan saves a different one, shown on its card (owner).
  const anySaving = plans.some((p) => yearlySaving(p.prices[currency]) !== null);
  return (
    <section id="billing-plans" aria-labelledby="billing-choose" className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <h2 id="billing-choose" className="text-xl font-extrabold text-fg">
          {M.choose}
        </h2>
        <div
          role="group"
          aria-label={M.interval}
          className="inline-flex self-start rounded-full border border-control-border bg-surface p-1"
        >
          {(['month', 'year'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={value === interval}
              className={`inline-flex min-h-11 items-center gap-2 rounded-full px-4 font-bold ${
                value === interval
                  ? 'bg-primary text-on-primary'
                  : 'text-fg hover:bg-surface-sunken'
              }`}
              onClick={() => {
                onInterval(value);
              }}
            >
              {value === 'month' ? M.monthly : M.yearly}
              {value === 'year' && anySaving ? (
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-extrabold ${
                    value === interval
                      ? 'bg-on-primary text-primary'
                      : 'bg-success-bg text-success-fg'
                  }`}
                >
                  {M.saveMonths}
                </span>
              ) : null}
            </button>
          ))}
        </div>
      </div>
      <ul className="grid gap-4 md:grid-cols-3 md:items-stretch">
        {plans.map((plan) => {
          const prices = plan.prices[currency];
          const amount = prices?.[interval];
          const isPopular = plan.planId === MOST_POPULAR;
          // Yearly as on the pricing site (owner, 2026-11-17): the month's share, big, and the
          // year's amount under it ("$41 CAD/month", "$492 CAD billed yearly").
          const yearly = interval === 'year' && amount !== undefined ? amount : null;
          const shown = yearly === null ? amount : Math.round(yearly / 12);
          const saving = yearly === null ? null : yearlySaving(prices);
          return (
            <li
              key={plan.planId}
              // Highlighted (2026-11-14): "Most popular", and a plan chosen on the pricing page,
              // get the tangerine edge; the others keep the plain one.
              className={`relative flex flex-col gap-4 rounded-card bg-surface p-5 sm:p-6 ${
                isPopular || plan.planId === chosenPlan
                  ? 'border-2 border-attention'
                  : 'border border-border'
              }`}
            >
              {isPopular ? (
                // Tangerine with its dark ink (4.7:1): white on this orange is only 3:1.
                <span className="self-start rounded-full bg-attention px-3 py-1 text-xs font-extrabold text-on-attention">
                  {M.mostPopular}
                </span>
              ) : null}
              <div className="flex flex-col gap-1">
                <h3 className="text-lg font-extrabold text-fg">{plan.name}</h3>
                <p className="text-3xl font-extrabold text-fg">
                  {shown === undefined ? '—' : formatPrice(shown, currency)}
                  <span className="text-base font-semibold text-fg-muted">
                    {intervalWord('month')}
                  </span>
                </p>
                {yearly === null ? null : (
                  <p className="text-sm font-semibold text-success-fg">
                    {M.billedYearly(formatPrice(yearly, currency))}
                  </p>
                )}
                {saving === null ? null : (
                  <p className="text-sm text-success-fg">
                    {M.savePerYear(formatPrice(saving, currency))}
                  </p>
                )}
              </div>
              <ul className="flex flex-col gap-2 text-fg">
                {planFeatures(plan).map((feature) => (
                  <li key={feature} className="flex items-start gap-2">
                    <Check aria-hidden="true" className="mt-0.5 size-4 flex-none text-success-fg" />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
              <Button
                className="mt-auto"
                variant={isPopular ? 'attention' : 'secondary'}
                busy={busyPlan === plan.planId}
                disabled={amount === undefined || (busyPlan !== null && busyPlan !== plan.planId)}
                onClick={() => {
                  onSubscribe(plan.planId);
                }}
              >
                {M.subscribe(plan.name)}
              </Button>
            </li>
          );
        })}
      </ul>
      <p className="text-sm text-fg-muted">
        {lockedCurrency === null ? M.currencyNote(currency) : M.lockedCurrency(lockedCurrency)}{' '}
        {M.taxNote} {M.paidNote}
      </p>
    </section>
  );
}
