import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useVerificationWatch, WATCH_EVERY_MS, WATCH_FOR_MS } from './use-verification-watch';

/** Lets pending promise callbacks (a check's result) run. */
const settle = () => act(async () => {});

function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value, configurable: true });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

function focusWindow() {
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
}

let check: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
let onVerified: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  vi.useFakeTimers();
  check = vi.fn(() => Promise.resolve(false));
  onVerified = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

const watch = (enabled = true) =>
  renderHook(
    ({ on }) => {
      useVerificationWatch(on, check, onVerified);
    },
    { initialProps: { on: enabled } },
  );

describe('useVerificationWatch (D-108)', () => {
  it('looks every 10 s, not before', async () => {
    watch();
    act(() => {
      vi.advanceTimersByTime(WATCH_EVERY_MS - 1);
    });
    await settle();
    expect(check).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    await settle();
    expect(check).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(WATCH_EVERY_MS);
    });
    await settle();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('stops looking periodically after 10 minutes; focus and visibility still work', async () => {
    watch();
    for (let elapsed = 0; elapsed < WATCH_FOR_MS + 5 * WATCH_EVERY_MS; elapsed += WATCH_EVERY_MS) {
      act(() => {
        vi.advanceTimersByTime(WATCH_EVERY_MS);
      });
      await settle();
    }
    expect(check).toHaveBeenCalledTimes(WATCH_FOR_MS / WATCH_EVERY_MS);
    expect(vi.getTimerCount()).toBe(0);
    focusWindow();
    await settle();
    expect(check).toHaveBeenCalledTimes(WATCH_FOR_MS / WATCH_EVERY_MS + 1);
  });

  it('looks when the tab becomes visible, not when it is hidden', async () => {
    watch();
    setVisibility('hidden');
    await settle();
    expect(check).not.toHaveBeenCalled();
    setVisibility('visible');
    await settle();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('looks when the window gets focus', async () => {
    watch();
    focusWindow();
    await settle();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('verified: onVerified once, then nothing more (no timer, no listener)', async () => {
    check.mockResolvedValue(true);
    watch();
    focusWindow();
    await settle();
    expect(onVerified).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    focusWindow();
    setVisibility('visible');
    act(() => {
      vi.advanceTimersByTime(5 * WATCH_EVERY_MS);
    });
    await settle();
    expect(check).toHaveBeenCalledTimes(1);
    expect(onVerified).toHaveBeenCalledTimes(1);
  });

  it('one look at a time', async () => {
    let finish: (verified: boolean) => void = () => undefined;
    check.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    watch();
    focusWindow();
    focusWindow();
    setVisibility('visible');
    await settle();
    expect(check).toHaveBeenCalledTimes(1);
    finish(false);
    await settle();
    focusWindow();
    await settle();
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('a failed look counts as "not yet", and the watch goes on', async () => {
    check.mockRejectedValueOnce(new Error('offline'));
    watch();
    focusWindow();
    await settle();
    expect(onVerified).not.toHaveBeenCalled();
    check.mockResolvedValue(true);
    focusWindow();
    await settle();
    expect(onVerified).toHaveBeenCalledTimes(1);
  });

  it('leaving the page stops everything, and a look still in flight is ignored', async () => {
    let finish: (verified: boolean) => void = () => undefined;
    check.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const view = watch();
    focusWindow();
    await settle();
    expect(check).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    finish(true);
    await settle();
    expect(onVerified).not.toHaveBeenCalled();
    focusWindow();
    setVisibility('visible');
    await settle();
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('disabled (already verified, or on its way): no timer, no listener', async () => {
    watch(false);
    expect(vi.getTimerCount()).toBe(0);
    focusWindow();
    await settle();
    expect(check).not.toHaveBeenCalled();
  });
});
