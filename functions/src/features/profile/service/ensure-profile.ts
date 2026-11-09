import {
  initialDisplayName,
  type EnsureProfileInput,
  type EnsureProfileResult,
} from '@pilotbin/shared';

import { db } from '../../../core/admin';
import type { AuthContext } from '../../../core/callable';
import { AppError } from '../../../core/errors';
import {
  createProfile,
  readMirror,
  updateMirror,
  userRef,
  type ProfileMirror,
  type TermsAgreement,
} from '../repo/users-repo';

/**
 * Idempotent: the first call creates users/{uid}; later calls only refresh the server-owned
 * email mirrors from the verified token. Runs in a transaction so concurrent first calls
 * create exactly one profile (the losers retry and see it).
 *
 * With `acceptTermsVersion` (only ever the version in force, by the input schema) it also records
 * the agreement and its server time (D-171). Agreeing again to the version already recorded
 * changes nothing, so the first time stays the one on record.
 */
export async function ensureProfile(
  auth: AuthContext,
  input: EnsureProfileInput = {},
): Promise<EnsureProfileResult> {
  if (auth.email === null) throw new AppError('EMAIL_REQUIRED');
  const mirror: ProfileMirror = { email: auth.email, emailVerified: auth.emailVerified };
  const ref = userRef(auth.uid);
  const accepting = input.acceptTermsVersion;

  const outcome = await db().runTransaction(async (tx) => {
    const current = await readMirror(tx, ref);
    const terms: TermsAgreement | undefined =
      accepting === undefined || (current.exists && current.termsVersion === accepting)
        ? undefined
        : { termsVersion: accepting };
    if (!current.exists) {
      createProfile(
        tx,
        ref,
        { ...mirror, displayName: initialDisplayName(auth.name, mirror.email) },
        terms,
      );
      return { status: 'created' as const, termsVersion: accepting ?? null };
    }
    const changes: Partial<ProfileMirror> = {};
    if (current.email !== mirror.email) changes.email = mirror.email;
    if (current.emailVerified !== mirror.emailVerified)
      changes.emailVerified = mirror.emailVerified;
    const termsVersion = terms?.termsVersion ?? current.termsVersion;
    if (Object.keys(changes).length === 0 && terms === undefined) {
      return { status: 'unchanged' as const, termsVersion };
    }
    updateMirror(tx, ref, changes, terms);
    return { status: 'updated' as const, termsVersion };
  });

  return { ...outcome, emailVerified: mirror.emailVerified };
}
