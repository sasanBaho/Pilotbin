import { createHash } from 'node:crypto';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { inviteDocSchema, memberDocSchema, membershipMirrorDocSchema } from '@pilotbin/shared';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  Timestamp,
  updateDoc,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  COMPANY_UNKNOWN,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import {
  clearAuth,
  createUser,
  markEmailVerified,
  signedInMinutesAgo,
  type TestUser,
} from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig, TEST_RATE_LIMITS } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * Invites (D-063, D-067) over the real callables: inviteMember, revokeInvite, acceptInvite.
 * The invited people are separate accounts: Pat and Quinn (verified), Sam (not verified).
 */
let env: RulesTestEnvironment;
let actors: Actors;
let pat: TestUser;
let quinn: TestUser;
let sam: TestUser;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
  pat = await markEmailVerified(await createUser('pat@example.com', 'Pat Invitee'));
  quinn = await markEmailVerified(await createUser('quinn@example.com', 'Quinn Other'));
  sam = await createUser('sam@example.com', 'Sam Unverified');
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

interface Invited {
  inviteId: string;
  token: string;
  expiresAt: number;
}

const invite = (by: TestUser, email: string, role = 'employee', companyId = COMPANY_A) =>
  call('inviteMember', { companyId, email, role }, by.idToken);

async function invited(by: TestUser, email: string, role = 'employee'): Promise<Invited> {
  const res = await invite(by, email, role);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.result as Invited;
}

const accept = (user: TestUser, inv: { inviteId: string; token: string }, companyId = COMPANY_A) =>
  call('acceptInvite', { companyId, inviteId: inv.inviteId, token: inv.token }, user.idToken);

const revoke = (by: TestUser, inviteId: string) =>
  call('revokeInvite', { companyId: COMPANY_A, inviteId }, by.idToken);

async function read(path: string): Promise<Record<string, unknown> | undefined> {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

async function list(path: string): Promise<Array<Record<string, unknown>>> {
  let docs: Array<Record<string, unknown>> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => d.data());
  });
  return docs;
}

const usage = (companyId = COMPANY_A) => read(`companies/${companyId}/meta/usage`);
const inviteDoc = (inviteId: string) => read(`companies/${COMPANY_A}/invites/${inviteId}`);
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
const INVALID_INVITE = failure(400, 'FAILED_PRECONDITION', 'INVITE_INVALID');
const MISMATCH = failure(400, 'FAILED_PRECONDITION', 'INVITE_EMAIL_MISMATCH');
const RECENT = failure(400, 'FAILED_PRECONDITION', 'RECENT_SIGN_IN_REQUIRED');
const EXCEEDED = failure(400, 'FAILED_PRECONDITION', 'PLAN_LIMIT_EXCEEDED');
const INTERNAL = failure(500, 'INTERNAL', 'INTERNAL');

describe('invite → accept (D-067)', () => {
  it('stores only the token hash, joins with the invited role, counts and audits without the email', async () => {
    const inv = await invited(actors.alice, '  Pat@Example.COM ');
    expect(inv.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(inv.inviteId).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(inv.expiresAt - Date.now()).toBeGreaterThan(7 * 24 * 3600_000 - 60_000);

    const stored = inviteDocSchema.parse(await inviteDoc(inv.inviteId));
    expect(stored).toMatchObject({
      email: 'pat@example.com',
      role: 'employee',
      status: 'pending',
      tokenHash: sha256(inv.token),
      createdBy: actors.alice.uid,
    });
    expect(JSON.stringify(await inviteDoc(inv.inviteId))).not.toContain(inv.token);
    expect(await usage()).toMatchObject({ activeMemberCount: 2, pendingInviteCount: 1 });

    expect(await accept(pat, inv)).toEqual({
      status: 200,
      body: {
        result: { companyId: COMPANY_A, companyName: 'Acme Signs', role: 'employee', joined: true },
      },
    });
    expect(
      memberDocSchema.parse(await read(`companies/${COMPANY_A}/members/${pat.uid}`)),
    ).toMatchObject({
      uid: pat.uid,
      email: 'pat@example.com',
      displayName: 'Pat Invitee',
      role: 'employee',
      status: 'active',
      invitedBy: actors.alice.uid,
    });
    expect(
      membershipMirrorDocSchema.parse(await read(`users/${pat.uid}/memberships/${COMPANY_A}`)),
    ).toMatchObject({ companyName: 'Acme Signs', role: 'employee', status: 'active' });
    expect(await inviteDoc(inv.inviteId)).toMatchObject({
      status: 'accepted',
      acceptedBy: pat.uid,
    });
    expect(await usage()).toMatchObject({ activeMemberCount: 3, pendingInviteCount: 0 });

    // Pat is now a member: member operations work.
    const entitlement = await call('getEntitlement', { companyId: COMPANY_A }, pat.idToken);
    expect(entitlement.status).toBe(200);

    // Audit (amendment b): invite ID and role only; never the email, token or hash.
    const audit = await list(`companies/${COMPANY_A}/auditLog`);
    const actions = audit.map((entry) => entry['action']).sort();
    expect(actions).toEqual(['invite.accepted', 'invite.created']);
    for (const entry of audit) {
      expect(entry['metadata']).toEqual({ inviteId: inv.inviteId, role: 'employee' });
    }
    const text = JSON.stringify(audit);
    for (const secret of [inv.token, sha256(inv.token), 'pat@example.com', 'Pat@Example.COM']) {
      expect(text).not.toContain(secret);
    }
    expect(audit.find((e) => e['action'] === 'invite.accepted')?.['actorUid']).toBe(pat.uid);
  });

  it('is single use: another user gets INVITE_INVALID; the same user gets the same company back', async () => {
    const inv = await invited(actors.alice, 'pat@example.com');
    expect((await accept(pat, inv)).status).toBe(200);
    expect(await accept(quinn, inv)).toEqual(INVALID_INVITE);
    expect(await accept(pat, inv)).toEqual({
      status: 200,
      body: {
        result: {
          companyId: COMPANY_A,
          companyName: 'Acme Signs',
          role: 'employee',
          joined: false,
        },
      },
    });
    expect(await usage()).toMatchObject({ activeMemberCount: 3, pendingInviteCount: 0 });
  });

  it('a removed member cannot rejoin with the invite they already used', async () => {
    const inv = await invited(actors.alice, 'pat@example.com');
    await accept(pat, inv);
    const removed = await call(
      'removeMember',
      { companyId: COMPANY_A, uid: pat.uid },
      actors.alice.idToken,
    );
    expect(removed.status).toBe(200);
    expect(await accept(pat, inv)).toEqual(INVALID_INVITE);
  });

  it('re-inviting the same email replaces the pending invite: old link dead, count unchanged', async () => {
    const first = await invited(actors.alice, 'pat@example.com');
    const second = await invited(actors.alice, 'PAT@example.com', 'manager');
    expect(await inviteDoc(first.inviteId)).toMatchObject({ status: 'revoked' });
    expect(await usage()).toMatchObject({ pendingInviteCount: 1 });
    expect(await accept(pat, first)).toEqual(INVALID_INVITE);
    expect((await accept(pat, second)).body.result).toMatchObject({ role: 'manager' });
    const actions = (await list(`companies/${COMPANY_A}/auditLog`)).map((e) => e['action']);
    expect(actions.filter((a) => a === 'invite.replaced')).toHaveLength(1);
  });

  it('revoke kills the link and frees the place; revoking again is a no-op', async () => {
    const inv = await invited(actors.alice, 'pat@example.com');
    expect(await revoke(actors.alice, inv.inviteId)).toEqual({
      status: 200,
      body: { result: { revoked: true } },
    });
    expect(await usage()).toMatchObject({ pendingInviteCount: 0 });
    expect(await accept(pat, inv)).toEqual(INVALID_INVITE);
    expect(await revoke(actors.alice, inv.inviteId)).toEqual({
      status: 200,
      body: { result: { revoked: false } },
    });
    expect(await usage()).toMatchObject({ pendingInviteCount: 0 });
    // Exactly one invite.revoked entry (the no-op revoke writes none): who, which invite, the
    // role, and never the email.
    const revoked = (await list(`companies/${COMPANY_A}/auditLog`)).filter(
      (e) => e['action'] === 'invite.revoked',
    );
    expect(revoked).toHaveLength(1);
    expect(revoked[0]).toMatchObject({
      actorType: 'user',
      actorUid: actors.alice.uid,
      targetType: 'invite',
      targetId: inv.inviteId,
      metadata: { inviteId: inv.inviteId, role: 'employee' },
    });
    expect(JSON.stringify(revoked[0])).not.toContain('pat@example.com');
  });

  it('an expired invite is refused and marked expired, freeing its place', async () => {
    const inv = await invited(actors.alice, 'pat@example.com');
    await asAdmin(env, (db) =>
      updateDoc(doc(db, `companies/${COMPANY_A}/invites/${inv.inviteId}`), {
        expiresAt: Timestamp.fromMillis(Date.now() - 1000),
      }),
    );
    expect(await accept(pat, inv)).toEqual(INVALID_INVITE);
    expect(await inviteDoc(inv.inviteId)).toMatchObject({ status: 'expired' });
    expect(await usage()).toMatchObject({ pendingInviteCount: 0, activeMemberCount: 2 });
  });

  it('a valid token with a different verified email is INVITE_EMAIL_MISMATCH; the invite stays usable', async () => {
    const inv = await invited(actors.alice, 'pat@example.com');
    expect(await accept(quinn, inv)).toEqual(MISMATCH);
    expect(await inviteDoc(inv.inviteId)).toMatchObject({ status: 'pending' });
    expect((await accept(pat, inv)).status).toBe(200);
  });

  it('an unverified caller is refused before anything is read', async () => {
    const inv = await invited(actors.alice, 'sam@example.com');
    expect(await accept(sam, inv)).toEqual(
      failure(400, 'FAILED_PRECONDITION', 'EMAIL_NOT_VERIFIED'),
    );
    expect(await inviteDoc(inv.inviteId)).toMatchObject({ status: 'pending' });
  });

  it('joining a read-only company is allowed (decision 3)', async () => {
    const inv = await invited(actors.alice, 'pat@example.com');
    await seedSubscription(env, COMPANY_A, {
      status: 'trial_expired',
      trialEndsAt: Timestamp.fromMillis(Date.now() - 1000),
    });
    expect((await accept(pat, inv)).body.result).toMatchObject({ joined: true });
  });

  it('a removed member can be invited again and rejoins with the new role (D-063)', async () => {
    const inv = await invited(actors.alice, actors.eve.email);
    expect((await accept(actors.eve, inv)).body.result).toMatchObject({
      role: 'employee',
      joined: true,
    });
    const member = memberDocSchema.parse(
      await read(`companies/${COMPANY_A}/members/${actors.eve.uid}`),
    );
    expect(member).toMatchObject({ role: 'employee', status: 'active' });
    expect(member.removedAt).toBeUndefined();
    expect(member.removedBy).toBeUndefined();
  });

  it('an active member cannot be invited (MEMBER_EXISTS)', async () => {
    expect(await invite(actors.alice, actors.bob.email)).toEqual(
      failure(409, 'ALREADY_EXISTS', 'MEMBER_EXISTS'),
    );
    expect(await usage()).toMatchObject({ pendingInviteCount: 0 });
  });

  it('the role comes from the invite: a role in the accept request is rejected', async () => {
    const inv = await invited(actors.alice, 'pat@example.com');
    const res = await call(
      'acceptInvite',
      { companyId: COMPANY_A, inviteId: inv.inviteId, token: inv.token, role: 'manager' },
      pat.idToken,
    );
    expect(res).toEqual(failure(400, 'INVALID_ARGUMENT', 'INVALID_INPUT'));
  });
});

describe('uniform denial: every unusable invite looks the same (D-067)', () => {
  it('unknown company, unknown invite, wrong token, revoked, used, expired, blocked, deleted', async () => {
    const used = await invited(actors.alice, 'quinn@example.com');
    await accept(quinn, used);
    const revoked = await invited(actors.alice, 'revoked@example.com');
    await revoke(actors.alice, revoked.inviteId);
    const live = await invited(actors.alice, 'pat@example.com');
    const forB = await call(
      'inviteMember',
      { companyId: COMPANY_B, email: 'pat@example.com', role: 'employee' },
      actors.carol.idToken,
    );
    const b = forB.body.result as Invited;

    const wrongToken = {
      inviteId: live.inviteId,
      token: `${live.token.slice(0, -1)}${live.token.endsWith('A') ? 'B' : 'A'}`,
    };
    const cases: Array<[string, () => Promise<CallResult>]> = [
      ['unknown company', () => accept(pat, live, COMPANY_UNKNOWN)],
      ['the invite of another company', () => accept(pat, live, COMPANY_B)],
      ['unknown invite ID', () => accept(pat, { inviteId: 'Z'.repeat(20), token: live.token })],
      ['wrong token', () => accept(pat, wrongToken)],
      ["another invite's token", () => accept(pat, { inviteId: live.inviteId, token: b.token })],
      ['revoked', () => accept(pat, revoked)],
      ['used by someone else', () => accept(pat, used)],
    ];
    const responses = [];
    for (const [label, run] of cases) {
      const res = await run();
      expect(res, label).toEqual(INVALID_INVITE);
      responses.push(JSON.stringify(res));
    }
    expect(new Set(responses).size).toBe(1);

    // A blocked (suspended) company, then a company being deleted.
    await seedSubscription(env, COMPANY_A, { status: 'suspended' });
    expect(await accept(pat, live)).toEqual(INVALID_INVITE);
    await seedSubscription(env, COMPANY_A);
    await asAdmin(env, (db) =>
      updateDoc(doc(db, `companies/${COMPANY_A}`), {
        status: 'deletion_pending',
        deletion: {
          requestedBy: actors.alice.uid,
          requestedAt: Timestamp.now(),
          scheduledFor: Timestamp.now(),
        },
      }),
    );
    expect(await accept(pat, live)).toEqual(INVALID_INVITE);
    // None of these touched the live invite.
    expect(await inviteDoc(live.inviteId)).toMatchObject({ status: 'pending' });
  });

  it('a non-member cannot list or read invites through the rules', async () => {
    await invited(actors.alice, 'pat@example.com');
    const asPat = env
      .authenticatedContext(pat.uid, { email: pat.email, email_verified: true })
      .firestore();
    await expect(getDocs(collection(asPat, `companies/${COMPANY_A}/invites`))).rejects.toThrow();
  });
});

describe('maxMembers counts pending invites (D-061, D-067)', () => {
  beforeEach(async () => {
    // A has 2 active members; a limit of 3 leaves one place.
    await seedSubscription(env, COMPANY_A, { limitOverrides: { maxMembers: 3 } });
  });

  it('a pending invite takes the last place; revoking it gives it back', async () => {
    const first = await invited(actors.alice, 'pat@example.com');
    expect(await invite(actors.alice, 'quinn@example.com')).toEqual(EXCEEDED);
    await revoke(actors.alice, first.inviteId);
    expect((await invite(actors.alice, 'quinn@example.com')).status).toBe(200);
  });

  it('re-inviting the same email at the limit is allowed (it replaces, it does not add)', async () => {
    await invited(actors.alice, 'pat@example.com');
    expect((await invite(actors.alice, 'pat@example.com')).status).toBe(200);
    expect(await usage()).toMatchObject({ pendingInviteCount: 1 });
  });

  it('accepting moves the place from pending to active; it never exceeds the limit', async () => {
    const inv = await invited(actors.alice, 'pat@example.com');
    await accept(pat, inv);
    expect(await usage()).toMatchObject({ activeMemberCount: 3, pendingInviteCount: 0 });
    expect(await invite(actors.alice, 'quinn@example.com')).toEqual(EXCEEDED);
  });

  it('at the limit, overdue invites are expired first to make room', async () => {
    const stale = await invited(actors.alice, 'pat@example.com');
    await asAdmin(env, (db) =>
      updateDoc(doc(db, `companies/${COMPANY_A}/invites/${stale.inviteId}`), {
        expiresAt: Timestamp.fromMillis(Date.now() - 1000),
      }),
    );
    expect((await invite(actors.alice, 'quinn@example.com')).status).toBe(200);
    expect(await inviteDoc(stale.inviteId)).toMatchObject({ status: 'expired' });
    expect(await usage()).toMatchObject({ pendingInviteCount: 1 });
  });
});

describe('invites are limited and fail closed', () => {
  it('the daily invite quota per company applies (D-066)', async () => {
    await seedConfig(env, {
      config: { rateLimits: { ...TEST_RATE_LIMITS, invitesPerDayPerCompany: 2 } },
    });
    await invited(actors.alice, 'one@example.com');
    await invited(actors.alice, 'two@example.com');
    const third = await invite(actors.alice, 'three@example.com');
    expect(third.status).toBe(429);
    expect(third.body.error?.message).toBe('RATE_LIMITED');
  });

  it.each([
    [
      'missing',
      async () => {
        await asAdmin(env, (db) => deleteDoc(doc(db, `companies/${COMPANY_A}/meta/usage`)));
      },
    ],
    [
      'malformed',
      async () => {
        await asAdmin(env, (db) =>
          setDoc(doc(db, `companies/${COMPANY_A}/meta/usage`), { activeMemberCount: 'two' }),
        );
      },
    ],
  ])(
    'a %s usage document refuses with INTERNAL and writes nothing (amendment a)',
    async (_l, breakIt) => {
      await breakIt();
      expect(await invite(actors.alice, 'pat@example.com')).toEqual(INTERNAL);
      expect(await list(`companies/${COMPANY_A}/invites`)).toEqual([]);
      expect(await list(`companies/${COMPANY_A}/auditLog`)).toEqual([]);
    },
  );

  it('inviting a manager needs a recent sign-in; inviting an employee does not (D-064)', async () => {
    const stale = signedInMinutesAgo(actors.alice, 10);
    expect(await invite(stale, 'pat@example.com', 'manager')).toEqual(RECENT);
    expect(await list(`companies/${COMPANY_A}/invites`)).toEqual([]);
    expect((await invite(stale, 'pat@example.com', 'employee')).status).toBe(200);
    expect(
      (await invite(signedInMinutesAgo(actors.alice, 1), 'q@example.com', 'manager')).status,
    ).toBe(200);
  });

  it('an employee or an outsider cannot invite, revoke, or see whether an invite exists', async () => {
    const inv = await invited(actors.alice, 'pat@example.com');
    const denied = failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED');
    for (const user of [actors.bob, actors.carol, actors.dave, actors.eve, actors.mallory]) {
      expect(await invite(user, 'x@example.com')).toEqual(denied);
      expect(await revoke(user, inv.inviteId)).toEqual(denied);
      expect(await revoke(user, 'Z'.repeat(20))).toEqual(denied);
    }
    expect(await inviteDoc(inv.inviteId)).toMatchObject({ status: 'pending' });
  });
});
