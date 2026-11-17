import { randomUUID } from 'node:crypto';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  companyDocSchema,
  memberDocSchema,
  membershipMirrorDocSchema,
  subscriptionDocSchema,
} from '@pilotbin/shared';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  Timestamp,
  updateDoc,
  type DocumentData,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { clearAuth, createUser, markEmailVerified, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { RACE_TIMEOUT_MS } from '../support/timeouts';

/**
 * Premium covers up to 3 companies (D-200), over the real callable and transactions: past the
 * per-person cap (1), a company is created only inside a Premium subscription the caller manages,
 * which includes up to 2 more, with full access and no trial of its own.
 */
let env: RulesTestEnvironment;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await clearAuth();
  // The seed's cap: one company per person (D-200).
  await seedConfig(env);
});

const DAY = 86_400_000;
const LIMIT: CallResult = {
  status: 400,
  body: { error: { status: 'FAILED_PRECONDITION', message: 'COMPANY_LIMIT_REACHED' } },
};

const verified = async (name: string) =>
  markEmailVerified(await createUser(`${name}@example.com`, name));
const create = (user: TestUser, name = 'Harbor North') =>
  call(
    'createCompany',
    { name, timezone: 'America/Toronto', requestId: randomUUID() },
    user.idToken,
  );
const idOf = (res: CallResult) => (res.body.result as { companyId: string }).companyId;

async function read(path: string): Promise<DocumentData | undefined> {
  let data: DocumentData | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

async function count(path: string): Promise<number> {
  let n = 0;
  await asAdmin(env, async (db) => {
    n = (await getDocs(collection(db, path))).size;
  });
  return n;
}

/** The company's subscription as the webhook leaves a paid one (D-178). */
async function subscribe(companyId: string, over: Record<string, unknown> = {}) {
  await asAdmin(env, async (db) => {
    await updateDoc(doc(db, `companies/${companyId}/billing/subscription`), {
      status: 'active',
      planId: 'premium',
      planInterval: 'year',
      currency: 'cad',
      currentPeriodStart: Timestamp.fromMillis(Date.now() - DAY),
      currentPeriodEnd: Timestamp.fromMillis(Date.now() + 300 * DAY),
      provider: 'stripe',
      providerCustomerId: 'cus_test',
      providerSubscriptionId: 'sub_test',
      ...over,
    });
  });
}

/** Makes `user` an active manager of `companyId` (member document and mirror). */
async function addManager(companyId: string, user: TestUser, companyName: string) {
  await asAdmin(env, async (db) => {
    const joinedAt = Timestamp.now();
    await setDoc(
      doc(db, `companies/${companyId}/members/${user.uid}`),
      memberDocSchema.parse({
        uid: user.uid,
        email: user.email,
        displayName: 'Bob',
        role: 'manager',
        status: 'active',
        joinedAt,
        invitedBy: null,
      }),
    );
    await setDoc(
      doc(db, `users/${user.uid}/memberships/${companyId}`),
      membershipMirrorDocSchema.parse({
        companyId,
        companyName,
        role: 'manager',
        status: 'active',
        joinedAt,
      }),
    );
  });
}

describe('Premium covers up to 3 companies (D-200)', () => {
  it('without Premium: one company per person', async () => {
    const ada = await verified('ada');
    expect((await create(ada, 'Harbor Print')).status).toBe(200);
    expect(await create(ada)).toEqual(LIMIT);
    expect((await read(`users/${ada.uid}`))?.['companiesCreatedCount']).toBe(1);
  });

  it('Starter or Ultra paid: still one company', async () => {
    const ada = await verified('ada');
    const sponsor = idOf(await create(ada, 'Harbor Print'));
    await subscribe(sponsor, { planId: 'ultra' });
    expect(await create(ada)).toEqual(LIMIT);
  });

  it('with Premium: two more, included (full access, no trial, no claim); a fourth refused', async () => {
    const ada = await verified('ada');
    const sponsor = idOf(await create(ada, 'Harbor Print'));
    await subscribe(sponsor);
    const claimsBefore = await count('trialClaims');

    const north = idOf(await create(ada, 'Harbor North'));
    const west = idOf(await create(ada, 'Harbor West'));
    expect(await create(ada, 'Harbor East')).toEqual(LIMIT);

    for (const id of [north, west]) {
      const company = companyDocSchema.parse(await read(`companies/${id}`));
      expect(company).toMatchObject({ planId: 'premium', accessMode: 'full' });
      const sub = subscriptionDocSchema.parse(await read(`companies/${id}/billing/subscription`));
      expect(sub).toMatchObject({
        status: 'active',
        planId: 'premium',
        planInterval: 'year',
        currency: 'cad',
        provider: 'none',
        coveredBy: { companyId: sponsor, companyName: 'Harbor Print' },
      });
      expect(sub.currentPeriodEnd?.toMillis()).toBeGreaterThan(Date.now() + 200 * DAY);
    }
    const sponsorSub = subscriptionDocSchema.parse(
      await read(`companies/${sponsor}/billing/subscription`),
    );
    expect(sponsorSub.covers).toEqual([
      { companyId: north, companyName: 'Harbor North' },
      { companyId: west, companyName: 'Harbor West' },
    ]);
    // No trial claim was used or written by the included companies.
    expect(await count('trialClaims')).toBe(claimsBefore);
    expect((await read(`users/${ada.uid}`))?.['companiesCreatedCount']).toBe(3);
    // Each side says so in its Activity.
    expect(await count(`companies/${sponsor}/auditLog`)).toBeGreaterThanOrEqual(3);
  });

  it(
    'creations at once never take more than the 2 places',
    async () => {
      const ada = await verified('ada');
      const sponsor = idOf(await create(ada, 'Harbor Print'));
      await subscribe(sponsor);
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) => create(ada, `Branch ${String(i)}`)),
      );
      const ok = results.filter((r) => r.status === 200);
      expect(ok).toHaveLength(2);
      for (const r of results.filter((x) => x.status !== 200)) expect(r).toEqual(LIMIT);
      const sponsorSub = subscriptionDocSchema.parse(
        await read(`companies/${sponsor}/billing/subscription`),
      );
      expect(sponsorSub.covers?.map((c) => c.companyId).sort()).toEqual(ok.map(idOf).sort());
    },
    RACE_TIMEOUT_MS,
  );

  it('another manager of the Premium company may use its places too', async () => {
    const ada = await verified('ada');
    const bob = await verified('bob');
    const sponsor = idOf(await create(ada, 'Harbor Print'));
    await subscribe(sponsor);
    expect((await create(bob, 'Bob First')).status).toBe(200);
    await addManager(sponsor, bob, 'Harbor Print');
    const res = await create(bob, 'Harbor Bob');
    expect(res.status).toBe(200);
    expect(
      (await read(`companies/${idOf(res)}/billing/subscription`))?.['coveredBy'],
    ).toMatchObject({ companyId: sponsor });
  });

  it.each([
    ['cancelled', { status: 'canceled', currentPeriodEnd: Timestamp.fromMillis(Date.now() - DAY) }],
    [
      'past due beyond its grace',
      { status: 'past_due', graceEndsAt: Timestamp.fromMillis(Date.now() - 1000) },
    ],
    ['suspended by an operator', { status: 'suspended', suspendedFromStatus: 'active' }],
  ])('Premium %s: no place', async (_label, over) => {
    const ada = await verified('ada');
    const sponsor = idOf(await create(ada, 'Harbor Print'));
    await subscribe(sponsor, over);
    expect(await create(ada)).toEqual(LIMIT);
  });

  it('past due inside its grace still counts', async () => {
    const ada = await verified('ada');
    const sponsor = idOf(await create(ada, 'Harbor Print'));
    await subscribe(sponsor, {
      status: 'past_due',
      graceEndsAt: Timestamp.fromMillis(Date.now() + 3 * DAY),
    });
    const res = await create(ada);
    expect(res.status).toBe(200);
    expect((await read(`companies/${idOf(res)}/billing/subscription`))?.['status']).toBe(
      'past_due',
    );
  });

  it('an included company is never a sponsor itself', async () => {
    const ada = await verified('ada');
    const bob = await verified('bob');
    const sponsor = idOf(await create(ada, 'Harbor Print'));
    await subscribe(sponsor);
    const north = idOf(await create(ada, 'Harbor North'));
    // Bob manages only the included company (and his own first one).
    expect((await create(bob, 'Bob First')).status).toBe(200);
    await addManager(north, bob, 'Harbor North');
    expect(await create(bob, 'Bob Second')).toEqual(LIMIT);
  });

  it('clients can’t write the links (the billing documents are server-only)', async () => {
    const ada = await verified('ada');
    const sponsor = idOf(await create(ada, 'Harbor Print'));
    const db = env.authenticatedContext(ada.uid, { email_verified: true }).firestore();
    await expect(
      updateDoc(doc(db, `companies/${sponsor}/billing/subscription`), { covers: [] }),
    ).rejects.toThrow();
  });
});
