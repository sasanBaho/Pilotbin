import { randomUUID } from 'node:crypto';

import { COMPANY_ID_PATTERN } from '@pilotbin/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => {
  const ref = (path: string): Record<string, unknown> => ({
    path,
    collection: (name: string) => ({ doc: (id: string) => ref(`${path}/${name}/${id}`) }),
  });
  return { runTransaction: vi.fn(), doc: ref };
});
vi.mock('../../../core/admin', () => ({ db: () => admin }));

import type { AuthContext } from '../../../core/callable';
import { AppError } from '../../../core/errors';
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

describe('createCompany: the hourly creation counter fails closed (D-066)', () => {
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
        get: (ref: { path: string }) =>
          ref.path.startsWith('rateLimits/')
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
        }),
      ).rejects.toBe(failure);
      expect(writes).toEqual([]);
    },
  );
});
