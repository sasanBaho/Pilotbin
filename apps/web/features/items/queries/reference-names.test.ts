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

import { clearReferenceNames, loadReferenceNames, rememberReferenceName } from './reference-names';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

beforeEach(() => {
  clearReferenceNames();
  state.reads = [];
  state.fail = false;
});

describe('category, supplier and location names: once per session (D-079)', () => {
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

/** What a full page load does: module memory gone, sessionStorage kept. */
function clearMemoryOnly() {
  const saved = Object.fromEntries(Object.entries(sessionStorage) as Array<[string, string]>);
  clearReferenceNames();
  for (const [key, value] of Object.entries(saved)) sessionStorage.setItem(key, value);
}
