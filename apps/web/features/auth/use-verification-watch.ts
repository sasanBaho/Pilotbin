'use client';

import { useEffect, useRef } from 'react';

/** How often the check-email page looks, and for how long after it opens (D-108). */
export const WATCH_EVERY_MS = 10_000;
export const WATCH_FOR_MS = 10 * 60_000;

/**
 * Watches for the email being verified elsewhere (another tab, another device), so the
 * check-email page can move on by itself (D-108): when the tab becomes visible again or gets
 * focus, and every 10 s for the first 10 minutes. `check` resolves true once verified; a check that
 * fails (offline, say) counts as "not yet". One check at a time. It stops for good once `check`
 * says verified (then `onVerified` runs once) or when the page goes away: every timer and listener
 * is removed, and a check still in flight then is ignored.
 */
export function useVerificationWatch(
  enabled: boolean,
  check: () => Promise<boolean>,
  onVerified: () => void,
): void {
  // The latest callbacks, without restarting the watch when the page re-renders.
  const latest = useRef({ check, onVerified });
  latest.current = { check, onVerified };

  useEffect(() => {
    if (!enabled) return undefined;
    // Changed from callbacks (and while a check is awaited), so read through a function.
    const state = { stopped: false, busy: false };
    const stoppedNow = () => state.stopped;
    const startedAt = Date.now();

    const stop = () => {
      state.stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', look);
    };

    async function lookNow() {
      if (state.stopped || state.busy) return;
      state.busy = true;
      // A check that throws, rejects or answers anything but true is "not yet".
      const verified = await Promise.resolve()
        .then(() => latest.current.check())
        .catch(() => false);
      state.busy = false;
      if (stoppedNow() || !verified) return;
      stop();
      latest.current.onVerified();
    }

    function look() {
      void lookNow();
    }
    function onVisible() {
      if (document.visibilityState === 'visible') look();
    }
    const timer = setInterval(() => {
      // The periodic look ends after 10 minutes; visibility and focus keep working.
      if (Date.now() - startedAt > WATCH_FOR_MS) clearInterval(timer);
      else look();
    }, WATCH_EVERY_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', look);
    return stop;
  }, [enabled]);
}
