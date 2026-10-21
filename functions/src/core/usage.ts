import { usageDocSchema, type UsageDoc } from '@pilotbin/shared';
import type { DocumentReference, Transaction } from 'firebase-admin/firestore';

import type { CompanyContext } from './company-context';
import { AppError } from './errors';
import { companyCollection } from './repo';

/** companies/{cid}/meta/usage (DATABASE_SCHEMA §3.6, D-067). */
export function usageRef(context: CompanyContext): DocumentReference {
  return companyCollection(context, 'meta').doc('usage');
}

/** The counters a new company starts with: its founding manager, nothing else. */
export const INITIAL_USAGE: UsageDoc = {
  activeMemberCount: 1,
  pendingInviteCount: 0,
  itemCount: 0,
  storageBytes: 0,
};

/**
 * Reads the usage counters inside the caller's transaction. A missing or malformed document
 * fails closed (INTERNAL): createCompany creates it, and existing companies get it from the
 * backfill script (scripts/operator/backfill-usage.mjs); it is never computed on the fly.
 */
export async function readUsageInTransaction(
  tx: Transaction,
  context: CompanyContext,
): Promise<UsageDoc> {
  const snapshot = await tx.get(usageRef(context));
  const parsed = usageDocSchema.safeParse(snapshot.exists ? snapshot.data() : undefined);
  if (!parsed.success) throw new AppError('INTERNAL', 'usage_unavailable');
  return parsed.data;
}

/** Writes the whole counter document, validated; a negative count is a bug and fails. */
export function writeUsage(tx: Transaction, context: CompanyContext, usage: UsageDoc): void {
  const parsed = usageDocSchema.safeParse(usage);
  if (!parsed.success) throw new AppError('INTERNAL', 'usage_invalid');
  tx.set(usageRef(context), parsed.data);
}
