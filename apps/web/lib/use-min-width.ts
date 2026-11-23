import { useSyncExternalStore } from 'react';

/**
 * Whether the window is at least `px` wide, following resizes. False before the page runs and
 * where `matchMedia` is missing, so phone-only parts are the default.
 */
export function useMinWidth(px: number): boolean {
  const query = `(min-width: ${String(px)}px)`;
  return useSyncExternalStore(
    (changed) => {
      if (typeof window.matchMedia !== 'function') return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener('change', changed);
      return () => {
        list.removeEventListener('change', changed);
      };
    },
    () => typeof window.matchMedia === 'function' && window.matchMedia(query).matches,
    () => false,
  );
}
