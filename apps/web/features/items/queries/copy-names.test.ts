import { PREFIX_END } from '@pilotbin/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  calls: [] as unknown[][],
  docs: [] as Array<Record<string, unknown>>,
  fail: false,
}));

vi.mock('../../../lib/firebase/client', () => ({ getDb: () => 'db' }));
vi.mock('firebase/firestore', () => ({
  collection: (...path: unknown[]) => ['collection', ...path],
  where: (...args: unknown[]) => ['where', ...args],
  limit: (n: number) => ['limit', n],
  query: (...parts: unknown[]) => parts,
  getDocs: (q: unknown[]) => {
    state.calls.push(q);
    if (state.fail) return Promise.reject(new Error('offline'));
    return Promise.resolve({
      docs: state.docs.map((data) => ({ get: (key: string) => data[key] })),
    });
  },
}));

import { loadCopyNames } from './copy-names';
import { COPY_NAMES_MAX } from './copy-names-query';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

beforeEach(() => {
  state.calls = [];
  state.docs = [];
  state.fail = false;
});

/** The copy-name lookup (D-098). */
describe('loadCopyNames', () => {
  it('one prefix query on nameLower, from the base name, at most 100', async () => {
    state.docs = [{ nameLower: 'black ink (copy)' }, { nameLower: 'black ink (copy 2)' }, {}];
    const taken = await loadCopyNames(C, '  Black  Ink (copy 3) ');
    expect([...taken]).toEqual(['black ink (copy)', 'black ink (copy 2)']);
    expect(state.calls).toEqual([
      [
        ['collection', 'db', 'companies', C, 'items'],
        ['where', 'nameLower', '>=', 'black ink (copy'],
        ['where', 'nameLower', '<=', `black ink (copy${PREFIX_END}`],
        ['limit', COPY_NAMES_MAX],
      ],
    ]);
    expect(COPY_NAMES_MAX).toBe(100);
  });

  it('a failed read is an empty set, so the copy is simply "(copy)"', async () => {
    state.fail = true;
    expect([...(await loadCopyNames(C, 'Black ink'))]).toEqual([]);
  });
});
