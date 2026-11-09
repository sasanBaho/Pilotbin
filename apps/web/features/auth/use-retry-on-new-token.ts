'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { useTokenEpoch } from './auth-provider';

/**
 * For a Firestore listener the rules refused (D-170): a refused listener never retries by itself,
 * so it is opened again once, when a newer ID token arrives: at once if one came while it was
 * being refused, else on the next. A second refusal with the same token stays an error: no loop.
 *
 * `attempt` goes in the listener effect's dependencies; `opened()` is called as it opens and
 * returns its refusal handler, which says whether a retry is already on its way.
 */
export function useRetryOnNewToken(): { attempt: number; opened: () => () => boolean } {
  const epoch = useTokenEpoch();
  const [attempt, setAttempt] = useState(0);
  const epochNow = useRef(epoch);
  epochNow.current = epoch;
  /** The token epoch the last refused listener was opened with. */
  const failedAt = useRef<number | null>(null);

  useEffect(() => {
    if (failedAt.current === null || failedAt.current === epoch) return;
    failedAt.current = null;
    setAttempt((n) => n + 1);
  }, [epoch]);

  const opened = useCallback(() => {
    failedAt.current = null;
    const openedAt = epochNow.current;
    return () => {
      if (epochNow.current !== openedAt) {
        setAttempt((n) => n + 1);
        return true;
      }
      failedAt.current = openedAt;
      return false;
    };
  }, []);

  return { attempt, opened };
}
