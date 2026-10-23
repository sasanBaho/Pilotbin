import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ reads: [] as string[], fail: false }));

vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  limit: () => ({}),
  query: (ref: { path: string }) => ref,
  getDocs: (ref: { path: string }) => {
    state.reads.push(ref.path);
    if (state.fail) return Promise.reject(new Error('offline'));
    const kind = ref.path.split('/').pop();
    const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
    const docs =
      kind === 'categories'
        ? [
            {
              id: 'categoryAAAAAAAAAAA1',
              data: () => ({
                name: 'Ink',
                nameLower: 'ink',
                status: 'active',
                createdAt: ts,
                createdBy: 'aliceUid01',
                updatedAt: ts,
                version: 1,
              }),
            },
            { id: 'brokenAAAAAAAAAAAAA1', data: () => ({ name: 'No key' }) },
          ]
        : [];
    return Promise.resolve({ docs });
  },
}));

import {
  clearReferenceNames,
  loadReferenceNames,
  NAMES_MAX_AGE_MS,
  rememberReferenceName,
} from './reference-names';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

beforeEach(() => {
  clearReferenceNames();
  state.reads = [];
  state.fail = false;
});

describe('category, supplier and location names: shared, kept for the session (D-079)', () => {
  it('three reads the first time, none after, shared by every screen', async () => {
    const first = await loadReferenceNames(A);
    expect(state.reads.sort()).toEqual([
      `companies/${A}/categories`,
      `companies/${A}/locations`,
      `companies/${A}/suppliers`,
    ]);
    expect(first.category).toEqual({ categoryAAAAAAAAAAA1: { name: 'Ink', status: 'active' } });
    await loadReferenceNames(A);
    await loadReferenceNames(A);
    expect(state.reads).toHaveLength(3);
  });

  it('kept in sessionStorage: a reload reads nothing', async () => {
    await loadReferenceNames(A);
    // A full page load forgets memory, not the session.
    const stored = sessionStorage.getItem(`pilotbin.referenceNames.${A}`);
    expect(stored).not.toBeNull();
    clearMemoryOnly();
    state.reads = [];
    expect((await loadReferenceNames(A)).category).toHaveProperty('categoryAAAAAAAAAAA1');
    expect(state.reads).toEqual([]);
  });

  it('per company; a failed read is retried next time', async () => {
    state.fail = true;
    await expect(loadReferenceNames(B)).rejects.toThrow('offline');
    state.fail = false;
    await loadReferenceNames(B);
    expect(state.reads.filter((p) => p.startsWith(`companies/${B}`))).toHaveLength(6);
  });

  it('a new entry joins the cache without a read', async () => {
    await loadReferenceNames(A);
    rememberReferenceName(A, 'category', 'categoryBBBBBBBBBBB2', {
      name: 'Paper',
      status: 'active',
    });
    expect((await loadReferenceNames(A)).category).toHaveProperty('categoryBBBBBBBBBBB2');
    expect(state.reads).toHaveLength(3);
  });

  it('signing out forgets them', async () => {
    await loadReferenceNames(A);
    clearReferenceNames();
    expect(sessionStorage.getItem(`pilotbin.referenceNames.${A}`)).toBeNull();
    await loadReferenceNames(A);
    expect(state.reads).toHaveLength(6);
  });
});

const db = {} as never;
const at = (ms: number) => () => ms;
const T0 = 1_800_000_000_000;

describe('kept current (D-082)', () => {
  it('a copy younger than two minutes is used; at two minutes the next screen reads again', async () => {
    expect(NAMES_MAX_AGE_MS).toBe(120_000);
    await loadReferenceNames(A, db, at(T0));
    await loadReferenceNames(A, db, at(T0 + NAMES_MAX_AGE_MS - 1));
    expect(state.reads).toHaveLength(3);
    await loadReferenceNames(A, db, at(T0 + NAMES_MAX_AGE_MS));
    expect(state.reads).toHaveLength(6);
    // The new read starts a new window.
    await loadReferenceNames(A, db, at(T0 + NAMES_MAX_AGE_MS + 1000));
    expect(state.reads).toHaveLength(6);
  });

  it('a stored copy older than two minutes, from the future, or in the old shape is read again', async () => {
    await loadReferenceNames(A, db, at(T0));
    clearMemoryOnly();
    await loadReferenceNames(A, db, at(T0 + NAMES_MAX_AGE_MS));
    expect(state.reads).toHaveLength(6);
    clearMemoryOnly();
    await loadReferenceNames(A, db, at(T0));
    expect(state.reads).toHaveLength(9);
    sessionStorage.setItem(
      `pilotbin.referenceNames.${A}`,
      JSON.stringify({ category: {}, supplier: {}, location: {} }),
    );
    clearMemoryOnly();
    await loadReferenceNames(A, db, at(T0));
    expect(state.reads).toHaveLength(12);
  });

  it('screens opening together share one read, fresh or stale', async () => {
    await Promise.all([loadReferenceNames(A, db, at(T0)), loadReferenceNames(A, db, at(T0))]);
    expect(state.reads).toHaveLength(3);
    const later = at(T0 + NAMES_MAX_AGE_MS);
    await Promise.all([loadReferenceNames(A, db, later), loadReferenceNames(A, db, later)]);
    expect(state.reads).toHaveLength(6);
  });

  it('a failed refresh is retried by the next screen', async () => {
    await loadReferenceNames(A, db, at(T0));
    state.fail = true;
    await expect(loadReferenceNames(A, db, at(T0 + NAMES_MAX_AGE_MS))).rejects.toThrow('offline');
    state.fail = false;
    await loadReferenceNames(A, db, at(T0 + NAMES_MAX_AGE_MS));
    expect(state.reads).toHaveLength(9);
  });

  it('a rename, an archive and a restore replace the entry, with no read, keeping the read time', async () => {
    await loadReferenceNames(A, db, at(T0));
    const id = 'categoryAAAAAAAAAAA1';
    rememberReferenceName(A, 'category', id, { name: 'Inks', status: 'active' });
    expect((await loadReferenceNames(A, db, at(T0))).category[id]).toEqual({
      name: 'Inks',
      status: 'active',
    });
    rememberReferenceName(A, 'category', id, { name: 'Inks', status: 'archived' });
    expect((await loadReferenceNames(A, db, at(T0))).category[id]?.status).toBe('archived');
    rememberReferenceName(A, 'category', id, { name: 'Inks', status: 'active' });
    expect((await loadReferenceNames(A, db, at(T0))).category[id]?.status).toBe('active');
    expect(state.reads).toHaveLength(3);
    // A change doesn't make the rest of the copy fresh.
    await loadReferenceNames(A, db, at(T0 + NAMES_MAX_AGE_MS));
    expect(state.reads).toHaveLength(6);
  });

  it('a change after a reload updates the stored copy: the next screen sees it without a read', async () => {
    await loadReferenceNames(A, db, at(T0));
    clearMemoryOnly();
    rememberReferenceName(A, 'supplier', 'supplierAAAAAAAAAAA1', {
      name: 'Acme',
      status: 'active',
    });
    const stored = JSON.parse(sessionStorage.getItem(`pilotbin.referenceNames.${A}`) ?? '{}') as {
      readAt: number;
      names: { supplier: object };
    };
    expect(stored.readAt).toBe(T0);
    expect(stored.names.supplier).toHaveProperty('supplierAAAAAAAAAAA1');
    expect((await loadReferenceNames(A, db, at(T0 + 1000))).supplier).toHaveProperty(
      'supplierAAAAAAAAAAA1',
    );
    expect(state.reads).toHaveLength(3);
  });

  it('with no copy at all a change is not stored: the next screen reads everything', async () => {
    rememberReferenceName(A, 'location', 'locationAAAAAAAAAAA1', { name: 'Van', status: 'active' });
    expect(sessionStorage.getItem(`pilotbin.referenceNames.${A}`)).toBeNull();
    await loadReferenceNames(A, db, at(T0));
    expect(state.reads).toHaveLength(3);
  });
});

/** What a full page load does: module memory gone, sessionStorage kept. */
function clearMemoryOnly() {
  const saved = Object.fromEntries(Object.entries(sessionStorage) as Array<[string, string]>);
  clearReferenceNames();
  for (const [key, value] of Object.entries(saved)) sessionStorage.setItem(key, value);
}
