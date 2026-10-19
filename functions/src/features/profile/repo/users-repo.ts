import { FieldValue, type DocumentReference, type Transaction } from 'firebase-admin/firestore';

import { db } from '../../../core/admin';

/** Server-owned mirror fields of users/{uid} that ensureProfile maintains. */
export interface ProfileMirror {
  email: string;
  emailVerified: boolean;
}

export interface NewProfile extends ProfileMirror {
  displayName: string;
}

export function userRef(uid: string): DocumentReference {
  return db().doc(`users/${uid}`);
}

/** Reads only the mirror fields; anything malformed reads as null so it gets rewritten. */
export async function readMirror(tx: Transaction, ref: DocumentReference) {
  const snapshot = await tx.get(ref);
  if (!snapshot.exists) return { exists: false as const };
  const data = snapshot.data() ?? {};
  return {
    exists: true as const,
    email: typeof data['email'] === 'string' ? data['email'] : null,
    emailVerified: typeof data['emailVerified'] === 'boolean' ? data['emailVerified'] : null,
  };
}

export function createProfile(tx: Transaction, ref: DocumentReference, profile: NewProfile): void {
  tx.create(ref, {
    ...profile,
    companiesCreatedCount: 0,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

/** Touches only the given mirror fields; never displayName, locale, lastCompanyId, or counters. */
export function updateMirror(
  tx: Transaction,
  ref: DocumentReference,
  changes: Partial<ProfileMirror>,
): void {
  tx.update(ref, { ...changes, updatedAt: FieldValue.serverTimestamp() });
}
