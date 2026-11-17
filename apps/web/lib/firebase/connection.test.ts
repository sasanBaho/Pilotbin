import type { Firestore } from 'firebase/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => ({
  disableNetwork: vi.fn(() => Promise.resolve()),
  enableNetwork: vi.fn(() => Promise.resolve()),
}));
vi.mock('firebase/firestore', () => net);

const {
  AWAY_MS,
  GIVE_UP_MS,
  NUDGE_MS,
  ReadTimeout,
  restartConnection,
  watchConnection,
  watchedRead,
} = await import('./connection');

const db = {} as Firestore;

beforeEach(() => {
  vi.useFakeTimers();
  net.disableNetwork.mockClear();
  net.enableNetwork.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the Firestore connection on phones (2026-11-17)', () => {
  it('a read answered in time: its answer, and no restart', async () => {
    await expect(watchedRead(Promise.resolve(7), () => db)).resolves.toBe(7);
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
    expect(net.disableNetwork).not.toHaveBeenCalled();
  });

  it('a read with no answer: a fresh connection after NUDGE_MS, then ReadTimeout', async () => {
    const read = watchedRead(new Promise<number>(() => undefined), () => db);
    const failed = expect(read).rejects.toBeInstanceOf(ReadTimeout);
    await vi.advanceTimersByTimeAsync(NUDGE_MS);
    expect(net.disableNetwork).toHaveBeenCalledTimes(1);
    expect(net.enableNetwork).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS - NUDGE_MS);
    await failed;
  });

  it('a read answered after the restart still counts', async () => {
    let answer: (v: string) => void = () => undefined;
    const read = watchedRead(new Promise<string>((r) => (answer = r)), () => db);
    await vi.advanceTimersByTimeAsync(NUDGE_MS + 1000);
    answer('items');
    await expect(read).resolves.toBe('items');
  });

  it('one restart at a time, and the network is enabled again even if disabling failed', async () => {
    net.disableNetwork.mockRejectedValueOnce(new Error('x'));
    await Promise.all([restartConnection(db), restartConnection(db)]);
    expect(net.disableNetwork).toHaveBeenCalledTimes(1);
    expect(net.enableNetwork).toHaveBeenCalledTimes(1);
  });

  it('coming back after AWAY_MS restarts it; a short switch does not; going online does', async () => {
    let state: DocumentVisibilityState = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => state);
    watchConnection(db);
    const flip = (to: DocumentVisibilityState) => {
      state = to;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    flip('hidden');
    await vi.advanceTimersByTimeAsync(5_000);
    flip('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(net.disableNetwork).not.toHaveBeenCalled();
    flip('hidden');
    await vi.advanceTimersByTimeAsync(AWAY_MS);
    flip('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(net.disableNetwork).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(net.disableNetwork).toHaveBeenCalledTimes(2);
  });
});
