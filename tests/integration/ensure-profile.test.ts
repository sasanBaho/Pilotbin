import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { userDocSchema } from '@pilotbin/shared';
import { doc, getDoc, setDoc, Timestamp, updateDoc, type DocumentData } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { clearAuth, createUser, markEmailVerified, type TestUser } from '../support/auth-emulator';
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
    expect(res.body.result).toEqual({ status: 'created', emailVerified: false });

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
    expect(res.body.result).toEqual({ status: 'unchanged', emailVerified: false });
    expect(await profile(ada.uid)).toEqual(before);
  });

  it('refreshes the emailVerified mirror after verification', async () => {
    let ada = await createUser('ada@example.com', 'Ada');
    await ensure(ada);
    ada = await markEmailVerified(ada);
    const res = await ensure(ada);
    expect(res.body.result).toEqual({ status: 'updated', emailVerified: true });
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
