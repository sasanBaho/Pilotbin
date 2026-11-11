import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { fixedClock, subscriptionDocSchema, type StripeSubscriptionView } from '@pilotbin/shared';
import { doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { connectAdmin } from '../../functions/src/operator/connect';
import { processStripeEvent } from '../../functions/src/features/billing/service/stripe-events';
import type { BillingGateway } from '../../functions/src/features/billing/stripe-gateway';
import {
  asAdmin,
  COMPANY_A,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * The Stripe webhook's event handling (D-178 §8.4) over real Firestore transactions, with Stripe
 * faked: the whole trial → paid → failed → paid → canceled sequence, duplicates, two deliveries at
 * once, and the company's access as the entitlement step reads it.
 */
let env: RulesTestEnvironment;
let actors: Actors;
const DAY = 86_400_000;
let now = Date.now();

let current: StripeSubscriptionView;
const gateway = {
  retrieveSubscription: (id: string) => Promise.resolve({ ...current, id }),
} as unknown as BillingGateway;
const deps = () => ({ gateway, clock: fixedClock(new Date(now)) });
const stripeSub = (over: Partial<StripeSubscriptionView> = {}): StripeSubscriptionView => ({
  id: 'sub_1',
  customerId: 'cus_A',
  status: 'active',
  currency: 'cad',
  cancelAtPeriodEnd: false,
  cancelAtMs: null,
  canceledAtMs: null,
  endedAtMs: null,
  trialEndMs: null,
  items: [
    {
      priceId: 'price_s',
      lookupKey: 'starter_monthly',
      currentPeriodStartMs: now,
      currentPeriodEndMs: now + 30 * DAY,
    },
  ],
  ...over,
});
let n = 0;
const event = (type = 'customer.subscription.updated') => ({
  id: `evt_${String((n += 1))}`,
  type,
  subscriptionId: 'sub_1',
});

async function read(path: string) {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}
const subscription = async () =>
  subscriptionDocSchema.parse(await read(`companies/${COMPANY_A}/billing/subscription`));

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  connectAdmin({ mode: 'emulator', project: PROJECT_ID });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  now = Date.now();
  await clearAuth();
  actors = await createActors();
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A, { providerCustomerId: 'cus_A' });
  await asAdmin(env, async (db) => {
    await setDoc(doc(db, 'stripeCustomers/cus_A'), {
      companyId: COMPANY_A,
      createdAt: Timestamp.now(),
    });
  });
  current = stripeSub();
});

describe('the Stripe webhook on the emulator (D-178)', () => {
  it('trial → paid → payment failed (grace) → paid → canceled', async () => {
    current = stripeSub({ status: 'trialing', trialEndMs: now + 20 * DAY });
    await processStripeEvent(event('checkout.session.completed'), deps());
    expect(await subscription()).toMatchObject({
      status: 'active',
      planId: 'starter',
      currency: 'cad',
    });

    current = stripeSub({ status: 'past_due' });
    await processStripeEvent(event('invoice.payment_failed'), deps());
    const failed = await subscription();
    expect(failed.status).toBe('past_due');
    expect(failed.graceEndsAt?.toMillis()).toBe(now + 7 * DAY);

    current = stripeSub();
    await processStripeEvent(event('invoice.paid'), deps());
    expect(await subscription()).toMatchObject({ status: 'active' });
    expect((await subscription()).graceEndsAt).toBeUndefined();

    current = stripeSub({ status: 'canceled', canceledAtMs: now, endedAtMs: now });
    await processStripeEvent(event('customer.subscription.deleted'), deps());
    expect((await subscription()).status).toBe('canceled');
    expect(await read(`companies/${COMPANY_A}`)).toMatchObject({ accessMode: 'read_only' });
    // One audit entry per change, none for the payment that didn't change the status twice.
    let audits = 0;
    await asAdmin(env, async (db) => {
      const { getDocs, collection } = await import('firebase/firestore');
      audits = (await getDocs(collection(db, `companies/${COMPANY_A}/auditLog`))).docs.filter(
        (d) => d.data()['action'] === 'billing.subscription_changed',
      ).length;
    });
    expect(audits).toBe(4);
  });

  it('the same event delivered twice at once: applied once', async () => {
    const one = event();
    const results = await Promise.all([
      processStripeEvent(one, deps()),
      processStripeEvent(one, deps()),
    ]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['applied', 'duplicate']);
    expect((await subscription()).version).toBe(2);
  });

  it('two different events at once both end in the latest state', async () => {
    await Promise.all([processStripeEvent(event(), deps()), processStripeEvent(event(), deps())]);
    expect(await subscription()).toMatchObject({ status: 'active', provider: 'stripe' });
  });
});
