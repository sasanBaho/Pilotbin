import { auth } from './admin';

/**
 * Whether the sign-in account still exists in Firebase Auth (D-177 slice 5): one Auth Admin
 * lookup. A missing account is false; any other failure is thrown, so a caller about to create a
 * profile fails instead of creating one on doubt. Used only where a profile would be created
 * (ensureProfile, createCompany), never for an existing profile.
 */
export async function accountExists(uid: string): Promise<boolean> {
  try {
    await auth().getUser(uid);
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'auth/user-not-found') return false;
    throw error;
  }
}
