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
const memory = new Map<CompanyId, Promise<ReferenceNames>>();

function fromStorage(companyId: CompanyId): ReferenceNames | null {
  try {
    const raw = sessionStorage.getItem(STORAGE_PREFIX + companyId);
    if (raw === null) return null;
    const value = JSON.parse(raw) as unknown;
    const ok =
      typeof value === 'object' &&
      value !== null &&
      REFERENCE_KINDS.every((kind) => {
        const entries = (value as Record<string, unknown>)[kind];
        return typeof entries === 'object' && entries !== null;
      });
    return ok ? (value as ReferenceNames) : null;
  } catch {
    return null;
  }
}

function toStorage(companyId: CompanyId, names: ReferenceNames) {
  try {
    sessionStorage.setItem(STORAGE_PREFIX + companyId, JSON.stringify(names));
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

/**
 * Category, supplier and location names, read once per session per company (D-079): one
 * one-time read of each collection (at most 500 entries each, D-073), kept in memory and in
 * sessionStorage, and shared by the item list and the item detail. A failed read is forgotten,
 * so the next screen tries again.
 */
export function loadReferenceNames(
  companyId: CompanyId,
  db: Firestore = getDb(),
): Promise<ReferenceNames> {
  const cached = memory.get(companyId);
  if (cached !== undefined) return cached;
  const stored = fromStorage(companyId);
  const promise =
    stored !== null
      ? Promise.resolve(stored)
      : readAll(db, companyId).then((names) => {
          toStorage(companyId, names);
          return names;
        });
  memory.set(companyId, promise);
  promise.catch(() => {
    memory.delete(companyId);
  });
  return promise;
}

/** Adds one entry the person just created (6b's "New category"), so the cache stays current. */
export function rememberReferenceName(
  companyId: CompanyId,
  kind: ReferenceKind,
  id: string,
  entry: NamedEntry,
) {
  const current = memory.get(companyId);
  if (current === undefined) return;
  const next = current.then((names) => {
    const updated = { ...names, [kind]: { ...names[kind], [id]: entry } };
    toStorage(companyId, updated);
    return updated;
  });
  memory.set(companyId, next);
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
