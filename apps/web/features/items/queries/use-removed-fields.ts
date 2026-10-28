'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useCallback, useState } from 'react';

import { useAuth } from '../../auth/auth-provider';

/** Where Add item remembers the fields a person took off (D-119): per person and company. */
export const removedFieldsKey = (uid: string, companyId: CompanyId) =>
  `pilotbin.addItem.removed.${uid}.${companyId}`;

/** At most this many keys are kept (3 fixed fields and up to 100 custom ones, with room). */
const MAX_KEYS = 128;

function read(key: string | null): Set<string> {
  if (key === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (!Array.isArray(parsed)) return new Set();
    return new Set(
      parsed.filter((k): k is string => typeof k === 'string' && k.length <= 64).slice(0, MAX_KEYS),
    );
  } catch {
    // Storage blocked or unreadable: every field shows.
    return new Set();
  }
}

function write(key: string | null, removed: ReadonlySet<string>) {
  if (key === null) return;
  try {
    localStorage.setItem(key, JSON.stringify([...removed]));
  } catch {
    // Storage blocked: the choice lasts for this form only.
  }
}

/**
 * The fields this person removed from Add item, on this device, for this company (D-119), in
 * localStorage. Blocked storage: nothing is remembered, every field shows, and a removal still
 * holds for the form on screen.
 */
export function useRemovedFields(companyId: CompanyId) {
  const auth = useAuth();
  const key = auth.status === 'signed_in' ? removedFieldsKey(auth.user.uid, companyId) : null;
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => read(key));
  const update = useCallback(
    (change: (current: ReadonlySet<string>) => Set<string>) => {
      setRemoved((current) => {
        const next = change(current);
        write(key, next);
        return next;
      });
    },
    [key],
  );
  const remove = useCallback(
    (field: string) => {
      update((current) => new Set([...current, field]));
    },
    [update],
  );
  const restore = useCallback(
    (field: string) => {
      update((current) => new Set([...current].filter((k) => k !== field)));
    },
    [update],
  );
  return { removed, remove, restore };
}
