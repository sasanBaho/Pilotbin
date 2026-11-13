import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { TERMS_VERSION, userDocSchema } from '@pilotbin/shared';
import { doc, getDoc, setDoc, Timestamp, updateDoc, type DocumentData } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  clearAuth,
  createUser,
  deleteAccount,
  markEmailVerified,
  type TestUser,
} from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { RACE_TIMEOUT_MS } from '../support/timeouts';

let env: RulesTestEnvironment;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await clearAuth();
  // Every signed-in call passes the per-user rate limiter, which reads platformConfig (D-066).
  await seedConfig(env);
});

/** Reads/writes as an admin (rules bypassed), like the server does. */
async function profile(uid: string): Promise<DocumentData | undefined> {
  let data: DocumentData | undefined;
  await env.withSecurityRulesDisabled(async (ctx) => {
    data = (await getDoc(doc(ctx.firestore(), `users/${uid}`))).data();
  });
  return data;
}

async function adminWrite(uid: string, fields: DocumentData, merge = true): Promise<void> {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const ref = doc(ctx.firestore(), `users/${uid}`);
    await (merge ? updateDoc(ref, fields) : setDoc(ref, fields));
  });
}

const ensure = (user: TestUser, data: unknown = {}) => call('ensureProfile', data, user.idToken);

describe('ensureProfile — standard battery (account class, not company-scoped)', () => {
  it('rejects a call without a token', async () => {
    const res = await call('ensureProfile', {});
    expect(res.status).toBe(401);
    expect(res.body.error).toEqual({ status: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' });
  });

  // The Functions emulator decodes ID tokens WITHOUT verifying signatures (skipTokenVerification),
  // so forged-token rejection cannot be tested here; it is a cloud smoke check (D-044). What the
  // emulator can show: a token that decodes to no uid is treated as unauthenticated.
  it('treats a junk token (no uid) as unauthenticated', async () => {
    const res = await call('ensureProfile', {}, 'not-a-real-token');
    expect(res.body.error).toEqual({ status: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' });
    expect(res.body.result).toBeUndefined();
  });

  it('rejects client-supplied fields and writes nothing', async () => {
    const ada = await createUser('ada@example.com', 'Ada Lovelace');
    for (const data of [
      { uid: 'mallory' },
      { emailVerified: true },
      { companiesCreatedCount: 99 },
      { termsVersion: TERMS_VERSION },
      { termsAcceptedAt: '2026-11-09T00:00:00Z' },
      { acceptTermsVersion: '2020-01-01' },
    ]) {
      const res = await ensure(ada, data);
      expect(res.body.error).toEqual({ status: 'INVALID_ARGUMENT', message: 'INVALID_INPUT' });
    }
    expect(await profile(ada.uid)).toBeUndefined();
  });
});

describe('ensureProfile — behavior', () => {
  it('creates the profile from the verified token only', async () => {
    const ada = await createUser('Ada@Example.com', 'Ada Lovelace');
    const res = await ensure(ada);
    expect(res.body.result).toEqual({
      status: 'created',
      emailVerified: false,
      termsVersion: null,
    });

    const data = await profile(ada.uid);
    expect(data).toMatchObject({
      email: 'ada@example.com',
      emailVerified: false,
      displayName: 'Ada Lovelace',
      companiesCreatedCount: 0,
    });
    expect(data?.['createdAt']).toBeInstanceOf(Timestamp);
    expect(data?.['updatedAt']).toBeInstanceOf(Timestamp);
    expect(Object.keys(data ?? {}).sort()).toEqual([
      'companiesCreatedCount',
      'createdAt',
      'displayName',
      'email',
      'emailVerified',
      'updatedAt',
    ]);
    // The stored document satisfies the shared schema (DATABASE_SCHEMA §3.1, task 3).
    expect(userDocSchema.safeParse(data).success).toBe(true);
  });

  it('falls back to the email local part when the account has no display name', async () => {
    const grace = await createUser('grace@example.com');
    await ensure(grace);
    expect((await profile(grace.uid))?.['displayName']).toBe('grace');
  });

  it('is idempotent: a repeat call changes nothing', async () => {
    const ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada);
    const before = await profile(ada.uid);
    const res = await ensure(ada);
    expect(res.body.result).toEqual({
      status: 'unchanged',
      emailVerified: false,
      termsVersion: null,
    });
    expect(await profile(ada.uid)).toEqual(before);
  });

  it('refreshes the emailVerified mirror after verification', async () => {
    let ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada);
    ada = await markEmailVerified(ada);
    const res = await ensure(ada);
    expect(res.body.result).toEqual({ status: 'updated', emailVerified: true, termsVersion: null });
    expect((await profile(ada.uid))?.['emailVerified']).toBe(true);
  });

  it('never overwrites user-editable fields or server counters', async () => {
    const ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada);
    await adminWrite(ada.uid, {
      displayName: 'Countess',
      locale: 'en-CA',
      lastCompanyId: '0123456789abcdef0123456789abcdef',
      companiesCreatedCount: 3,
      email: 'stale@example.com', // corrupted mirror gets repaired
    });
    const res = await ensure(ada);
    expect(res.body.result).toMatchObject({ status: 'updated' });
    const after = await profile(ada.uid);
    expect(after).toMatchObject({
      email: 'ada@example.com',
      displayName: 'Countess',
      locale: 'en-CA',
      lastCompanyId: '0123456789abcdef0123456789abcdef',
      companiesCreatedCount: 3,
    });
    expect(userDocSchema.safeParse(after).success).toBe(true);
  });

  it(
    'creates exactly one profile under concurrent first calls',
    async () => {
      const ada = await createUser('ada@example.com', 'Ada');
      const results = await Promise.all(Array.from({ length: 10 }, () => ensure(ada)));
      const statuses = results.map(
        (r) => (r.body.result as { status: string } | undefined)?.status,
      );
      expect(statuses.filter((s) => s === 'created')).toHaveLength(1);
      expect(statuses.filter((s) => s === 'unchanged')).toHaveLength(9);
      expect((await profile(ada.uid))?.['companiesCreatedCount']).toBe(0);
    },
    RACE_TIMEOUT_MS,
  );
});

// D-171: agreeing to the Terms and Privacy policy, recorded by the server only.
describe('ensureProfile — agreeing to the Terms and Privacy policy', () => {
  it('records the version in force and the server time, with the new profile', async () => {
    const ada = await createUser('ada@example.com', 'Ada');
    const res = await ensure(ada, { acceptTermsVersion: TERMS_VERSION });
    expect(res.body.result).toEqual({
      status: 'created',
      emailVerified: false,
      termsVersion: TERMS_VERSION,
    });
    const data = await profile(ada.uid);
    expect(data?.['termsVersion']).toBe(TERMS_VERSION);
    expect(data?.['termsAcceptedAt']).toBeInstanceOf(Timestamp);
    expect(userDocSchema.safeParse(data).success).toBe(true);
  });

  it('records it on an existing profile (Google sign-ins, invitees, older accounts)', async () => {
    const ada = await markEmailVerified(await createUser('ada@example.com', 'Ada'));
    await ensure(ada);
    expect((await profile(ada.uid))?.['termsVersion']).toBeUndefined();
    const res = await ensure(ada, { acceptTermsVersion: TERMS_VERSION });
    expect(res.body.result).toEqual({
      status: 'updated',
      emailVerified: true,
      termsVersion: TERMS_VERSION,
    });
    expect((await profile(ada.uid))?.['termsAcceptedAt']).toBeInstanceOf(Timestamp);
  });

  it('agreeing again to the same version keeps the first time on record', async () => {
    const ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada, { acceptTermsVersion: TERMS_VERSION });
    const before = await profile(ada.uid);
    const res = await ensure(ada, { acceptTermsVersion: TERMS_VERSION });
    expect(res.body.result).toMatchObject({ status: 'unchanged', termsVersion: TERMS_VERSION });
    expect(await profile(ada.uid)).toEqual(before);
  });

  it('an older version on record is replaced, with a new time (a version bump)', async () => {
    const ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada);
    const old = Timestamp.fromMillis(1_000);
    await adminWrite(ada.uid, { termsVersion: '2020-01-01', termsAcceptedAt: old });
    expect((await ensure(ada)).body.result).toMatchObject({ termsVersion: '2020-01-01' });
    const res = await ensure(ada, { acceptTermsVersion: TERMS_VERSION });
    expect(res.body.result).toMatchObject({ status: 'updated', termsVersion: TERMS_VERSION });
    const data = await profile(ada.uid);
    expect(data?.['termsVersion']).toBe(TERMS_VERSION);
    expect((data?.['termsAcceptedAt'] as Timestamp).toMillis()).toBeGreaterThan(old.toMillis());
  });

  it('refuses any version but the one in force, and writes nothing', async () => {
    const ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada);
    const before = await profile(ada.uid);
    for (const acceptTermsVersion of ['2026-11-08', 'latest', '']) {
      const res = await ensure(ada, { acceptTermsVersion });
      expect(res.body.error).toEqual({ status: 'INVALID_ARGUMENT', message: 'INVALID_INPUT' });
    }
    expect(await profile(ada.uid)).toEqual(before);
  });

  // D-190: how they agreed, with the version and the time.
  it('records how they agreed: sign-up on a new profile, the screen on an existing one', async () => {
    const ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada, { acceptTermsVersion: TERMS_VERSION, acceptedVia: 'signup' });
    const created = await profile(ada.uid);
    expect(created?.['termsAcceptedVia']).toBe('signup');
    expect(userDocSchema.safeParse(created).success).toBe(true);

    const bea = await markEmailVerified(await createUser('bea@example.com', 'Bea'));
    await ensure(bea);
    await ensure(bea, { acceptTermsVersion: TERMS_VERSION, acceptedVia: 'screen' });
    expect((await profile(bea.uid))?.['termsAcceptedVia']).toBe('screen');
  });

  it('a new version agreed without a method (an older app) drops the old method; none alone', async () => {
    const ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada);
    await adminWrite(ada.uid, {
      termsVersion: '2020-01-01',
      termsAcceptedAt: Timestamp.fromMillis(1_000),
      termsAcceptedVia: 'signup',
    });
    await ensure(ada, { acceptTermsVersion: TERMS_VERSION });
    const data = await profile(ada.uid);
    expect(data?.['termsVersion']).toBe(TERMS_VERSION);
    expect(data).not.toHaveProperty('termsAcceptedVia');

    const res = await ensure(ada, { acceptedVia: 'screen' });
    expect(res.body.error).toEqual({ status: 'INVALID_ARGUMENT', message: 'INVALID_INPUT' });
  });

  it('a plain call never removes or changes the agreement', async () => {
    const ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada, { acceptTermsVersion: TERMS_VERSION });
    const before = await profile(ada.uid);
    await ensure(await markEmailVerified(ada));
    const after = await profile(ada.uid);
    expect(after?.['termsVersion']).toBe(TERMS_VERSION);
    expect(after?.['termsAcceptedAt']).toEqual(before?.['termsAcceptedAt']);
  });
});

describe('a deleted account (D-177 slice 5)', () => {
  it('a still-valid token of a deleted account cannot recreate the profile', async () => {
    const sam = await markEmailVerified(await createUser('sam@example.com', 'Sam'));
    await deleteAccount(sam);
    const res = await ensure(sam);
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ status: 'UNAUTHENTICATED' });
    expect(await profile(sam.uid)).toBeUndefined();
  });

  it('an existing profile is refreshed as before (no account check on that path)', async () => {
    const ada = await markEmailVerified(await createUser('ada@example.com', 'Ada'));
    expect((await ensure(ada)).body.result).toMatchObject({ status: 'created' });
    const again = await ensure(ada);
    expect(again.status).toBe(200);
    expect(again.body.result).toMatchObject({ status: 'unchanged', emailVerified: true });
  });

  it('a first sign-in of a live account still creates the profile', async () => {
    const bea = await markEmailVerified(await createUser('bea@example.com', 'Bea'));
    expect((await ensure(bea)).body.result).toMatchObject({ status: 'created' });
    expect(await profile(bea.uid)).toMatchObject({ email: 'bea@example.com' });
  });
});
