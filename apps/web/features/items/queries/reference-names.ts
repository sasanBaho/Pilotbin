'use client';

import {
  categoryDocSchema,
  locationDocSchema,
  MAX_REFERENCE_ENTRIES,
  REFERENCE_COLLECTIONS,
  REFERENCE_KINDS,
  supplierDocSchema,
  type CompanyId,
  type ReferenceKind,
} from '@pilotbin/shared';
import { collection, getDocs, limit, query, type Firestore } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

/** A category, supplier or location as the item screens need it. */
export interface NamedEntry {
  name: string;
  status: 'active' | 'archived';
}
export type ReferenceNames = Record<ReferenceKind, Record<string, NamedEntry>>;

const SCHEMAS = {
  category: categoryDocSchema,
  supplier: supplierDocSchema,
  location: locationDocSchema,
} as const;

const STORAGE_PREFIX = 'pilotbin.referenceNames.';

/**
 * How old the copy may be when an item screen opens (D-082). Changes made on this device update
 * it at once; this only bounds how long another member's change takes to appear.
 */
export const NAMES_MAX_AGE_MS = 2 * 60 * 1000;

/** The names, and when they were read (ms since the epoch, this device's clock). */
interface NamesCopy {
  readAt: number;
  names: ReferenceNames;
}

const memory = new Map<CompanyId, Promise<NamesCopy>>();

function fromStorage(companyId: CompanyId): NamesCopy | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_PREFIX + companyId);
    if (raw === null) return null;
    const value = JSON.parse(raw) as { readAt?: unknown; names?: unknown } | null;
    const names = value?.names;
    const ok =
      typeof value?.readAt === 'number' &&
      typeof names === 'object' &&
      names !== null &&
      REFERENCE_KINDS.every((kind) => {
        const entries = (names as Record<string, unknown>)[kind];
        return typeof entries === 'object' && entries !== null;
      });
    return ok ? (value as NamesCopy) : null;
  } catch {
    return null;
  }
}

function toStorage(companyId: CompanyId, copy: NamesCopy) {
  try {
    sessionStorage.setItem(STORAGE_PREFIX + companyId, JSON.stringify(copy));
  } catch {
    // Storage full or blocked: the in-memory copy still serves this page.
  }
}

async function readAll(db: Firestore, companyId: CompanyId): Promise<ReferenceNames> {
  const kinds = await Promise.all(
    REFERENCE_KINDS.map(async (kind) => {
      const snapshot = await getDocs(
        query(
          collection(db, 'companies', companyId, REFERENCE_COLLECTIONS[kind]),
          limit(MAX_REFERENCE_ENTRIES),
        ),
      );
      const entries: Record<string, NamedEntry> = {};
      for (const doc of snapshot.docs) {
        const parsed = SCHEMAS[kind].safeParse(doc.data());
        if (parsed.success) {
          entries[doc.id] = { name: parsed.data.name, status: parsed.data.status };
        }
      }
      return [kind, entries] as const;
    }),
  );
  return Object.fromEntries(kinds) as ReferenceNames;
}

/** Keeps `promise` as the company's copy, and forgets it if it fails (the next screen retries). */
function keep(companyId: CompanyId, promise: Promise<NamesCopy>) {
  memory.set(companyId, promise);
  promise.catch(() => {
    if (memory.get(companyId) === promise) memory.delete(companyId);
  });
}

const isFresh = (copy: NamesCopy, now: number) =>
  copy.readAt <= now && now - copy.readAt < NAMES_MAX_AGE_MS;

/**
 * Category, supplier and location names (D-079, D-082): three one-time reads of at most 500
 * entries each (D-073), kept in memory and in sessionStorage and shared by the item screens.
 * A copy older than NAMES_MAX_AGE_MS is read again when a screen asks, so another member's
 * changes appear within two minutes; this device's own Catalog and "New category" changes go
 * in at once through rememberReferenceName. Parallel callers share one read.
 */
export async function loadReferenceNames(
  companyId: CompanyId,
  db: Firestore = getDb(),
  now: () => number = Date.now,
): Promise<ReferenceNames> {
  const cached = memory.get(companyId);
  if (cached !== undefined) {
    const copy = await cached.catch(() => null);
    if (copy !== null && isFresh(copy, now())) return copy.names;
    // Someone else replaced the copy meanwhile (a read or a change): use theirs.
    const current = memory.get(companyId);
    if (current !== undefined && current !== cached) return loadReferenceNames(companyId, db, now);
  } else {
    const stored = fromStorage(companyId);
    if (stored !== null && isFresh(stored, now())) {
      keep(companyId, Promise.resolve(stored));
      return stored.names;
    }
  }
  const readAt = now();
  const promise = readAll(db, companyId).then((names) => {
    const copy = { readAt, names };
    toStorage(companyId, copy);
    return copy;
  });
  keep(companyId, promise);
  return (await promise).names;
}

/**
 * Puts one entry into the copy as this device just wrote it, with no read (D-082): a new
 * category from the item form, and every Catalog create, rename, archive and restore. The
 * copy keeps its read time. With no copy at all there is nothing to correct: the next screen
 * reads.
 */
export function rememberReferenceName(
  companyId: CompanyId,
  kind: ReferenceKind,
  id: string,
  entry: NamedEntry,
) {
  const apply = (copy: NamesCopy): NamesCopy => {
    const updated = {
      readAt: copy.readAt,
      names: { ...copy.names, [kind]: { ...copy.names[kind], [id]: entry } },
    };
    toStorage(companyId, updated);
    return updated;
  };
  const current = memory.get(companyId);
  if (current !== undefined) {
    keep(companyId, current.then(apply));
    return;
  }
  const stored = fromStorage(companyId);
  if (stored !== null) keep(companyId, Promise.resolve(apply(stored)));
}

/** Forgets every company's names: on sign-out, so the next person starts clean. */
export function clearReferenceNames() {
  memory.clear();
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(STORAGE_PREFIX)) sessionStorage.removeItem(key);
    }
  } catch {
    // Nothing stored, or storage blocked.
  }
}

export type NamesState =
  { state: 'loading' } | { state: 'ready'; names: ReferenceNames } | { state: 'error' };

export function useReferenceNames(companyId: CompanyId): NamesState {
  const [state, setState] = useState<NamesState>({ state: 'loading' });
  useEffect(() => {
    let live = true;
    loadReferenceNames(companyId).then(
      (names) => {
        if (live) setState({ state: 'ready', names });
      },
      () => {
        if (live) setState({ state: 'error' });
      },
    );
    return () => {
      live = false;
    };
  }, [companyId]);
  return state;
}
