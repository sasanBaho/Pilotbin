import type { CompanyId, GetEntitlementResult } from '@pilotbin/shared';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EntitlementState } from '../../company/entitlement-context';

/**
 * The past-due banner (D-178 slice 6): the date to update the card by is the grace end, in the
 * company's time zone; without one, the sentence has no date. Nothing shows while the
 * subscription is still loading, so the sentence never changes under the reader (journey 31's
 * CI failure on eb52e38 read the undated sentence before the date arrived).
 */
const state = vi.hoisted(() => ({ sub: ((): unknown => undefined)() }));
vi.mock('../queries/use-subscription', () => ({ useSubscription: () => state.sub }));

import { PAST_DUE_MESSAGES as M } from '../billing-text';
import { PastDueBanner } from './past-due-banner';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as CompanyId;
/** 03:00 UTC on Thu 19 Nov 2026: still Wed 18 Nov in Vancouver. */
const GRACE_END = Date.UTC(2026, 10, 19, 3, 0);
const ts = (ms: number) => ({ toMillis: () => ms });

const pastDue = (over: Partial<GetEntitlementResult> = {}): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode: 'full',
    readOnlyReason: null,
    subscriptionStatus: 'past_due',
    trialEndsAt: 0,
    showTrialBanner: false,
    ...over,
  },
});
const ready = (graceEndsAt?: number) => ({
  state: 'ready',
  subscription: {
    status: 'past_due',
    ...(graceEndsAt === undefined ? {} : { graceEndsAt: ts(graceEndsAt) }),
  },
});

function show(timeZone: string | null, entitlement: EntitlementState = pastDue()) {
  return render(
    <PastDueBanner
      companyId={C}
      entitlement={entitlement}
      role="manager"
      timeZone={timeZone}
      billingHref="/c/billing/?company=x"
    />,
  );
}
const text = () => screen.queryByRole('status')?.textContent ?? null;

beforeEach(() => {
  state.sub = ready(GRACE_END);
});

describe('PastDueBanner', () => {
  it('with a grace end date: "Update your card by <date>", in the company’s time zone', () => {
    show('America/Vancouver');
    expect(text()).toBe(`${M.title} ${M.updateCardBy} Wed 18 Nov ${M.toKeepChanges} ${M.link}`);
  });

  it('the same moment in London is already the next day', () => {
    show('Europe/London');
    expect(text()).toBe(`${M.title} ${M.updateCardBy} Thu 19 Nov ${M.toKeepChanges} ${M.link}`);
  });

  it('without a grace end date: the sentence with no date', () => {
    state.sub = ready();
    show('America/Toronto');
    expect(text()).toBe(`${M.title} ${M.updateCard} ${M.link}`);
  });

  it('the subscription couldn’t be read: the sentence with no date', () => {
    state.sub = { state: 'error' };
    show('America/Toronto');
    expect(text()).toBe(`${M.title} ${M.updateCard} ${M.link}`);
  });

  it('while the subscription loads: nothing yet, never the undated sentence first', () => {
    state.sub = { state: 'loading' };
    show('America/Toronto');
    expect(text()).toBeNull();
  });

  it('not past due: no banner', () => {
    show('America/Toronto', pastDue({ subscriptionStatus: 'active' }));
    expect(text()).toBeNull();
  });

  it('read-only after the grace period: no banner (the trial banner says so)', () => {
    show('America/Toronto', pastDue({ accessMode: 'read_only', readOnlyReason: 'billing' }));
    expect(text()).toBeNull();
  });

  it('an employee: no banner', () => {
    render(
      <PastDueBanner
        companyId={C}
        entitlement={pastDue()}
        role="employee"
        timeZone="America/Toronto"
        billingHref="/c/billing/?company=x"
      />,
    );
    expect(text()).toBeNull();
  });
});
