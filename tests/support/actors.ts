import type { RulesTestContext, RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  companyDocSchema,
  memberDocSchema,
  membershipMirrorDocSchema,
  type MemberRole,
  type MemberStatus,
  subscriptionDocSchema,
  usageDocSchema,
  type UsageDoc,
} from '@pilotbin/shared';
import { doc, setDoc, Timestamp, updateDoc } from 'firebase/firestore';

import { createUser, markEmailVerified, setCustomClaims, type TestUser } from './auth-emulator';

/** Well-formed company IDs (32 lowercase hex, D-034). UNKNOWN is never created. */
export const COMPANY_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
export const COMPANY_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
export const COMPANY_UNKNOWN = 'cccccccccccccccccccccccccccccccc';

const COMPANY_NAMES: Record<string, string> = {
  [COMPANY_A]: 'Acme Signs',
  [COMPANY_B]: 'Bolt Print',
};

/** The actors of SECURITY §4 / TEST_STRATEGY §4. Anon is simply "no token". */
export interface Actors {
  /** Manager of A. */
  alice: TestUser;
  /** Employee of A. */
  bob: TestUser;
  /** Manager of B. */
  carol: TestUser;
  /** Signed in, verified, no membership anywhere. */
  dave: TestUser;
  /** Removed from A (was a manager there). */
  eve: TestUser;
  /** No membership; every token carries FORGED_CLAIMS. */
  mallory: TestUser;
}

export const DISPLAY_NAMES: Record<keyof Actors, string> = {
  alice: 'Alice Manager',
  bob: 'Bob Employee',
  carol: 'Carol Manager',
  dave: 'Dave Outsider',
  eve: 'Eve Removed',
  mallory: 'Mallory Forger',
};

/** Claims an attacker would like the server to trust. The server must ignore every one. */
export const FORGED_CLAIMS = {
  platformAdmin: true,
  admin: true,
  role: 'manager',
  companyId: COMPANY_A,
  companies: { [COMPANY_A]: 'manager', [COMPANY_B]: 'manager' },
};

export async function createActors(): Promise<Actors> {
  const keys = Object.keys(DISPLAY_NAMES) as Array<keyof Actors>;
  const users = await Promise.all(
    keys.map(async (key) =>
      markEmailVerified(await createUser(`${key}@example.com`, DISPLAY_NAMES[key])),
    ),
  );
  const actors = Object.fromEntries(keys.map((key, i) => [key, users[i]])) as unknown as Actors;
  actors.mallory = await setCustomClaims(actors.mallory, FORGED_CLAIMS);
  return actors;
}

type AdminDb = ReturnType<RulesTestContext['firestore']>;

/** Writes through the admin path (rules bypassed), as the server does. */
export async function asAdmin(
  env: RulesTestEnvironment,
  write: (db: AdminDb) => Promise<void>,
): Promise<void> {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await write(ctx.firestore());
  });
}

/** companies/{cid}, schema-checked; companies other than A and B are named "Test Company". */
export async function seedCompany(
  db: AdminDb,
  companyId: string,
  createdBy: TestUser,
): Promise<void> {
  const company = {
    name: COMPANY_NAMES[companyId] ?? 'Test Company',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: Timestamp.now(),
    settings: {
      units: [
        { label: 'each', precision: 0 },
        { label: 'kg', precision: 3 },
      ],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
    },
    createdAt: Timestamp.now(),
    createdBy: createdBy.uid,
    updatedAt: Timestamp.now(),
    version: 1,
  };
  await setDoc(doc(db, `companies/${companyId}`), companyDocSchema.parse(company));
}

/** Seeds members/{uid} and its users/{uid}/memberships mirror, both schema-checked. */
export async function seedMember(
  db: AdminDb,
  companyId: string,
  user: TestUser,
  displayName: string,
  role: MemberRole,
  status: MemberStatus = 'active',
): Promise<void> {
  const joinedAt = Timestamp.now();
  const member = {
    uid: user.uid,
    email: user.email,
    displayName,
    role,
    status,
    joinedAt,
    invitedBy: null,
    ...(status === 'removed' ? { removedAt: Timestamp.now(), removedBy: user.uid } : {}),
  };
  await setDoc(
    doc(db, `companies/${companyId}/members/${user.uid}`),
    memberDocSchema.parse(member),
  );
  const mirror = {
    companyId,
    companyName: COMPANY_NAMES[companyId],
    role,
    status,
    joinedAt,
  };
  await setDoc(
    doc(db, `users/${user.uid}/memberships/${companyId}`),
    membershipMirrorDocSchema.parse(mirror),
  );
}

/** Companies A and B with the canonical memberships. UNKNOWN is deliberately absent. */
export async function seedTenants(env: RulesTestEnvironment, actors: Actors): Promise<void> {
  await asAdmin(env, async (db) => {
    await seedCompany(db, COMPANY_A, actors.alice);
    await seedCompany(db, COMPANY_B, actors.carol);
    await seedMember(db, COMPANY_A, actors.alice, DISPLAY_NAMES.alice, 'manager');
    await seedMember(db, COMPANY_A, actors.bob, DISPLAY_NAMES.bob, 'employee');
    await seedMember(db, COMPANY_A, actors.eve, DISPLAY_NAMES.eve, 'manager', 'removed');
    await seedMember(db, COMPANY_B, actors.carol, DISPLAY_NAMES.carol, 'manager');
    // createCompany writes meta/usage with the company (D-067): A has Alice and Bob active.
    await seedUsage(db, COMPANY_A, { activeMemberCount: 2 });
    await seedUsage(db, COMPANY_B, { activeMemberCount: 1 });
  });
}

/** companies/{cid}/meta/usage, schema-checked; counts default to an empty company. */
export async function seedUsage(
  db: AdminDb,
  companyId: string,
  counts: Partial<UsageDoc> = {},
): Promise<void> {
  await setDoc(
    doc(db, `companies/${companyId}/meta/usage`),
    usageDocSchema.parse({
      activeMemberCount: 0,
      pendingInviteCount: 0,
      itemCount: 0,
      storageBytes: 0,
      ...counts,
    }),
  );
}

/** Server-side membership change (as removeMember / updateMemberRole will do), doc and mirror. */
export async function updateMembership(
  env: RulesTestEnvironment,
  companyId: string,
  user: TestUser,
  fields: { role?: MemberRole; status?: MemberStatus },
): Promise<void> {
  await asAdmin(env, async (db) => {
    await updateDoc(doc(db, `companies/${companyId}/members/${user.uid}`), fields);
    await updateDoc(doc(db, `users/${user.uid}/memberships/${companyId}`), fields);
  });
}

/**
 * Seeds companies/{cid}/billing/subscription: a running trial by default (D-059 resolves the
 * access mode from it). `overrides` changes status or dates, e.g. an expired or suspended one.
 */
export async function seedSubscription(
  env: RulesTestEnvironment,
  companyId: string,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  await asAdmin(env, async (db) => {
    await setDoc(
      doc(db, `companies/${companyId}/billing/subscription`),
      subscriptionDocSchema.parse({
        status: 'trialing',
        trialStartedAt: Timestamp.fromMillis(now - hour),
        trialEndsAt: Timestamp.fromMillis(now + 24 * hour),
        planId: 'trial',
        cancelAtPeriodEnd: false,
        provider: 'none',
        updatedAt: Timestamp.fromMillis(now),
        version: 1,
        ...overrides,
      }),
    );
  });
}

/**
 * Users for business races (D-075, D-072): several managers acting at once, each with their own
 * per-user rate-limit counter. Ten parallel calls from one user would also race that counter, and
 * contention there is refused as RATE_LIMITED by design (D-066), which is not the race under
 * test. Create them once per file; seed them into the company in each test.
 */
export async function createRaceUsers(count: number, prefix: string): Promise<TestUser[]> {
  return Promise.all(
    Array.from({ length: count }, async (_, i) =>
      markEmailVerified(
        await createUser(`${prefix}-${String(i)}@example.com`, `Racer ${String(i)}`),
      ),
    ),
  );
}

/** Makes each user an active manager of the company (member doc and membership mirror). */
export async function seedRaceManagers(
  env: RulesTestEnvironment,
  companyId: string,
  users: readonly TestUser[],
): Promise<void> {
  await asAdmin(env, async (db) => {
    for (const [i, user] of users.entries()) {
      await seedMember(db, companyId, user, `Racer ${String(i)}`, 'manager');
    }
  });
}
