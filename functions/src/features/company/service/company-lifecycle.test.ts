import { DEFAULT_COMPANY_SETTINGS, fixedClock } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The checks setCompanyStatus repeats INSIDE its transaction (D-120). The wrapper already checked
 * role and access mode; these tests change the stored state in between, as a demotion or an
 * operator suspension during the request would, and require that nothing is written.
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
import { setCompanyStatus } from './company-lifecycle';

const CID = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-10-28T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const context = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'deactivate_company',
  displayName: 'Alice',
} as unknown as CompanyContext;
const deps = { clock: fixedClock(NOW), writeAudit: vi.fn() };

function seed({ member = {}, subscription = {}, company = {} } = {}) {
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
    ...company,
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

describe('setCompanyStatus re-checks inside the transaction (D-120)', () => {
  it('deactivates when nothing changed in between', async () => {
    expect(await setCompanyStatus(context, 'deactivated', 'r1', deps)).toEqual({
      status: 'deactivated',
      changed: true,
    });
    expect(store.writes.some((w) => w.path === `companies/${CID}`)).toBe(true);
    expect(deps.writeAudit).toHaveBeenCalledTimes(1);
  });

  it('suspended by an operator during the request: ENTITLEMENT_BLOCKED, nothing written', async () => {
    seed({ subscription: { status: 'suspended' } });
    expect(await code(setCompanyStatus(context, 'deactivated', 'r1', deps))).toBe(
      'ENTITLEMENT_BLOCKED',
    );
    seed({ subscription: { status: 'suspended' }, company: { status: 'deactivated' } });
    expect(await code(setCompanyStatus(context, 'active', 'r1', deps))).toBe('ENTITLEMENT_BLOCKED');
    expect(store.writes).toEqual([]);
    expect(deps.writeAudit).not.toHaveBeenCalled();
  });

  it('demoted during the request: PERMISSION_DENIED, nothing written', async () => {
    seed({ member: { role: 'employee' } });
    expect(await code(setCompanyStatus(context, 'deactivated', 'r1', deps))).toBe(
      'PERMISSION_DENIED',
    );
    expect(store.writes).toEqual([]);
  });

  it('being deleted (Phase 8): refused, nothing written', async () => {
    seed({ company: { status: 'deletion_pending' } });
    expect(await code(setCompanyStatus(context, 'active', 'r1', deps))).toBe('ENTITLEMENT_BLOCKED');
    expect(store.writes).toEqual([]);
  });
});
