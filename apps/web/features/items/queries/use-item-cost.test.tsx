import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fs = vi.hoisted(() => ({
  next: undefined as ((snapshot: unknown) => void) | undefined,
  fail: undefined as ((error: unknown) => void) | undefined,
  listens: 0,
  stops: 0,
}));
vi.mock('../../../lib/firebase/client', () => ({ getDb: () => ({}) }));
vi.mock('firebase/firestore', () => ({
  doc: (...path: unknown[]) => path.slice(1).join('/'),
  onSnapshot: (_ref: unknown, next: (s: unknown) => void, fail: (e: unknown) => void) => {
    fs.listens += 1;
    fs.next = next;
    fs.fail = fail;
    return () => {
      fs.stops += 1;
    };
  },
}));

import { useItemCost } from './use-item-cost';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ID = 'itemAAAAAAAAAAAAAAA1';
const ts = { toMillis: () => 0, seconds: 0, nanoseconds: 0 };
const snapshot = (data: unknown) => ({ exists: () => data !== undefined, data: () => data });

beforeEach(() => {
  fs.next = undefined;
  fs.fail = undefined;
  fs.listens = 0;
  fs.stops = 0;
});

describe('useItemCost (D-136)', () => {
  it('off: no read at all', () => {
    const { result } = renderHook(() => useItemCost(C, ID, false));
    expect(result.current).toEqual({ state: 'off' });
    expect(fs.listens).toBe(0);
  });

  it('on: loading, then the cost; none is null', () => {
    const { result } = renderHook(() => useItemCost(C, ID, true));
    expect(result.current).toEqual({ state: 'loading' });
    act(() => {
      fs.next?.(snapshot({ unitCostMinor: 1250, updatedAt: ts, updatedBy: 'alice', version: 1 }));
    });
    expect(result.current).toEqual({ state: 'ready', minor: 1250 });
    act(() => {
      fs.next?.(snapshot(undefined));
    });
    expect(result.current).toEqual({ state: 'ready', minor: null });
  });

  it('a refused read (the switch just went off) is quietly nothing to show', () => {
    const { result } = renderHook(() => useItemCost(C, ID, true));
    act(() => {
      fs.fail?.(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    });
    expect(result.current).toEqual({ state: 'ready', minor: null });
  });

  it('turned off: the listener stops', () => {
    const { result, rerender } = renderHook(({ on }) => useItemCost(C, ID, on), {
      initialProps: { on: true },
    });
    rerender({ on: false });
    expect(fs.stops).toBe(1);
    expect(result.current).toEqual({ state: 'off' });
  });
});
