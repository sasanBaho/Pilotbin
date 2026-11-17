import { createHmac, randomUUID } from 'node:crypto';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  auditEntryDocSchema,
  subscriptionDocSchema,
  trialClaimDocSchema,
  trialClaimExpiresAtMs,
} from '@pilotbin/shared';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  Timestamp,
  type DocumentData,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import {
  changeEmail,
  clearAuth,
  createUser,
  markEmailVerified,
  type TestUser,
} from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig, seededConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * D-057: one trial per person. Claims are keyed hashes of the normalized email and the uid,
 * written in the createCompany transaction. The expected claim IDs are re-derived here from the
 * emulator key (scripts/write-emulator-secrets.mjs), independently of the function code.
 */
const EMULATOR_KEY = /TRIAL_CLAIM_HMAC_KEY: '([^']+)'/.exec(
  readRepoFile('scripts/write-emulator-secrets.mjs'),
)?.[1];
if (EMULATOR_KEY === undefined) throw new Error('emulator trial key not found');
const KEY: string = EMULATOR_KEY;

const hmac = (value: string) => createHmac('sha256', KEY).update(value).digest('hex');
const emailClaimId = (normalized: string) => `v1_e_${hmac(`email:${normalized}`)}`;
const uidClaimId = (uid: string) => `v1_u_${hmac(`uid:${uid}`)}`;

const DAY_MS = 24 * 60 * 60 * 1000;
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
  // These tests make several companies per person; the per-person cap (1 since D-200) isn't
  // what they're about.
  await seedConfig(env, { config: { maxCompaniesPerUser: 5 } });
});

async function verifiedUser(email: string): Promise<TestUser> {
  return markEmailVerified(await createUser(email, 'Sam Owner'));
}

const create = (user: TestUser, requestId: string = randomUUID()) =>
  call(
    'createCompany',
    { name: 'Maple Hardware', timezone: 'America/Toronto', requestId },
    user.idToken,
  );

const companyIdOf = (res: CallResult) => {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.result as { companyId: string }).companyId;
};

async function read(path: string): Promise<DocumentData | undefined> {
  let data: DocumentData | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

async function claims(): Promise<Array<{ id: string; data: DocumentData }>> {
  let out: Array<{ id: string; data: DocumentData }> = [];
  await asAdmin(env, async (db) => {
    out = (await getDocs(collection(db, 'trialClaims'))).docs.map((d) => ({
      id: d.id,
      data: d.data(),
    }));
  });
  return out;
}

async function trialOf(companyId: string) {
  const sub = subscriptionDocSchema.parse(
    await read(`companies/${companyId}/billing/subscription`),
  );
  const company = await read(`companies/${companyId}`);
  const audit = await new Promise<DocumentData[]>((resolve) => {
    void asAdmin(env, async (db) => {
      resolve(
        (await getDocs(collection(db, `companies/${companyId}/auditLog`))).docs.map((d) =>
          d.data(),
        ),
      );
    });
  });
  return {
    status: sub.status,
    days: (sub.trialEndsAt.toMillis() - sub.trialStartedAt.toMillis()) / DAY_MS,
    accessMode: company?.['accessMode'] as string,
    audit: auditEntryDocSchema.parse(audit[0]).metadata,
  };
}

describe('trial claims (D-057)', () => {
  it('first company: the full trial, and both claims recorded as keyed hashes only', async () => {
    const sam = await verifiedUser('Sam.Owner+shop@Gmail.com');
    const companyId = companyIdOf(await create(sam));
    expect(await trialOf(companyId)).toEqual({
      status: 'trialing',
      days: seededConfig.trialDays,
      accessMode: 'full',
      audit: { planId: 'trial', trialDays: seededConfig.trialDays, trial: 'first' },
    });

    const stored = await claims();
    expect(stored.map((c) => c.id).sort()).toEqual(
      [emailClaimId('samowner@gmail.com'), uidClaimId(sam.uid)].sort(),
    );
    for (const claim of stored) {
      const parsed = trialClaimDocSchema.parse(claim.data);
      expect(parsed.claimCount).toBe(1);
      expect(Object.keys(claim.data).sort()).toEqual(
        ['claimCount', 'expiresAt', 'firstClaimedAt', 'keyVersion', 'kind', 'lastClaimedAt'].sort(),
      );
      // D-188: the TTL policy deletes it 3 years after this trial.
      expect(parsed.expiresAt?.toMillis()).toBe(
        trialClaimExpiresAtMs(parsed.lastClaimedAt.toMillis()),
      );
    }
    const everything = JSON.stringify(stored).toLowerCase();
    for (const secret of ['sam', 'owner', 'gmail', sam.uid.toLowerCase(), companyId]) {
      expect(everything).not.toContain(secret);
    }
  });

  it('second company for the same person: repeatTrialDays 0 → no trial, read-only from the start', async () => {
    const sam = await verifiedUser('sam@example.com');
    companyIdOf(await create(sam));
    const second = companyIdOf(await create(sam));
    const trial = await trialOf(second);
    expect(trial).toEqual({
      status: 'trial_expired',
      days: 0,
      accessMode: 'read_only',
      audit: { planId: 'trial', trialDays: 0, trial: 'repeat' },
    });
    for (const claim of await claims()) {
      const parsed = trialClaimDocSchema.parse(claim.data);
      expect(parsed.claimCount).toBe(2);
      // A later trial moves the expiry: 3 years after the last one (D-188).
      expect(parsed.expiresAt?.toMillis()).toBe(
        trialClaimExpiresAtMs(parsed.lastClaimedAt.toMillis()),
      );
    }
  });

  it('repeatTrialDays above 0 gives a shorter trial', async () => {
    await seedConfig(env, { config: { repeatTrialDays: 7, maxCompaniesPerUser: 5 } });
    const sam = await verifiedUser('sam@example.com');
    companyIdOf(await create(sam));
    const trial = await trialOf(companyIdOf(await create(sam)));
    expect([trial.status, trial.days, trial.accessMode]).toEqual(['trialing', 7, 'full']);
  });

  it.each([
    ['Gmail dots, case and +alias', 'samowner@gmail.com', 'S.A.M.Owner+again@googlemail.com'],
    ['a +alias on any domain', 'sam@example.com', 'sam+second@example.com'],
    // (Case alone cannot be tested here: Firebase Auth already treats emails case-insensitively;
    // case folding is covered by the normalization unit tests.)
  ])(
    'a new account with %s of a used email gets the repeat trial',
    async (_label, first, alias) => {
      companyIdOf(await create(await verifiedUser(first)));
      const other = await verifiedUser(alias);
      expect((await trialOf(companyIdOf(await create(other)))).status).toBe('trial_expired');
    },
  );

  it('a different inbox gets its own first trial', async () => {
    companyIdOf(await create(await verifiedUser('sam@example.com')));
    const other = await verifiedUser('samuel@example.com');
    expect((await trialOf(companyIdOf(await create(other)))).status).toBe('trialing');
  });

  it('the same uid with a changed email gets the repeat trial (uid claim)', async () => {
    const sam = await verifiedUser('sam@example.com');
    companyIdOf(await create(sam));
    const moved = await changeEmail(sam, 'sam.new@example.org');
    expect((await trialOf(companyIdOf(await create(moved)))).status).toBe('trial_expired');
  });

  it('a returned slot (counter back to 0, as Phase 8 deletion will do) never returns the trial', async () => {
    const sam = await verifiedUser('sam@example.com');
    companyIdOf(await create(sam));
    const resetCounter = async () => {
      await asAdmin(env, async (db) => {
        await setDoc(doc(db, `users/${sam.uid}`), { companiesCreatedCount: 0 }, { merge: true });
      });
    };
    // Same email and uid: both claims say "used".
    await resetCounter();
    expect((await trialOf(companyIdOf(await create(sam)))).status).toBe('trial_expired');
    // New email, same uid, counter 0: only the uid claim can say "used".
    await resetCounter();
    const moved = await changeEmail(sam, 'brand.new@example.org');
    expect((await trialOf(companyIdOf(await create(moved)))).status).toBe('trial_expired');
  });

  it('a user who created a company before claims existed counts as having used a trial', async () => {
    const sam = await verifiedUser('legacy@example.com');
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, `users/${sam.uid}`), {
        email: sam.email,
        emailVerified: true,
        displayName: 'Sam Owner',
        companiesCreatedCount: 1,
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
    });
    expect((await trialOf(companyIdOf(await create(sam)))).status).toBe('trial_expired');
  });

  it('a retry with the same requestId changes no claim', async () => {
    const sam = await verifiedUser('sam@example.com');
    const requestId = randomUUID();
    const companyId = companyIdOf(await create(sam, requestId));
    const before = await claims();
    const retry = await create(sam, requestId);
    expect(retry.body.result).toEqual({ companyId, created: false });
    expect(await claims()).toEqual(before);
    expect((await trialOf(companyId)).status).toBe('trialing');
  });

  it('two concurrent creations by a new user produce exactly one first trial', async () => {
    const sam = await verifiedUser('sam@example.com');
    const [a, b] = await Promise.all([create(sam), create(sam)]);
    const statuses = [await trialOf(companyIdOf(a)), await trialOf(companyIdOf(b))].map(
      (t) => t.status,
    );
    expect(statuses.sort()).toEqual(['trial_expired', 'trialing']);
    for (const claim of await claims()) expect(claim.data['claimCount']).toBe(2);
  });

  it('fails closed without repeatTrialDays in config: nothing is written, not even a claim', async () => {
    await asAdmin(env, async (db) => {
      const config = (await getDoc(doc(db, 'platformConfig/global'))).data() ?? {};
      const rest = Object.fromEntries(
        Object.entries(config).filter(([key]) => key !== 'repeatTrialDays'),
      );
      await setDoc(doc(db, 'platformConfig/global'), rest);
    });
    const res = await create(await verifiedUser('sam@example.com'));
    expect(res).toEqual({
      status: 500,
      body: { error: { status: 'INTERNAL', message: 'INTERNAL' } },
    });
    expect(await claims()).toEqual([]);
  });

  it('a failure midway leaves no claim (same transaction)', async () => {
    const sam = await verifiedUser('sam@example.com');
    const res = await call(
      'probeCreateCompanyFault',
      { name: 'Maple Hardware', timezone: 'America/Toronto', requestId: randomUUID() },
      sam.idToken,
    );
    expect(res.status).toBe(500);
    expect(await claims()).toEqual([]);
    // The next real attempt is still the first trial.
    expect((await trialOf(companyIdOf(await create(sam)))).status).toBe('trialing');
  });
});
