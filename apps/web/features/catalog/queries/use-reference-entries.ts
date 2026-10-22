'use client';

import {
  categoryDocSchema,
  locationDocSchema,
  MAX_REFERENCE_ENTRIES,
  REFERENCE_COLLECTIONS,
  supplierDocSchema,
  type CompanyId,
  type ReferenceKind,
} from '@pilotbin/shared';
import { collection, limit, onSnapshot, query } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

/** One category, supplier or location as the page shows it. */
export interface ReferenceEntry {
  id: string;
  name: string;
  status: 'active' | 'archived';
  version: number;
  contactName?: string;
  email?: string;
  phone?: string;
  notes?: string;
}

export type EntriesState =
  | { state: 'loading' }
  | { state: 'ready'; active: ReferenceEntry[]; archived: ReferenceEntry[] }
  | { state: 'error' };

const SCHEMAS = {
  category: categoryDocSchema,
  supplier: supplierDocSchema,
  location: locationDocSchema,
} as const;

const byName = (a: ReferenceEntry, b: ReferenceEntry) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

/** Parses and sorts one kind's entries; malformed documents are skipped. */
export function splitEntries(kind: ReferenceKind, docs: Array<{ id: string; data: unknown }>) {
  const entries = docs.flatMap((d): ReferenceEntry[] => {
    const parsed = SCHEMAS[kind].safeParse(d.data);
    if (!parsed.success) return [];
    const { name, status, version } = parsed.data;
    const extra = parsed.data as Partial<
      Record<'contactName' | 'email' | 'phone' | 'notes', string>
    >;
    return [
      {
        id: d.id,
        name,
        status,
        version,
        ...(extra.contactName === undefined ? {} : { contactName: extra.contactName }),
        ...(extra.email === undefined ? {} : { email: extra.email }),
        ...(extra.phone === undefined ? {} : { phone: extra.phone }),
        ...(extra.notes === undefined ? {} : { notes: extra.notes }),
      },
    ];
  });
  return {
    active: entries.filter((e) => e.status === 'active').sort(byName),
    archived: entries.filter((e) => e.status === 'archived').sort(byName),
  };
}

/**
 * A company's entries of one kind, live (members may read them, rules v3). Bounded: a kind holds
 * at most MAX_REFERENCE_ENTRIES (D-073), so one listener with that limit sees them all.
 */
export function useReferenceEntries(companyId: CompanyId, kind: ReferenceKind): EntriesState {
  const [entries, setEntries] = useState<EntriesState>({ state: 'loading' });
  useEffect(() => {
    setEntries({ state: 'loading' });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        query(
          collection(getDb(), 'companies', companyId, REFERENCE_COLLECTIONS[kind]),
          limit(MAX_REFERENCE_ENTRIES),
        ),
        (snapshot) => {
          setEntries({
            state: 'ready',
            ...splitEntries(
              kind,
              snapshot.docs.map((d) => ({ id: d.id, data: d.data() })),
            ),
          });
        },
        () => {
          setEntries({ state: 'error' });
        },
      );
    } catch {
      setEntries({ state: 'error' });
    }
    return () => unsubscribe?.();
  }, [companyId, kind]);
  return entries;
}
