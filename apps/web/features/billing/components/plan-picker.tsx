'use client';

import type {
  BillingCurrency,
  BillingInterval,
  GetBillingPlansResult,
  PaidPlanId,
} from '@pilotbin/shared';

import { Button } from '../../../components/ui/button';
import { BILLING_MESSAGES as M, formatPrice, intervalWord } from '../billing-text';

/** Two or more pressed-state buttons, one group with a name (the site's billing toggle's pattern). */
function Toggle<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; text: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex rounded-full border border-control-border bg-surface p-1"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          className={`min-h-11 rounded-full px-4 font-bold ${
            option.value === value
              ? 'bg-primary text-on-primary'
              : 'text-fg hover:bg-surface-sunken'
          }`}
          onClick={() => {
            onChange(option.value);
          }}
        >
          {option.text}
        </button>
      ))}
    </div>
  );
}

/**
 * The three plans (D-178 §15): a currency and a period, each plan's price from Stripe and its
 * limits from Pilotbin, and Subscribe. A company that paid before stays in its currency.
 */
export function PlanPicker({
  plans,
  currency,
  interval,
  lockedCurrency,
  chosenPlan,
  busyPlan,
  onCurrency,
  onInterval,
  onSubscribe,
}: {
  plans: GetBillingPlansResult['plans'];
  currency: BillingCurrency;
  interval: BillingInterval;
  lockedCurrency: BillingCurrency | null;
  chosenPlan: PaidPlanId | null;
  busyPlan: PaidPlanId | null;
  onCurrency: (currency: BillingCurrency) => void;
  onInterval: (interval: BillingInterval) => void;
  onSubscribe: (planId: PaidPlanId) => void;
}) {
  return (
    <section aria-labelledby="billing-choose" className="flex flex-col gap-4">
      <h2 id="billing-choose" className="text-xl font-bold text-fg">
        {M.choose}
      </h2>
      <div className="flex flex-wrap items-center gap-3">
        <Toggle
          label={M.interval}
          value={interval}
          onChange={onInterval}
          options={[
            { value: 'month', text: M.monthly },
            { value: 'year', text: M.yearly },
          ]}
        />
        {lockedCurrency === null ? (
          <Toggle
            label={M.currency}
            value={currency}
            onChange={onCurrency}
            options={[
              { value: 'usd', text: 'USD' },
              { value: 'cad', text: 'CAD' },
            ]}
          />
        ) : (
          <p className="text-fg-muted">{M.lockedCurrency(lockedCurrency)}</p>
        )}
      </div>
      <ul className="grid gap-4 md:grid-cols-3">
        {plans.map((plan) => {
          const amounts = plan.prices[currency];
          const amount = amounts?.[interval];
          return (
            <li
              key={plan.planId}
              className={`flex flex-col gap-3 rounded-card border bg-surface p-5 ${
                plan.planId === chosenPlan ? 'border-2 border-primary' : 'border-border'
              }`}
            >
              <h3 className="text-lg font-bold text-fg">{plan.name}</h3>
              <p className="text-2xl font-extrabold text-fg">
                {amount === undefined ? '—' : formatPrice(amount, currency)}
                <span className="text-base font-semibold text-fg-muted">
                  {intervalWord(interval)}
                </span>
              </p>
              <ul className="flex flex-col gap-1 text-fg">
                <li>{M.items(plan.maxItems)}</li>
                <li>{M.members(plan.maxMembers)}</li>
              </ul>
              <Button
                className="mt-auto"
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
        {M.taxNote} {M.cadNote} {M.paidNote}
      </p>
    </section>
  );
}
