import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./admin', () => ({ db: () => ({ doc: (path: string) => ({ path }) }) }));
vi.mock('./repo', () => ({
  companyCollection: (_context: unknown, name: string) => ({
    doc: (id: string) => ({ path: `companies/x/${name}/${id}` }),
  }),
}));

import type { CompanyContext } from './company-context';
import { AppError } from './errors';
import { assertWithinLimit, readPlanLimits } from './plan-limits';

const context = { companyId: 'x', uid: 'ada' } as unknown as CompanyContext;
const now = Timestamp.fromMillis(Date.UTC(2026, 9, 20));
const limits = {
  maxItems: 500,
  maxMembers: 10,
  maxImportRows: 5000,
  maxImportFileMb: 10,
  maxStorageMb: 1024,
  maxCustomFields: 25,
};
const plan = (overrides: Record<string, unknown> = {}) => ({
  name: 'Plan',
  active: true,
  sortOrder: 0,
  limits,
  features: {},
  updatedAt: now,
  updatedBy: 'seed-config',
  ...overrides,
});
const subscription = (overrides: Record<string, unknown> = {}) => ({
  status: 'trialing',
  trialStartedAt: now,
  trialEndsAt: now,
  planId: 'trial',
  cancelAtPeriodEnd: false,
  provider: 'none',
  updatedAt: now,
  version: 1,
  ...overrides,
});

/** A fake Firestore keyed by path; `undefined` = no such document. */
function reader(docs: Record<string, unknown>) {
  return vi.fn((ref: { path: string }) =>
    Promise.resolve({ exists: docs[ref.path] !== undefined, data: () => docs[ref.path] } as never),
  );
}

async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return `${error.code}:${String(error.reason)}`;
    throw error;
  }
}

describe('readPlanLimits (D-061)', () => {
  it('returns the plan named by the subscription, with overrides applied', async () => {
    const read = reader({
      'companies/x/billing/subscription': subscription({
        planId: 'starter',
        limitOverrides: { maxMembers: 3 },
      }),
      'plans/starter': plan({ active: false, limits: { ...limits, maxItems: 2000 } }),
      'plans/trial': plan({ limits: { ...limits, maxItems: 1 } }),
    });
    expect(await readPlanLimits(context, read)).toEqual({
      ...limits,
      maxItems: 2000,
      maxMembers: 3,
    });
    expect(read.mock.calls.map(([ref]) => ref.path)).toEqual([
      'companies/x/billing/subscription',
      'plans/starter',
    ]);
  });

  it.each([
    ['no subscription', {}, 'INTERNAL:subscription_unavailable'],
    [
      'a malformed subscription',
      { 'companies/x/billing/subscription': { planId: 'trial' } },
      'INTERNAL:subscription_unavailable',
    ],
    [
      'a missing plan',
      { 'companies/x/billing/subscription': subscription() },
      'INTERNAL:plan_unavailable',
    ],
    [
      'a plan without one of its limits',
      {
        'companies/x/billing/subscription': subscription(),
        'plans/trial': plan({ limits: { ...limits, maxMembers: undefined } }),
      },
      'INTERNAL:plan_unavailable',
    ],
    [
      'a plan with a negative limit',
      {
        'companies/x/billing/subscription': subscription(),
        'plans/trial': plan({ limits: { ...limits, maxMembers: -1 } }),
      },
      'INTERNAL:plan_unavailable',
    ],
  ])('fails closed on %s', async (_label, docs, expected) => {
    expect(await code(readPlanLimits(context, reader(docs)))).toBe(expected);
  });
});

describe('assertWithinLimit', () => {
  const effective = { ...limits, maxMembers: 3 };

  it('allows up to and including the limit, refuses beyond it', () => {
    expect(() => {
      assertWithinLimit(effective, 'maxMembers', 2);
    }).not.toThrow();
    expect(() => {
      assertWithinLimit(effective, 'maxMembers', 3);
    }).toThrow(expect.objectContaining({ code: 'PLAN_LIMIT_EXCEEDED' }) as Error);
    expect(() => {
      assertWithinLimit(effective, 'maxMembers', 1, 3);
    }).toThrow(expect.objectContaining({ code: 'PLAN_LIMIT_EXCEEDED' }) as Error);
  });

  it.each([-1, 1.5, '2', null, undefined, Number.NaN])(
    'fails closed on an invalid usage count (%s)',
    (current) => {
      expect(() => {
        assertWithinLimit(effective, 'maxMembers', current);
      }).toThrow(expect.objectContaining({ code: 'INTERNAL' }) as Error);
    },
  );
});
