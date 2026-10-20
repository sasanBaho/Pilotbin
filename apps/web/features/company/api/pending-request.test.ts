import { requestIdSchema } from '@pilotbin/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A fresh copy of the module, as after a page reload (in-memory state gone, storage kept). */
async function reloaded() {
  vi.resetModules();
  return import('./pending-request');
}

const MAPLE = 'Maple Hardware';

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('pendingRequestId (no duplicate companies on retry, D-034)', () => {
  it('creates a UUID once and returns the same one for every retry of the same name', async () => {
    const { pendingRequestId } = await reloaded();
    const first = pendingRequestId('ada', MAPLE);
    expect(requestIdSchema.safeParse(first).success).toBe(true);
    expect(pendingRequestId('ada', MAPLE)).toBe(first);
    expect(pendingRequestId('ada', MAPLE)).toBe(first);
  });

  it('survives a page reload in the same tab', async () => {
    const before = (await reloaded()).pendingRequestId('ada', MAPLE);
    const after = (await reloaded()).pendingRequestId('ada', MAPLE);
    expect(after).toBe(before);
  });

  it('gives a different company name its own requestId', async () => {
    const { pendingRequestId } = await reloaded();
    const maple = pendingRequestId('ada', MAPLE);
    const lakeside = pendingRequestId('ada', 'Lakeside Cafe');
    expect(lakeside).not.toBe(maple);
    // The pending one is now Lakeside's, also after a reload.
    expect((await reloaded()).pendingRequestId('ada', 'Lakeside Cafe')).toBe(lakeside);
  });

  it('a leftover id from an attempt that succeeded server-side is not reused for a new name', async () => {
    // Attempt 1 timed out in the browser (no success seen, so nothing was cleared) but the
    // server created Maple. Later the user creates Lakeside: it must not reuse Maple's id.
    const leftover = (await reloaded()).pendingRequestId('ada', MAPLE);
    expect((await reloaded()).pendingRequestId('ada', 'Lakeside Cafe')).not.toBe(leftover);
  });

  it('is new only after a success clears it, even for the same name', async () => {
    const { pendingRequestId, clearPendingRequestId } = await reloaded();
    const first = pendingRequestId('ada', MAPLE);
    clearPendingRequestId('ada');
    const second = pendingRequestId('ada', MAPLE);
    expect(second).not.toBe(first);
    expect((await reloaded()).pendingRequestId('ada', MAPLE)).toBe(second);
  });

  it('is scoped per user', async () => {
    const { pendingRequestId } = await reloaded();
    expect(pendingRequestId('ada', MAPLE)).not.toBe(pendingRequestId('grace', MAPLE));
  });

  it.each([
    ['not JSON', 'not-json'],
    ['a malformed requestId', JSON.stringify({ requestId: 'not-a-uuid', name: MAPLE })],
    ['a missing name', JSON.stringify({ requestId: crypto.randomUUID() })],
  ])('replaces a tampered stored value (%s) with a fresh UUID', async (_label, stored) => {
    window.sessionStorage.setItem('pilotbin.createCompany.pending.ada', stored);
    const id = (await reloaded()).pendingRequestId('ada', MAPLE);
    expect(requestIdSchema.safeParse(id).success).toBe(true);
    expect(stored).not.toContain(id);
  });

  it('stays stable within a page load when sessionStorage throws', async () => {
    const { pendingRequestId } = await reloaded();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const first = pendingRequestId('ada', MAPLE);
    expect(pendingRequestId('ada', MAPLE)).toBe(first);
  });
});
