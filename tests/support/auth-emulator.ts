import { emulators, PROJECT_ID } from './emulators';

const AUTH = `http://${emulators.auth.host}:${String(emulators.auth.port)}`;
const IDENTITY = `${AUTH}/identitytoolkit.googleapis.com/v1`;
// The Auth emulator accepts any API key and treats `Bearer owner` as an admin credential.
const KEY = 'key=emulator';
const OWNER = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };

export interface TestUser {
  uid: string;
  email: string;
  password: string;
  idToken: string;
}

async function post<T>(url: string, body: unknown, headers: Record<string, string>): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Auth emulator ${url} → ${String(res.status)} ${await res.text()}`);
  return (await res.json()) as T;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** Synthetic users only (TEST_STRATEGY §12). */
export async function createUser(email: string, displayName?: string): Promise<TestUser> {
  const password = 'correct-horse-battery';
  const signUp = await post<{ localId: string; idToken: string }>(
    `${IDENTITY}/accounts:signUp?${KEY}`,
    { email, password, returnSecureToken: true },
    JSON_HEADERS,
  );
  if (displayName !== undefined) {
    await post(
      `${IDENTITY}/accounts:update?${KEY}`,
      { idToken: signUp.idToken, displayName },
      JSON_HEADERS,
    );
  }
  return signIn({ uid: signUp.localId, email, password, idToken: signUp.idToken });
}

/** Fresh ID token (claims such as email_verified and name reflect the current account). */
export async function signIn(user: TestUser): Promise<TestUser> {
  const res = await post<{ idToken: string }>(
    `${IDENTITY}/accounts:signInWithPassword?${KEY}`,
    { email: user.email, password: user.password, returnSecureToken: true },
    JSON_HEADERS,
  );
  return { ...user, idToken: res.idToken };
}

export async function markEmailVerified(user: TestUser): Promise<TestUser> {
  await post(
    `${IDENTITY}/projects/${PROJECT_ID}/accounts:update`,
    { localId: user.uid, emailVerified: true },
    OWNER,
  );
  return signIn(user);
}

/**
 * Puts arbitrary custom claims into the user's future ID tokens (as an attacker who could mint
 * their own claims would), then returns a fresh token carrying them.
 */
export async function setCustomClaims(
  user: TestUser,
  claims: Record<string, unknown>,
): Promise<TestUser> {
  await post(
    `${IDENTITY}/projects/${PROJECT_ID}/accounts:update`,
    { localId: user.uid, customAttributes: JSON.stringify(claims) },
    OWNER,
  );
  return signIn(user);
}

/**
 * Deletes the account as an admin would (the operator's delete-user, D-177). The user's last ID
 * token stays usable against the emulators, as a real one stays valid for up to an hour.
 */
export async function deleteAccount(user: TestUser): Promise<void> {
  await post(`${IDENTITY}/projects/${PROJECT_ID}/accounts:delete`, { localId: user.uid }, OWNER);
}

export async function clearAuth(): Promise<void> {
  await fetch(`${AUTH}/emulator/v1/projects/${PROJECT_ID}/accounts`, {
    method: 'DELETE',
    headers: OWNER,
  });
}

/** Changes the account's email (kept verified), as a user changing address would; same uid. */
export async function changeEmail(user: TestUser, email: string): Promise<TestUser> {
  await post(
    `${IDENTITY}/projects/${PROJECT_ID}/accounts:update`,
    { localId: user.uid, email, emailVerified: true },
    OWNER,
  );
  return signIn({ ...user, email });
}

/**
 * The same user's token with some claims changed, e.g. an old `auth_time` (D-064). Only the
 * Functions emulator accepts it: it decodes ID tokens without verifying signatures (D-044).
 * The cloud rejects such tokens (CLOUD_DEV_RUNBOOK check 1).
 */
export function withTokenClaims(user: TestUser, claims: Record<string, unknown>): TestUser {
  const [header, payload, signature] = user.idToken.split('.');
  if (header === undefined || payload === undefined) throw new Error('Malformed ID token');
  const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as object;
  const changed = Buffer.from(JSON.stringify({ ...decoded, ...claims }), 'utf8').toString(
    'base64url',
  );
  return { ...user, idToken: [header, changed, signature ?? ''].join('.') };
}

/** A token whose last sign-in was `minutesAgo` minutes ago. */
export function signedInMinutesAgo(user: TestUser, minutesAgo: number): TestUser {
  return withTokenClaims(user, { auth_time: Math.floor(Date.now() / 1000) - minutesAgo * 60 });
}
