import { randomUUID } from 'node:crypto';

import { COMPANY_ID_PATTERN } from '@pilotbin/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => {
  const ref = (path: string): Record<string, unknown> => ({
    path,
    collection: (name: string) => ({ doc: (id: string) => ref(`${path}/${name}/${id}`) }),
  });
  const collection = (path: string) => ({
    where: (field: string, op: string, value: unknown) => ({ query: path, field, op, value }),
  });
  return { runTransaction: vi.fn(), doc: ref, collection };
});
vi.mock('../../../core/admin', () => ({ db: () => admin }));

import type { AuthContext } from '../../../core/callable';
import { AppError } from '../../../core/errors';
import { betaAllowlistDocId } from './beta-allowlist-id';
import { deriveCompanyId } from './company-id';
import { createCompany } from './create-company';

const verified: AuthContext = {
  uid: 'ada',
  email: 'ada@example.com',
  emailVerified: true,
  name: 'Ada',
  authTime: null,
};
const input = { name: 'Acme Signs', timezone: 'America/Toronto', requestId: randomUUID() };

beforeEach(() => {
  admin.runTransaction.mockReset();
});

describe('deriveCompanyId (D-034)', () => {
  it('is 32 lowercase hex and deterministic', () => {
    const id = deriveCompanyId('ada', input.requestId);
    expect(id).toMatch(COMPANY_ID_PATTERN);
    expect(deriveCompanyId('ada', input.requestId)).toBe(id);
  });

  it('depends on both the uid and the requestId', () => {
    const id = deriveCompanyId('ada', input.requestId);
    expect(deriveCompanyId('bob', input.requestId)).not.toBe(id);
    expect(deriveCompanyId('ada', randomUUID())).not.toBe(id);
  });

  it('is not the raw requestId', () => {
    expect(deriveCompanyId('ada', input.requestId)).not.toContain(input.requestId.slice(0, 8));
  });
});

describe('createCompany early checks', () => {
  async function code(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
    throw new Error('expected a rejection');
  }

  it('rejects an unverified email before opening a transaction', async () => {
    expect(await code(createCompany({ ...verified, emailVerified: false }, input))).toBe(
      'EMAIL_NOT_VERIFIED',
    );
    expect(admin.runTransaction).not.toHaveBeenCalled();
  });

  it('rejects an account without an email before opening a transaction', async () => {
    expect(await code(createCompany({ ...verified, email: null }, input))).toBe('EMAIL_REQUIRED');
    expect(admin.runTransaction).not.toHaveBeenCalled();
  });
});

const ts = { seconds: 0, nanoseconds: 0, toMillis: () => 0 };
const snap = (data: unknown) => ({
  exists: data !== undefined,
  data: () => data,
  get: (field: string) => (data as Record<string, unknown> | undefined)?.[field],
});
const config = {
  trialDays: 30,
  repeatTrialDays: 0,
  maxCompaniesPerUser: 5,
  inviteExpiryDays: 7,
  recentSignInMinutes: 5,
  trialBannerDays: 7,
  rateLimits: {
    writesPerMinutePerUser: 60,
    companyCreationsPerHourPerUser: 5,
    invitesPerDayPerCompany: 20,
  },
  defaultUnits: [{ label: 'each', precision: 0 }],
  defaultTimezone: 'America/Toronto',
  featureFlags: { companyCreation: true },
  updatedAt: ts,
  updatedBy: 'test',
};
const plan = {
  name: 'Trial',
  active: true,
  sortOrder: 0,
  limits: {
    maxItems: 1,
    maxMembers: 1,
    maxImportRows: 1,
    maxImportFileMb: 1,
    maxStorageMb: 1,
    maxCustomFields: 1,
  },
  features: {},
  updatedAt: ts,
  updatedBy: 'test',
};

describe('createCompany: the hourly creation counter fails closed (D-066)', () => {
  it.each([
    ['an infrastructure error', Object.assign(new Error('unavailable'), { code: 14 })],
    ['contention', Object.assign(new Error('aborted'), { code: 10 })],
  ])(
    'rejects and writes nothing when reading the counter fails with %s',
    async (_label, failure) => {
      const writes: string[] = [];
      const tx = {
        getAll: () =>
          Promise.resolve([
            snap(undefined),
            snap(config),
            snap(plan),
            snap(undefined),
            snap(undefined),
            snap(undefined),
          ]),
        get: (ref: { path?: string; query?: string }) =>
          ref.query !== undefined
            ? Promise.resolve({ docs: [] })
            : ref.path?.startsWith('rateLimits/') === true
              ? Promise.reject(failure)
              : Promise.resolve(snap(undefined)),
        create: (ref: { path: string }) => writes.push(`create ${ref.path}`),
        set: (ref: { path: string }) => writes.push(`set ${ref.path}`),
        update: (ref: { path: string }) => writes.push(`update ${ref.path}`),
      };
      admin.runTransaction.mockImplementation((fn: (t: typeof tx) => Promise<unknown>) => fn(tx));
      await expect(
        createCompany(verified, input, {
          clock: { now: () => new Date('2026-10-20T12:00:00Z') },
          writeAudit: vi.fn(),
          trialClaimKey: () => 'k'.repeat(40),
          accountExists: () => Promise.resolve(true),
        }),
      ).rejects.toBe(failure);
      expect(writes).toEqual([]);
    },
  );
});

describe('createCompany: who may create one (D-106)', () => {
  const ADA_ID = () => deriveCompanyId('ada', input.requestId);
  const mirror = (role: unknown, status = 'active') => ({
    data: () => ({
      companyId: 'b'.repeat(32),
      companyName: 'Other Co',
      role,
      status,
      joinedAt: ts,
    }),
  });

  /** A transaction over: the company (existing or not), and the caller's mirrors. */
  function run(mirrors: Array<ReturnType<typeof mirror>>, existing?: { createdBy: string }) {
    const writes: string[] = [];
    const reads: string[] = [];
    const tx = {
      getAll: () =>
        Promise.resolve([
          snap(existing),
          snap(config),
          snap(plan),
          snap(undefined),
          snap(undefined),
          snap(undefined),
        ]),
      get: (ref: { path?: string; query?: string; field?: string; value?: unknown }) => {
        if (ref.query !== undefined) {
          reads.push(`query ${ref.query} ${String(ref.field)}==${String(ref.value)}`);
          return Promise.resolve({ docs: mirrors });
        }
        reads.push(`get ${String(ref.path)}`);
        return Promise.resolve(snap(undefined));
      },
      create: (ref: { path: string }) => writes.push(`create ${ref.path}`),
      set: (ref: { path: string }) => writes.push(`set ${ref.path}`),
      update: (ref: { path: string }) => writes.push(`update ${ref.path}`),
    };
    admin.runTransaction.mockImplementation((fn: (t: typeof tx) => Promise<unknown>) => fn(tx));
    const writeAudit = vi.fn();
    const result = createCompany(verified, input, {
      clock: { now: () => new Date('2026-10-20T12:00:00Z') },
      writeAudit,
      trialClaimKey: () => 'k'.repeat(40),
      accountExists: () => Promise.resolve(true),
    });
    return { result, writes, reads, writeAudit };
  }

  async function codeOf(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
    return 'ok';
  }

  it.each([
    ['no memberships yet (the first company)', []],
    ['a manager', [mirror('manager')]],
    [
      'a manager of one company and an employee of another',
      [mirror('employee'), mirror('manager')],
    ],
  ])('%s: created', async (_, mirrors) => {
    const { result, writes, reads } = run(mirrors);
    expect(await result).toEqual({ companyId: ADA_ID(), created: true });
    expect(writes).toContain(`create companies/${ADA_ID()}`);
    // Only the caller's own, active mirrors are read.
    expect(reads).toContain('query users/ada/memberships status==active');
  });

  it.each([
    ['an employee of one company', [mirror('employee')]],
    ['an employee of two', [mirror('employee'), mirror('employee')]],
    ['a mirror that does not parse (fail closed)', [mirror('owner')]],
  ])('%s: PERMISSION_DENIED, before any other read, and nothing written', async (_, mirrors) => {
    const { result, writes, reads, writeAudit } = run(mirrors);
    expect(await codeOf(result)).toBe('PERMISSION_DENIED');
    expect(writes).toEqual([]);
    expect(writeAudit).not.toHaveBeenCalled();
    // Refused before the hourly counter is read: nothing about limits is reached.
    expect(reads.filter((read) => read.startsWith('get rateLimits/'))).toEqual([]);
  });

  it('a retry of a company already made by the caller succeeds, even employee-only now', async () => {
    const { result, writes, reads } = run([mirror('employee')], { createdBy: 'ada' });
    expect(await result).toEqual({ companyId: ADA_ID(), created: false });
    expect(writes).toEqual([]);
    expect(reads).toEqual([]);
  });
});

describe('createCompany: the closed beta (D-169)', () => {
  const ADA_ID = () => deriveCompanyId('ada', input.requestId);

  /** A first company for Ada, with `flags` as the config's featureFlags and Ada listed or not. */
  function run(configChanges: Record<string, unknown>, listed: boolean) {
    const writes: string[] = [];
    const reads: string[] = [];
    const tx = {
      getAll: (...refs: Array<{ path: string }>) => {
        reads.push(...refs.map((ref) => `getAll ${ref.path}`));
        return Promise.resolve([
          snap(undefined),
          snap({ ...config, ...configChanges }),
          snap(plan),
          snap(undefined),
          snap(undefined),
          snap(undefined),
          snap(listed ? { email: 'ada@example.com', addedAt: ts, addedBy: 'owner' } : undefined),
        ]);
      },
      get: (ref: { path?: string; query?: string }) => {
        if (ref.query !== undefined) return Promise.resolve({ docs: [] });
        reads.push(`get ${String(ref.path)}`);
        return Promise.resolve(snap(undefined));
      },
      create: (ref: { path: string }) => writes.push(`create ${ref.path}`),
      set: (ref: { path: string }) => writes.push(`set ${ref.path}`),
      update: (ref: { path: string }) => writes.push(`update ${ref.path}`),
    };
    admin.runTransaction.mockImplementation((fn: (t: typeof tx) => Promise<unknown>) => fn(tx));
    const writeAudit = vi.fn();
    const result = createCompany(verified, input, {
      clock: { now: () => new Date('2026-10-20T12:00:00Z') },
      writeAudit,
      trialClaimKey: () => 'k'.repeat(40),
      accountExists: () => Promise.resolve(true),
    });
    return { result, writes, reads, writeAudit };
  }

  async function outcome(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
    return 'created';
  }

  it('reads the allowlist entry keyed by the normalized email', () => {
    const { reads } = run({}, false);
    expect(reads).toContain(`getAll betaAllowlist/${betaAllowlistDocId(' ADA@Example.com ')}`);
  });

  it.each([
    ['the flag missing', { featureFlags: undefined }],
    ['featureFlags empty', { featureFlags: {} }],
    ['the flag false', { featureFlags: { companyCreation: false } }],
    ['the flag a string', { featureFlags: { companyCreation: 'true' } }],
    ['the flag a number', { featureFlags: { companyCreation: 1 } }],
    ['featureFlags not a map', { featureFlags: 'on' }],
    ['the flag as a top-level field', { featureFlags: undefined, companyCreation: true }],
  ])(
    '%s, not listed: SIGN_UP_CLOSED, before the limits, and nothing written',
    async (_, change) => {
      const { result, writes, reads, writeAudit } = run(change, false);
      expect(await outcome(result)).toBe('SIGN_UP_CLOSED');
      expect(writes).toEqual([]);
      expect(writeAudit).not.toHaveBeenCalled();
      expect(reads.filter((read) => read.startsWith('get rateLimits/'))).toEqual([]);
    },
  );

  it.each([
    ['the flag missing', { featureFlags: undefined }],
    ['the flag false', { featureFlags: { companyCreation: false } }],
    ['the flag a string', { featureFlags: { companyCreation: 'true' } }],
  ])('%s, listed: created as usual, with the trial', async (_, change) => {
    const { result, writes } = run(change, true);
    expect(await outcome(result)).toBe('created');
    expect(writes).toContain(`create companies/${ADA_ID()}`);
  });

  it('the flag on: created whether listed or not (behaviour unchanged)', async () => {
    expect(await outcome(run({}, false).result)).toBe('created');
    expect(await outcome(run({}, true).result)).toBe('created');
  });

  it('other config mistakes still fail closed (D-031)', async () => {
    expect(await outcome(run({ trialDays: 'thirty' }, true).result)).toBe('INTERNAL');
  });
});

describe('createCompany and a deleted account (D-177 slice 5)', () => {
  const ADA_ID = () => deriveCompanyId('ada', input.requestId);
  const profile = {
    displayName: 'Ada',
    email: 'ada@example.com',
    emailVerified: true,
    companiesCreatedCount: 0,
    createdAt: ts,
    updatedAt: ts,
  };

  /** Ada's first company, with or without a profile, and her account live or deleted. */
  function run(withProfile: boolean, live: boolean) {
    const writes: string[] = [];
    const tx = {
      getAll: () =>
        Promise.resolve([
          snap(undefined),
          snap(config),
          snap(plan),
          snap(withProfile ? profile : undefined),
          snap(undefined),
          snap(undefined),
        ]),
      get: (ref: { path?: string; query?: string }) =>
        Promise.resolve(ref.query !== undefined ? { docs: [] } : snap(undefined)),
      create: (ref: { path: string }) => writes.push(`create ${ref.path}`),
      set: (ref: { path: string }) => writes.push(`set ${ref.path}`),
      update: (ref: { path: string }) => writes.push(`update ${ref.path}`),
    };
    admin.runTransaction.mockImplementation((fn: (t: typeof tx) => Promise<unknown>) => fn(tx));
    const accountExists = vi.fn(() => Promise.resolve(live));
    const writeAudit = vi.fn();
    const result = createCompany(verified, input, {
      clock: { now: () => new Date('2026-10-20T12:00:00Z') },
      writeAudit,
      trialClaimKey: () => 'k'.repeat(40),
      accountExists,
    });
    return { result, writes, accountExists, writeAudit };
  }

  it('no profile and the account deleted: UNAUTHENTICATED (account_deleted), nothing written', async () => {
    const { result, writes, accountExists, writeAudit } = run(false, false);
    await expect(result).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
      reason: 'account_deleted',
    });
    expect(accountExists).toHaveBeenCalledWith('ada');
    expect(writes).toEqual([]);
    expect(writeAudit).not.toHaveBeenCalled();
  });

  it('no profile and the account live: created after one check', async () => {
    const { result, writes, accountExists } = run(false, true);
    expect(await result).toEqual({ companyId: ADA_ID(), created: true });
    expect(accountExists).toHaveBeenCalledOnce();
    expect(writes).toContain('create users/ada');
  });

  it('an existing profile: no account check at all (no extra cost)', async () => {
    const { result, accountExists } = run(true, false);
    expect(await result).toEqual({ companyId: ADA_ID(), created: true });
    expect(accountExists).not.toHaveBeenCalled();
  });
});
