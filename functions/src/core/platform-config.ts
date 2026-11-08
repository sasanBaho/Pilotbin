import { parsePlatformConfigData, type PlatformConfigDoc } from '@pilotbin/shared';
import type { DocumentReference, DocumentSnapshot, Transaction } from 'firebase-admin/firestore';

import { db } from './admin';
import { AppError } from './errors';

export function platformConfigRef(): DocumentReference {
  return db().doc('platformConfig/global');
}

/**
 * platformConfig/global, validated; missing or malformed fails closed (D-031). An unknown field
 * or a non-boolean feature flag is ignored, never fatal (D-169).
 */
export function parsePlatformConfig(snapshot: DocumentSnapshot | undefined): PlatformConfigDoc {
  const parsed = parsePlatformConfigData(snapshot?.exists === true ? snapshot.data() : undefined);
  if (!parsed.success) throw new AppError('INTERNAL', 'platform_config_unavailable');
  return parsed.data;
}

export async function readPlatformConfigInTransaction(tx: Transaction): Promise<PlatformConfigDoc> {
  return parsePlatformConfig(await tx.get(platformConfigRef()));
}
