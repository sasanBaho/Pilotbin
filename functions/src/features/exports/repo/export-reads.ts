import {
  categoryDocSchema,
  companyDocSchema,
  customFieldDocSchema,
  itemCostDocSchema,
  itemDocSchema,
  locationDocSchema,
  supplierDocSchema,
  type CompanyDoc,
  type CustomFieldDoc,
  type ItemCostDoc,
  type ItemDoc,
} from '@pilotbin/shared';
import { FieldPath, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import type { z } from 'zod';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { companyCollection, companyDoc, type CompanySubcollection } from '../../../core/repo';

/** Documents per read (D-173): a page of items is well under a few MB. */
export const EXPORT_PAGE_SIZE = 1_000;

/**
 * Every document of one collection of the verified company, a page at a time by ID, each parsed.
 * A malformed one fails closed (INTERNAL), as everywhere else.
 */
async function readAll<S extends z.ZodType>(
  context: CompanyContext,
  name: CompanySubcollection,
  schema: S,
  checkTime: () => void,
): Promise<Array<{ id: string; data: z.output<S> }>> {
  const out: Array<{ id: string; data: z.output<S> }> = [];
  let after: QueryDocumentSnapshot | undefined;
  for (;;) {
    checkTime();
    let query = companyCollection(context, name)
      .orderBy(FieldPath.documentId())
      .limit(EXPORT_PAGE_SIZE);
    if (after !== undefined) query = query.startAfter(after);
    const snapshot = await query.get();
    for (const doc of snapshot.docs) {
      const parsed = schema.safeParse(doc.data());
      if (!parsed.success) throw new AppError('INTERNAL', `${name}_unreadable`);
      out.push({ id: doc.id, data: parsed.data });
    }
    if (snapshot.size < EXPORT_PAGE_SIZE) return out;
    after = snapshot.docs[snapshot.docs.length - 1];
  }
}

const nameOnly = (entries: ReadonlyArray<{ id: string; data: { name: string } }>) =>
  new Map(entries.map(({ id, data }) => [id, data.name]));

/** What an export reads (D-173), outside any transaction; reads are interfaces for the tests. */
export interface ExportReads {
  company(context: CompanyContext): Promise<CompanyDoc>;
  items(
    context: CompanyContext,
    checkTime: () => void,
  ): Promise<Array<{ id: string; data: ItemDoc }>>;
  costs(context: CompanyContext, checkTime: () => void): Promise<Map<string, ItemCostDoc>>;
  fields(
    context: CompanyContext,
    checkTime: () => void,
  ): Promise<Array<{ id: string; field: CustomFieldDoc }>>;
  references(
    context: CompanyContext,
    checkTime: () => void,
  ): Promise<{
    categories: Map<string, string>;
    suppliers: Map<string, string>;
    locations: Map<string, string>;
  }>;
}

export const firestoreExportReads: ExportReads = {
  async company(context) {
    const parsed = companyDocSchema.safeParse((await companyDoc(context).get()).data());
    if (!parsed.success) throw new AppError('INTERNAL', 'company_unreadable');
    return parsed.data;
  },
  items: (context, checkTime) => readAll(context, 'items', itemDocSchema, checkTime),
  async costs(context, checkTime) {
    const costs = await readAll(context, 'itemCosts', itemCostDocSchema, checkTime);
    return new Map(costs.map(({ id, data }) => [id, data]));
  },
  async fields(context, checkTime) {
    const fields = await readAll(context, 'customFields', customFieldDocSchema, checkTime);
    return fields.map(({ id, data }) => ({ id, field: data }));
  },
  async references(context, checkTime) {
    const [categories, suppliers, locations] = await Promise.all([
      readAll(context, 'categories', categoryDocSchema, checkTime),
      readAll(context, 'suppliers', supplierDocSchema, checkTime),
      readAll(context, 'locations', locationDocSchema, checkTime),
    ]);
    return {
      categories: nameOnly(categories),
      suppliers: nameOnly(suppliers),
      locations: nameOnly(locations),
    };
  },
};
