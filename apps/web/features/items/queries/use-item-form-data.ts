'use client';

import {
  companyDocSchema,
  customFieldDocSchema,
  employeeSwitches,
  itemDocSchema,
  MAX_CUSTOM_FIELDS,
  type CompanyId,
  type EmployeeSwitches,
  type FieldWithId,
  type ItemDoc,
  type Unit,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, limit, query } from 'firebase/firestore';
import { useCallback, useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export type FormData =
  | { state: 'loading' }
  | { state: 'missing' }
  | { state: 'error' }
  | {
      state: 'ready';
      units: Unit[];
      /** What the company lets employees do (D-135), over the defaults. */
      switches: EmployeeSwitches;
      /** Active fields, in form order: the ones the form shows (D-074). */
      fields: FieldWithId[];
      /** Editing: the stored item. */
      item?: ItemDoc;
    };

const byOrder = (a: FieldWithId, b: FieldWithId) =>
  a.field.order - b.field.order || a.field.label.localeCompare(b.field.label);

/**
 * What the item form needs, read once (D-080): the company's units, its custom fields (at most
 * 100), and, when editing, the item. 2–3 one-time reads plus the fields.
 */
export function useItemFormData(companyId: CompanyId, itemId?: string | null) {
  const [data, setData] = useState<FormData>({ state: 'loading' });
  const load = useCallback(() => {
    const editing = itemId !== undefined;
    if (editing && (itemId === null || !/^[A-Za-z0-9]{20}$/.test(itemId))) {
      setData({ state: 'missing' });
      return;
    }
    setData({ state: 'loading' });
    const db = getDb();
    Promise.all([
      getDoc(doc(db, 'companies', companyId)),
      getDocs(
        query(collection(db, 'companies', companyId, 'customFields'), limit(MAX_CUSTOM_FIELDS)),
      ),
      editing ? getDoc(doc(db, 'companies', companyId, 'items', itemId)) : null,
    ]).then(
      ([company, fieldDocs, itemDoc]) => {
        const parsed = companyDocSchema.safeParse(company.data());
        if (!parsed.success) {
          setData({ state: 'error' });
          return;
        }
        const switches = employeeSwitches(parsed.data.settings);
        const fields = fieldDocs.docs
          .flatMap((d) => {
            const field = customFieldDocSchema.safeParse(d.data());
            return field.success && field.data.status === 'active'
              ? [{ id: d.id, field: field.data }]
              : [];
          })
          .sort(byOrder);
        if (itemDoc === null) {
          setData({ state: 'ready', units: parsed.data.settings.units, switches, fields });
          return;
        }
        const item = itemDocSchema.safeParse(itemDoc.data());
        if (!itemDoc.exists() || !item.success) {
          setData({ state: 'missing' });
          return;
        }
        setData({
          state: 'ready',
          units: parsed.data.settings.units,
          switches,
          fields,
          item: item.data,
        });
      },
      () => {
        setData({ state: 'error' });
      },
    );
  }, [companyId, itemId]);
  useEffect(load, [load]);
  /**
   * A field a manager just created from this form (D-115): read once and added in place, so the
   * form checks and sends its value; the draft is kept (no reload).
   */
  const addField = useCallback(
    async (id: string): Promise<FieldWithId | null> => {
      const snapshot = await getDoc(doc(getDb(), 'companies', companyId, 'customFields', id));
      const field = customFieldDocSchema.safeParse(snapshot.data());
      if (!snapshot.exists() || !field.success) return null;
      const entry = { id, field: field.data };
      setData((current) =>
        current.state === 'ready' && !current.fields.some((f) => f.id === id)
          ? { ...current, fields: [...current.fields, entry].sort(byOrder) }
          : current,
      );
      return entry;
    },
    [companyId],
  );
  return { data, reload: load, addField };
}
