import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  doc: undefined as Record<string, unknown> | undefined,
  fail: false,
  reads: [] as string[],
  taken: new Set(['black ink 700 ml (copy)']),
}));

vi.mock('../../../lib/firebase/client', () => ({ getDb: () => 'db' }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...path: string[]) => path.join('/'),
  getDoc: (path: string) => {
    state.reads.push(path);
    if (state.fail) return Promise.reject(new Error('offline'));
    return Promise.resolve({ exists: () => state.doc !== undefined, data: () => state.doc });
  },
}));
vi.mock('./copy-names', () => ({ loadCopyNames: () => Promise.resolve(state.taken) }));

import { useDuplicateSource } from './use-duplicate-source';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ID = 'itemSOURCESOURCESOU1';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
const item = (extra: Record<string, unknown> = {}) => ({
  name: 'Black ink 700 ml',
  nameLower: 'black ink 700 ml',
  categoryId: null,
  supplierId: null,
  locationId: null,
  custom: {},
  unit: 'each',
  precision: 0,
  quantity: 3,
  minQuantity: null,
  lowStock: false,
  status: 'active',
  procurement: { state: 'none' },
  createdAt: ts,
  createdBy: 'aliceUid01',
  createdByName: 'Alice',
  updatedAt: ts,
  updatedBy: 'aliceUid01',
  version: 1,
  ...extra,
});
const settle = async (from: string | null) => {
  const hook = renderHook(() => useDuplicateSource(C, from));
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return hook.result.current;
};

beforeEach(() => {
  state.doc = item();
  state.fail = false;
  state.reads = [];
});

/** The item Duplicate copies (D-098). */
describe('useDuplicateSource', () => {
  it('an active item, with the names of its earlier copies', async () => {
    const source = await settle(ID);
    expect(source).toMatchObject({ state: 'ready', item: { name: 'Black ink 700 ml' } });
    expect(source.state === 'ready' && [...source.taken]).toEqual(['black ink 700 ml (copy)']);
    expect(state.reads).toEqual([`companies/${C}/items/${ID}`]);
  });

  it('an archived item is not copied', async () => {
    state.doc = item({ status: 'archived' });
    expect(await settle(ID)).toEqual({ state: 'archived' });
  });

  it('missing, malformed or unreadable: missing', async () => {
    state.doc = undefined;
    expect(await settle(ID)).toEqual({ state: 'missing' });
    state.doc = item({ quantity: 'lots' });
    expect(await settle(ID)).toEqual({ state: 'missing' });
    state.doc = item();
    state.fail = true;
    expect(await settle(ID)).toEqual({ state: 'missing' });
  });

  it('a malformed ID reads nothing; no from is no copy', async () => {
    expect(await settle('../members/alice')).toEqual({ state: 'missing' });
    expect(await settle(null)).toEqual({ state: 'none' });
    expect(state.reads).toEqual([]);
  });
});
