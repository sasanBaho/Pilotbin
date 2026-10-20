import { fixedClock, type OperationClass } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./admin', () => ({
  db: () => ({ doc: (path: string) => ({ path, collection: () => ({}) }) }),
}));
/** What a plain (non-transaction) read of billing/subscription returns in this test. */
const stored: { data: unknown } = vi.hoisted(() => ({ data: undefined }));
vi.mock('./repo', () => ({
  companyCollection: (_context: unknown, name: string) => ({
    doc: (id: string) => ({
      path: `companies/x/${name}/${id}`,
      get: () => Promise.resolve({ exists: stored.data !== undefined, data: () => stored.data }),
    }),
  }),
}));

import type { CompanyContext } from './company-context';
import { resolverEntitlement } from './callable';
import { assertEntitlement } from './entitlement';
import { AppError } from './errors';

const NOW = new Date('2026-10-20T12:00:00Z');
const clock = fixedClock(NOW);
const context = { companyId: 'x', uid: 'ada' } as unknown as CompanyContext;
const ts = (ms: number) => Timestamp.fromMillis(ms);

function subscription(overrides: Record<string, unknown> = {}) {
  return {
    status: 'trialing',
    trialStartedAt: ts(NOW.getTime() - 1000),
    trialEndsAt: ts(NOW.getTime() + 60_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(NOW.getTime()),
    version: 1,
    ...overrides,
  };
}

const reader = (data: unknown) =>
  vi.fn(() => Promise.resolve({ exists: data !== undefined, data: () => data }) as never);

async function outcome(cls: OperationClass, data: unknown) {
  try {
    await assertEntitlement(context, cls, { read: reader(data), clock });
    return 'allowed';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

describe('assertEntitlement (D-059)', () => {
  it('allows a write while the trial runs', async () => {
    expect(await outcome('write', subscription())).toBe('allowed');
  });

  it('refuses a write once the trial has ended, also before the scheduler marks it', async () => {
    expect(await outcome('write', subscription({ trialEndsAt: ts(NOW.getTime()) }))).toBe(
      'ENTITLEMENT_READ_ONLY',
    );
    expect(await outcome('write', subscription({ status: 'trial_expired' }))).toBe(
      'ENTITLEMENT_READ_ONLY',
    );
  });

  it('still allows reads and exports when read-only', async () => {
    const expired = subscription({ status: 'trial_expired' });
    expect(await outcome('read', expired)).toBe('allowed');
    expect(await outcome('export', expired)).toBe('allowed');
  });

  it('blocks everything but export and account when suspended', async () => {
    const suspended = subscription({ status: 'suspended' });
    expect(await outcome('write', suspended)).toBe('ENTITLEMENT_BLOCKED');
    expect(await outcome('read', suspended)).toBe('ENTITLEMENT_BLOCKED');
    expect(await outcome('export', suspended)).toBe('allowed');
  });

  it('fails closed on a missing or malformed subscription', async () => {
    expect(await outcome('write', undefined)).toBe('INTERNAL');
    expect(await outcome('write', subscription({ status: 'free_forever' }))).toBe('INTERNAL');
  });

  it('never reads for account operations', async () => {
    const read = reader(undefined);
    await assertEntitlement(context, 'account', { read, clock });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('resolverEntitlement: the production wrapper step (D-059)', () => {
  it('refuses a write in a read-only company and allows it while the trial runs', async () => {
    stored.data = subscription({ status: 'trial_expired' });
    await expect(resolverEntitlement.check(context, 'write')).rejects.toMatchObject({
      code: 'ENTITLEMENT_READ_ONLY',
    });
    stored.data = subscription({ trialEndsAt: ts(Date.now() + 60 * 60 * 1000) });
    await expect(resolverEntitlement.check(context, 'write')).resolves.toBeUndefined();
  });

  it('fails closed without a subscription', async () => {
    stored.data = undefined;
    await expect(resolverEntitlement.check(context, 'write')).rejects.toMatchObject({
      code: 'INTERNAL',
    });
  });
});
