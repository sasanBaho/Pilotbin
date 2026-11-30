import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { itemDocSchema, nameKey, nameWords } from '@pilotbin/shared';
import { doc, Timestamp, writeBatch } from 'firebase/firestore';

/** A valid item document (itemDocSchema) with the fields a list test varies. */
export function itemDoc(fields: {
  name: string;
  sku?: string;
  status?: 'active' | 'archived';
  categoryId?: string | null;
  supplierId?: string | null;
  locationId?: string | null;
  quantity?: number;
  minQuantity?: number | null;
  updatedAtMs?: number;
}) {
  const quantity = fields.quantity ?? 10;
  const minQuantity = fields.minQuantity ?? null;
  const at = Timestamp.fromMillis(fields.updatedAtMs ?? Date.UTC(2026, 9, 1));
  return itemDocSchema.parse({
    name: fields.name,
    nameLower: nameKey(fields.name),
    nameWords: nameWords(fields.name),
    ...(fields.sku === undefined ? {} : { sku: fields.sku, skuLower: nameKey(fields.sku) }),
    categoryId: fields.categoryId ?? null,
    supplierId: fields.supplierId ?? null,
    locationId: fields.locationId ?? null,
    custom: {},
    unit: 'each',
    precision: 0,
    quantity,
    minQuantity,
    lowStock: minQuantity !== null && quantity <= minQuantity,
    status: fields.status ?? 'active',
    procurement: { state: 'none' },
    createdAt: at,
    createdBy: 'seedUser0001',
    createdByName: 'Seed',
    updatedAt: at,
    updatedBy: 'seedUser0001',
    version: 1,
  });
}

/** Writes items directly (rules off), in batches; returns their IDs in order. */
export async function seedItems(
  env: RulesTestEnvironment,
  companyId: string,
  items: Array<Parameters<typeof itemDoc>[0] & { id: string }>,
): Promise<void> {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    for (let start = 0; start < items.length; start += 400) {
      const batch = writeBatch(db);
      for (const { id, ...fields } of items.slice(start, start + 400)) {
        batch.set(doc(db, `companies/${companyId}/items/${id}`), itemDoc(fields));
      }
      await batch.commit();
    }
  });
}

/** A 20-character item ID from a short label. */
export const itemId = (label: string) =>
  label
    .replace(/[^A-Za-z0-9]/g, '')
    .padEnd(20, '0')
    .slice(0, 20);
