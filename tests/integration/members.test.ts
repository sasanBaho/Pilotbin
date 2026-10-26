import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, Timestamp, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedMember,
  seedSubscription,
  seedTenants,
  seedUsage,
  type Actors,
} from '../support/actors';
import {
  clearAuth,
  createUser,
  markEmailVerified,
  signedInMinutesAgo,
  withTokenClaims,
  type TestUser,
} from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * Members (D-064, D-067): role changes, removal, leaving, the last-manager rule (also under
 * concurrent demotions), recent sign-in, and which member operations run in read-only and
 * blocked companies. Frank is a second manager of A where a test needs one.
 */
let env: RulesTestEnvironment;
let actors: Actors;
let frank: TestUser;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
  frank = await markEmailVerified(await createUser('frank@example.com', 'Frank Manager'));
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
});

async function addFrank(): Promise<void> {
  await asAdmin(env, async (db) => {
    await seedMember(db, COMPANY_A, frank, 'Frank Manager', 'manager');
    await seedUsage(db, COMPANY_A, { activeMemberCount: 3 });
  });
}

const setRole = (by: TestUser, uid: string, role: string) =>
  call('updateMemberRole', { companyId: COMPANY_A, uid, role }, by.idToken);
const remove = (by: TestUser, uid: string) =>
  call('removeMember', { companyId: COMPANY_A, uid }, by.idToken);
const leave = (user: TestUser) => call('leaveCompany', { companyId: COMPANY_A }, user.idToken);

async function read(path: string): Promise<Record<string, unknown> | undefined> {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

async function audit(): Promise<Array<Record<string, unknown>>> {
  let docs: Array<Record<string, unknown>> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, `companies/${COMPANY_A}/auditLog`))).docs.map((d) =>
      d.data(),
    );
  });
  return docs;
}

async function activeManagers(): Promise<string[]> {
  let uids: string[] = [];
  await asAdmin(env, async (db) => {
    uids = (await getDocs(collection(db, `companies/${COMPANY_A}/members`))).docs
      .filter((d) => d.get('status') === 'active' && d.get('role') === 'manager')
      .map((d) => d.id);
  });
  return uids;
}

const member = (uid: string) => read(`companies/${COMPANY_A}/members/${uid}`);
const mirror = (uid: string) => read(`users/${uid}/memberships/${COMPANY_A}`);
const usage = () => read(`companies/${COMPANY_A}/meta/usage`);

const ok = (result: unknown) => ({ status: 200, body: { result } });
const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
const DENIED = failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED');
const LAST = failure(400, 'FAILED_PRECONDITION', 'LAST_MANAGER');
const RECENT = failure(400, 'FAILED_PRECONDITION', 'RECENT_SIGN_IN_REQUIRED');
const NOT_FOUND = failure(404, 'NOT_FOUND', 'MEMBER_NOT_FOUND');
const READ_ONLY = failure(400, 'FAILED_PRECONDITION', 'ENTITLEMENT_READ_ONLY');
const BLOCKED = failure(400, 'FAILED_PRECONDITION', 'ENTITLEMENT_BLOCKED');

describe('role changes (D-067)', () => {
  it('promotes and demotes, updating the member and its mirror, audited with from/to', async () => {
    expect(await setRole(actors.alice, actors.bob.uid, 'manager')).toEqual(ok({ changed: true }));
    expect(await member(actors.bob.uid)).toMatchObject({ role: 'manager' });
    expect(await mirror(actors.bob.uid)).toMatchObject({ role: 'manager' });
    // Now two managers: Alice may step down herself.
    expect(await setRole(actors.alice, actors.alice.uid, 'employee')).toEqual(
      ok({ changed: true }),
    );
    expect(await activeManagers()).toEqual([actors.bob.uid]);
    const changes = (await audit()).filter((e) => e['action'] === 'member.role_changed');
    expect(changes.map((e) => e['metadata'])).toEqual(
      expect.arrayContaining([
        { from: 'employee', to: 'manager', targetName: 'Bob Employee' },
        { from: 'manager', to: 'employee', targetName: 'Alice Manager' },
      ]),
    );
  });

  it('setting the same role is a no-op, with no audit entry', async () => {
    expect(await setRole(actors.alice, actors.bob.uid, 'employee')).toEqual(ok({ changed: false }));
    expect(await audit()).toEqual([]);
  });

  it('a removed or unknown member is MEMBER_NOT_FOUND', async () => {
    expect(await setRole(actors.alice, actors.eve.uid, 'manager')).toEqual(NOT_FOUND);
    expect(await setRole(actors.alice, 'nobodyAtAll0001', 'manager')).toEqual(NOT_FOUND);
    // Carol is a member of B, not A.
    expect(await setRole(actors.alice, actors.carol.uid, 'manager')).toEqual(NOT_FOUND);
  });

  it('an employee cannot change roles, not even their own', async () => {
    expect(await setRole(actors.bob, actors.bob.uid, 'manager')).toEqual(DENIED);
    expect(await member(actors.bob.uid)).toMatchObject({ role: 'employee' });
  });
});

const DEMOTION_ROUNDS = 5;

describe('the last manager (PRODUCT_SPEC §2, D-067)', () => {
  it('cannot be demoted, cannot leave, and cannot remove themselves', async () => {
    expect(await setRole(actors.alice, actors.alice.uid, 'employee')).toEqual(LAST);
    expect(await leave(actors.alice)).toEqual(LAST);
    expect(await remove(actors.alice, actors.alice.uid)).toEqual(
      failure(400, 'INVALID_ARGUMENT', 'INVALID_INPUT'),
    );
    expect(await activeManagers()).toEqual([actors.alice.uid]);
  });

  it('with a second manager, one can be removed, or leave', async () => {
    await addFrank();
    expect(await remove(actors.alice, frank.uid)).toEqual(ok({ changed: true }));
    expect(await activeManagers()).toEqual([actors.alice.uid]);
    expect(await remove(frank, actors.alice.uid)).toEqual(DENIED); // Frank is no longer a member
  });

  /**
   * Five rounds, two distinct managers each round (D-089). Mutation runs: a role change with
   * neither guard, or with the last-manager check read outside the transaction, fails in the
   * first round; one guard alone holds the race at any count (the other guard's tests catch its
   * removal). 20 rounds took 77–92 s and once stalled in the emulator; the cloud check's five
   * real-cloud rounds remain the production proof.
   */
  it('two managers demoting each other at once never leave the company without one (5 rounds)', async () => {
    await addFrank();
    for (let round = 0; round < DEMOTION_ROUNDS; round += 1) {
      const [byAlice, byFrank] = await Promise.all([
        setRole(actors.alice, frank.uid, 'employee'),
        setRole(frank, actors.alice.uid, 'employee'),
      ]);
      const managers = await activeManagers();
      expect(managers.length, `round ${String(round)}`).toBe(1);
      const results = [byAlice, byFrank];
      expect(
        results.filter((r) => r.status === 200),
        `round ${String(round)}`,
      ).toHaveLength(1);
      for (const res of results.filter((r) => r.status !== 200)) {
        // The loser was demoted first (its re-check fails) or saw the last manager.
        expect([DENIED, LAST]).toContainEqual(res);
      }
      // Reset both to managers for the next round.
      await asAdmin(env, async (db) => {
        for (const uid of [actors.alice.uid, frank.uid]) {
          await updateDoc(doc(db, `companies/${COMPANY_A}/members/${uid}`), { role: 'manager' });
          await updateDoc(doc(db, `users/${uid}/memberships/${COMPANY_A}`), { role: 'manager' });
        }
      });
    }
  }, 120_000);

  it('two managers removing each other at once never leave the company without one', async () => {
    await addFrank();
    const [a, f] = await Promise.all([
      remove(actors.alice, frank.uid),
      remove(frank, actors.alice.uid),
    ]);
    expect([a, f].filter((r) => r.status === 200)).toHaveLength(1);
    expect(await activeManagers()).toHaveLength(1);
  });
});

describe('removal and leaving (D-067)', () => {
  it('removal takes effect on the very next call, updates the mirror and the count, and is audited', async () => {
    expect(
      (await call('getEntitlement', { companyId: COMPANY_A }, actors.bob.idToken)).status,
    ).toBe(200);
    expect(await remove(actors.alice, actors.bob.uid)).toEqual(ok({ changed: true }));
    expect(await member(actors.bob.uid)).toMatchObject({
      status: 'removed',
      removedBy: actors.alice.uid,
    });
    expect(await mirror(actors.bob.uid)).toMatchObject({ status: 'removed' });
    expect(await usage()).toMatchObject({ activeMemberCount: 1 });
    expect(await call('getEntitlement', { companyId: COMPANY_A }, actors.bob.idToken)).toEqual(
      DENIED,
    );
    const [entry] = (await audit()).filter((e) => e['action'] === 'member.removed');
    expect(entry).toMatchObject({
      targetId: actors.bob.uid,
      metadata: { role: 'employee', targetName: 'Bob Employee' },
    });
    // Again: a no-op. Unknown: MEMBER_NOT_FOUND.
    expect(await remove(actors.alice, actors.bob.uid)).toEqual(ok({ changed: false }));
    expect(await remove(actors.alice, 'nobodyAtAll0001')).toEqual(NOT_FOUND);
    expect(await usage()).toMatchObject({ activeMemberCount: 1 });
  });

  it('an employee cannot leave (D-102): PERMISSION_DENIED, nothing changes', async () => {
    expect(await leave(actors.bob)).toEqual(DENIED);
    expect(await member(actors.bob.uid)).toMatchObject({ role: 'employee', status: 'active' });
    expect(await mirror(actors.bob.uid)).toMatchObject({ status: 'active' });
    expect(await usage()).toMatchObject({ activeMemberCount: 2 });
    expect(await audit()).toEqual([]);
  });

  it('a manager leaves; the mirror and the count follow', async () => {
    await addFrank();
    expect(await leave(frank)).toEqual(ok({ left: true }));
    expect(await member(frank.uid)).toMatchObject({ status: 'removed', removedBy: frank.uid });
    expect(await mirror(frank.uid)).toMatchObject({ status: 'removed' });
    expect(await usage()).toMatchObject({ activeMemberCount: 2 });
    expect((await audit()).map((e) => e['action'])).toEqual(['member.left']);
    expect(await leave(frank)).toEqual(DENIED);
  });

  it('an employee cannot remove anyone', async () => {
    expect(await remove(actors.bob, actors.alice.uid)).toEqual(DENIED);
  });
});

describe('recent sign-in (D-064)', () => {
  const stale = () => signedInMinutesAgo(actors.alice, 6);

  it('role changes and removal need a sign-in within 5 minutes; leaving does not', async () => {
    expect(await setRole(stale(), actors.bob.uid, 'manager')).toEqual(RECENT);
    expect(await remove(stale(), actors.bob.uid)).toEqual(RECENT);
    expect(await member(actors.bob.uid)).toMatchObject({ role: 'employee', status: 'active' });
    expect(await setRole(signedInMinutesAgo(actors.alice, 4), actors.bob.uid, 'manager')).toEqual(
      ok({ changed: true }),
    );
    // Leaving needs no recent sign-in: Bob (now a manager, with Alice the other one) leaves
    // with a token from ten hours ago.
    expect(await leave(signedInMinutesAgo(actors.bob, 600))).toEqual(ok({ left: true }));
  });

  it('a missing or future auth_time counts as stale', async () => {
    const missing = withTokenClaims(actors.alice, { auth_time: undefined });
    expect(await setRole(missing, actors.bob.uid, 'manager')).toEqual(RECENT);
    const future = withTokenClaims(actors.alice, {
      auth_time: Math.floor(Date.now() / 1000) + 3600,
    });
    expect(await setRole(future, actors.bob.uid, 'manager')).toEqual(RECENT);
  });

  it('a non-member or employee with a stale token learns only PERMISSION_DENIED', async () => {
    for (const user of [actors.dave, actors.bob, actors.carol, actors.eve]) {
      expect(await setRole(signedInMinutesAgo(user, 60), actors.bob.uid, 'manager')).toEqual(
        DENIED,
      );
      expect(await remove(signedInMinutesAgo(user, 60), actors.bob.uid)).toEqual(DENIED);
    }
  });
});

describe('access modes (decision 1): reducing access always works', () => {
  it('read-only: remove, revoke and leave work; invite, role changes and settings do not', async () => {
    const inv = await call(
      'inviteMember',
      { companyId: COMPANY_A, email: 'pat@example.com', role: 'employee' },
      actors.alice.idToken,
    );
    const { inviteId } = inv.body.result as { inviteId: string };
    await addFrank();
    await seedSubscription(env, COMPANY_A, {
      status: 'trial_expired',
      trialEndsAt: Timestamp.fromMillis(Date.now() - 1000),
    });
    expect(
      await call(
        'inviteMember',
        { companyId: COMPANY_A, email: 'q@example.com', role: 'employee' },
        actors.alice.idToken,
      ),
    ).toEqual(READ_ONLY);
    expect(await setRole(actors.alice, actors.bob.uid, 'manager')).toEqual(READ_ONLY);
    expect(
      await call(
        'updateCompanySettings',
        { companyId: COMPANY_A, expectedVersion: 1, changes: { allowNegativeStock: true } },
        actors.alice.idToken,
      ),
    ).toEqual(READ_ONLY);
    expect(
      await call('revokeInvite', { companyId: COMPANY_A, inviteId }, actors.alice.idToken),
    ).toEqual(ok({ revoked: true }));
    expect(await remove(actors.alice, actors.bob.uid)).toEqual(ok({ changed: true }));
    expect(await leave(frank)).toEqual(ok({ left: true }));
    const entitlement = await call(
      'getEntitlement',
      { companyId: COMPANY_A },
      actors.alice.idToken,
    );
    expect(entitlement.body.result).toMatchObject({
      accessMode: 'read_only',
      showTrialBanner: true,
    });
  });

  it('blocked: remove, revoke and leave work; getEntitlement is ENTITLEMENT_BLOCKED', async () => {
    await addFrank();
    await seedSubscription(env, COMPANY_A, { status: 'suspended' });
    expect(await remove(actors.alice, actors.bob.uid)).toEqual(ok({ changed: true }));
    expect(
      await call(
        'revokeInvite',
        { companyId: COMPANY_A, inviteId: 'A'.repeat(20) },
        actors.alice.idToken,
      ),
    ).toEqual(ok({ revoked: false }));
    expect(await leave(frank)).toEqual(ok({ left: true }));
    expect(await call('getEntitlement', { companyId: COMPANY_A }, actors.alice.idToken)).toEqual(
      BLOCKED,
    );
    expect(await setRole(actors.alice, actors.alice.uid, 'manager')).toEqual(BLOCKED);
  });
});

describe('member operations stay inside their company', () => {
  it("a manager of B cannot touch A's members, even with a valid uid", async () => {
    expect(
      await call(
        'removeMember',
        { companyId: COMPANY_A, uid: actors.bob.uid },
        actors.carol.idToken,
      ),
    ).toEqual(DENIED);
    expect(
      await call(
        'removeMember',
        { companyId: COMPANY_B, uid: actors.bob.uid },
        actors.carol.idToken,
      ),
    ).toEqual(NOT_FOUND);
    expect(await member(actors.bob.uid)).toMatchObject({ status: 'active' });
  });
});
