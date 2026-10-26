import { createHash } from 'node:crypto';

import { DEFAULT_COMPANY_SETTINGS, fixedClock } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/**
 * Member services against an in-memory Firestore whose transactions can be aborted and retried
 * (D-067). The wrapper has already checked membership; these tests change the stored state
 * between attempts, as a concurrent request would, and check what is (not) committed.
 */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import type { AuthContext } from '../../../core/callable';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { aborted } from '../../../core/fake-firestore.testkit';
import { acceptInvite } from './accept-invite';
import { leaveCompany, removeMember, updateMemberRole } from './change-membership';
import { inviteMember } from './invite-member';
import { revokeInvite } from './revoke-invite';

const CID = '0123456789abcdef0123456789abcdef';
const OTHER = 'fedcba9876543210fedcba9876543210';
const NOW = new Date('2026-10-20T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const clock = fixedClock(NOW);
const writeAudit = vi.fn();
const deps = { clock, writeAudit };
const TOKEN = 'T'.repeat(43);
const INVITE_ID = 'invite00000000000001';
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const memberPath = (uid: string) => `companies/${CID}/members/${uid}`;
const mirrorPath = (uid: string) => `users/${uid}/memberships/${CID}`;
const invitePath = (id: string) => `companies/${CID}/invites/${id}`;
const usagePath = `companies/${CID}/meta/usage`;

const context = (uid = 'alice', role = 'manager', capability = 'manage_members') =>
  ({ companyId: CID, uid, role, capability, displayName: uid }) as unknown as CompanyContext;

const auth = (uid: string, minutesAgo = 1, email = `${uid}@example.com`): AuthContext => ({
  uid,
  email,
  emailVerified: true,
  name: uid,
  authTime: Math.floor(NOW.getTime() / 1000) - minutesAgo * 60,
});

function member(uid: string, role: string, status = 'active') {
  return {
    uid,
    email: `${uid}@example.com`,
    displayName: uid,
    role,
    status,
    joinedAt: ts(0),
    invitedBy: null,
  };
}

function seed() {
  store.docs.clear();
  store.committed.length = 0;
  store.reads.length = 0;
  store.attempts = 0;
  store.beforeCommit = undefined;
  writeAudit.mockReset();
  const put = (path: string, data: Record<string, unknown>) => store.docs.set(path, data);
  put(`companies/${CID}`, {
    name: 'Acme Signs',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: { units: [{ label: 'each', precision: 0 }], ...DEFAULT_COMPANY_SETTINGS },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
  for (const [uid, role] of [
    ['alice', 'manager'],
    ['frank', 'manager'],
    ['bob', 'employee'],
  ] as const) {
    put(memberPath(uid), member(uid, role));
    put(mirrorPath(uid), {
      companyId: CID,
      companyName: 'Acme Signs',
      role,
      status: 'active',
      joinedAt: ts(0),
    });
  }
  put(`companies/${CID}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(0),
    trialEndsAt: ts(NOW.getTime() + 86_400_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
  put(usagePath, { activeMemberCount: 3, pendingInviteCount: 0, itemCount: 0, storageBytes: 0 });
  put('plans/trial', {
    name: 'Trial',
    active: true,
    sortOrder: 0,
    limits: {
      maxItems: 100,
      maxMembers: 10,
      maxImportRows: 100,
      maxImportFileMb: 1,
      maxStorageMb: 1,
      maxCustomFields: 1,
    },
    features: {},
    updatedAt: ts(0),
    updatedBy: 'test',
  });
  put('platformConfig/global', {
    trialDays: 30,
    repeatTrialDays: 0,
    maxCompaniesPerUser: 5,
    rateLimits: {
      writesPerMinutePerUser: 60,
      companyCreationsPerHourPerUser: 5,
      invitesPerDayPerCompany: 20,
    },
    inviteExpiryDays: 7,
    recentSignInMinutes: 5,
    trialBannerDays: 7,
    defaultUnits: [{ label: 'each', precision: 0 }],
    defaultTimezone: 'America/Toronto',
    updatedAt: ts(0),
    updatedBy: 'test',
  });
}

function seedInvite(fields: Record<string, unknown> = {}, id = INVITE_ID) {
  store.docs.set(invitePath(id), {
    email: 'pat@example.com',
    role: 'manager',
    status: 'pending',
    tokenHash: sha256(TOKEN),
    expiresAt: ts(NOW.getTime() + 86_400_000),
    createdBy: 'alice',
    createdAt: ts(0),
    ...fields,
  });
  const usage = store.docs.get(usagePath) ?? {};
  store.docs.set(usagePath, { ...usage, pendingInviteCount: 1 });
}

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

const role = (uid: string) => store.docs.get(memberPath(uid))?.['role'];
const servicePaths = () => store.committed.map((w) => w.path);

beforeEach(() => {
  seed();
});

describe('last-manager rule under abort and retry (amendment c)', () => {
  it('a demotion that saw two managers, aborted by a concurrent demotion, retries and refuses', async () => {
    store.beforeCommit = (attempt) => {
      if (attempt !== 1) return;
      // A concurrent transaction demotes Frank and commits first; ours conflicts.
      store.docs.set(memberPath('frank'), member('frank', 'employee'));
      throw aborted();
    };
    const result = code(
      updateMemberRole(
        context(),
        auth('alice'),
        { companyId: CID, uid: 'alice', role: 'employee' },
        'req',
        deps,
      ),
    );
    expect(await result).toBe('LAST_MANAGER');
    expect(store.attempts).toBe(2);
    expect(role('alice')).toBe('manager');
    expect(store.committed).toEqual([]);
    expect(writeAudit).toHaveBeenCalledTimes(1); // attempt 1 only; never committed
  });

  it('leaving, aborted the same way, retries and refuses', async () => {
    store.beforeCommit = (attempt) => {
      if (attempt !== 1) return;
      store.docs.set(memberPath('frank'), member('frank', 'manager', 'removed'));
      throw aborted();
    };
    expect(
      await code(leaveCompany(context('alice', 'manager', 'leave_company'), 'req', deps)),
    ).toBe('LAST_MANAGER');
    expect(store.docs.get(memberPath('alice'))?.['status']).toBe('active');
    expect(store.committed).toEqual([]);
  });

  it('an employee cannot leave (D-102): PERMISSION_DENIED, nothing written', async () => {
    expect(await code(leaveCompany(context('bob', 'employee', 'leave_company'), 'req', deps))).toBe(
      'PERMISSION_DENIED',
    );
    expect(store.docs.get(memberPath('bob'))?.['status']).toBe('active');
    expect(store.committed).toEqual([]);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('a manager demoted before the transaction cannot leave (D-102)', async () => {
    store.docs.set(memberPath('frank'), member('frank', 'employee'));
    expect(
      await code(leaveCompany(context('frank', 'manager', 'leave_company'), 'req', deps)),
    ).toBe('PERMISSION_DENIED');
    expect(store.committed).toEqual([]);
  });

  it('a manager leaves while another manager remains', async () => {
    expect(await leaveCompany(context('frank', 'manager', 'leave_company'), 'req', deps)).toEqual({
      left: true,
    });
    expect(store.docs.get(memberPath('frank'))?.['status']).toBe('removed');
    expect(store.docs.get(usagePath)?.['activeMemberCount']).toBe(2);
  });

  it('removal, aborted the same way, retries and refuses', async () => {
    store.docs.set(memberPath('george'), member('george', 'manager'));
    store.beforeCommit = (attempt) => {
      if (attempt !== 1) return;
      store.docs.set(memberPath('george'), member('george', 'employee'));
      throw aborted();
    };
    expect(
      await code(
        removeMember(context(), auth('alice'), { companyId: CID, uid: 'frank' }, 'req', deps),
      ),
    ).toBe('ok'); // Alice remains: removing Frank is still fine with one manager left
    store.docs.set(memberPath('frank'), member('frank', 'manager'));
    store.committed.length = 0;
    store.beforeCommit = (attempt) => {
      if (attempt !== 1) return;
      store.docs.set(memberPath('alice'), member('alice', 'employee'));
      throw aborted();
    };
    // Alice was demoted concurrently: on retry her own re-check fails first.
    expect(
      await code(
        removeMember(context(), auth('alice'), { companyId: CID, uid: 'frank' }, 'req', deps),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(store.committed).toEqual([]);
  });

  it('an abort that changes nothing relevant commits exactly once, from the retry', async () => {
    store.beforeCommit = (attempt) => {
      if (attempt === 1) throw aborted();
    };
    expect(
      await code(
        updateMemberRole(
          context(),
          auth('alice'),
          { companyId: CID, uid: 'frank', role: 'employee' },
          'req',
          deps,
        ),
      ),
    ).toBe('ok');
    expect(store.attempts).toBe(2);
    expect(servicePaths().filter((p) => p === memberPath('frank'))).toHaveLength(1);
    expect(role('frank')).toBe('employee');
  });
});

describe('recent sign-in comes after the membership re-check (D-064)', () => {
  it('a caller demoted since the wrapper check gets PERMISSION_DENIED, even with a stale token', async () => {
    store.docs.set(memberPath('alice'), member('alice', 'employee'));
    expect(
      await code(
        removeMember(context(), auth('alice', 60), { companyId: CID, uid: 'bob' }, 'req', deps),
      ),
    ).toBe('PERMISSION_DENIED');
    expect(
      await code(
        updateMemberRole(
          context(),
          auth('alice', 60),
          { companyId: CID, uid: 'bob', role: 'manager' },
          'req',
          deps,
        ),
      ),
    ).toBe('PERMISSION_DENIED');
  });

  it('a manager with a stale token is refused and nothing is written', async () => {
    expect(
      await code(
        removeMember(context(), auth('alice', 6), { companyId: CID, uid: 'bob' }, 'req', deps),
      ),
    ).toBe('RECENT_SIGN_IN_REQUIRED');
    expect(
      await code(
        updateMemberRole(
          context(),
          auth('alice', 6),
          { companyId: CID, uid: 'bob', role: 'manager' },
          'req',
          deps,
        ),
      ),
    ).toBe('RECENT_SIGN_IN_REQUIRED');
    expect(store.committed).toEqual([]);
  });
});

describe('inviteMember (D-067)', () => {
  const invite = (role: 'employee' | 'manager', minutesAgo = 1) =>
    inviteMember(
      context(),
      auth('alice', minutesAgo),
      { companyId: CID, email: 'pat@example.com', role },
      'req',
      { ...deps, generateToken: () => TOKEN },
    );

  it('stores only the SHA-256 of the token, counts the invite, audits ID and role only', async () => {
    const result = await invite('employee');
    expect(result).toEqual({
      inviteId: expect.any(String) as string,
      token: TOKEN,
      expiresAt: NOW.getTime() + 7 * 86_400_000,
    });
    const created = store.committed.find((w) => w.op === 'create');
    expect(created?.data).toMatchObject({ tokenHash: sha256(TOKEN), email: 'pat@example.com' });
    expect(JSON.stringify(store.committed)).not.toContain(TOKEN);
    expect(store.docs.get(usagePath)).toMatchObject({ pendingInviteCount: 1 });
    expect(writeAudit).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        action: 'invite.created',
        metadata: { inviteId: result.inviteId, role: 'employee' },
      }),
    );
    expect(JSON.stringify(writeAudit.mock.calls)).not.toContain('pat@example.com');
  });

  it('inviting a manager with a stale sign-in is refused; nothing is written', async () => {
    expect(await code(invite('manager', 6))).toBe('RECENT_SIGN_IN_REQUIRED');
    expect(store.committed).toEqual([]);
  });

  it('a missing usage counter fails closed (amendment a); nothing is written', async () => {
    store.docs.delete(usagePath);
    expect(await code(invite('employee'))).toBe('INTERNAL');
    expect(store.committed).toEqual([]);
  });

  it('pending invites count against maxMembers', async () => {
    store.docs.set(usagePath, {
      activeMemberCount: 3,
      pendingInviteCount: 7,
      itemCount: 0,
      storageBytes: 0,
    });
    expect(await code(invite('employee'))).toBe('PLAN_LIMIT_EXCEEDED');
    expect(store.committed).toEqual([]);
  });
});

describe('revokeInvite (D-067)', () => {
  it('frees the place and audits ID and role only', async () => {
    seedInvite();
    expect(
      await revokeInvite(context(), { companyId: CID, inviteId: INVITE_ID }, 'req', deps),
    ).toEqual({
      revoked: true,
    });
    expect(store.docs.get(invitePath(INVITE_ID))).toMatchObject({ status: 'revoked' });
    expect(store.docs.get(usagePath)).toMatchObject({ pendingInviteCount: 0 });
    expect(writeAudit.mock.calls[0]?.[2]).toMatchObject({
      metadata: { inviteId: INVITE_ID, role: 'manager' },
    });
  });
});

describe('acceptInvite (D-067)', () => {
  const accept = (user: AuthContext, companyId = CID, inviteId = INVITE_ID, token = TOKEN) =>
    acceptInvite(user, { companyId, inviteId, token }, 'req', deps);
  const pat = auth('pat');

  it('reads the same seven documents, in the same order, whatever the outcome', async () => {
    seedInvite();
    const outcomes = [
      await code(accept(pat, OTHER)), // unknown company
      await code(accept(pat, CID, 'invite00000000000999')), // unknown invite
      await code(accept(pat, CID, INVITE_ID, 'W'.repeat(43))), // wrong token
      await code(accept(auth('quinn'))), // valid token, wrong email
      await code(accept(pat)), // success
    ];
    expect(outcomes).toEqual([
      'INVITE_INVALID',
      'INVITE_INVALID',
      'INVITE_INVALID',
      'INVITE_EMAIL_MISMATCH',
      'ok',
    ]);
    const shapes = store.reads.map((paths) =>
      paths.map((p) =>
        p
          .replace(/[0-9a-f]{32}/g, '<cid>')
          .replace(/invite0+\d+/, '<invite>')
          .replace(/\/(pat|quinn)(\/|$)/g, '/<uid>$2'),
      ),
    );
    expect(new Set(shapes.map((s) => JSON.stringify(s))).size).toBe(1);
    expect(shapes[0]).toHaveLength(7);
  });

  it('checks the email only after the token: a wrong token with a wrong email is INVITE_INVALID', async () => {
    seedInvite();
    expect(await code(accept(auth('quinn'), CID, INVITE_ID, 'W'.repeat(43)))).toBe(
      'INVITE_INVALID',
    );
  });

  it('joins with the role from the invite and moves the count from pending to active', async () => {
    seedInvite();
    expect(await accept(pat)).toEqual({
      companyId: CID,
      companyName: 'Acme Signs',
      role: 'manager',
      joined: true,
    });
    expect(store.docs.get(memberPath('pat'))).toMatchObject({ role: 'manager', status: 'active' });
    expect(store.docs.get(usagePath)).toMatchObject({
      activeMemberCount: 4,
      pendingInviteCount: 0,
    });
  });

  it('an expired invite is marked expired (committed) and refused', async () => {
    seedInvite({ expiresAt: ts(NOW.getTime() - 1) });
    expect(await code(accept(pat))).toBe('INVITE_INVALID');
    expect(store.docs.get(invitePath(INVITE_ID))).toMatchObject({ status: 'expired' });
    expect(store.docs.get(usagePath)).toMatchObject({ pendingInviteCount: 0 });
    expect(store.docs.has(memberPath('pat'))).toBe(false);
  });

  it('a blocked company is INVITE_INVALID; a read-only one can be joined', async () => {
    seedInvite();
    store.docs.set(`companies/${CID}/billing/subscription`, {
      ...store.docs.get(`companies/${CID}/billing/subscription`),
      status: 'suspended',
    });
    expect(await code(accept(pat))).toBe('INVITE_INVALID');
    store.docs.set(`companies/${CID}/billing/subscription`, {
      ...store.docs.get(`companies/${CID}/billing/subscription`),
      status: 'trial_expired',
    });
    expect(await code(accept(pat))).toBe('ok');
  });

  it('an unverified email is refused before any read', async () => {
    seedInvite();
    expect(await code(accept({ ...pat, emailVerified: false }))).toBe('EMAIL_NOT_VERIFIED');
    expect(store.reads).toEqual([]);
  });
});
