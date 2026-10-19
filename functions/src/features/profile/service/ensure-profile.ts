import { initialDisplayName, type EnsureProfileResult } from '@pilotbin/shared';

import { db } from '../../../core/admin';
import type { AuthContext } from '../../../core/callable';
import { AppError } from '../../../core/errors';
import {
  createProfile,
  readMirror,
  updateMirror,
  userRef,
  type ProfileMirror,
} from '../repo/users-repo';

/**
 * Idempotent: the first call creates users/{uid}; later calls only refresh the server-owned
 * email mirrors from the verified token. Runs in a transaction so concurrent first calls
 * create exactly one profile (the losers retry and see it).
 */
export async function ensureProfile(auth: AuthContext): Promise<EnsureProfileResult> {
  if (auth.email === null) throw new AppError('EMAIL_REQUIRED');
  const mirror: ProfileMirror = { email: auth.email, emailVerified: auth.emailVerified };
  const ref = userRef(auth.uid);

  const status = await db().runTransaction(async (tx) => {
    const current = await readMirror(tx, ref);
    if (!current.exists) {
      createProfile(tx, ref, {
        ...mirror,
        displayName: initialDisplayName(auth.name, mirror.email),
      });
      return 'created' as const;
    }
    const changes: Partial<ProfileMirror> = {};
    if (current.email !== mirror.email) changes.email = mirror.email;
    if (current.emailVerified !== mirror.emailVerified)
      changes.emailVerified = mirror.emailVerified;
    if (Object.keys(changes).length === 0) return 'unchanged' as const;
    updateMirror(tx, ref, changes);
    return 'updated' as const;
  });

  return { status, emailVerified: mirror.emailVerified };
}
