import { DELETED_MEMBER_EMAIL, DELETED_MEMBER_NAME, type CompanyId } from '@pilotbin/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { fakeReader, fakeStore, type Docs, type StoredFile } from './deletion-fakes.testkit';
import {
  parseUserArgs,
  runDeleteUser,
  type AuthAccount,
  type DeleteUserIo,
  type UserDeletionStore,
} from './delete-user';

/**
 * delete-user (D-177 slice 4, design §4.1–§4.3, §5): the dry run, --apply and --verify against an
 * in-memory store. The real transactions and Auth are the emulator suite's
 * (tests/integration/delete-user.test.ts).
 */

const A = '0123456789abcdef0123456789abcdef'; // Sam is an employee; Alice manages it
const B = 'fedcba9876543210fedcba9876543210'; // Sam is a manager, Pat too
const C = 'cccccccccccccccccccccccccccccccc'; // Sam is the only member and manager
const D = 'dddddddddddddddddddddddddddddddd'; // Sam is the last manager, with an employee
const NOW = Date.UTC(2026, 10, 10, 15);
const EMULATOR = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' };
const SAM = 'samUid0001';
const SAM_EMAIL = 'sam@example.com';
const SECRETS = [SAM_EMAIL, 'Sam Smith', 'Alice Anders', 'alice@example.com', 'Zebra Signs'];

interface World {
  docs: Docs;
  accounts: Map<string, { email: string; providers: string[] }>;
  site: Set<string>;
}

function world(companies: readonly string[] = [A, B]): World {
  const docs: Docs = new Map();
  const set = (path: string, data: Record<string, unknown>) => docs.set(path, data);
  const member = (cid: string, uid: string, role: string, name: string, email: string) => {
    set(`companies/${cid}/members/${uid}`, { role, status: 'active', displayName: name, email });
    set(`users/${uid}/memberships/${cid}`, { status: 'active', role });
  };
  set(`users/${SAM}`, { displayName: 'Sam Smith', email: SAM_EMAIL });
  set(`users/${SAM}/memberships/x`, { status: 'removed' });
  for (const cid of companies) {
    set(`companies/${cid}`, { name: 'Zebra Signs', status: 'active', createdBy: SAM });
    set(`companies/${cid}/meta/usage`, { activeMemberCount: 2, pendingInviteCount: 1 });
  }
  if (companies.includes(A)) {
    member(A, 'alice', 'manager', 'Alice Anders', 'alice@example.com');
    member(A, SAM, 'employee', 'Sam Smith', SAM_EMAIL);
    set(`companies/${A}/invites/i1`, { email: SAM_EMAIL, status: 'accepted' });
  }
  if (companies.includes(B)) {
    member(B, 'pat', 'manager', 'Pat', 'pat@example.com');
    member(B, SAM, 'manager', 'Sam Smith', SAM_EMAIL);
    set(`companies/${B}/invites/i2`, { email: SAM_EMAIL, status: 'pending' });
  }
  if (companies.includes(C)) member(C, SAM, 'manager', 'Sam Smith', SAM_EMAIL);
  if (companies.includes(D)) {
    member(D, SAM, 'manager', 'Sam Smith', SAM_EMAIL);
    member(D, 'emp', 'employee', 'Emp', 'emp@example.com');
  }
  return {
    docs,
    accounts: new Map([
      [SAM, { email: SAM_EMAIL, providers: ['password', 'google.com'] }],
      ['alice', { email: 'alice@example.com', providers: ['password'] }],
    ]),
    site: new Set([`waitlist:${SAM_EMAIL}`, `contact:${SAM_EMAIL}:1`, `allowlist:${SAM_EMAIL}`]),
  };
}

let lines: string[];
let writes: string[];
let prompts: string[];
let connected: number;

function fakeUserStore(w: World, fail?: { company: string; times: number }): UserDeletionStore {
  const reader = fakeReader(w.docs, [], []);
  const companyIds = () =>
    [...w.docs.keys()]
      .filter((p) => /^companies\/[0-9a-f]{32}$/.test(p))
      .map((p) => p.split('/')[1] as CompanyId)
      .sort();
  const account = (uid: string): AuthAccount | undefined => {
    const found = w.accounts.get(uid);
    return found === undefined ? undefined : { uid, ...found };
  };
  const siteCount = (email: string) => ({
    waitlist: w.site.has(`waitlist:${email}`) ? 1 : 0,
    contact: [...w.site].filter((k) => k.startsWith(`contact:${email}:`)).length,
    booking: [...w.site].filter((k) => k.startsWith(`booking:${email}:`)).length,
    allowlist: w.site.has(`allowlist:${email}`) ? 1 : 0,
  });
  const invites = (cid: string, email: string) =>
    [...w.docs.entries()].filter(
      ([p, d]) => p.startsWith(`companies/${cid}/invites/`) && d['email'] === email,
    );
  return {
    ...reader,
    account: (lookup) =>
      Promise.resolve(
        'uid' in lookup
          ? account(lookup.uid)
          : account([...w.accounts.entries()].find(([, a]) => a.email === lookup.email)?.[0] ?? ''),
      ),
    companyIds: () => Promise.resolve(companyIds()),
    membership: (cid, uid) => {
      const m = w.docs.get(`companies/${cid}/members/${uid}`);
      return Promise.resolve(
        m === undefined
          ? undefined
          : {
              role: String(m['role']),
              status: String(m['status']),
              scrubbed:
                m['email'] === DELETED_MEMBER_EMAIL && m['displayName'] === DELETED_MEMBER_NAME,
            },
      );
    },
    invitesTo: (cid, email) => {
      const found = invites(cid, email);
      return Promise.resolve({
        total: found.length,
        pending: found.filter(([, d]) => d['status'] === 'pending').length,
      });
    },
    siteEntries: (email) => Promise.resolve(siteCount(email)),
    removeMember: (cid, uid) => {
      if (fail?.company === cid && fail.times > 0) {
        fail.times -= 1;
        return Promise.reject(Object.assign(new Error('sam@example.com aborted'), { code: 10 }));
      }
      const path = `companies/${cid}/members/${uid}`;
      const m = w.docs.get(path);
      const mirror = `users/${uid}/memberships/${cid}`;
      if (m === undefined) return Promise.resolve('unchanged');
      const active = m['status'] === 'active';
      if (active && m['role'] === 'manager') {
        const managers = [...w.docs.entries()].filter(
          ([p, d]) =>
            p.startsWith(`companies/${cid}/members/`) &&
            d['status'] === 'active' &&
            d['role'] === 'manager',
        );
        if (managers.length <= 1) return Promise.resolve('last_manager');
      }
      const scrubbed = m['email'] === DELETED_MEMBER_EMAIL;
      if (!active && scrubbed && !w.docs.has(mirror)) return Promise.resolve('unchanged');
      w.docs.set(path, {
        ...m,
        status: 'removed',
        email: DELETED_MEMBER_EMAIL,
        displayName: DELETED_MEMBER_NAME,
      });
      w.docs.delete(mirror);
      if (active) {
        w.docs.set(`companies/${cid}/auditLog/removed_${uid}`, {
          action: 'member.removed',
          targetId: uid,
          metadata: { role: m['role'] },
        });
      }
      writes.push(`remove ${cid}`);
      return Promise.resolve(active ? 'removed' : 'scrubbed');
    },
    scrubInvites: (cid, email) => {
      const found = invites(cid, email);
      for (const [p, d] of found) {
        w.docs.set(p, {
          ...d,
          email: DELETED_MEMBER_EMAIL,
          ...(d['status'] === 'pending' ? { status: 'revoked' } : {}),
        });
      }
      if (found.length > 0) writes.push(`invites ${cid}`);
      return Promise.resolve(found.length);
    },
    deleteSiteEntries: (email) => {
      const counts = siteCount(email);
      for (const key of [...w.site]) if (key.includes(`:${email}`)) w.site.delete(key);
      writes.push('site');
      return Promise.resolve(counts);
    },
    writeUserDeletedEntry: (entry) => {
      w.docs.set('operatorAuditLog/u1', { action: 'operator.user_deleted', ...entry });
      writes.push('entry');
      return Promise.resolve();
    },
    deleteAccount: (uid) => {
      writes.push('account');
      return Promise.resolve(w.accounts.delete(uid));
    },
    deleteProfile: (uid) => {
      let n = 0;
      for (const p of [...w.docs.keys()]) {
        if (p === `users/${uid}` || p.startsWith(`users/${uid}/`)) {
          w.docs.delete(p);
          n += 1;
        }
      }
      writes.push('profile');
      return Promise.resolve(n);
    },
  };
}

function io(
  w: World,
  overrides: Partial<DeleteUserIo> = {},
  fail?: { company: string; times: number },
): DeleteUserIo {
  const files: StoredFile[] = [];
  return {
    env: EMULATOR,
    isTty: true,
    print: (line) => lines.push(line),
    prompt: (question) => {
      prompts.push(question);
      // The user's confirmation, and each sole company's own.
      const id = /"delete ([0-9a-zA-Z_-]{1,8})"/.exec(question)?.[1] ?? '';
      return Promise.resolve(`delete ${id}`);
    },
    connect: () => {
      connected += 1;
    },
    identity: () => Promise.resolve('owner@example.com'),
    userStore: () => fakeUserStore(w, fail),
    store: () => fakeStore(w.docs, files, [], writes),
    stripe: () => Promise.reject(new Error('Stripe was not expected here')),
    webApps: {},
    now: () => NOW,
    requestId: () => '8f14e45f-ceea-467a-9575-0a0a0a0a0a0a',
    ...overrides,
  };
}
const run = (w: World, argv: string[], overrides: Partial<DeleteUserIo> = {}) =>
  runDeleteUser(['--project', 'demo-pilotbin', ...argv], io(w, overrides));
const out = () => lines.join('\n');
const APPLY = ['--uid', SAM, '--apply', '--reason', 'user_request'];

beforeEach(() => {
  lines = [];
  writes = [];
  prompts = [];
  connected = 0;
});

describe('arguments and guards: refused before any network call', () => {
  it.each([
    [[], /Usage/],
    [['--uid', SAM, '--email', SAM_EMAIL], /Usage/],
    [['--uid', 'bad uid!'], /--uid needs a user ID/],
    [['--email', 'nope'], /--email needs an email address/],
    [['--uid', SAM, '--apply'], /--apply needs --reason/],
    [['--uid', SAM, '--apply', '--verify', '--reason', 'test_data'], /Usage/],
    [['--uid', SAM, '--verify', '--reason', 'test_data'], /Usage/],
    [['--uid', SAM, '--verify', '--delete-sole-companies'], /Usage/],
    [['--uid', SAM, '--reason', 'because'], /--reason must be one of/],
    [['--uid', SAM, '--apply', '--apply', '--reason', 'test_data'], /Usage/],
  ])('%j', async (argv, message) => {
    expect(await run(world(), argv)).toBe(1);
    expect(out()).toMatch(message);
    expect(connected).toBe(0);
  });

  it('only pilotbin-dev and pilotbin-prod, refused before connecting otherwise', async () => {
    for (const project of ['prod', 'pilotbin-staging']) {
      const cloud = io(world(), { env: {} });
      expect(await runDeleteUser(['--project', project, '--uid', SAM], cloud)).toBe(1);
    }
    expect(out()).toMatch(/only against pilotbin-dev, pilotbin-prod/);
    expect(connected).toBe(0);
  });

  it('production (D-189): --apply asks for the project name first; a wrong one writes nothing', async () => {
    const prod = (name: string) =>
      runDeleteUser(
        ['--project', 'pilotbin-prod', ...APPLY],
        io(world(), {
          env: {},
          prompt: (question) => {
            prompts.push(question);
            if (question.startsWith('This is PRODUCTION')) return Promise.resolve(name);
            const id = /"delete ([0-9a-zA-Z_-]{1,8})"/.exec(question)?.[1] ?? '';
            return Promise.resolve(`delete ${id}`);
          },
        }),
      );
    expect(await prod('yes')).toBe(1);
    expect(prompts).toEqual(['This is PRODUCTION. Type "pilotbin-prod" to go on: ']);
    expect(writes).toEqual([]);

    prompts = [];
    expect(await prod('pilotbin-prod')).toBe(0);
    expect(prompts[0]).toBe('This is PRODUCTION. Type "pilotbin-prod" to go on: ');
    expect(prompts[1]).toMatch(/^Type "delete [0-9a-zA-Z_-]{1,8}" to delete this account: $/u);
    expect(writes.slice(-3)).toEqual(['entry', 'account', 'profile']);
  });

  it('the dry run in production asks nothing', async () => {
    const cloud = io(world(), { env: {} });
    expect(await runDeleteUser(['--project', 'pilotbin-prod', '--uid', SAM], cloud)).toBe(0);
    expect(prompts).toEqual([]);
    expect(writes).toEqual([]);
  });

  it('--apply needs an interactive terminal', async () => {
    expect(await run(world(), APPLY, { isTty: false })).toBe(1);
    expect(out()).toMatch(/interactive terminal/);
    expect(connected).toBe(0);
  });

  it('normalises the email, and --verify may take both', () => {
    expect(parseUserArgs(['--email', ' Sam@Example.COM ']).email).toBe(SAM_EMAIL);
    expect(parseUserArgs(['--uid', SAM, '--email', SAM_EMAIL, '--verify']).mode).toBe('verify');
  });
});

describe('the dry run: counts and company IDs only', () => {
  it('says what the person has, by uid or by email, and prints no email or name', async () => {
    for (const lookup of [
      ['--uid', SAM],
      ['--email', SAM_EMAIL],
    ]) {
      lines = [];
      expect(await run(world([A, B]), lookup)).toBe(0);
      expect(out()).toContain('Account: exists (password, google.com).');
      expect(out()).toContain('Memberships: 2.');
      expect(out()).toContain(`company ${A}: active employee`);
      expect(out()).toContain(`company ${B}: active manager`);
      expect(out()).toContain('Invites to their email: 2 (1 pending).');
      expect(out()).toContain(
        'Site entries: 1 waitlist entry, 1 contact message, 0 booking requests; beta allowlist: yes.',
      );
      expect(out()).toContain('Dry run: nothing was deleted.');
      for (const secret of SECRETS) expect(out(), secret).not.toContain(secret);
    }
    expect(writes).toEqual([]);
  });

  it('flags the last manager with others, and the only member', async () => {
    await run(world([C, D]), ['--uid', SAM]);
    expect(out()).toMatch(
      new RegExp(`company ${D}: active manager — the last manager, with 1 other active member`),
    );
    expect(out()).toMatch(new RegExp(`company ${C}: active manager — the only member`));
  });
});

describe('a paying company (D-178 slice 5): Stripe untouched, the billing email named', () => {
  it('a manager of a company that pays: the dry run and the apply say to change the billing email', async () => {
    const w = world([A, B]);
    w.docs.set(`companies/${B}/billing/subscription`, {
      status: 'active',
      providerCustomerId: 'cus_test_B1',
    });
    w.docs.set(`companies/${A}/billing/subscription`, {
      status: 'active',
      providerCustomerId: 'cus_test_A1',
    });
    await run(w, ['--uid', SAM]);
    // B: a manager there; A: an employee, so no line.
    expect(out()).toContain(
      `company ${B}: active manager — the billing email in Stripe may be theirs`,
    );
    expect(out()).toContain(`company ${A}: active employee`);
    expect(out()).not.toMatch(new RegExp(`company ${A}: active employee — `));
    lines = [];
    expect(await run(w, APPLY)).toBe(0);
    expect(out()).toContain(`company ${B}: the billing email in Stripe may be theirs`);
    expect(out()).not.toContain('cus_test');
  });
});

describe('--apply (slice 4)', () => {
  it('one company and several: removed and scrubbed everywhere, then the record, the account, the profile', async () => {
    const w = world([A, B]);
    expect(await run(w, APPLY)).toBe(0);
    expect(prompts).toEqual([`Type "delete ${SAM.slice(0, 8)}" to delete this account: `]);
    for (const cid of [A, B]) {
      expect(w.docs.get(`companies/${cid}/members/${SAM}`)).toMatchObject({
        status: 'removed',
        email: DELETED_MEMBER_EMAIL,
        displayName: DELETED_MEMBER_NAME,
      });
      expect(w.docs.has(`users/${SAM}/memberships/${cid}`)).toBe(false);
      expect(w.docs.get(`companies/${cid}/auditLog/removed_${SAM}`)).toMatchObject({
        action: 'member.removed',
      });
    }
    // Everyone else is untouched.
    expect(w.docs.get(`companies/${A}/members/alice`)?.['email']).toBe('alice@example.com');
    expect(w.docs.has(`users/alice/memberships/${A}`)).toBe(true);
    expect(w.accounts.has('alice')).toBe(true);
    // Invites scrubbed; the pending one revoked.
    expect(w.docs.get(`companies/${B}/invites/i2`)).toMatchObject({
      email: DELETED_MEMBER_EMAIL,
      status: 'revoked',
    });
    expect(w.site.size).toBe(0);
    expect(w.accounts.has(SAM)).toBe(false);
    expect([...w.docs.keys()].filter((p) => p.startsWith(`users/${SAM}`))).toEqual([]);
    // The order: the record before the account, the account before the profile (§4.7).
    expect(writes.slice(-3)).toEqual(['entry', 'account', 'profile']);
    const entry = w.docs.get('operatorAuditLog/u1');
    expect(entry).toMatchObject({
      companies: [A, B],
      soleCompaniesDeleted: [],
      counts: { memberships: 2, siteEntries: 2, allowlist: 1 },
    });
    expect(JSON.stringify(entry)).not.toContain(SAM);
    expect(JSON.stringify(entry)).not.toContain(SAM_EMAIL);
    expect(out()).toMatch(/Run --verify now, and again after 16:00 UTC/);
    for (const secret of SECRETS) expect(out(), secret).not.toContain(secret);
    lines = [];
    expect(await run(w, ['--uid', SAM, '--email', SAM_EMAIL, '--verify'])).toBe(0);
    expect(out()).toContain('Clean: nothing of this account is left');
  });

  it('the last manager of a company with other members: refused, nothing written (Q7)', async () => {
    const w = world([A, D]);
    const before = JSON.stringify([...w.docs].sort());
    expect(await run(w, APPLY)).toBe(1);
    expect(out()).toContain('Refusing: the last manager of 1 company with other active members');
    expect(prompts).toEqual([]);
    expect(JSON.stringify([...w.docs].sort())).toBe(before);
    expect(w.accounts.has(SAM)).toBe(true);
  });

  it('the only member: refused without --delete-sole-companies; with it, the company goes first, confirmed on its own', async () => {
    const w = world([A, C]);
    expect(await run(w, APPLY)).toBe(1);
    expect(out()).toContain('add --delete-sole-companies');
    expect(writes).toEqual([]);
    lines = [];
    expect(await run(w, [...APPLY, '--delete-sole-companies'])).toBe(0);
    expect(prompts).toEqual([
      `Type "delete ${SAM.slice(0, 8)}" to delete this account: `,
      `Type "delete ${C.slice(0, 8)}" to delete this company: `,
    ]);
    expect([...w.docs.keys()].filter((p) => p.includes(C))).toEqual([`deletedCompanies/${C}`]);
    expect(w.docs.get('operatorAuditLog/u1')).toMatchObject({
      companies: [A],
      soleCompaniesDeleted: [C],
    });
    expect(w.accounts.has(SAM)).toBe(false);
  });

  it('a wrong confirmation writes nothing', async () => {
    const w = world([A]);
    const before = JSON.stringify([...w.docs].sort());
    expect(await run(w, APPLY, { prompt: () => Promise.resolve('delete') })).toBe(1);
    expect(out()).toContain('Not confirmed. Nothing was deleted.');
    expect(JSON.stringify([...w.docs].sort())).toBe(before);
    expect(writes).toEqual([]);
  });

  it('a crash in the second company: the same command finishes the job', async () => {
    const w = world([A, B]);
    const failing = io(w, {}, { company: B, times: 1 });
    expect(await runDeleteUser(['--project', 'demo-pilotbin', ...APPLY], failing)).toBe(1);
    expect(out()).toContain('Failed (10).');
    expect(out()).not.toContain(SAM_EMAIL);
    expect(w.docs.get(`companies/${A}/members/${SAM}`)?.['status']).toBe('removed');
    expect(w.accounts.has(SAM)).toBe(true);
    lines = [];
    expect(await run(w, APPLY)).toBe(0);
    expect(out()).toContain(`company ${A}: unchanged`);
    expect(out()).toContain(`company ${B}: removed`);
    expect(w.accounts.has(SAM)).toBe(false);
  });

  it('no account with that email: points to site-forms, deletes nothing', async () => {
    const w = world([A]);
    expect(
      await run(w, ['--email', 'nobody@example.com', '--apply', '--reason', 'user_request']),
    ).toBe(1);
    expect(out()).toContain('use pnpm site-forms --delete');
    expect(writes).toEqual([]);
  });
});

describe('--verify', () => {
  it('a live account is not clean; a leftover profile or allowlist entry is named', async () => {
    const w = world([A]);
    expect(await run(w, ['--uid', SAM, '--email', SAM_EMAIL, '--verify'])).toBe(1);
    expect(out()).toContain('the Auth account still exists');
    expect(out()).toContain(`company ${A}: the member is active, not scrubbed`);
    expect(out()).toContain('the beta allowlist entry is left');
  });

  it('says what it could not check without --uid or --email', async () => {
    const w = world([A]);
    w.accounts.clear();
    await run(w, ['--email', SAM_EMAIL, '--verify']);
    expect(out()).toContain('No uid (give --uid): profile and memberships not checked.');
  });
});
