import { createHash } from 'node:crypto';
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
  documentId,
  getAggregateFromServer,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  sum,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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

/**
 * The seeded confirm requests' audiences (D-111): everyone; Bob only (an employee of A); Alice
 * only (a manager of A); none at all (a request made before D-111: managers only).
 */
const AUDIENCE_KEYS: Record<string, string[] | undefined> = {
  req1: ['everyone'],
  reqBob: ['bob'],
  reqAlice: ['alice'],
  reqOld: undefined,
};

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
      // Restock (D-125): a pending report, an order, a closed one, a history entry, an order group.
      await setDoc(doc(db, `companies/${cid}/purchaseRequests/pr1`), {
        status: 'pending',
        createdAt: now(),
      });
      await setDoc(doc(db, `companies/${cid}/purchaseRequests/pr2`), {
        status: 'ordered',
        overdueFrom: Timestamp.fromMillis(Date.now() - 60_000),
      });
      await setDoc(doc(db, `companies/${cid}/purchaseRequests/pr3`), {
        status: 'rejected',
        closedAt: now(),
      });
      await setDoc(doc(db, `companies/${cid}/purchaseRequests/pr1/history/0001_reported`), {
        type: 'reported',
      });
      await setDoc(doc(db, `companies/${cid}/purchaseOrders/po1`), { itemCount: 2 });
      // Unit costs (D-136): managers read; members only while "See item costs" is on.
      await setDoc(doc(db, `companies/${cid}/itemCosts/item1`), { unitCostMinor: 1250 });
      await setDoc(doc(db, `companies/${cid}/itemCosts/item1/costHistory/0001`), {
        unitCostMinor: 1250,
      });
      // Usage analytics (D-195): managers only, whatever "See item costs" says.
      await setDoc(doc(db, `companies/${cid}/movementCosts/mv1`), { usedCostMinor: 1250 });
      await setDoc(doc(db, `companies/${cid}/usageMonths/item1_2026-11`), { month: '2026-11' });
      // The monthly leaderboard (D-201): an employee's points and their thank-you.
      for (const uid of ['bob', 'carol']) {
        await setDoc(doc(db, `companies/${cid}/leaderboard/${uid}`), { month: '2026-11' });
        await setDoc(doc(db, `companies/${cid}/thanks/${uid}`), { month: '2026-10' });
      }
      // Import (D-143): a job, two of its row documents, a template; managers read.
      await setDoc(doc(db, `companies/${cid}/importJobs/job1`), {
        status: 'needs_mapping',
        createdAt: now(),
      });
      await setDoc(doc(db, `companies/${cid}/importJobs/job1/rows/sheet_0001`), { kind: 'sheet' });
      await setDoc(doc(db, `companies/${cid}/importJobs/job1/rows/create_0001`), { rows: [] });
      await setDoc(doc(db, `companies/${cid}/importTemplates/tpl1`), { name: 'Supplier sheet' });
      await setDoc(doc(db, `companies/${cid}/meta/importLock`), {
        jobId: 'job1',
        until: now(),
      });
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
      // D-093, D-109, D-111: confirm requests with each kind of audience, and their items.
      for (const [id, keys] of Object.entries(AUDIENCE_KEYS)) {
        await setDoc(doc(db, `companies/${cid}/confirmRequests/${id}`), {
          status: 'open',
          remaining: 2,
          createdAt: now(),
          confirmRequestId: id,
          ...(keys === undefined ? {} : { audienceKeys: keys }),
        });
        await setDoc(doc(db, `companies/${cid}/confirmRequests/${id}/requestItems/entry1`), {
          status: 'open',
          itemName: 'x',
        });
      }
      // The old name (D-109): a document there is still unreadable, by the default deny.
      await setDoc(doc(db, `companies/${cid}/confirmRequests/req1/items/entry1`), {
        status: 'open',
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
    await setDoc(doc(db, 'stripeCustomers/cus_1'), { companyId: COMPANY_A });
    await setDoc(doc(db, 'operatorAuditLog/op1'), { action: 'operator.suspended' });
    await setDoc(doc(db, `siteWaitlist/${'cd'.repeat(32)}`), { email: 'sam@example.com' });
    await setDoc(doc(db, 'siteContactMessages/msg1'), { email: 'sam@example.com' });
    await setDoc(doc(db, `betaAllowlist/${'ef'.repeat(32)}`), { email: 'sam@example.com' });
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
  // D-180: each person reads only their own email choices.
  'users/{uid}/notificationSettings/{companyId}': [
    { uid: 'alice', companyId: COMPANY_A },
    { uid: 'carol', companyId: COMPANY_B },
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
  // The marketing site's forms: server-only, for every actor (marketing-site.md §4).
  'siteWaitlist/{entryId}': [{ entryId: 'cd'.repeat(32) }],
  'siteContactMessages/{messageId}': [{ messageId: 'msg1' }],
  // The closed beta's allowlist (D-169): server-only, for every actor.
  'betaAllowlist/{entryId}': [{ entryId: 'ef'.repeat(32) }],
  // A deleted company's tombstone (D-177): server-only, for every actor.
  'deletedCompanies/{companyId}': [{ companyId: COMPANY_A }],
  // Email alerts (D-180): server-only, for every actor.
  'companies/{cid}/notificationDeliveries/{deliveryId}': [
    { cid: COMPANY_A, deliveryId: 'email_alice_item_x_1' },
    { cid: COMPANY_B, deliveryId: 'email_carol_item_x_1' },
  ],
  'notificationWebhookEvents/{eventId}': [{ eventId: 'msg_1' }],
  // Stripe billing (D-178): server-only, for every actor.
  'billingEvents/{eventId}': [{ eventId: 'evt1' }],
  'stripeCustomers/{customerId}': [{ customerId: 'cus_1' }],
  // D-180 §12: texts, server-only (a person can't read even their own).
  'users/{uid}/private/{docId}': [
    { uid: 'alice', docId: 'sms' },
    { uid: 'carol', docId: 'sms' },
  ],
  'smsOptOuts/{phone}': [{ phone: '+14165550123' }],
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
  // D-111: managers read every request; another member only the ones meant for them (every
  // audience, in both companies), and their items the same way.
  'companies/{cid}/confirmRequests/{requestId}': [COMPANY_A, COMPANY_B].flatMap((cid) =>
    Object.keys(AUDIENCE_KEYS).map((requestId) => ({ cid, requestId })),
  ),
  'companies/{cid}/confirmRequests/{requestId}/requestItems/{itemId}': [
    COMPANY_A,
    COMPANY_B,
  ].flatMap((cid) =>
    Object.keys(AUDIENCE_KEYS).map((requestId) => ({ cid, requestId, itemId: 'entry1' })),
  ),
  // D-125: every active member of the company reads restock documents; nobody writes them.
  'companies/{cid}/purchaseRequests/{requestId}': [
    { cid: COMPANY_A, requestId: 'pr1' },
    { cid: COMPANY_B, requestId: 'pr1' },
  ],
  'companies/{cid}/purchaseRequests/{requestId}/history/{entryId}': [
    { cid: COMPANY_A, requestId: 'pr1', entryId: '0001_reported' },
    { cid: COMPANY_B, requestId: 'pr1', entryId: '0001_reported' },
  ],
  'companies/{cid}/purchaseOrders/{orderId}': [
    { cid: COMPANY_A, orderId: 'po1' },
    { cid: COMPANY_B, orderId: 'po1' },
  ],
  // D-136: with the seeded companies' switch unset (off), managers only.
  'companies/{cid}/itemCosts/{itemId}': [
    { cid: COMPANY_A, itemId: 'item1' },
    { cid: COMPANY_B, itemId: 'item1' },
  ],
  'companies/{cid}/itemCosts/{itemId}/costHistory/{entryId}': [
    { cid: COMPANY_A, itemId: 'item1', entryId: '0001' },
    { cid: COMPANY_B, itemId: 'item1', entryId: '0001' },
  ],
  // D-195: usage analytics, managers only.
  'companies/{cid}/movementCosts/{movementId}': [
    { cid: COMPANY_A, movementId: 'mv1' },
    { cid: COMPANY_B, movementId: 'mv1' },
  ],
  'companies/{cid}/usageMonths/{monthId}': [
    { cid: COMPANY_A, monthId: 'item1_2026-11' },
    { cid: COMPANY_B, monthId: 'item1_2026-11' },
  ],
  // D-201: the board for every member; a thank-you for managers and the person thanked.
  'companies/{cid}/leaderboard/{uid}': [
    { cid: COMPANY_A, uid: 'bob' },
    { cid: COMPANY_B, uid: 'carol' },
  ],
  'companies/{cid}/thanks/{uid}': [
    { cid: COMPANY_A, uid: 'bob' },
    { cid: COMPANY_A, uid: 'carol' },
    { cid: COMPANY_B, uid: 'carol' },
  ],
  // D-143: imports, managers only.
  'companies/{cid}/importJobs/{jobId}': [
    { cid: COMPANY_A, jobId: 'job1' },
    { cid: COMPANY_B, jobId: 'job1' },
  ],
  'companies/{cid}/importJobs/{jobId}/rows/{docId}': [
    { cid: COMPANY_A, jobId: 'job1', docId: 'sheet_0001' },
    { cid: COMPANY_B, jobId: 'job1', docId: 'sheet_0001' },
  ],
  'companies/{cid}/importTemplates/{templateId}': [
    { cid: COMPANY_A, templateId: 'tpl1' },
    { cid: COMPANY_B, templateId: 'tpl1' },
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
    case 'audience':
    case 'parentAudience': {
      // D-111: the request's audience keys hold 'everyone' or the reader's uid.
      const keys = AUDIENCE_KEYS[params['requestId'] ?? ''] ?? [];
      return (
        role === 'manager' ||
        (role !== undefined && (keys.includes('everyone') || keys.includes(actor.uid)))
      );
    }
    // D-136: the seeded companies have no "See item costs", so it is off: managers only. The
    // switch itself has its own tests below.
    case 'managerOrCostSwitch':
      return role === 'manager';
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
  audience: null,
  parentAudience: null,
  managerOrCostSwitch: null,
  none: null,
};

function canList(entry: CollectionEntry, actor: Actor, params: Record<string, string>): boolean {
  // A collection with readable IDs limited (meta/usage) is never listable.
  if (entry.docIds !== undefined) return false;
  const lastWildcard = /\{(\w+)\}$/.exec(entry.path)?.[1];
  if (lastWildcard !== undefined && lastWildcard === KEYED_BY[entry.read]) return false;
  // Only managers list: an employee's list could return other members' documents (D-096).
  if (entry.read === 'managerOrSelf') return canRead({ ...entry, read: 'manager' }, actor, params);
  // D-111: listing every request needs managers (a member's list must ask for its key, below);
  // a request's items are judged on the request alone, so listing them is the same as reading.
  if (entry.read === 'audience') return canRead({ ...entry, read: 'manager' }, actor, params);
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
  // D-171: agreement to the Terms and Privacy policy is recorded by ensureProfile only.
  it.each([
    ['termsVersion', { termsVersion: '2026-11-09' }],
    ['termsAcceptedAt', { termsAcceptedAt: serverTimestamp() }],
    ['both together', { termsVersion: '2026-11-09', termsAcceptedAt: serverTimestamp() }],
    ['an older termsVersion', { termsVersion: '2020-01-01' }],
    ['termsAcceptedVia (D-190)', { termsAcceptedVia: 'signup' }],
  ])('the owner cannot record their own Terms agreement: %s', async (_l, fields) => {
    await assertFails(update(aliceDb(), 'alice', fields));
  });

  it('no client can write a whole profile carrying an agreement (create or replace)', async () => {
    const db = (ACTORS['dave'] as Actor).context().firestore();
    await assertFails(
      setDoc(doc(db, 'users/dave'), {
        displayName: 'Dave',
        termsVersion: '2026-11-09',
        termsAcceptedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }),
    );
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

describe('the closed beta allowlist is server-only (D-169)', () => {
  // alice@example.com's own entry, keyed as createCompany and the operator command key it.
  const ALICE_ENTRY = `betaAllowlist/${createHash('sha256').update('alice@example.com').digest('hex')}`;

  it('nobody reads, lists or writes it, not even the person it lists', async () => {
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, ALICE_ENTRY), { email: 'alice@example.com' });
    });
    for (const name of ['alice', 'bob', 'carol', 'dave', 'mallory', 'anon']) {
      const db = (ACTORS[name] as Actor).context().firestore();
      await assertFails(read(name, ALICE_ENTRY));
      await assertFails(list(name, 'betaAllowlist'));
      await assertFails(setDoc(doc(db, ALICE_ENTRY), { email: 'alice@example.com' }));
      await assertFails(
        setDoc(doc(db, `betaAllowlist/${'ab'.repeat(32)}`), { email: `${name}@example.com` }),
      );
      await assertFails(deleteDoc(doc(db, ALICE_ENTRY)));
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
    'purchaseRequests',
    'history',
    'purchaseOrders',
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
  /** The queries a member runs (D-111): each asks for one audience key. */
  const requests = (name: string, cid: string) =>
    collection((ACTORS[name] as Actor).context().firestore(), `companies/${cid}/confirmRequests`);
  const openFor = (name: string, cid: string, key: string) =>
    getDocs(
      query(
        requests(name, cid),
        where('audienceKeys', 'array-contains', key),
        where('status', '==', 'open'),
        orderBy('createdAt', 'desc'),
        limit(25),
      ),
    );
  const bannerFor = (name: string, cid: string, key: string) =>
    getAggregateFromServer(
      query(
        requests(name, cid),
        where('audienceKeys', 'array-contains', key),
        where('status', '==', 'open'),
      ),
      { remaining: sum('remaining') },
    );
  const byIdFor = (name: string, cid: string, id: string, key: string) =>
    getDocs(
      query(
        requests(name, cid),
        where('confirmRequestId', '==', id),
        where('audienceKeys', 'array-contains', key),
      ),
    );

  it("a member's two lists (everyone, and their uid) return exactly the requests meant for them", async () => {
    const everyone = await assertSucceeds(openFor('bob', COMPANY_A, 'everyone'));
    const mine = await assertSucceeds(openFor('bob', COMPANY_A, 'bob'));
    expect([...everyone.docs, ...mine.docs].map((d) => d.id).sort()).toEqual(['req1', 'reqBob']);
    // Asking for someone else's key, or with no key at all, is refused (rules are not filters).
    await assertFails(openFor('bob', COMPANY_A, 'alice'));
    await assertFails(getDocs(query(requests('bob', COMPANY_A), where('status', '==', 'open'))));
    // Managers list everything.
    const all = await assertSucceeds(
      getDocs(query(requests('alice', COMPANY_A), where('status', '==', 'open'))),
    );
    expect(all.docs.map((d) => d.id).sort()).toEqual(['req1', 'reqAlice', 'reqBob', 'reqOld']);
    // Outsiders and removed members get nothing.
    await assertFails(openFor('carol', COMPANY_A, 'everyone'));
    await assertFails(openFor('eve', COMPANY_A, 'everyone'));
  });

  it('the banner: the sum of remaining over the requests meant for the member', async () => {
    const everyone = await assertSucceeds(bannerFor('bob', COMPANY_A, 'everyone'));
    const mine = await assertSucceeds(bannerFor('bob', COMPANY_A, 'bob'));
    expect(everyone.data().remaining + mine.data().remaining).toBe(4);
    await assertFails(bannerFor('bob', COMPANY_A, 'alice'));
    await assertFails(bannerFor('carol', COMPANY_A, 'everyone'));
  });

  it("the item page: its request by ID with the member's key, empty (not refused) when not for them", async () => {
    const found = await assertSucceeds(byIdFor('bob', COMPANY_A, 'reqBob', 'bob'));
    expect(found.docs.map((d) => d.id)).toEqual(['reqBob']);
    const notMine = await assertSucceeds(byIdFor('bob', COMPANY_A, 'reqAlice', 'bob'));
    expect(notMine.docs).toEqual([]);
    const old = await assertSucceeds(byIdFor('bob', COMPANY_A, 'reqOld', 'everyone'));
    expect(old.docs).toEqual([]);
    await assertFails(byIdFor('bob', COMPANY_A, 'reqBob', 'alice'));
    await assertFails(byIdFor('carol', COMPANY_A, 'req1', 'everyone'));
    await assertFails(byIdFor('eve', COMPANY_A, 'req1', 'everyone'));
    // By document ID instead, the rules judge the document itself, as a get: refused, not
    // empty (found 2026-10-26), which is why the request also stores its own ID (D-111).
    await assertFails(
      getDocs(
        query(
          requests('bob', COMPANY_A),
          where(documentId(), '==', 'reqAlice'),
          where('audienceKeys', 'array-contains', 'bob'),
        ),
      ),
    );
    // Fetching a request that isn't for them directly is refused.
    await assertFails(
      getDoc(
        doc(
          (ACTORS['bob'] as Actor).context().firestore(),
          `companies/${COMPANY_A}/confirmRequests/reqAlice`,
        ),
      ),
    );
  });

  it('a member lists the items of a request meant for them, not of others; nobody else does', async () => {
    const db = (ACTORS['bob'] as Actor).context().firestore();
    const listed = await assertSucceeds(
      getDocs(collection(db, `companies/${COMPANY_A}/confirmRequests/req1/requestItems`)),
    );
    // The seeded item really is there, under requestItems (not only allowed and empty).
    expect(listed.docs.map((d) => d.id)).toEqual(['entry1']);
    await assertFails(
      getDocs(collection(db, `companies/${COMPANY_A}/confirmRequests/reqAlice/requestItems`)),
    );
    await assertFails(
      getDocs(collection(db, `companies/${COMPANY_A}/confirmRequests/reqOld/requestItems`)),
    );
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

describe('restock (D-125): the queries the app will run', () => {
  const requests = (name: string, cid: string = COMPANY_A) =>
    collection((ACTORS[name] as Actor).context().firestore(), `companies/${cid}/purchaseRequests`);
  /** Reported newest first; On order soonest first; Closed newest closed first; 25 a page. */
  const tabs = (name: string, cid?: string) => [
    query(
      requests(name, cid),
      where('status', '==', 'pending'),
      orderBy('createdAt', 'desc'),
      limit(25),
    ),
    query(requests(name, cid), where('status', '==', 'ordered'), orderBy('overdueFrom'), limit(25)),
    query(
      requests(name, cid),
      where('status', 'in', ['received', 'rejected', 'cancelled']),
      orderBy('closedAt', 'desc'),
      limit(25),
    ),
  ];
  /** The dashboard's and the bell's counts: pending, ordered, overdue. */
  const counts = (name: string, cid?: string) => [
    query(requests(name, cid), where('status', '==', 'pending')),
    query(requests(name, cid), where('status', '==', 'ordered')),
    query(
      requests(name, cid),
      where('status', '==', 'ordered'),
      where('overdueFrom', '<=', Timestamp.now()),
    ),
  ];

  it('every active member runs the three tabs and the three counts in their company', async () => {
    for (const name of ['alice', 'bob']) {
      const [reported, onOrder, closed] = await Promise.all(tabs(name).map((q) => getDocs(q)));
      expect([reported, onOrder, closed].map((r) => r?.docs.map((d) => d.id))).toEqual([
        ['pr1'],
        ['pr2'],
        ['pr3'],
      ]);
      const totals = await Promise.all(
        counts(name).map(async (q) => (await getCountFromServer(q)).data().count),
      );
      expect(totals).toEqual([1, 1, 1]);
    }
  });

  it('a request’s history, in ID order (zero-padded, D-125)', async () => {
    const db = (ACTORS['bob'] as Actor).context().firestore();
    const history = await getDocs(
      query(
        collection(db, `companies/${COMPANY_A}/purchaseRequests/pr1/history`),
        orderBy(documentId()),
      ),
    );
    expect(history.docs.map((d) => d.id)).toEqual(['0001_reported']);
  });

  it('outsiders, removed members and the other company are refused every one', async () => {
    for (const name of ['carol', 'dave', 'eve', 'mallory', 'anon', 'bobUnverified']) {
      for (const q of [...tabs(name), ...counts(name)]) {
        await assertFails(getDocs(q));
      }
    }
    for (const q of [...tabs('alice', COMPANY_B), ...counts('alice', COMPANY_B)]) {
      await assertFails(getCountFromServer(q));
    }
  });
});

describe('imports (D-143): the queries the app will run', () => {
  const jobs = (name: string, cid: string = COMPANY_A) =>
    collection((ACTORS[name] as Actor).context().firestore(), `companies/${cid}/importJobs`);
  const rows = (name: string, cid: string = COMPANY_A) =>
    collection(
      (ACTORS[name] as Actor).context().firestore(),
      `companies/${cid}/importJobs/job1/rows`,
    );
  /** Past imports, newest first, 25 a page; one outcome's row documents by an ID prefix. */
  const pastImports = (name: string, cid?: string) =>
    query(jobs(name, cid), orderBy('createdAt', 'desc'), limit(25));
  const outcomePage = (name: string, cid?: string) =>
    query(
      rows(name, cid),
      where(documentId(), '>=', 'create_'),
      where(documentId(), '<', 'create`'),
      limit(1),
    );

  it('a manager runs both in their company', async () => {
    expect((await getDocs(pastImports('alice'))).size).toBe(1);
    const page = await getDocs(outcomePage('alice'));
    expect(page.docs.map((d) => d.id)).toEqual(['create_0001']);
  });

  it('employees, outsiders, removed and unverified callers run neither', async () => {
    for (const name of ['bob', 'dave', 'eve', 'mallory', 'anon', 'bobUnverified']) {
      await assertFails(getDocs(pastImports(name)));
      await assertFails(getDocs(outcomePage(name)));
    }
  });

  it("a manager of B runs neither in A, and A's manager neither in B", async () => {
    await assertFails(getDocs(pastImports('carol')));
    await assertFails(getDocs(outcomePage('carol')));
    await assertFails(getDocs(pastImports('alice', COMPANY_B)));
    await assertFails(getDocs(outcomePage('alice', COMPANY_B)));
  });

  // D-144: the screens list the saved mappings (at most 20) and offer the one whose signature
  // matches; no index, no order.
  const savedMappings = (name: string, cid: string = COMPANY_A) =>
    query(
      collection((ACTORS[name] as Actor).context().firestore(), `companies/${cid}/importTemplates`),
      limit(20),
    );

  it('a manager lists the saved mappings; nobody else does, and not across companies', async () => {
    expect((await getDocs(savedMappings('alice'))).docs.map((d) => d.id)).toEqual(['tpl1']);
    for (const name of ['bob', 'dave', 'eve', 'mallory', 'anon', 'bobUnverified', 'carol']) {
      await assertFails(getDocs(savedMappings(name)));
    }
    await assertFails(getDocs(savedMappings('alice', COMPANY_B)));
  });

  it('collection-group reads of jobs, rows and templates are refused, even for managers', async () => {
    for (const name of ['alice', 'carol']) {
      const db = (ACTORS[name] as Actor).context().firestore();
      for (const group of ['importJobs', 'rows', 'importTemplates']) {
        await assertFails(getDocs(query(collectionGroup(db, group), limit(1))));
      }
    }
  });

  it('the import lock is server-only: no manager reads it', async () => {
    const db = (ACTORS['alice'] as Actor).context().firestore();
    await assertFails(getDoc(doc(db, `companies/${COMPANY_A}/meta/importLock`)));
    await assertFails(setDoc(doc(db, `companies/${COMPANY_A}/meta/importLock`), { jobId: 'x' }));
  });
});

describe('default deny for paths without rules', () => {
  it.each([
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

describe('the monthly leaderboard and thank-you (D-201)', () => {
  const BOARD = `companies/${COMPANY_A}/leaderboard`;
  const THANKS = `companies/${COMPANY_A}/thanks`;
  const dbOf = (name: string) => (ACTORS[name] as Actor).context().firestore();

  it("every member reads the board, as the dashboard's query", async () => {
    for (const name of ['alice', 'bob']) {
      await assertSucceeds(
        getDocs(
          query(
            collection(dbOf(name), BOARD),
            where('month', '==', '2026-11'),
            orderBy('points', 'desc'),
            orderBy('lastPointAt', 'asc'),
            limit(10),
          ),
        ),
      );
    }
  });

  it("an employee reads their own thank-you, never someone else's or the list", async () => {
    await assertSucceeds(getDoc(doc(dbOf('bob'), `${THANKS}/bob`)));
    await assertFails(getDoc(doc(dbOf('bob'), `${THANKS}/carol`)));
    await assertFails(
      getDocs(query(collection(dbOf('bob'), THANKS), where('month', '==', '2026-10'))),
    );
  });

  it("an employee's own thank-you that doesn't exist yet is a readable miss", async () => {
    await asAdmin(env, async (db) => {
      await deleteDoc(doc(db, `${THANKS}/bob`));
    });
    await assertSucceeds(getDoc(doc(dbOf('bob'), `${THANKS}/bob`)));
  });

  it("a manager lists the month's thank-yous", async () => {
    await assertSucceeds(
      getDocs(query(collection(dbOf('alice'), THANKS), where('month', '==', '2026-10'), limit(1))),
    );
  });

  it('a removed member, someone with no membership, and the other company are refused', async () => {
    for (const name of ['eve', 'dave', 'carol']) {
      await assertFails(getDoc(doc(dbOf(name), `${BOARD}/bob`)));
      await assertFails(getDoc(doc(dbOf(name), `${THANKS}/bob`)));
    }
  });

  it('every client write is refused, managers and the person thanked included', async () => {
    for (const name of ['alice', 'bob']) {
      const db = dbOf(name);
      await assertFails(setDoc(doc(db, `${BOARD}/bob`), { points: 999 }));
      await assertFails(updateDoc(doc(db, `${BOARD}/bob`), { points: 999 }));
      await assertFails(deleteDoc(doc(db, `${BOARD}/bob`)));
      await assertFails(updateDoc(doc(db, `${THANKS}/bob`), { dismissedAt: Timestamp.now() }));
      await assertFails(setDoc(doc(db, `${THANKS}/alice`), { message: 'x' }));
    }
  });

  it('collection-group reads are refused', async () => {
    for (const name of ['alice', 'bob']) {
      await assertFails(getDocs(collectionGroup(dbOf(name), 'leaderboard')));
      await assertFails(getDocs(collectionGroup(dbOf(name), 'thanks')));
    }
  });
});

describe('usage analytics (D-195): managers only, never opened by "See item costs"', () => {
  const COST = `companies/${COMPANY_A}/movementCosts/mv1`;
  const MONTH = `companies/${COMPANY_A}/usageMonths/item1_2026-11`;
  const dbOf = (name: string) => (ACTORS[name] as Actor).context().firestore();
  const setSwitch = (value: unknown) =>
    asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${COMPANY_A}`), {
        'settings.employees.seeItemCosts': value === undefined ? deleteField() : value,
      });
    });

  afterEach(async () => {
    await setSwitch(undefined);
  });

  it('a manager reads both, one by one and as a list', async () => {
    await assertSucceeds(getDoc(doc(dbOf('alice'), COST)));
    await assertSucceeds(getDoc(doc(dbOf('alice'), MONTH)));
    await assertSucceeds(
      getDocs(
        query(
          collection(dbOf('alice'), `companies/${COMPANY_A}/usageMonths`),
          where('month', '==', '2026-11'),
        ),
      ),
    );
  });

  it('an employee is refused, even with "See item costs" on', async () => {
    for (const value of [undefined, true]) {
      await setSwitch(value);
      await assertFails(getDoc(doc(dbOf('bob'), COST)));
      await assertFails(getDoc(doc(dbOf('bob'), MONTH)));
      await assertFails(getDocs(collection(dbOf('bob'), `companies/${COMPANY_A}/usageMonths`)));
    }
  });

  it('a removed member, someone with no membership, and the other company are refused', async () => {
    for (const name of ['eve', 'dave', 'carol']) {
      await assertFails(getDoc(doc(dbOf(name), COST)));
      await assertFails(getDoc(doc(dbOf(name), MONTH)));
    }
  });

  it('every client write is refused, managers included', async () => {
    for (const name of ['alice', 'bob']) {
      const db = dbOf(name);
      await assertFails(setDoc(doc(db, `companies/${COMPANY_A}/movementCosts/mv2`), { a: 1 }));
      await assertFails(updateDoc(doc(db, COST), { usedCostMinor: 1 }));
      await assertFails(deleteDoc(doc(db, MONTH)));
    }
  });

  it('collection-group reads are refused, for managers too', async () => {
    for (const name of ['alice', 'bob']) {
      await assertFails(getDocs(collectionGroup(dbOf(name), 'movementCosts')));
      await assertFails(getDocs(collectionGroup(dbOf(name), 'usageMonths')));
    }
  });
});

describe('unit costs (D-136): the first rule that reads a switch', () => {
  const COST = `companies/${COMPANY_A}/itemCosts/item1`;
  const HISTORY = `${COST}/costHistory/0001`;
  const dbOf = (name: string) => (ACTORS[name] as Actor).context().firestore();
  const setSwitch = (value: unknown) =>
    asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${COMPANY_A}`), {
        'settings.employees.seeItemCosts': value === undefined ? deleteField() : value,
      });
    });

  beforeEach(async () => {
    await setSwitch(undefined);
  });

  it('a manager reads a cost and its history whatever the switch says', async () => {
    for (const value of [undefined, false, true]) {
      await setSwitch(value);
      await assertSucceeds(getDoc(doc(dbOf('alice'), COST)));
      await assertSucceeds(getDoc(doc(dbOf('alice'), HISTORY)));
    }
  });

  it.each([
    ['missing', undefined],
    ['false', false],
    ['the string "true"', 'true'],
    ['1', 1],
    ['a map', { on: true }],
  ])('an employee is refused with the switch %s', async (_label, value) => {
    await setSwitch(value);
    await assertFails(getDoc(doc(dbOf('bob'), COST)));
    await assertFails(getDocs(collection(dbOf('bob'), `companies/${COMPANY_A}/itemCosts`)));
  });

  it('an employee reads with the switch exactly true; never the history', async () => {
    await setSwitch(true);
    await assertSucceeds(getDoc(doc(dbOf('bob'), COST)));
    await assertSucceeds(getDocs(collection(dbOf('bob'), `companies/${COMPANY_A}/itemCosts`)));
    await assertFails(getDoc(doc(dbOf('bob'), HISTORY)));
  });

  it('a flip between two reads changes the answer', async () => {
    await setSwitch(true);
    await assertSucceeds(getDoc(doc(dbOf('bob'), COST)));
    await setSwitch(false);
    await assertFails(getDoc(doc(dbOf('bob'), COST)));
    await setSwitch(true);
    await assertSucceeds(getDoc(doc(dbOf('bob'), COST)));
  });

  it('a removed member, someone with no membership, and the other company are refused, switch on', async () => {
    await setSwitch(true);
    for (const name of ['eve', 'dave', 'carol']) {
      await assertFails(getDoc(doc(dbOf(name), COST)));
      await assertFails(getDoc(doc(dbOf(name), HISTORY)));
    }
  });

  it('every client write is refused, for everyone, switch on', async () => {
    await setSwitch(true);
    for (const name of ['alice', 'bob']) {
      const db = dbOf(name);
      await assertFails(
        setDoc(doc(db, `companies/${COMPANY_A}/itemCosts/item2`), { unitCostMinor: 1 }),
      );
      await assertFails(updateDoc(doc(db, COST), { unitCostMinor: 1 }));
      await assertFails(deleteDoc(doc(db, COST)));
      await assertFails(setDoc(doc(db, `${COST}/costHistory/0002`), { unitCostMinor: 1 }));
    }
  });

  it('collection-group reads are refused, for managers too', async () => {
    await setSwitch(true);
    for (const name of ['alice', 'bob']) {
      await assertFails(getDocs(collectionGroup(dbOf(name), 'itemCosts')));
      await assertFails(getDocs(collectionGroup(dbOf(name), 'costHistory')));
    }
  });
});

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
