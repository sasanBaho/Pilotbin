import { createHash } from 'node:crypto';

import { nameKey, uniqGuardDocSchema, type ErrorCode, type GuardKind } from '@pilotbin/shared';
import { FieldValue, type Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from './company-context';
import { AppError } from './errors';
import { companyCollection, type CompanySubcollection } from './repo';

/**
 * Uniqueness guards (DATABASE_SCHEMA §3.8, D-072): `companies/{cid}/uniq/{kind}_{sha256(key)}`
 * holds a name (category, supplier, location) or an item SKU for one entry, inside the same
 * transaction that writes the entry. No query-then-write race: two transactions creating the
 * same guard conflict, and the retry sees the winner. An archived entry keeps its guard, so its
 * name stays taken; a guard is released only when its own entry renames (or clears) the name.
 */
const HOLDERS: Record<GuardKind, CompanySubcollection> = {
  category: 'categories',
  supplier: 'suppliers',
  location: 'locations',
  sku: 'items',
};

const TAKEN: Record<GuardKind, { active: ErrorCode; archived: ErrorCode }> = {
  category: { active: 'NAME_TAKEN', archived: 'NAME_TAKEN_ARCHIVED' },
  supplier: { active: 'NAME_TAKEN', archived: 'NAME_TAKEN_ARCHIVED' },
  location: { active: 'NAME_TAKEN', archived: 'NAME_TAKEN_ARCHIVED' },
  sku: { active: 'SKU_TAKEN', archived: 'SKU_TAKEN_ARCHIVED' },
};

/** `{kind}_{sha256(key)}`: the key itself (a name) never appears in a document ID. */
export function guardId(kind: GuardKind, name: string): string {
  return `${kind}_${createHash('sha256').update(nameKey(name), 'utf8').digest('hex')}`;
}

export interface UniqueChange {
  kind: GuardKind;
  /** The entry that holds (or will hold) the name. */
  refId: string;
  /** The entry's current name or SKU; null when it has none (a new entry, an item without SKU). */
  previous: string | null;
  /** The name or SKU it should have; null to clear it (an item's SKU only). */
  next: string | null;
}

/**
 * Reads the guards (and, on a conflict, the holder) inside `tx`, refuses a name taken by another
 * entry, and returns the writes to queue once every other read of the transaction is done
 * (Firestore requires all reads before writes). Same key before and after (e.g. "Box" → "box"):
 * nothing to do.
 */
export async function reserveUnique(
  tx: Transaction,
  context: CompanyContext,
  change: UniqueChange,
): Promise<() => void> {
  const previousKey = change.previous === null ? null : nameKey(change.previous);
  const nextKey = change.next === null ? null : nameKey(change.next);
  if (previousKey === nextKey) return () => undefined;
  const guards = companyCollection(context, 'uniq');

  let create: (() => void) | null = null;
  if (change.next !== null) {
    const ref = guards.doc(guardId(change.kind, change.next));
    const snapshot = await tx.get(ref);
    if (snapshot.exists) {
      const guard = uniqGuardDocSchema.safeParse(snapshot.data());
      if (!guard.success) throw new AppError('INTERNAL', 'guard_unreadable');
      if (guard.data.refId !== change.refId) {
        const holder = await tx.get(
          companyCollection(context, HOLDERS[change.kind]).doc(guard.data.refId),
        );
        // A guard whose entry is gone still holds the name: fail closed.
        const codes = TAKEN[change.kind];
        throw new AppError(holder.get('status') === 'archived' ? codes.archived : codes.active);
      }
    } else {
      create = () => {
        tx.create(ref, {
          kind: change.kind,
          refId: change.refId,
          createdAt: FieldValue.serverTimestamp(),
        });
      };
    }
  }

  let release: (() => void) | null = null;
  if (change.previous !== null) {
    const ref = guards.doc(guardId(change.kind, change.previous));
    const snapshot = await tx.get(ref);
    // Only the entry's own guard is released; anything else is left alone.
    if (snapshot.exists && snapshot.get('refId') === change.refId) {
      release = () => {
        tx.delete(ref);
      };
    }
  }

  return () => {
    create?.();
    release?.();
  };
}
