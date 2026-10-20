import { DEFAULT_COMPANY_SETTINGS, fixedClock } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The checks updateCompany repeats INSIDE its transaction (D-058, D-059). The wrapper already
 * checked role and access mode; these tests change the stored state in between, as a demotion or
 * an expiring trial during the request would, and require that nothing is written.
 */
const store = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  writes: [] as Array<{ op: string; path: string }>,
}));

vi.mock('../../../core/admin', () => {
  interface Ref {
    path: string;
    collection: (name: string) => { doc: (id: string) => Ref; where: () => { query: string } };
  }
  const ref = (path: string): Ref => ({
    path,
    collection: (name) => ({
      doc: (id) => ref(`${path}/${name}/${id}`),
      where: () => ({ query: `${path}/${name}` }),
    }),
  });
  const snapshot = (path: string) => {
    const data = store.docs.get(path);
    return {
      exists: data !== undefined,
      data: () => data,
      get: (f: string) => data?.[f],
      ref: ref(path),
    };
  };
  const tx = {
    get: (target: Ref | { query: string }) =>
      Promise.resolve('query' in target ? { docs: [] } : snapshot(target.path)),
    getAll: (...refs: Ref[]) => Promise.resolve(refs.map((r) => snapshot(r.path))),
    update: (r: Ref) => store.writes.push({ op: 'update', path: r.path }),
    create: (r: Ref) => store.writes.push({ op: 'create', path: r.path }),
    set: (r: Ref) => store.writes.push({ op: 'set', path: r.path }),
  };
  return {
    db: () => ({
      doc: ref,
      runTransaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    }),
  };
});

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { updateCompany } from './update-company';

const CID = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-10-20T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const context = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'manage_settings',
  displayName: 'Alice',
} as unknown as CompanyContext;
const deps = { clock: fixedClock(NOW), writeAudit: vi.fn() };
const input = { companyId: CID, expectedVersion: 1, changes: { name: 'Maple Hardware' } };

function seed({ member = {}, subscription = {} } = {}) {
  store.docs.clear();
  store.writes.length = 0;
  deps.writeAudit.mockReset();
  store.docs.set(`companies/${CID}/members/alice`, {
    uid: 'alice',
    role: 'manager',
    status: 'active',
    displayName: 'Alice',
    ...member,
  });
  store.docs.set(`companies/${CID}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(NOW.getTime() - 1000),
    trialEndsAt: ts(NOW.getTime() + 60_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(NOW.getTime()),
    version: 1,
    ...subscription,
  });
  store.docs.set(`companies/${CID}`, {
    name: 'Acme Signs',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(NOW.getTime()),
    settings: { units: [{ label: 'each', precision: 0 }], ...DEFAULT_COMPANY_SETTINGS },
    createdAt: ts(NOW.getTime()),
    createdBy: 'alice',
    updatedAt: ts(NOW.getTime()),
    version: 1,
  });
}

async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
}

beforeEach(() => {
  seed();
});

describe('updateCompany re-checks inside the transaction', () => {
  it('writes when the caller is still an active manager and the trial still runs', async () => {
    expect(await updateCompany(context, input, 'req', deps)).toEqual({ version: 2, changed: true });
    expect(store.writes).toEqual([{ op: 'update', path: `companies/${CID}` }]);
    expect(deps.writeAudit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['demoted to employee since the pipeline check', { role: 'employee' }],
    ['removed since the pipeline check', { status: 'removed' }],
  ])('refuses a caller %s, and writes nothing', async (_label, member) => {
    seed({ member });
    expect(await code(updateCompany(context, input, 'req', deps))).toBe('PERMISSION_DENIED');
    expect(store.writes).toEqual([]);
    expect(deps.writeAudit).not.toHaveBeenCalled();
  });

  it.each([
    ['ended (expired status)', { status: 'trial_expired' }, 'ENTITLEMENT_READ_ONLY'],
    ['past its end date', { trialEndsAt: ts(NOW.getTime()) }, 'ENTITLEMENT_READ_ONLY'],
    ['suspended', { status: 'suspended' }, 'ENTITLEMENT_BLOCKED'],
  ])(
    'refuses when the subscription is %s by now, and writes nothing',
    async (_l, subscription, expected) => {
      seed({ subscription });
      expect(await code(updateCompany(context, input, 'req', deps))).toBe(expected);
      expect(store.writes).toEqual([]);
      expect(deps.writeAudit).not.toHaveBeenCalled();
    },
  );
});
