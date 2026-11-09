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

/** The Terms and Privacy version being agreed to now (D-171); stamped with the server time. */
export interface TermsAgreement {
  termsVersion: string;
}

function agreement(terms: TermsAgreement | undefined) {
  return terms === undefined
    ? {}
    : { termsVersion: terms.termsVersion, termsAcceptedAt: FieldValue.serverTimestamp() };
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
    termsVersion: typeof data['termsVersion'] === 'string' ? data['termsVersion'] : null,
  };
}

export function createProfile(
  tx: Transaction,
  ref: DocumentReference,
  profile: NewProfile,
  terms?: TermsAgreement,
): void {
  tx.create(ref, {
    ...profile,
    ...agreement(terms),
    companiesCreatedCount: 0,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

/**
 * Touches only the given mirror fields (and the agreement, when given); never displayName,
 * locale, lastCompanyId, or counters.
 */
export function updateMirror(
  tx: Transaction,
  ref: DocumentReference,
  changes: Partial<ProfileMirror>,
  terms?: TermsAgreement,
): void {
  tx.update(ref, { ...changes, ...agreement(terms), updatedAt: FieldValue.serverTimestamp() });
}
