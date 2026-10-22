import { createHash } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from './fake-firestore.testkit';

/** Uniqueness guards (D-072) against the in-memory Firestore with real transaction retries. */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('./admin', async () => {
  const kit = await import('./fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import { Timestamp } from 'firebase-admin/firestore';

import { db } from './admin';
import type { CompanyContext } from './company-context';
import { AppError } from './errors';
import { aborted } from './fake-firestore.testkit';
import { guardId, reserveUnique, type UniqueChange } from './uniqueness';

const CID = '0123456789abcdef0123456789abcdef';
const context = { companyId: CID, uid: 'aliceUid01', role: 'manager' } as unknown as CompanyContext;
const A = 'categoryAAAAAAAAAAA1';
const B = 'categoryBBBBBBBBBBB2';
const path = (kind: UniqueChange['kind'], name: string) =>
  `companies/${CID}/uniq/${guardId(kind, name)}`;

/** Runs one reservation in a transaction, the way a callable will. */
function run(change: UniqueChange, between?: () => void) {
  return db().runTransaction(async (tx) => {
    const commit = await reserveUnique(tx, context, change);
    between?.();
    commit();
  });
}
const guard = (refId: string, kind = 'category') => ({
  kind,
  refId,
  createdAt: Timestamp.fromMillis(0),
});
const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return error instanceof AppError ? error.code : 'other';
  }
};

beforeEach(() => {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
});

describe('guardId', () => {
  it('is {kind}_{sha256 of the name key}; the name itself never appears', () => {
    const key = createHash('sha256').update('paint cans', 'utf8').digest('hex');
    expect(guardId('category', '  Paint  CANS ')).toBe(`category_${key}`);
    expect(guardId('category', 'Paint Cans')).not.toContain('Paint');
    expect(guardId('sku', 'PR-1')).not.toBe(guardId('category', 'PR-1'));
  });
});

describe('reserveUnique', () => {
  it('a new name creates the guard for its entry', async () => {
    await run({ kind: 'category', refId: A, previous: null, next: 'Paint' });
    expect(store.docs.get(path('category', 'Paint'))).toMatchObject({ kind: 'category', refId: A });
  });

  it('a name held by another active entry is NAME_TAKEN; nothing is written', async () => {
    store.docs.set(path('category', 'Paint'), guard(B));
    store.docs.set(`companies/${CID}/categories/${B}`, { status: 'active' });
    expect(await code(run({ kind: 'category', refId: A, previous: null, next: ' PAINT ' }))).toBe(
      'NAME_TAKEN',
    );
    expect(store.committed).toEqual([]);
  });

  it('held by an archived entry: NAME_TAKEN_ARCHIVED (archived names stay reserved, D-072)', async () => {
    store.docs.set(path('supplier', 'Acme'), guard(B, 'supplier'));
    store.docs.set(`companies/${CID}/suppliers/${B}`, { status: 'archived' });
    expect(await code(run({ kind: 'supplier', refId: A, previous: null, next: 'acme' }))).toBe(
      'NAME_TAKEN_ARCHIVED',
    );
  });

  it('SKUs have their own codes and look at items', async () => {
    store.docs.set(path('sku', 'PR-1'), guard(B, 'sku'));
    store.docs.set(`companies/${CID}/items/${B}`, { status: 'active' });
    expect(await code(run({ kind: 'sku', refId: A, previous: null, next: 'pr-1' }))).toBe(
      'SKU_TAKEN',
    );
    store.docs.set(`companies/${CID}/items/${B}`, { status: 'archived' });
    expect(await code(run({ kind: 'sku', refId: A, previous: null, next: 'pr-1' }))).toBe(
      'SKU_TAKEN_ARCHIVED',
    );
  });

  it('a guard whose entry is missing still holds the name (fail closed)', async () => {
    store.docs.set(path('location', 'Shelf'), guard(B, 'location'));
    expect(await code(run({ kind: 'location', refId: A, previous: null, next: 'Shelf' }))).toBe(
      'NAME_TAKEN',
    );
  });

  it('a malformed guard is INTERNAL', async () => {
    store.docs.set(path('category', 'Paint'), { refId: B });
    expect(await code(run({ kind: 'category', refId: A, previous: null, next: 'Paint' }))).toBe(
      'INTERNAL',
    );
  });

  it('a guard already held by the same entry is fine and is not written again', async () => {
    store.docs.set(path('category', 'Paint'), guard(A));
    expect(await code(run({ kind: 'category', refId: A, previous: null, next: 'Paint' }))).toBe(
      'ok',
    );
    expect(store.committed).toEqual([]);
  });

  it('a rename creates the new guard and releases the old one', async () => {
    store.docs.set(path('category', 'Paint'), guard(A));
    await run({ kind: 'category', refId: A, previous: 'Paint', next: 'Paints' });
    expect(store.docs.has(path('category', 'Paint'))).toBe(false);
    expect(store.docs.get(path('category', 'Paints'))).toMatchObject({ refId: A });
  });

  it('a case or spacing change only is no change at all', async () => {
    store.docs.set(path('category', 'Paint'), guard(A));
    await run({ kind: 'category', refId: A, previous: 'Paint', next: '  PAINT ' });
    expect(store.committed).toEqual([]);
  });

  it('clearing a SKU releases it', async () => {
    store.docs.set(path('sku', 'PR-1'), guard(A, 'sku'));
    await run({ kind: 'sku', refId: A, previous: 'PR-1', next: null });
    expect(store.docs.has(path('sku', 'PR-1'))).toBe(false);
  });

  it("never releases a guard that isn't the entry's own", async () => {
    store.docs.set(path('category', 'Paint'), guard(B));
    await run({ kind: 'category', refId: A, previous: 'Paint', next: 'Paints' });
    expect(store.docs.get(path('category', 'Paint'))).toMatchObject({ refId: B });
  });

  it('all reads happen before any write (writes are queued until commit)', async () => {
    store.docs.set(path('category', 'Paint'), guard(A));
    const queued: number[] = [];
    await run({ kind: 'category', refId: A, previous: 'Paint', next: 'Paints' }, () => {
      queued.push(store.committed.length);
    });
    expect(queued).toEqual([0]);
  });

  it('a concurrent claim of the same name: the retry sees the winner and refuses', async () => {
    store.docs.set(`companies/${CID}/categories/${B}`, { status: 'active' });
    store.beforeCommit = (attempt) => {
      if (attempt === 1) {
        store.docs.set(path('category', 'Paint'), guard(B));
        throw aborted();
      }
    };
    expect(await code(run({ kind: 'category', refId: A, previous: null, next: 'Paint' }))).toBe(
      'NAME_TAKEN',
    );
    expect(store.docs.get(path('category', 'Paint'))).toMatchObject({ refId: B });
  });
});
