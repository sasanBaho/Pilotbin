import {
  companyDocSchema,
  customFieldDocSchema,
  itemCostDocSchema,
  itemDocSchema,
  MAX_CUSTOM_FIELDS,
  REFERENCE_COLLECTIONS,
  type FieldWithId,
  type ImportReference,
  type ItemDoc,
  type ReferenceKind,
  type Unit,
} from '@pilotbin/shared';

import { db } from '../../../core/admin';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection, companyDoc } from '../../../core/repo';

/** Firestore's `in` takes at most 30 values. */
export const IN_QUERY_MAX = 30;

const chunks = <T>(values: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, i) =>
    values.slice(i * size, i * size + size),
  );

export interface PreviewCompany {
  units: Unit[];
  allowNegativeStock: boolean;
}

/**
 * What a preview reads besides the file (D-133 §6, §12; D-144): the company's units and stock
 * setting, its custom fields, the items the rows can match (by SKU and by name, any status), their
 * unit costs, the references the rows name, and how many references of each kind exist. Plain
 * reads, outside any transaction: the preview writes nothing to items, and each matched item's
 * `version` and `quantity` are recorded for the commit to compare (§7).
 */
export interface PreviewReads {
  company(context: CompanyContext): Promise<PreviewCompany>;
  fields(context: CompanyContext): Promise<FieldWithId[]>;
  /** Items whose `skuLower` or `nameLower` is one of `keys`, any status. */
  items(
    context: CompanyContext,
    field: 'skuLower' | 'nameLower',
    keys: readonly string[],
  ): Promise<Array<{ id: string; item: ItemDoc }>>;
  /** Unit costs by item ID; an item with none is left out. */
  costs(context: CompanyContext, itemIds: readonly string[]): Promise<Map<string, number>>;
  references(
    context: CompanyContext,
    kind: ReferenceKind,
    keys: readonly string[],
  ): Promise<ImportReference[]>;
  /** Archived included: the 500 cap counts them all (D-073). */
  referenceCount(context: CompanyContext, kind: ReferenceKind): Promise<number>;
}

export const firestorePreviewReads: PreviewReads = {
  async company(context) {
    const parsed = companyDocSchema.safeParse((await companyDoc(context).get()).data());
    if (!parsed.success) throw new AppError('INTERNAL', 'company_unreadable');
    return {
      units: parsed.data.settings.units,
      allowNegativeStock: parsed.data.settings.allowNegativeStock,
    };
  },
  async fields(context) {
    const snapshot = await companyCollection(context, 'customFields')
      .limit(MAX_CUSTOM_FIELDS)
      .get();
    return snapshot.docs.map((doc) => {
      const parsed = customFieldDocSchema.safeParse(doc.data());
      if (!parsed.success) throw new AppError('INTERNAL', 'custom_field_unreadable');
      return { id: doc.id, field: parsed.data };
    });
  },
  async items(context, field, keys) {
    const pages = await Promise.all(
      chunks([...new Set(keys)], IN_QUERY_MAX).map((part) =>
        companyCollection(context, 'items').where(field, 'in', part).get(),
      ),
    );
    return pages.flatMap((page) =>
      page.docs.map((doc) => {
        const parsed = itemDocSchema.safeParse(doc.data());
        if (!parsed.success) throw new AppError('INTERNAL', 'item_unreadable');
        return { id: doc.id, item: parsed.data };
      }),
    );
  },
  async costs(context, itemIds) {
    const costs = new Map<string, number>();
    if (itemIds.length === 0) return costs;
    const refs = itemIds.map((id) => companyCollection(context, 'itemCosts').doc(id));
    for (const part of chunks(refs, 100)) {
      for (const snapshot of await db().getAll(...part)) {
        if (!snapshot.exists) continue;
        const parsed = itemCostDocSchema.safeParse(snapshot.data());
        if (!parsed.success) throw new AppError('INTERNAL', 'cost_unreadable');
        costs.set(snapshot.id, parsed.data.unitCostMinor);
      }
    }
    return costs;
  },
  async references(context, kind, keys) {
    const collection = companyCollection(context, REFERENCE_COLLECTIONS[kind]);
    const pages = await Promise.all(
      chunks([...new Set(keys)], IN_QUERY_MAX).map((part) =>
        collection.where('nameLower', 'in', part).get(),
      ),
    );
    return pages.flatMap((page) =>
      page.docs.map((doc) => ({
        id: doc.id,
        name: String(doc.get('name')),
        status: doc.get('status') === 'archived' ? ('archived' as const) : ('active' as const),
      })),
    );
  },
  async referenceCount(context, kind) {
    const snapshot = await companyCollection(context, REFERENCE_COLLECTIONS[kind]).count().get();
    return snapshot.data().count;
  },
};
