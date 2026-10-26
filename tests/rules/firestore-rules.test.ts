import { readFileSync } from 'node:fs';

import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  COLLECTION_REGISTRY,
  type CollectionEntry,
  type ReadAccess,
  type RegisteredPath,
} from '@pilotbin/shared';
import {
  collection,
  collectionGroup,
  deleteDoc,
  deleteField,
  doc,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  FORGED_CLAIMS,
  seedTenants,
  updateMembership,
  type Actors,
} from '../support/actors';
import type { TestUser } from '../support/auth-emulator';
import { assertProjectIsDemo, emulators, PROJECT_ID, REPO_ROOT } from '../support/emulators';
import {
  COVERAGE_DIR,
  fetchCoverage,
  summarize,
  writeCoverageArtifact,
} from '../support/rules-coverage';

/**
 * Firestore rules v1 (Phase 1 task 6, D-050), tested against DATABASE_SCHEMA §8 through the
 * collection registry: every registered path is read, listed, and written by every actor of
 * SECURITY §4, and the expected outcome is derived from the registry's access intent.
 */

const RULES_PATH = 'firebase/firestore.rules';
const RULES = readFileSync(`${REPO_ROOT}${RULES_PATH}`, 'utf8');
/** A claim ID of the real shape (D-057); the value is a fixture, not a real hash. */
const TRIAL_CLAIM_ID = `v1_e_${'ab'.repeat(32)}`;
/** A rate-limit counter ID of the real shape (D-066). */
const RATE_COUNTER_ID = 'writesPerMinutePerUser:u:alice:29338741';

let env: RulesTestEnvironment;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: RULES },
  });
});

afterAll(async () => {
  await env.cleanup();
});

// --- Actors -------------------------------------------------------------------------------

type ContextDb = ReturnType<RulesTestContext['firestore']>;

interface Actor {
  uid: string | null;
  verified: boolean;
  context: () => RulesTestContext;
}

const verifiedAs =
  (uid: string, claims: Record<string, unknown> = {}) =>
  () =>
    env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true, ...claims });

/** SECURITY §4 actors, plus unverified variants of real members. */
const ACTORS: Record<string, Actor> = {
  alice: { uid: 'alice', verified: true, context: verifiedAs('alice') }, // manager of A
  bob: { uid: 'bob', verified: true, context: verifiedAs('bob') }, // employee of A
  carol: { uid: 'carol', verified: true, context: verifiedAs('carol') }, // manager of B
  dave: { uid: 'dave', verified: true, context: verifiedAs('dave') }, // no membership
  eve: { uid: 'eve', verified: true, context: verifiedAs('eve') }, // removed from A
  mallory: { uid: 'mallory', verified: true, context: verifiedAs('mallory', FORGED_CLAIMS) },
  anon: { uid: null, verified: false, context: () => env.unauthenticatedContext() },
  // Bob's own account, email not verified: membership must not help (FR-AUTH-02).
  bobUnverified: {
    uid: 'bob',
    verified: false,
    context: () => env.authenticatedContext('bob', { email_verified: false }),
  },
  // Alice with a token that carries no email_verified claim at all.
  aliceNoClaim: {
    uid: 'alice',
    verified: false,
    context: () => env.authenticatedContext('alice', {}),
  },
};
const ACTOR_NAMES = Object.keys(ACTORS);

/** Active roles as seeded. Eve is `removed` in A, so she has no active role anywhere. */
const ROLES: Record<string, Record<string, 'employee' | 'manager'>> = {
  [COMPANY_A]: { alice: 'manager', bob: 'employee' },
  [COMPANY_B]: { carol: 'manager' },
};

const user = (uid: string) => ({ uid, email: `${uid}@example.com` }) as TestUser;
const SEED_ACTORS = {
  alice: user('alice'),
  bob: user('bob'),
  carol: user('carol'),
  dave: user('dave'),
  eve: user('eve'),
  mallory: user('mallory'),
} satisfies Actors;

// --- Seed ---------------------------------------------------------------------------------

const now = () => Timestamp.now();

function profile(uid: string) {
  return {
    displayName: uid,
    email: `${uid}@example.com`,
    emailVerified: true,
    companiesCreatedCount: 0,
    createdAt: now(),
    updatedAt: now(),
  };
}

beforeEach(async () => {
  await env.clearFirestore();
  await seedTenants(env, SEED_ACTORS);
  await asAdmin(env, async (db) => {
    // Dave deliberately has no profile, so his own create attempt is a true create.
    for (const uid of ['alice', 'bob', 'carol', 'eve', 'mallory']) {
      await setDoc(doc(db, `users/${uid}`), profile(uid));
    }
    for (const cid of [COMPANY_A, COMPANY_B]) {
      await setDoc(doc(db, `companies/${cid}/billing/subscription`), {
        status: 'trialing',
        trialStartedAt: now(),
        trialEndsAt: now(),
        planId: 'trial',
        cancelAtPeriodEnd: false,
        provider: 'none',
        updatedAt: now(),
        version: 1,
      });
      await setDoc(doc(db, `companies/${cid}/auditLog/entry1`), {
        action: 'company.created',
        actorType: 'user',
        summary: 'Created the company',
        metadata: {},
        requestId: '00000000-0000-4000-8000-000000000000',
        createdAt: now(),
      });
      // A path that exists in the schema but has no rules yet (default deny): Phase 5.
      await setDoc(doc(db, `companies/${cid}/purchaseRequests/pr1`), { status: 'pending' });
      // Stock movements (D-075): members read; nobody writes.
      await setDoc(doc(db, `companies/${cid}/stockMovements/mv1`), { delta: 1 });
      // Rules v2 (D-067): managers read invites and meta/usage, never meta/counters.
      await setDoc(doc(db, `companies/${cid}/invites/inv1`), { email: 'x@example.com' });
      await setDoc(doc(db, `companies/${cid}/meta/counters`), { purchaseOrder: 1 });
      await setDoc(doc(db, `companies/${cid}/events/trial_expired_1`), { type: 'trial.expired' });
      // Rules v3 (D-072): reference data and items, and a uniqueness guard.
      for (const sub of ['categories', 'suppliers', 'locations', 'customFields', 'items']) {
        await setDoc(doc(db, `companies/${cid}/${sub}/entry1`), { name: 'x', status: 'active' });
      }
      await setDoc(doc(db, `companies/${cid}/uniq/category_${'a'.repeat(64)}`), {
        refId: 'entry1',
      });
      // D-093, D-109: a confirm request and one of its items.
      await setDoc(doc(db, `companies/${cid}/confirmRequests/req1`), {
        status: 'open',
        createdAt: now(),
      });
      // The old name (D-109): a document there is still unreadable, by the default deny.
      await setDoc(doc(db, `companies/${cid}/confirmRequests/req1/items/entry1`), {
        status: 'open',
      });
      await setDoc(doc(db, `companies/${cid}/confirmRequests/req1/requestItems/entry1`), {
        status: 'open',
        itemName: 'x',
      });
    }
    await setDoc(doc(db, 'plans/trial'), { name: 'Trial', active: true });
    await setDoc(doc(db, 'platformConfig/global'), { trialDays: 30 });
    await setDoc(doc(db, `trialClaims/${TRIAL_CLAIM_ID}`), { kind: 'email', claimCount: 1 });
    await setDoc(doc(db, `rateLimits/${RATE_COUNTER_ID}`), {
      limit: 'writesPerMinutePerUser',
      count: 1,
    });
    await setDoc(doc(db, 'users/alice/devices/d1'), { token: 'x' });
    await setDoc(doc(db, 'billingEvents/evt1'), { type: 'x' });
    await setDoc(doc(db, 'operatorAuditLog/op1'), { action: 'operator.suspended' });
  });
});

// --- Registry-driven expectations ---------------------------------------------------------

/**
 * Concrete documents for every registered path, in BOTH companies (or for two different users),
 * so every read check is also a cross-tenant check. A new registry path without an entry here
 * is a type error, and the coverage test below fails at runtime too.
 */
const INSTANCES: Record<RegisteredPath, Array<Record<string, string>>> = {
  'users/{uid}': [{ uid: 'alice' }, { uid: 'carol' }],
  'users/{uid}/memberships/{cid}': [
    { uid: 'alice', cid: COMPANY_A },
    { uid: 'carol', cid: COMPANY_B },
  ],
  'companies/{cid}': [{ cid: COMPANY_A }, { cid: COMPANY_B }],
  // Bob's own document and his manager's (D-096: employees read only their own).
  'companies/{cid}/members/{uid}': [
    { cid: COMPANY_A, uid: 'bob' },
    { cid: COMPANY_A, uid: 'alice' },
    { cid: COMPANY_B, uid: 'carol' },
  ],
  'companies/{cid}/billing/{docId}': [
    { cid: COMPANY_A, docId: 'subscription' },
    { cid: COMPANY_B, docId: 'subscription' },
  ],
  'companies/{cid}/auditLog/{auditId}': [
    { cid: COMPANY_A, auditId: 'entry1' },
    { cid: COMPANY_B, auditId: 'entry1' },
  ],
  'plans/{planId}': [{ planId: 'trial' }],
  'platformConfig/{docId}': [{ docId: 'global' }],
  'trialClaims/{claimId}': [{ claimId: TRIAL_CLAIM_ID }],
  'rateLimits/{counterId}': [{ counterId: RATE_COUNTER_ID }],
  'companies/{cid}/invites/{inviteId}': [
    { cid: COMPANY_A, inviteId: 'inv1' },
    { cid: COMPANY_B, inviteId: 'inv1' },
  ],
  // usage is readable by managers; counters (and any other ID) never is (D-067).
  'companies/{cid}/meta/{docId}': [
    { cid: COMPANY_A, docId: 'usage' },
    { cid: COMPANY_A, docId: 'counters' },
    { cid: COMPANY_B, docId: 'usage' },
  ],
  // Server-only (D-069): nobody reads them, not even the company's own managers.
  'companies/{cid}/events/{eventId}': [
    { cid: COMPANY_A, eventId: 'trial_expired_1' },
    { cid: COMPANY_B, eventId: 'trial_expired_1' },
  ],
  'operatorAuditLog/{auditId}': [{ auditId: 'op1' }],
  // Rules v3 (D-072): members of the company read these; nobody reads guards.
  'companies/{cid}/categories/{categoryId}': [
    { cid: COMPANY_A, categoryId: 'entry1' },
    { cid: COMPANY_B, categoryId: 'entry1' },
  ],
  'companies/{cid}/suppliers/{supplierId}': [
    { cid: COMPANY_A, supplierId: 'entry1' },
    { cid: COMPANY_B, supplierId: 'entry1' },
  ],
  'companies/{cid}/locations/{locationId}': [
    { cid: COMPANY_A, locationId: 'entry1' },
    { cid: COMPANY_B, locationId: 'entry1' },
  ],
  'companies/{cid}/customFields/{fieldId}': [
    { cid: COMPANY_A, fieldId: 'entry1' },
    { cid: COMPANY_B, fieldId: 'entry1' },
  ],
  'companies/{cid}/stockMovements/{movementId}': [
    { cid: COMPANY_A, movementId: 'mv1' },
    { cid: COMPANY_B, movementId: 'mv1' },
  ],
  'companies/{cid}/items/{itemId}': [
    { cid: COMPANY_A, itemId: 'entry1' },
    { cid: COMPANY_B, itemId: 'entry1' },
  ],
  // Server-only (D-094): Storage rules read intents; clients never do.
  'companies/{cid}/uploadIntents/{intentId}': [
    { cid: COMPANY_A, intentId: 'intentAAAAAAAAAAAAA1' },
    { cid: COMPANY_B, intentId: 'intentAAAAAAAAAAAAA1' },
  ],
  // D-093, D-109: every active member reads requests and their items; outsiders never do.
  'companies/{cid}/confirmRequests/{requestId}': [
    { cid: COMPANY_A, requestId: 'req1' },
    { cid: COMPANY_B, requestId: 'req1' },
  ],
  'companies/{cid}/confirmRequests/{requestId}/requestItems/{itemId}': [
    { cid: COMPANY_A, requestId: 'req1', itemId: 'entry1' },
    { cid: COMPANY_B, requestId: 'req1', itemId: 'entry1' },
  ],
  'companies/{cid}/uniq/{guardId}': [
    { cid: COMPANY_A, guardId: `category_${'a'.repeat(64)}` },
    { cid: COMPANY_B, guardId: `category_${'a'.repeat(64)}` },
  ],
};

const fill = (pattern: string, params: Record<string, string>) =>
  pattern.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`No value for {${name}} in ${pattern}`);
    return value;
  });

function canRead(entry: CollectionEntry, actor: Actor, params: Record<string, string>): boolean {
  const { read } = entry;
  if (!actor.verified || actor.uid === null) return false;
  const docId = /\{(\w+)\}$/.exec(entry.path)?.[1];
  if (entry.docIds !== undefined && !entry.docIds.includes(params[docId ?? ''] ?? '')) {
    return false;
  }
  const role = params['cid'] === undefined ? undefined : ROLES[params['cid']]?.[actor.uid];
  switch (read) {
    case 'self':
      return actor.uid === params['uid'];
    case 'member':
      return role !== undefined;
    case 'manager':
      return role === 'manager';
    case 'managerOrSelf':
      return role === 'manager' || (role !== undefined && actor.uid === params['uid']);
    case 'none':
      return false;
  }
}

/** The wildcard each read intent depends on; listing a collection keyed by it cannot be allowed. */
const KEYED_BY: Record<ReadAccess, string | null> = {
  self: 'uid',
  member: 'cid',
  manager: 'cid',
  managerOrSelf: 'cid',
  none: null,
};

function canList(entry: CollectionEntry, actor: Actor, params: Record<string, string>): boolean {
  // A collection with readable IDs limited (meta/usage) is never listable.
  if (entry.docIds !== undefined) return false;
  const lastWildcard = /\{(\w+)\}$/.exec(entry.path)?.[1];
  if (lastWildcard !== undefined && lastWildcard === KEYED_BY[entry.read]) return false;
  // Only managers list: an employee's list could return other members' documents (D-096).
  if (entry.read === 'managerOrSelf') return canRead({ ...entry, read: 'manager' }, actor, params);
  return canRead(entry, actor, params);
}

const expectAccess = (allowed: boolean, promise: Promise<unknown>) =>
  allowed ? assertSucceeds(promise) : assertFails(promise);

const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');

const MATRIX = (COLLECTION_REGISTRY as readonly CollectionEntry[]).flatMap((entry) =>
  INSTANCES[entry.path as RegisteredPath].flatMap((params) =>
    ACTOR_NAMES.map((name) => ({ entry, params, name, path: fill(entry.path, params) })),
  ),
);

describe('registry coverage', () => {
  it('has concrete test documents for every registered path', () => {
    for (const entry of COLLECTION_REGISTRY) {
      expect(INSTANCES[entry.path].length, entry.path).toBeGreaterThan(0);
    }
  });

  it('has exactly one match block per registered path, and no others', () => {
    // Collect the full path of every `match` block in the rules file.
    const paths: string[] = [];
    const stack: Array<string | null> = [];
    const code = RULES.replace(/\/\/.*$/gm, '');
    for (const token of code.matchAll(/match\s+(\/\S+)\s*\{|\{|\}/g)) {
      if (token[0] === '}') stack.pop();
      else if (token[1] !== undefined) {
        stack.push(token[1]);
        const full = stack.filter((s): s is string => s !== null).join('');
        paths.push(full);
      } else stack.push(null);
    }
    const ROOT = '/databases/{database}/documents/';
    const blocks = paths
      .filter((p) => p.startsWith(ROOT) && p.length > ROOT.length)
      .map((p) => p.slice(ROOT.length).replace(/\{(\w+)\}/g, '{*}'));
    const registered = COLLECTION_REGISTRY.map((e) => e.path.replace(/\{(\w+)\}/g, '{*}'));
    expect(blocks.sort()).toEqual([...registered].sort());
  });
});

describe('read matrix (DATABASE_SCHEMA §8): get and list for every path × actor', () => {
  it.each(MATRIX)('$name reads $path', async ({ entry, params, name, path }) => {
    const actor = ACTORS[name] as Actor;
    const db = actor.context().firestore();
    await expectAccess(canRead(entry, actor, params), getDoc(doc(db, path)));
    await expectAccess(canList(entry, actor, params), getDocs(collection(db, parentOf(path))));
  });
});

describe('write matrix: no client writes, for every path × actor', () => {
  it.each(MATRIX)('$name cannot create, update, or delete at $path', async ({ name, path }) => {
    const db = (ACTORS[name] as Actor).context().firestore();
    await assertFails(setDoc(doc(db, `${parentOf(path)}/client-new`), { injected: true }));
    await assertFails(setDoc(doc(db, path), { injected: true }));
    await assertFails(setDoc(doc(db, path), { injected: true }, { merge: true }));
    await assertFails(updateDoc(doc(db, path), { injected: true }));
    await assertFails(deleteDoc(doc(db, path)));
  });

  it('a user cannot create their own profile (ensureProfile does, D-033)', async () => {
    const dave = ACTORS['dave'] as Actor;
    await assertFails(
      setDoc(doc(dave.context().firestore(), 'users/dave'), {
        displayName: 'Dave',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('a user cannot create a membership mirror or member doc for themselves', async () => {
    const db = (ACTORS['dave'] as Actor).context().firestore();
    await assertFails(
      setDoc(doc(db, `users/dave/memberships/${COMPANY_A}`), { role: 'manager', status: 'active' }),
    );
    await assertFails(
      setDoc(doc(db, `companies/${COMPANY_A}/members/dave`), {
        uid: 'dave',
        role: 'manager',
        status: 'active',
      }),
    );
  });
});

// --- users/{uid}: the one client write ------------------------------------------------------

describe('users/{uid} self-update (DATABASE_SCHEMA §3.1)', () => {
  const aliceDb = () => (ACTORS['alice'] as Actor).context().firestore();
  const update = (db: ContextDb, uid: string, fields: Record<string, unknown>) =>
    updateDoc(doc(db, `users/${uid}`), { updatedAt: serverTimestamp(), ...fields });

  it('allows the owner to change displayName, lastCompanyId, and locale', async () => {
    await assertSucceeds(update(aliceDb(), 'alice', { displayName: 'Alice M.' }));
    await assertSucceeds(update(aliceDb(), 'alice', { lastCompanyId: COMPANY_A }));
    await assertSucceeds(update(aliceDb(), 'alice', { locale: 'en-CA' }));
  });

  it.each([
    ['email', { email: 'mallory@example.com' }],
    ['emailVerified', { emailVerified: false }],
    ['companiesCreatedCount', { companiesCreatedCount: 99 }],
    ['createdAt', { createdAt: Timestamp.fromMillis(0) }],
    ['role', { role: 'manager' }],
    ['isAdmin', { isAdmin: true }],
    ['platformAdmin', { platformAdmin: true }],
  ])('denies the owner changing the server-owned or unknown field %s', async (_f, fields) => {
    await assertFails(update(aliceDb(), 'alice', fields));
  });

  it.each([
    ['an empty displayName', { displayName: '' }],
    ['a whitespace-padded displayName', { displayName: ' Alice ' }],
    ['an 81-character displayName', { displayName: 'x'.repeat(81) }],
    ['a non-string displayName', { displayName: 42 }],
    ['a non-string lastCompanyId', { lastCompanyId: 42 }],
    ['a malformed lastCompanyId', { lastCompanyId: '../companies/x' }],
    ['an uppercase lastCompanyId', { lastCompanyId: COMPANY_A.toUpperCase() }],
    ['a non-string locale', { locale: 42 }],
    ['a malformed locale', { locale: 'en_CA; drop' }],
  ])('denies %s', async (_l, fields) => {
    await assertFails(update(aliceDb(), 'alice', fields));
  });

  it('requires updatedAt to be the server time', async () => {
    const db = aliceDb();
    await assertFails(updateDoc(doc(db, 'users/alice'), { displayName: 'No stamp' }));
    await assertFails(
      updateDoc(doc(db, 'users/alice'), { displayName: 'Old', updatedAt: Timestamp.fromMillis(0) }),
    );
  });

  it('denies replacing the whole document (it would drop server-owned fields)', async () => {
    await assertFails(
      setDoc(doc(aliceDb(), 'users/alice'), { displayName: 'Alice', updatedAt: serverTimestamp() }),
    );
  });

  it('denies deleting your own profile', async () => {
    await assertFails(deleteDoc(doc(aliceDb(), 'users/alice')));
  });

  it.each(['bob', 'carol', 'dave', 'mallory', 'anon', 'aliceNoClaim'])(
    '%s cannot update Alice’s profile, even with allowed fields',
    async (name) => {
      const db = (ACTORS[name] as Actor).context().firestore();
      await assertFails(update(db, 'alice', { displayName: 'Hijacked' }));
    },
  );

  it('an unverified owner cannot update their own profile', async () => {
    const db = (ACTORS['bobUnverified'] as Actor).context().firestore();
    await assertFails(update(db, 'bob', { displayName: 'Bob' }));
  });
});

// --- Membership changes, roles, and verification --------------------------------------------

const read = (name: string, path: string) =>
  getDoc(doc((ACTORS[name] as Actor).context().firestore(), path));
const list = (name: string, path: string) =>
  getDocs(collection((ACTORS[name] as Actor).context().firestore(), path));

describe('membership changes apply on the next read', () => {
  it('a removed member loses every company read immediately', async () => {
    await assertSucceeds(read('bob', `companies/${COMPANY_A}`));
    await assertSucceeds(read('bob', `companies/${COMPANY_A}/members/bob`));
    await updateMembership(env, COMPANY_A, SEED_ACTORS.bob, { status: 'removed' });
    await assertFails(read('bob', `companies/${COMPANY_A}`));
    await assertFails(read('bob', `companies/${COMPANY_A}/members/bob`));
  });

  it('Eve (removed) cannot read even her own member document', async () => {
    await assertFails(read('eve', `companies/${COMPANY_A}/members/eve`));
  });

  it('a demoted manager loses manager-only reads immediately, keeps member reads', async () => {
    await assertSucceeds(read('alice', `companies/${COMPANY_A}/billing/subscription`));
    await updateMembership(env, COMPANY_A, SEED_ACTORS.alice, { role: 'employee' });
    await assertFails(read('alice', `companies/${COMPANY_A}/billing/subscription`));
    await assertFails(list('alice', `companies/${COMPANY_A}/auditLog`));
    await assertSucceeds(read('alice', `companies/${COMPANY_A}`));
  });

  it('an active member doc with an unknown role grants nothing', async () => {
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, `companies/${COMPANY_A}/members/dave`), {
        uid: 'dave',
        role: 'admin',
        status: 'active',
      });
    });
    await assertFails(read('dave', `companies/${COMPANY_A}`));
    await assertFails(read('dave', `companies/${COMPANY_A}/auditLog/entry1`));
  });
});

describe('employees cannot read manager-only data', () => {
  it.each(['billing/subscription', 'auditLog/entry1'])('Bob cannot read %s', async (sub) => {
    await assertFails(read('bob', `companies/${COMPANY_A}/${sub}`));
    await assertFails(list('bob', `companies/${COMPANY_A}/${sub.split('/')[0] ?? ''}`));
  });
});

describe('the member list is managers only (D-096)', () => {
  const A = `companies/${COMPANY_A}/members`;

  it('an employee reads their own member document, nobody else’s, and cannot list', async () => {
    await assertSucceeds(read('bob', `${A}/bob`));
    await assertFails(read('bob', `${A}/alice`));
    await assertFails(read('bob', `${A}/eve`));
    await assertFails(list('bob', A));
    // A query narrowed to his own document is still a list the rules can't prove safe.
    const db = (ACTORS['bob'] as Actor).context().firestore();
    await assertFails(getDocs(query(collection(db, A), where('uid', '==', 'bob'))));
  });

  it('a manager reads and lists every member, removed ones included', async () => {
    for (const uid of ['alice', 'bob', 'eve']) await assertSucceeds(read('alice', `${A}/${uid}`));
    await assertSucceeds(list('alice', A));
  });

  it('across companies: a manager of B reads no member of A, not even by guessing', async () => {
    await assertFails(read('carol', `${A}/alice`));
    await assertFails(read('carol', `${A}/carol`));
    await assertFails(list('carol', A));
    await assertFails(read('alice', `companies/${COMPANY_B}/members/carol`));
  });

  it('a role change applies on the next read, both ways', async () => {
    await updateMembership(env, COMPANY_A, SEED_ACTORS.alice, { role: 'employee' });
    await assertFails(list('alice', A));
    await assertFails(read('alice', `${A}/bob`));
    await assertSucceeds(read('alice', `${A}/alice`));
    await updateMembership(env, COMPANY_A, SEED_ACTORS.bob, { role: 'manager' });
    await assertSucceeds(list('bob', A));
  });
});

describe('the order link is written only by the item callables (D-097)', () => {
  it.each(['alice', 'bob'])("%s cannot set or clear an item's orderLink directly", async (name) => {
    const db = (ACTORS[name] as Actor).context().firestore();
    const path = `companies/${COMPANY_A}/items/entry1`;
    await assertSucceeds(getDoc(doc(db, path)));
    for (const orderLink of ['https://www.amazon.ca/dp/B0123', 'javascript:alert(1)']) {
      await assertFails(updateDoc(doc(db, path), { orderLink }));
      await assertFails(setDoc(doc(db, path), { orderLink }, { merge: true }));
    }
    await assertFails(updateDoc(doc(db, path), { orderLink: deleteField() }));
  });
});

describe('anonymous and unverified callers', () => {
  it.each(['anon', 'bobUnverified', 'aliceNoClaim'])(
    '%s can read nothing, not even their own profile',
    async (name) => {
      const uid = (ACTORS[name] as Actor).uid ?? 'alice';
      for (const path of [
        `users/${uid}`,
        `users/${uid}/memberships/${COMPANY_A}`,
        `companies/${COMPANY_A}`,
        `companies/${COMPANY_A}/members/${uid}`,
        `companies/${COMPANY_A}/billing/subscription`,
        'plans/trial',
      ]) {
        await assertFails(read(name, path));
      }
    },
  );
});

describe('forged claims', () => {
  it('Mallory (platformAdmin/role/company claims) reads exactly what Dave reads: nothing', async () => {
    for (const path of [
      `companies/${COMPANY_A}`,
      `companies/${COMPANY_A}/members/bob`,
      `companies/${COMPANY_A}/billing/subscription`,
      `companies/${COMPANY_A}/auditLog/entry1`,
      'users/alice',
      'plans/trial',
      'platformConfig/global',
      `trialClaims/${TRIAL_CLAIM_ID}`,
    ]) {
      await assertFails(read('mallory', path));
      await assertFails(read('dave', path));
    }
  });
});

// --- Queries ------------------------------------------------------------------------------

describe('list and collection-group queries cannot cross companies', () => {
  it.each(['alice', 'carol', 'mallory', 'dave'])(
    '%s cannot list all companies or all users',
    async (name) => {
      await assertFails(list(name, 'companies'));
      await assertFails(list(name, 'users'));
      const db = (ACTORS[name] as Actor).context().firestore();
      await assertFails(
        getDocs(query(collection(db, 'companies'), where('createdBy', '==', 'alice'))),
      );
    },
  );

  it('a member of A cannot list any subcollection of B, and vice versa', async () => {
    for (const sub of ['members', 'billing', 'auditLog', 'items']) {
      await assertFails(list('alice', `companies/${COMPANY_B}/${sub}`));
      await assertFails(list('bob', `companies/${COMPANY_B}/${sub}`));
      await assertFails(list('carol', `companies/${COMPANY_A}/${sub}`));
    }
  });

  it('nobody can list another user’s memberships', async () => {
    await assertFails(list('bob', 'users/alice/memberships'));
    await assertFails(list('carol', 'users/alice/memberships'));
    await assertSucceeds(list('alice', 'users/alice/memberships'));
  });

  it.each([
    'members',
    'memberships',
    'billing',
    'auditLog',
    'items',
    'categories',
    'suppliers',
    'uniq',
    'stockMovements',
    'uploadIntents',
    'invites',
    'users',
    'confirmRequests',
    'requestItems',
  ])(
    'collection-group query on %s is denied for everyone, even when filtered to yourself',
    async (group) => {
      for (const name of ['alice', 'carol', 'mallory', 'anon']) {
        const db = (ACTORS[name] as Actor).context().firestore();
        await assertFails(getDocs(collectionGroup(db, group)));
        await assertFails(getDocs(query(collectionGroup(db, group), where('uid', '==', name))));
      }
    },
  );
});

describe('confirm requests (D-093, D-109): the queries the app will run', () => {
  it('an employee runs the open-requests list and the Items banner count; an outsider cannot', async () => {
    const open = (name: string, cid: string) =>
      getDocs(
        query(
          collection(
            (ACTORS[name] as Actor).context().firestore(),
            `companies/${cid}/confirmRequests`,
          ),
          where('status', '==', 'open'),
          orderBy('createdAt', 'desc'),
          limit(25),
        ),
      );
    const banner = (name: string, cid: string) =>
      getCountFromServer(
        query(
          collection((ACTORS[name] as Actor).context().firestore(), `companies/${cid}/items`),
          where('pendingConfirm', '==', true),
        ),
      );
    await assertSucceeds(open('bob', COMPANY_A));
    await assertSucceeds(banner('bob', COMPANY_A));
    await assertSucceeds(banner('alice', COMPANY_A));
    await assertFails(open('carol', COMPANY_A));
    await assertFails(banner('carol', COMPANY_A));
    await assertFails(banner('eve', COMPANY_A));
  });

  it("a member lists a request's items; nobody lists them across requests", async () => {
    const db = (ACTORS['bob'] as Actor).context().firestore();
    const listed = await assertSucceeds(
      getDocs(collection(db, `companies/${COMPANY_A}/confirmRequests/req1/requestItems`)),
    );
    // The seeded item really is there, under requestItems (not only allowed and empty).
    expect(listed.docs.map((d) => d.id)).toEqual(['entry1']);
    await assertFails(
      getDocs(
        collection(
          (ACTORS['carol'] as Actor).context().firestore(),
          `companies/${COMPANY_A}/confirmRequests/req1/requestItems`,
        ),
      ),
    );
  });
});

describe('default deny for paths without rules', () => {
  it.each([
    `companies/${COMPANY_A}/purchaseRequests/pr1`,
    `companies/${COMPANY_A}/meta/counters`,
    // The old name of a request's items (D-109 renamed it to requestItems): no rule matches it.
    `companies/${COMPANY_A}/confirmRequests/req1/items/entry1`,
    'users/alice/devices/d1',
    'billingEvents/evt1',
    'operatorAuditLog/o1',
    `deletedCompanies/${COMPANY_A}`,
    'somethingElse/x',
  ])('%s: Alice (manager of A) can neither read nor write it', async (path) => {
    const db = (ACTORS['alice'] as Actor).context().firestore();
    await assertFails(getDoc(doc(db, path)));
    await assertFails(setDoc(doc(db, path), { injected: true }));
    await assertFails(deleteDoc(doc(db, path)));
  });
});

// --- Rules coverage (must stay last: it reads what every test above evaluated) ---------------

describe('rules coverage (CI artifact, D-052)', () => {
  it(`writes ${COVERAGE_DIR} and every rules expression was exercised both ways`, async () => {
    const coverage = await fetchCoverage();
    const summary = summarize(coverage.json);
    writeCoverageArtifact(coverage, summary);
    // The report is for the rules under test, not a stale or empty one.
    expect(coverage.json.rules.files[0]?.content).toBe(RULES);
    expect(summary.booleanExpressions).toBeGreaterThan(0);
    expect(summary.unevaluatedAllows).toEqual([]);
    expect(summary.oneSided).toEqual([]);
  });
});
