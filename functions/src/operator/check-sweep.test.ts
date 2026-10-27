import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The leftovers sweep's reads and deletes (D-113), with Firestore and Auth replaced: it lists only
 * what the rules call leftovers, and deletes exactly those, nothing else.
 */
const repo = vi.hoisted(() => {
  const members: Record<string, string[]> = {};
  const named: Array<{ id: string; name: unknown; createdAt: unknown }> = [];
  const deleted: string[] = [];
  return { named, members, deleted };
});
vi.mock('../core/repo', () => ({
  jobCompaniesNamed: (from: string, to: string) => {
    expect([from, to]).toEqual(['Cloud check ', 'Cloud check!']);
    return Promise.resolve(repo.named);
  },
  jobCompanyCollection: (id: string, name: string) => {
    expect(name).toBe('members');
    return {
      get: () =>
        Promise.resolve({
          docs: (repo.members[id] ?? []).map((email) => ({ get: () => email })),
        }),
    };
  },
  jobCompanyDoc: (id: string) => ({ path: `companies/${id}` }),
}));

import { deleteLeftovers, findLeftovers, sweepOrList } from './check-sweep';
import { MIN_AGE_MS } from './check-sweep-rules';

const NOW = Date.UTC(2026, 9, 27, 18);
const at = (ms: number) => ({ toMillis: () => ms });
const OLD = NOW - MIN_AGE_MS;
const check = (role: string, run = '0a1b2c3d') => `cloud-check-${run}-${role}@example.com`;
const LEFT = 'a'.repeat(32);
const REAL = 'b'.repeat(32);
const FRESH = 'c'.repeat(32);
const MIXED = 'd'.repeat(32);

// The leftover account is on the second page: every page is read.
const users = [
  {
    uid: 'uidNew',
    email: check('employee'),
    metadata: { creationTime: new Date(NOW).toUTCString() },
  },
  {
    uid: 'uidReal',
    email: 'owner@pilotbin.app',
    metadata: { creationTime: new Date(0).toUTCString() },
  },
  {
    uid: 'uidOld',
    email: check('manager'),
    metadata: { creationTime: new Date(OLD).toUTCString() },
  },
];
const listUsers = vi.fn((_max: number, token?: string) =>
  Promise.resolve(
    token === undefined
      ? { users: users.slice(0, 2), pageToken: 'next' }
      : { users: users.slice(2), pageToken: undefined },
  ),
);
const auth = {
  listUsers,
  deleteUser: vi.fn((uid: string) => {
    repo.deleted.push(`auth:${uid}`);
    return Promise.resolve();
  }),
} as unknown as Auth;
const db = {
  recursiveDelete: vi.fn((ref: { path: string }) => {
    repo.deleted.push(ref.path);
    return Promise.resolve();
  }),
  collection: (name: string) => ({ doc: (id: string) => ({ path: `${name}/${id}` }) }),
} as unknown as Firestore;

beforeEach(() => {
  repo.deleted = [];
  repo.named = [
    { id: LEFT, name: 'Cloud check 0a1b2c3d a', createdAt: at(OLD) },
    { id: REAL, name: 'Cloud check 0a1b2c3d b', createdAt: at(OLD) },
    { id: FRESH, name: 'Cloud check 0a1b2c3d', createdAt: at(NOW) },
    { id: MIXED, name: 'Cloud check café', createdAt: at(OLD) },
  ];
  repo.members = {
    [LEFT]: [check('manager'), check('employee')],
    // A real person in it: never swept, whatever its name.
    [REAL]: [check('outsider'), 'owner@pilotbin.app'],
    [FRESH]: [check('employee')],
    [MIXED]: [check('manager')],
  };
});

describe('findLeftovers', () => {
  it("lists only the check's own, old enough, across every page of accounts", async () => {
    expect(await findLeftovers(db, auth, NOW)).toEqual({
      companies: [{ id: LEFT, name: 'Cloud check 0a1b2c3d a' }],
      accounts: [{ uid: 'uidOld', email: check('manager') }],
    });
    expect(repo.deleted).toEqual([]);
  });

  it('skips a company whose name or time is not what it expects', async () => {
    repo.named = [
      { id: LEFT, name: 42, createdAt: at(OLD) },
      { id: REAL, name: 'Cloud check 0a1b2c3d a', createdAt: 'yesterday' },
    ];
    expect((await findLeftovers(db, auth, NOW)).companies).toEqual([]);
  });
});

describe('deleteLeftovers', () => {
  it('deletes exactly what it was given: each company whole, each account and its profile', async () => {
    await deleteLeftovers(db, auth, {
      companies: [{ id: LEFT, name: 'Cloud check 0a1b2c3d a' }],
      accounts: [{ uid: 'uidOld', email: check('manager') }],
    });
    expect(repo.deleted).toEqual([`companies/${LEFT}`, 'users/uidOld', 'auth:uidOld']);
  });
});

describe("sweepOrList (the run's first step)", () => {
  const failure = () => 'exception:leftovers:Error';

  it('by default a dry run: says what it would delete, deletes nothing', async () => {
    expect(await sweepOrList(db, auth, NOW, false, failure)).toEqual([
      `WOULD DELETE leftover company ${LEFT} (Cloud check 0a1b2c3d a)`,
      `WOULD DELETE leftover account ${check('manager')}`,
    ]);
    expect(repo.deleted).toEqual([]);
  });

  it('with the flag: deletes those, and says so', async () => {
    expect(await sweepOrList(db, auth, NOW, true, failure)).toEqual([
      `DELETED leftover company ${LEFT} (Cloud check 0a1b2c3d a)`,
      `DELETED leftover account ${check('manager')}`,
    ]);
    expect(repo.deleted).toEqual([`companies/${LEFT}`, 'users/uidOld', 'auth:uidOld']);
  });

  it('a failure to look is one line, and nothing is deleted', async () => {
    repo.named = [{ id: LEFT, name: 'Cloud check 0a1b2c3d a', createdAt: at(OLD) }];
    listUsers.mockRejectedValueOnce(new Error('denied'));
    expect(await sweepOrList(db, auth, NOW, true, failure)).toEqual([
      'leftovers not swept (exception:leftovers:Error)',
    ]);
    expect(repo.deleted).toEqual([]);
  });
});
