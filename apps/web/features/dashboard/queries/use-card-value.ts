'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';
import { watchedRead } from '../../../lib/firebase/connection';

export type CardState<T> =
  { status: 'loading' } | { status: 'ready'; value: T } | { status: 'error' };

/**
 * One dashboard card's value (D-116): read on arrival, and again whenever the page comes back
 * into view, as the banner does (aggregations aren't live). A re-read keeps the number on show
 * until its answer arrives. A failure belongs to this card alone; `retry` reads it again. Only
 * the newest read's answer counts. Not `enabled` (a card the role doesn't show, or no signed-in
 * user yet): no read at all, and it stays loading. `rereadOn`: a value that, when it changes,
 * reads again the same way (the shell's bell: a page opened from the frame, D-206).
 */
export function useCardValue<T>(
  load: () => Promise<T>,
  enabled: boolean,
  rereadOn: unknown = null,
): {
  state: CardState<T>;
  retry: () => void;
  /** Reads again keeping what's on show (after a stock change made on the page). */
  reload: () => void;
} {
  const [state, setState] = useState<CardState<T>>({ status: 'loading' });
  const latest = useRef(0);

  const read = useCallback(() => {
    if (!enabled) return;
    const id = ++latest.current;
    // A read with no answer gets a fresh connection, then fails into the card's error (2026-11-17).
    watchedRead(load(), getDb).then(
      (value) => {
        if (latest.current === id) setState({ status: 'ready', value });
      },
      () => {
        if (latest.current === id) setState({ status: 'error' });
      },
    );
  }, [load, enabled]);

  useEffect(() => {
    read();
    const onVisible = () => {
      if (document.visibilityState === 'visible') read();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      // A read still on its way when the page leaves is ignored.
      latest.current += 1;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [read, rereadOn]);

  const retry = useCallback(() => {
    setState({ status: 'loading' });
    read();
  }, [read]);

  return { state, retry, reload: read };
}
