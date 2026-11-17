'use client';

import type { BillingInterval, GetBillingPlansResult, PaidPlanId } from '@pilotbin/shared';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { newRequestId } from '../../../lib/ids';
import { useAuth } from '../../auth/auth-provider';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement } from '../../company/entitlement-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { ReauthCancelled, useRecentSignIn } from '../../members/recent-sign-in';
import {
  createCheckoutSession,
  createPortalSession,
  getBillingPlans,
  goToStripe,
} from '../api/billing-client';
import {
  BILLING_MESSAGES as M,
  billingErrorText,
  coveredLive,
  isPaying,
  priceText,
} from '../billing-text';
import { readPlanChoice } from '../plan-choice';
import { useSubscription } from '../queries/use-subscription';
import { PlanPicker } from './plan-picker';
import { PlanSummary } from './plan-summary';
import { UsageCard } from './usage-card';

/** How long "Updating your plan…" waits for the webhook before saying it's slow. */
export const CHECKOUT_WAIT_MS = 60_000;

type Plans =
  { state: 'loading' } | { state: 'error' } | { state: 'ready'; value: GetBillingPlansResult };

/**
 * /c/billing/ (D-178 §15), managers: the current plan and where it stands, then either the plan
 * cards with Subscribe (Stripe Checkout) or Manage billing (Stripe's portal). Works in a
 * read-only company, so a trial that ended can subscribe. Card details never touch Pilotbin.
 */
export function BillingView() {
  const { companyId, role } = useActiveCompany();
  const isManager = role === 'manager';
  const auth = useAuth();
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
        {M.title}
      </h1>
      {!isManager ? (
        <FormAlert tone="info">{M.managersOnly}</FormAlert>
      ) : auth.status !== 'signed_in' ? null : (
        <ManagerBilling companyId={companyId} user={auth.user} />
      )}
    </main>
  );
}

/**
 * Settings → Billing and plan (owner, 2026-11-16): the same as /c/billing/, as a card on the
 * Settings page. /c/billing/ stays for Stripe's return addresses and the banners' links.
 */
export function BillingSection({
  companyId,
  title,
}: {
  companyId: Parameters<typeof getBillingPlans>[0];
  title: string;
}) {
  const auth = useAuth();
  return (
    <section
      id="settings-billing"
      aria-labelledby="settings-billing-heading"
      className="flex scroll-mt-6 flex-col gap-5 rounded-card border border-border bg-surface px-4.5 py-5 sm:px-6 sm:py-6"
    >
      <h2 id="settings-billing-heading" className="text-xl font-extrabold text-fg">
        {title}
      </h2>
      {auth.status !== 'signed_in' ? null : (
        <ManagerBilling companyId={companyId} user={auth.user} />
      )}
    </section>
  );
}

function ManagerBilling({
  companyId,
  user,
}: {
  companyId: Parameters<typeof getBillingPlans>[0];
  user: Parameters<typeof useRecentSignIn>[0];
}) {
  const search = useSearchParams();
  const checkout = search.get('checkout');
  const header = useCompanyHeader(companyId);
  const sub = useSubscription(companyId, true);
  const { refresh } = useCompanyEntitlement();
  // A new plan (the webhook wrote it): the limits shown under Usage come from getEntitlement.
  const planId = sub.state === 'ready' ? sub.subscription.planId : null;
  const shownPlan = useRef<string | null>(null);
  useEffect(() => {
    if (planId === null) return;
    if (shownPlan.current !== null && shownPlan.current !== planId) refresh();
    shownPlan.current = planId;
  }, [planId, refresh]);
  const { run, dialog } = useRecentSignIn(user, M.reauthReason);
  const [plans, setPlans] = useState<Plans>({ state: 'loading' });
  const [choice] = useState(() => readPlanChoice());
  const [period, setPeriod] = useState<BillingInterval>(choice?.interval ?? 'year');
  const [busy, setBusy] = useState<PaidPlanId | 'portal' | 'change_plan' | null>(null);
  // Back from Stripe, the browser can restore this page as it was (its back/forward cache), with
  // the button still busy: nothing could be pressed again, not even to confirm the sign-in.
  useEffect(() => {
    const ready = () => {
      setBusy(null);
    };
    window.addEventListener('pageshow', ready);
    return () => {
      window.removeEventListener('pageshow', ready);
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let live = true;
    getBillingPlans(companyId).then(
      (value) => {
        if (live) setPlans({ state: 'ready', value });
      },
      () => {
        if (live) setPlans({ state: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [companyId]);

  const paying = sub.state === 'ready' && isPaying(sub.subscription);
  const waiting = checkout === 'done' && sub.state === 'ready' && !paying;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => {
      setSlow(true);
    }, CHECKOUT_WAIT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting]);

  async function open(kind: PaidPlanId | 'portal' | 'change_plan') {
    setError(null);
    setBusy(kind);
    try {
      const { url } = await run(() =>
        kind === 'portal'
          ? createPortalSession(companyId)
          : kind === 'change_plan'
            ? createPortalSession(companyId, 'change_plan')
            : createCheckoutSession(companyId, { planId: kind, interval: period }, newRequestId()),
      );
      goToStripe(url);
    } catch (err) {
      setBusy(null);
      if (err instanceof ReauthCancelled) return;
      setError(billingErrorText(err, header.timeZone));
    }
  }

  if (sub.state === 'loading' || plans.state === 'loading') {
    return (
      <p role="status" className="text-fg-muted">
        {M.loading}
      </p>
    );
  }
  if (sub.state === 'error' || plans.state === 'error') {
    return <FormAlert tone="error">{M.loadFailed}</FormAlert>;
  }
  const subscription = sub.subscription;
  const { checkoutEnabled, lockedCurrency, currency } = plans.value;
  // D-200: included in another company's Premium: nothing to buy or manage here.
  const covered = coveredLive(subscription);
  // The plan's own price, in the company's currency, for the plan card.
  const interval = subscription.planInterval;
  const amount =
    interval === undefined
      ? undefined
      : plans.value.plans.find((p) => p.planId === subscription.planId)?.prices[currency]?.[
          interval
        ];
  const currentPrice =
    amount === undefined || interval === undefined ? null : priceText(amount, currency, interval);

  return (
    <>
      {dialog}
      {checkout === 'cancelled' && !paying ? (
        <FormAlert tone="info">{M.checkoutCancelled}</FormAlert>
      ) : null}
      {waiting ? (
        <p
          role="status"
          className="rounded-control border-l-4 border-border-strong bg-surface px-4 py-3 text-fg"
        >
          {slow ? M.checkoutSlow : M.checkoutDone}
        </p>
      ) : null}
      <PlanSummary
        subscription={subscription}
        price={currentPrice}
        timeZone={header.timeZone}
        nowMs={Date.now()}
      />
      {error === null ? null : <FormAlert tone="error">{error}</FormAlert>}
      <UsageCard
        companyId={companyId}
        upgrade={
          covered
            ? null
            : paying
              ? {
                  onClick: () => {
                    void open('change_plan');
                  },
                }
              : checkoutEnabled
                ? { href: '#billing-plans' }
                : null
        }
      />
      {covered ? null : paying ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-3 sm:flex-row">
            <Button busy={busy === 'portal'} onClick={() => void open('portal')}>
              {M.manage}
            </Button>
            <Button
              variant="secondary"
              busy={busy === 'change_plan'}
              disabled={busy === 'portal'}
              onClick={() => void open('change_plan')}
            >
              {M.changePlan}
            </Button>
          </div>
          <p className="text-sm text-fg-muted">{M.manageHint}</p>
        </div>
      ) : !checkoutEnabled ? (
        <FormAlert tone="info">{M.unavailable}</FormAlert>
      ) : (
        <PlanPicker
          plans={plans.value.plans}
          currency={currency}
          interval={period}
          lockedCurrency={lockedCurrency}
          chosenPlan={choice?.planId ?? null}
          busyPlan={busy === null || busy === 'portal' || busy === 'change_plan' ? null : busy}
          onInterval={setPeriod}
          onSubscribe={(planId) => void open(planId)}
        />
      )}
    </>
  );
}
