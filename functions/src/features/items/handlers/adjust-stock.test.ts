import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/**
 * The note never reaches a log line (D-086): the real adjustStock callable (wrapper, company
 * context, entitlement, service) over the in-memory Firestore, with every logger and console
 * call captured, through success, a refusal, invalid input and an unexpected failure.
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
const logged = vi.hoisted(() => [] as unknown[][]);
vi.mock('firebase-functions/logger', () => {
  const capture =
    (level: string) =>
    (...args: unknown[]) => {
      logged.push([level, ...args]);
    };
  return {
    info: capture('info'),
    warn: capture('warn'),
    error: capture('error'),
    debug: capture('debug'),
    log: capture('log'),
    write: capture('write'),
  };
});
// The per-user limiter has its own tests (rate-limit.test.ts); here it lets calls through.
vi.mock('../../../core/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof RateLimitModule>()),
  firestoreUserRateLimiter: { check: () => Promise.resolve() },
}));

import { Timestamp } from 'firebase-admin/firestore';

import type * as RateLimitModule from '../../../core/rate-limit';
import { adjustStock } from './adjust-stock';

const CID = '0123456789abcdef0123456789abcdef';
const ITEM = 'itemAAAAAAAAAAAAAAA1';
const NOTE = 'note-marker-7f3a Spilled behind the counter';
const base = `companies/${CID}`;
const ts = (ms: number) => Timestamp.fromMillis(ms);
const alice = { uid: 'alice', token: { email: 'alice@example.com', email_verified: true } };

function seed() {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
  const now = Date.now();
  store.docs.set(`${base}/members/alice`, {
    uid: 'alice',
    email: 'alice@example.com',
    displayName: 'Alice Manager',
    role: 'manager',
    status: 'active',
    joinedAt: ts(0),
  });
  store.docs.set(`${base}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(now - 1000),
    trialEndsAt: ts(now + 86_400_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(base, {
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: [{ label: 'box', precision: 0 }],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
    },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 3,
  });
  store.docs.set(`${base}/items/${ITEM}`, {
    name: 'Tiramisu',
    nameLower: 'tiramisu',
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'box',
    precision: 0,
    quantity: 10,
    minQuantity: 4,
    lowStock: false,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts(0),
    createdBy: 'alice',
    createdByName: 'Alice Manager',
    updatedAt: ts(0),
    updatedBy: 'alice',
    version: 1,
  });
}

const call = (data: Record<string, unknown>) =>
  adjustStock.run({
    data: {
      companyId: CID,
      itemId: ITEM,
      requestId: crypto.randomUUID(),
      mode: 'delta',
      delta: -1,
      note: NOTE,
      ...data,
    },
    auth: alice,
    rawRequest: {},
    acceptsStreaming: false,
  } as unknown as CallableRequest);
const outcome = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return error instanceof HttpsError ? error.message : 'thrown';
  }
};
const consoleCalls: unknown[][] = [];

beforeEach(() => {
  seed();
  logged.length = 0;
  consoleCalls.length = 0;
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(args);
    });
  }
});

describe('the note never reaches a log line (D-086)', () => {
  it('through a save, a refusal, invalid input and an unexpected failure', async () => {
    expect(await outcome(call({ delta: -6 }))).toBe('ok'); // a save that also writes the event
    expect(await outcome(call({ delta: -50 }))).toBe('NEGATIVE_STOCK_NOT_ALLOWED');
    expect(await outcome(call({ note: `${NOTE} ${'x'.repeat(200)}` }))).toBe('INVALID_INPUT');
    store.beforeCommit = () => {
      throw new Error('Injected failure');
    };
    expect(await outcome(call({}))).toBe('INTERNAL');

    // The calls were logged…
    expect(logged.map((l) => l[0])).toEqual(['info', 'info', 'info', 'error']);
    // …and not one line, at any level, carries the note.
    expect(JSON.stringify([logged, consoleCalls])).not.toContain('note-marker-7f3a');
    // The note is on the movement that was saved, and nowhere else.
    const saved = [...store.docs.entries()].filter(([, d]) =>
      JSON.stringify(d).includes('note-marker-7f3a'),
    );
    expect(saved.map(([path]) => path.split('/').slice(2, 3)[0])).toEqual(['stockMovements']);
  });
});
