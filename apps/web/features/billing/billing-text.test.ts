import type { SubscriptionDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  billingErrorText,
  BILLING_MESSAGES as M,
  coveredLine,
  coveredLive,
  coversLine,
  formatPrice,
  isPaying,
  daysLeftText,
  planFeatures,
  priceText,
  scheduledChangeLine,
  statusBadge,
  statusLine,
  summaryLine,
  trialEndMs,
  usageRows,
  yearlySaving,
} from './billing-text';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 10, 15);
const ts = (ms: number) => ({ toMillis: () => ms, seconds: ms / 1000, nanoseconds: 0 }) as never;
const sub = (over: Partial<SubscriptionDoc> = {}): SubscriptionDoc => ({
  status: 'trialing',
  trialStartedAt: ts(NOW - DAY),
  trialEndsAt: ts(NOW + 20 * DAY),
  planId: 'trial',
  cancelAtPeriodEnd: false,
  provider: 'none',
  updatedAt: ts(0),
  version: 1,
  ...over,
});
const callableError = (code: string, details?: unknown) =>
  Object.assign(new Error(code), { code: 'functions/failed-precondition', message: code, details });

describe('billing words (D-178 §15)', () => {
  it('prices: whole amounts, the currency always named', () => {
    expect(formatPrice(2900, 'cad')).toBe('$29 CAD');
    expect(formatPrice(49200, 'usd')).toBe('$492 USD');
    expect(formatPrice(4950, 'usd')).toBe('$49.50 USD');
  });

  it('paying means Stripe and active or past due (a suspension keeps what it was)', () => {
    expect(isPaying(sub())).toBe(false);
    expect(isPaying(sub({ status: 'active', provider: 'stripe' }))).toBe(true);
    expect(isPaying(sub({ status: 'past_due', provider: 'stripe' }))).toBe(true);
    expect(isPaying(sub({ status: 'canceled', provider: 'stripe' }))).toBe(false);
    expect(
      isPaying(sub({ status: 'suspended', suspendedFromStatus: 'active', provider: 'stripe' })),
    ).toBe(true);
  });

  it('where it stands, in a line', () => {
    const tz = 'America/Toronto';
    expect(statusLine(sub(), tz, NOW)).toMatch(/^Trial ends /);
    expect(statusLine(sub({ status: 'trial_expired' }), tz, NOW)).toBe('Trial ended');
    expect(
      statusLine(sub({ status: 'active', currentPeriodEnd: ts(NOW + 30 * DAY) }), tz, NOW),
    ).toMatch(/^Renews /);
    expect(
      statusLine(
        sub({ status: 'active', cancelAtPeriodEnd: true, currentPeriodEnd: ts(NOW + 30 * DAY) }),
        tz,
        NOW,
      ),
    ).toMatch(/^Ends /);
    expect(
      statusLine(sub({ status: 'past_due', graceEndsAt: ts(NOW + 7 * DAY) }), tz, NOW),
    ).toMatch(/^Payment failed: update your card by .+ to keep making changes$/);
    expect(statusLine(sub({ status: 'canceled' }), tz, NOW)).toBe('Ended');
  });

  it('refusals in words, never the code', () => {
    expect(billingErrorText(callableError('BILLING_UNAVAILABLE'), null)).toBe(M.unavailable);
    expect(billingErrorText(callableError('ALREADY_SUBSCRIBED'), null)).toBe(M.alreadySubscribed);
    expect(billingErrorText(callableError('COMPANY_DEACTIVATED'), null)).toBe(M.deactivated);
    expect(
      billingErrorText(callableError('CHECKOUT_IN_PROGRESS', { availableAtMs: NOW }), 'UTC'),
    ).toMatch(/^Another manager is checking out right now\. Try again after /);
    expect(billingErrorText(new Error('offline'), null)).toBe(M.failed);
  });
});

describe('usage rows (D-178 slice 6)', () => {
  const MB = 1024 * 1024;
  const usage = {
    itemCount: 1234,
    activeMemberCount: 3,
    pendingInviteCount: 2,
    storageBytes: 5 * MB,
  };
  it('in a fixed order, only the limits the plan sets, invites counted as places', () => {
    const rows = usageRows(usage, { maxMembers: 7, maxItems: 2000, maxImportRows: 5000 });
    expect(rows.map((r) => [r.key, r.text, r.note])).toEqual([
      ['maxItems', '1,234 of 2,000', undefined],
      ['maxMembers', '5 of 7', 'Includes 2 pending invites.'],
    ]);
  });
  it('storage in MB or GB', () => {
    expect(usageRows(usage, { maxStorageMb: 2048 })[0]?.text).toBe('5 MB of 2 GB');
    expect(usageRows({ ...usage, storageBytes: 1536 * MB }, { maxStorageMb: 500 })[0]?.text).toBe(
      '1.5 GB of 500 MB',
    );
  });
});

describe('the plan card and plan cards (billing redesign)', () => {
  const TZ = 'America/Toronto';
  it('the badge: Trial, Active, Past due, Canceling, and the rest, in words', () => {
    expect(statusBadge(sub())).toEqual({ label: 'Trial', tone: 'trial' });
    expect(statusBadge(sub({ status: 'active', provider: 'stripe' }))).toEqual({
      label: 'Active',
      tone: 'success',
    });
    expect(statusBadge(sub({ status: 'active', providerStatus: 'trialing' })).label).toBe('Trial');
    expect(statusBadge(sub({ status: 'past_due' })).label).toBe('Past due');
    expect(statusBadge(sub({ status: 'active', cancelAtPeriodEnd: true })).label).toBe('Canceling');
    expect(statusBadge(sub({ status: 'canceled' })).label).toBe('Ended');
    expect(statusBadge(sub({ status: 'trial_expired' })).label).toBe('Trial ended');
    expect(statusBadge(sub({ status: 'suspended' })).label).toBe('Suspended');
  });

  it('one plain sentence', () => {
    const end = ts(NOW + 8 * DAY);
    const price = priceText(49200, 'usd', 'year');
    expect(price).toBe('$492 USD/year');
    expect(summaryLine(sub(), TZ, NOW, null)).toMatch(/^Your trial ends \w{3} \d{1,2} \w{3,4}\.$/);
    expect(
      summaryLine(
        sub({ status: 'active', providerStatus: 'trialing', currentPeriodEnd: end }),
        TZ,
        NOW,
        price,
      ),
    ).toMatch(/^Your trial ends .+, then \$492 USD\/year\.$/);
    expect(summaryLine(sub({ status: 'active', currentPeriodEnd: end }), TZ, NOW, price)).toMatch(
      /^Renews /,
    );
    expect(
      summaryLine(
        sub({ status: 'active', currentPeriodEnd: end, cancelAtPeriodEnd: true }),
        TZ,
        NOW,
        price,
      ),
    ).toMatch(/^Ends .+; it won’t renew\.$/);
    expect(summaryLine(sub({ status: 'trial_expired' }), TZ, NOW, null)).toMatch(
      /^Your trial has ended/,
    );
  });

  it('days left only while a trial runs', () => {
    expect(trialEndMs(sub(), NOW)).toBe(NOW + 20 * DAY);
    expect(trialEndMs(sub({ trialEndsAt: ts(NOW - 1) }), NOW)).toBeNull();
    expect(trialEndMs(sub({ status: 'active', currentPeriodEnd: ts(NOW + DAY) }), NOW)).toBeNull();
    expect(daysLeftText(1)).toBe('1 day left');
    expect(daysLeftText(30)).toBe('30 days left');
  });

  it('the yearly saving, as a number; the checklist', () => {
    expect(yearlySaving({ month: 2900, year: 28800 })).toBe(6000);
    expect(yearlySaving({ month: 2900, year: 34800 })).toBeNull();
    expect(yearlySaving(undefined)).toBeNull();
    expect(planFeatures({ maxItems: 500, maxMembers: 7 }).slice(0, 2)).toEqual([
      M.items(500),
      M.members(7),
    ]);
  });
});

describe('the scheduled plan change (D-196)', () => {
  const tz = 'America/Toronto';
  const AT = NOW + 34 * DAY; // Mon 14 Dec 2026
  const premium = (over: Partial<SubscriptionDoc> = {}) =>
    sub({
      status: 'active',
      provider: 'stripe',
      planId: 'premium',
      planInterval: 'year',
      currentPeriodEnd: ts(AT),
      scheduledChange: { planId: 'starter', planInterval: 'month', at: ts(AT) },
      ...over,
    });

  it('says what it changes to, when, and what stays until then', () => {
    expect(scheduledChangeLine(premium(), tz, NOW)).toBe(
      'Changes to Starter, billed monthly, on Mon 14 Dec. You keep Premium until then.',
    );
    expect(
      scheduledChangeLine(
        premium({ scheduledChange: { planId: 'premium', planInterval: 'month', at: ts(AT) } }),
        tz,
        NOW,
      ),
    ).toBe(
      'Changes to Premium, billed monthly, on Mon 14 Dec. You keep yearly billing until then.',
    );
    expect(scheduledChangeLine(premium({ status: 'past_due' }), tz, NOW)).not.toBeNull();
    expect(
      scheduledChangeLine(premium({ status: 'suspended', suspendedFromStatus: 'active' }), tz, NOW),
    ).not.toBeNull();
  });

  it('nothing to say: none pending, already come, canceling, or ended', () => {
    expect(scheduledChangeLine(premium({ scheduledChange: undefined }), tz, NOW)).toBeNull();
    expect(scheduledChangeLine(premium(), tz, AT)).toBeNull();
    expect(scheduledChangeLine(premium({ cancelAtPeriodEnd: true }), tz, NOW)).toBeNull();
    expect(scheduledChangeLine(premium({ status: 'canceled' }), tz, NOW)).toBeNull();
    expect(scheduledChangeLine(premium({ provider: 'none' }), tz, NOW)).toBeNull();
  });
});

describe('Premium covers up to 3 companies (D-200)', () => {
  const premium = (over: Partial<SubscriptionDoc> = {}) =>
    sub({
      status: 'active',
      planId: 'premium',
      planInterval: 'year',
      provider: 'stripe',
      currentPeriodEnd: ts(NOW + 100 * DAY),
      ...over,
    });
  const coveredBy = { companyId: 'f'.repeat(32), companyName: 'Harbor Print Co.' };
  const covers = [
    { companyId: 'a'.repeat(32), companyName: 'Harbor North' },
    { companyId: 'b'.repeat(32), companyName: 'Harbor West' },
  ];

  it('a covered company: included while Premium is paid; read-only words once it ended', () => {
    const live = premium({ provider: 'none', coveredBy });
    expect(coveredLive(live)).toBe(true);
    expect(coveredLive(premium({ provider: 'none', coveredBy, status: 'past_due' }))).toBe(true);
    expect(coveredLine(live)).toBe(
      'Included in the Premium plan of Harbor Print Co., whose managers handle billing on its Billing page.',
    );
    const ended = premium({ provider: 'none', coveredBy, status: 'canceled' });
    expect(coveredLive(ended)).toBe(false);
    expect(coveredLine(ended)).toContain('has ended, so this company is read-only');
    expect(coveredLine(premium())).toBeNull();
    expect(coveredLive(premium())).toBe(false);
  });

  it('a Premium company names what it includes, and when they would become read-only', () => {
    expect(coversLine(premium(), 'UTC', NOW)).toBeNull();
    expect(coversLine(premium({ covers }), 'UTC', NOW)).toBe(
      'Premium also includes “Harbor North” and “Harbor West”.',
    );
    expect(coversLine(premium({ covers, cancelAtPeriodEnd: true }), 'UTC', NOW)).toMatch(
      /^Premium also includes “Harbor North” and “Harbor West”\. They become read-only on .+, when Premium ends\.$/,
    );
    expect(
      coversLine(
        premium({
          covers: covers.slice(0, 1),
          scheduledChange: { planId: 'ultra', planInterval: 'year', at: ts(NOW + 100 * DAY) },
        }),
        'UTC',
        NOW,
      ),
    ).toMatch(/It becomes read-only on .+, when the change to Ultra takes effect\.$/);
    expect(coversLine(premium({ covers, status: 'canceled' }), 'UTC', NOW)).toBe(
      '“Harbor North” and “Harbor West” are read-only until this company has Premium again.',
    );
  });

  it('the plan cards say how many companies each plan includes', () => {
    expect(planFeatures({ planId: 'premium', maxItems: 2000, maxMembers: 15 })).toContain(
      'Up to 3 companies, each with these limits',
    );
    expect(planFeatures({ planId: 'ultra', maxItems: 500, maxMembers: 7 })).toContain('1 company');
  });
});
