import { DEFAULT_COMPANY_SETTINGS, fixedClock, trialExpiredEventId } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/**
 * sweepTrials (D-065, D-069) against the in-memory Firestore. The collection-group query is
 * replaced by a finder over the same store; the real query and its index run on the emulator
 * (tests/integration/sweep-trials.test.ts).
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

import { db } from '../../../core/admin';
import { aborted } from '../../../core/fake-firestore.testkit';
import {
  companyIdFromSubscriptionPath,
  sweepTrials,
  type FindOverdue,
  type SweepDeps,
} from './sweep-trials';

const NOW = new Date('2026-10-21T12:05:00Z');
const HOUR = 60 * 60 * 1000;
const ts = (ms: number) => Timestamp.fromMillis(ms);
const cid = (n: number) => n.toString(16).padStart(32, '0');
const subPath = (id: string) => `companies/${id}/billing/subscription`;

function seed(
  id: string,
  sub: Record<string, unknown> = {},
  company: Record<string, unknown> = {},
) {
  store.docs.set(`companies/${id}`, {
    name: 'Acme Signs',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(NOW.getTime() - 40 * 24 * HOUR),
    settings: DEFAULT_COMPANY_SETTINGS_WITH_UNITS,
    createdAt: ts(NOW.getTime() - 40 * 24 * HOUR),
    createdBy: 'aliceUid01',
    updatedAt: ts(NOW.getTime() - 40 * 24 * HOUR),
    version: 3,
    ...company,
  });
  store.docs.set(subPath(id), {
    status: 'trialing',
    trialStartedAt: ts(NOW.getTime() - 31 * 24 * HOUR),
    trialEndsAt: ts(NOW.getTime() - HOUR),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(NOW.getTime() - 31 * 24 * HOUR),
    version: 1,
    ...sub,
  });
}
const DEFAULT_COMPANY_SETTINGS_WITH_UNITS = {
  ...DEFAULT_COMPANY_SETTINGS,
  units: [{ label: 'each', precision: 0 }],
};

/** The query's semantics over the store: trialing, ended by `now`, oldest end first. */
const findInStore: FindOverdue = (now, cursor, limit) => {
  const due = [...store.docs.entries()]
    .filter(
      ([path, data]) =>
        path.endsWith('/billing/subscription') &&
        data['status'] === 'trialing' &&
        (data['trialEndsAt'] as Timestamp).toMillis() <= now.getTime(),
    )
    .sort(
      ([a, x], [b, y]) =>
        (x['trialEndsAt'] as Timestamp).toMillis() - (y['trialEndsAt'] as Timestamp).toMillis() ||
        a.localeCompare(b),
    )
    .map(([path]) => ({ ref: { path } }));
  const start = cursor === undefined ? 0 : due.findIndex((d) => d.ref.path === cursor.ref.path) + 1;
  return Promise.resolve({ docs: due.slice(start, start + limit) as never });
};

const onFailure = vi.fn();
const deps = (finder: FindOverdue = findInStore): SweepDeps => ({
  clock: fixedClock(NOW),
  firestore: db,
  findOverdue: finder,
  onFailure,
});

const writesTo = (path: string) => store.committed.filter((w) => w.path === path);
const created = (prefix: string) =>
  store.committed.filter((w) => w.op === 'create' && w.path.startsWith(prefix));

beforeEach(() => {
  store.docs.clear();
  store.committed.length = 0;
  store.reads.length = 0;
  store.autoId = 0;
  store.beforeCommit = undefined;
  onFailure.mockReset();
});

describe('one overdue trial', () => {
  it('flips the status and the hint, and writes one system audit entry and one event', async () => {
    const id = cid(1);
    seed(id);
    const endsAt = NOW.getTime() - HOUR;
    const result = await sweepTrials({}, deps());
    expect(result).toEqual({
      expired: 1,
      skipped: 0,
      malformed: 0,
      failed: 0,
      moreRemaining: false,
    });

    expect(writesTo(subPath(id))).toEqual([
      {
        op: 'update',
        path: subPath(id),
        data: { status: 'trial_expired', updatedAt: ts(NOW.getTime()), version: 2 },
      },
    ]);
    expect(writesTo(`companies/${id}`)).toEqual([
      {
        op: 'update',
        path: `companies/${id}`,
        data: { accessMode: 'read_only', accessModeUpdatedAt: ts(NOW.getTime()) },
      },
    ]);
    const audit = created(`companies/${id}/auditLog/`);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.data).toMatchObject({
      action: 'billing.trial_expired',
      actorType: 'system',
      actorName: 'Pilotbin',
      summary: 'The free trial ended',
      metadata: { trialEndsAt: endsAt },
    });
    expect(audit[0]?.data).not.toHaveProperty('actorUid');
    expect(created(`companies/${id}/events/`)).toEqual([
      {
        op: 'create',
        path: `companies/${id}/events/${trialExpiredEventId(endsAt)}`,
        data: {
          type: 'trial.expired',
          dedupeKey: trialExpiredEventId(endsAt),
          payload: { companyId: id, trialEndsAt: endsAt },
          createdAt: ts(NOW.getTime()),
          processing: 'pending',
        },
      },
    ]);
  });

  it('never writes trialEndsAt, the plan, or anything outside the four documents', async () => {
    seed(cid(1));
    await sweepTrials({}, deps());
    for (const write of store.committed) {
      expect(write.data ?? {}).not.toHaveProperty('trialEndsAt');
      expect(write.data ?? {}).not.toHaveProperty('planId');
    }
    expect(store.committed).toHaveLength(4);
  });

  it('an end exactly now is due; one millisecond later is not', async () => {
    seed(cid(1), { trialEndsAt: ts(NOW.getTime()) });
    seed(cid(2), { trialEndsAt: ts(NOW.getTime() + 1) });
    expect((await sweepTrials({}, deps())).expired).toBe(1);
    expect(store.docs.get(subPath(cid(2)))?.['status']).toBe('trialing');
  });
});

describe('re-checked inside the transaction', () => {
  it.each(['trial_expired', 'active', 'past_due', 'canceled', 'suspended'])(
    'a %s subscription found by a stale query is skipped and untouched',
    async (status) => {
      seed(cid(1), { status });
      const finder: FindOverdue = () =>
        Promise.resolve({ docs: [{ ref: { path: subPath(cid(1)) } }] as never });
      expect(await sweepTrials({}, deps(finder))).toMatchObject({ expired: 0, skipped: 1 });
      expect(store.committed).toEqual([]);
    },
  );

  it('a trial extended between the query and the commit is skipped (the retry sees it)', async () => {
    seed(cid(1));
    store.beforeCommit = (attempt) => {
      if (attempt === 1) {
        const path = subPath(cid(1));
        store.docs.set(path, {
          ...store.docs.get(path),
          trialEndsAt: ts(NOW.getTime() + 24 * HOUR),
        });
        throw aborted();
      }
    };
    expect(await sweepTrials({}, deps())).toMatchObject({ expired: 0, skipped: 1 });
    expect(store.committed).toEqual([]);
  });

  it('a second run writes nothing at all', async () => {
    seed(cid(1));
    await sweepTrials({}, deps());
    const after = store.committed.length;
    const finder: FindOverdue = () =>
      Promise.resolve({ docs: [{ ref: { path: subPath(cid(1)) } }] as never });
    expect(await sweepTrials({}, deps(finder))).toMatchObject({ expired: 0, skipped: 1 });
    expect(store.committed).toHaveLength(after);
  });

  it('an event that already exists for this end is not written again', async () => {
    const endsAt = NOW.getTime() - HOUR;
    seed(cid(1));
    store.docs.set(`companies/${cid(1)}/events/${trialExpiredEventId(endsAt)}`, {
      type: 'trial.expired',
    });
    await sweepTrials({}, deps());
    expect(created(`companies/${cid(1)}/events/`)).toEqual([]);
    expect(created(`companies/${cid(1)}/auditLog/`)).toHaveLength(1);
  });
});

describe('malformed data', () => {
  it('a subscription that fails its schema is counted and left alone', async () => {
    seed(cid(1), { status: 'trialing', version: 0 });
    expect(await sweepTrials({}, deps())).toMatchObject({ malformed: 1, expired: 0 });
    expect(store.committed).toEqual([]);
  });

  it('a company document that fails its schema keeps its hint; the trial still ends', async () => {
    seed(cid(1), {}, { name: '' });
    expect((await sweepTrials({}, deps())).expired).toBe(1);
    expect(writesTo(`companies/${cid(1)}`)).toEqual([]);
    expect(store.docs.get(subPath(cid(1)))?.['status']).toBe('trial_expired');
  });

  it('a path that is not companies/{cid}/billing/subscription is skipped as malformed', async () => {
    const finder: FindOverdue = () =>
      Promise.resolve({ docs: [{ ref: { path: 'companies/x/billing/subscription' } }] as never });
    expect(await sweepTrials({}, deps(finder))).toMatchObject({ malformed: 1 });
  });

  it('companyIdFromSubscriptionPath accepts only the exact shape', () => {
    expect(companyIdFromSubscriptionPath(subPath(cid(7)))).toBe(cid(7));
    for (const path of [
      `companies/${cid(7)}/billing/other`,
      `companies/${cid(7)}/billing/subscription/x/y`,
      `other/${cid(7)}/billing/subscription`,
      'companies/ABC/billing/subscription',
    ]) {
      expect(companyIdFromSubscriptionPath(path)).toBeNull();
    }
  });
});

describe('paging and the per-run cap', () => {
  it('pages through every overdue trial', async () => {
    for (let n = 1; n <= 7; n += 1) seed(cid(n), { trialEndsAt: ts(NOW.getTime() - n * HOUR) });
    expect(await sweepTrials({ pageSize: 2 }, deps())).toEqual({
      expired: 7,
      skipped: 0,
      malformed: 0,
      failed: 0,
      moreRemaining: false,
    });
  });

  it('stops at maxPerRun and says more remain; the next run continues', async () => {
    for (let n = 1; n <= 5; n += 1) seed(cid(n), { trialEndsAt: ts(NOW.getTime() - n * HOUR) });
    expect(await sweepTrials({ pageSize: 2, maxPerRun: 3 }, deps())).toMatchObject({
      expired: 3,
      moreRemaining: true,
    });
    expect(await sweepTrials({ pageSize: 2, maxPerRun: 3 }, deps())).toMatchObject({
      expired: 2,
      moreRemaining: false,
    });
  });

  it('one failing company is reported and the others still run', async () => {
    for (let n = 1; n <= 3; n += 1) seed(cid(n), { trialEndsAt: ts(NOW.getTime() - n * HOUR) });
    let calls = 0;
    store.beforeCommit = () => {
      calls += 1;
      if (calls === 1) throw new Error('boom');
    };
    expect(await sweepTrials({}, deps())).toMatchObject({ expired: 2, failed: 1 });
    expect(onFailure).toHaveBeenCalledOnce();
    expect(onFailure.mock.calls[0]?.[0]).toMatch(/^[0-9a-f]{32}$/);
  });
});
