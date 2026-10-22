'use client';

import {
  customFieldDocSchema,
  MAX_CUSTOM_FIELDS,
  type CompanyId,
  type FieldWithId,
} from '@pilotbin/shared';
import { collection, limit, onSnapshot, query } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export type FieldsState =
  | { state: 'loading' }
  | { state: 'ready'; active: FieldWithId[]; archived: FieldWithId[] }
  | { state: 'error' };

const byOrder = (a: FieldWithId, b: FieldWithId) =>
  a.field.order - b.field.order || a.field.label.localeCompare(b.field.label);

/** Parses and sorts the fields (form order); malformed documents are skipped. */
export function splitFields(docs: Array<{ id: string; data: unknown }>) {
  const fields = docs.flatMap((d): FieldWithId[] => {
    const parsed = customFieldDocSchema.safeParse(d.data);
    return parsed.success ? [{ id: d.id, field: parsed.data }] : [];
  });
  return {
    active: fields.filter((f) => f.field.status === 'active').sort(byOrder),
    archived: fields.filter((f) => f.field.status === 'archived').sort(byOrder),
  };
}

/** The company's custom fields, live; at most MAX_CUSTOM_FIELDS exist (D-074). */
export function useCustomFields(companyId: CompanyId): FieldsState {
  const [fields, setFields] = useState<FieldsState>({ state: 'loading' });
  useEffect(() => {
    setFields({ state: 'loading' });
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = onSnapshot(
        query(
          collection(getDb(), 'companies', companyId, 'customFields'),
          limit(MAX_CUSTOM_FIELDS),
        ),
        (snapshot) => {
          setFields({
            state: 'ready',
            ...splitFields(snapshot.docs.map((d) => ({ id: d.id, data: d.data() }))),
          });
        },
        () => {
          setFields({ state: 'error' });
        },
      );
    } catch {
      setFields({ state: 'error' });
    }
    return () => unsubscribe?.();
  }, [companyId]);
  return fields;
}
