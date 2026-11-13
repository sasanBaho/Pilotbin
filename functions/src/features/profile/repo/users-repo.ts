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

/**
 * The Terms and Privacy version being agreed to now (D-171), stamped with the server time, and
 * how (D-190). Without `via` (an app from before D-190) an earlier method is removed, so the
 * method on record always belongs to the version on record.
 */
export interface TermsAgreement {
  termsVersion: string;
  via?: 'signup' | 'screen';
}

function agreement(terms: TermsAgreement | undefined, write: 'create' | 'update') {
  if (terms === undefined) return {};
  const via =
    terms.via !== undefined
      ? { termsAcceptedVia: terms.via }
      : // A create has nothing to remove (and can't carry a delete).
        write === 'update'
        ? { termsAcceptedVia: FieldValue.delete() }
        : {};
  return {
    termsVersion: terms.termsVersion,
    termsAcceptedAt: FieldValue.serverTimestamp(),
    ...via,
  };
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
    ...agreement(terms, 'create'),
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
  tx.update(ref, {
    ...changes,
    ...agreement(terms, 'update'),
    updatedAt: FieldValue.serverTimestamp(),
  });
}
