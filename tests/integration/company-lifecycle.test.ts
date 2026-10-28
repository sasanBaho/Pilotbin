import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { companyDocSchema } from '@pilotbin/shared';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  Timestamp,
  updateDoc,
  type DocumentData,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, createUser, markEmailVerified, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * Deactivating and reactivating a company (D-120) over the real callables: managers only, the
 * company read-only for everyone while deactivated, every active member's mirror updated, one
 * audit entry and one event each way, idempotent by state, refused while an operator has
 * suspended the company; a trial that ended meanwhile stays ended after reactivation.
 */
let env: RulesTestEnvironment;
let actors: Actors;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
});

async function read(path: string): Promise<DocumentData | undefined> {
  let data: DocumentData | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

async function list(path: string): Promise<Array<{ id: string; data: DocumentData }>> {
  let docs: Array<{ id: string; data: DocumentData }> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, data: d.data() }));
  });
  return docs;
}

const deactivate = (user: TestUser | undefined, companyId = COMPANY_A) =>
  call('deactivateCompany', { companyId }, user?.idToken);
const reactivate = (user: TestUser | undefined, companyId = COMPANY_A) =>
  call('reactivateCompany', { companyId }, user?.idToken);
const entitlement = (user: TestUser) =>
  call('getEntitlement', { companyId: COMPANY_A }, user.idToken);

const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
const DENIED = failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED');
const READ_ONLY = failure(400, 'FAILED_PRECONDITION', 'ENTITLEMENT_READ_ONLY');
const BLOCKED = failure(400, 'FAILED_PRECONDITION', 'ENTITLEMENT_BLOCKED');
const ok = (status: 'active' | 'deactivated', changed: boolean) => ({
  status: 200,
  body: { result: { status, changed } },
});
const mirrorStatus = async (user: TestUser, companyId = COMPANY_A) =>
  (await read(`users/${user.uid}/memberships/${companyId}`))?.['companyStatus'] as unknown;
const auditActions = async () =>
  (await list(`companies/${COMPANY_A}/auditLog`)).map((e) => e.data['action'] as string);
const events = async () => list(`companies/${COMPANY_A}/events`);

describe('deactivateCompany (D-120)', () => {
  it('a manager deactivates: status, who and when, read-only hint, mirrors, audit, event', async () => {
    expect(await deactivate(actors.alice)).toEqual(ok('deactivated', true));

    const company = companyDocSchema.parse(await read(`companies/${COMPANY_A}`));
    expect(company.status).toBe('deactivated');
    expect(company.deactivation?.by).toBe(actors.alice.uid);
    expect(company.deactivation?.byName).toBe('Alice Manager');
    expect(company.accessMode).toBe('read_only');
    expect(company.version).toBe(2);

    // Every active member's company list entry; the removed member's is left alone.
    expect(await mirrorStatus(actors.alice)).toBe('deactivated');
    expect(await mirrorStatus(actors.bob)).toBe('deactivated');
    expect(await mirrorStatus(actors.eve)).toBeUndefined();

    const audit = (await list(`companies/${COMPANY_A}/auditLog`)).map((e) => e.data);
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'company.deactivated',
        actorType: 'user',
        actorUid: actors.alice.uid,
        targetType: 'company',
        targetId: COMPANY_A,
      }),
    ]);
    const written = await events();
    expect(written).toHaveLength(1);
    expect(written[0]?.id).toMatch(/^company_deactivated_\d+$/);
    expect(written[0]?.data).toMatchObject({
      type: 'company.deactivated',
      payload: { companyId: COMPANY_A, byUid: actors.alice.uid },
      processing: 'pending',
    });

    // Company B is untouched.
    expect((await read(`companies/${COMPANY_B}`))?.['status']).toBe('active');
    expect(await mirrorStatus(actors.carol, COMPANY_B)).toBeUndefined();
  });

  it('again: changed false, nothing written', async () => {
    await deactivate(actors.alice);
    expect(await deactivate(actors.alice)).toEqual(ok('deactivated', false));
    expect(await auditActions()).toEqual(['company.deactivated']);
    expect(await events()).toHaveLength(1);
  });

  it('two managers at once: one deactivation, one audit entry', async () => {
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, `companies/${COMPANY_A}/members/${actors.bob.uid}`), {
        role: 'manager',
      });
    });
    const results = await Promise.all([deactivate(actors.alice), deactivate(actors.bob)]);
    const changed = results.map((r) => (r.body.result as { changed: boolean }).changed);
    expect(changed.sort()).toEqual([false, true]);
    expect(await auditActions()).toEqual(['company.deactivated']);
  });

  it('employees, removed members, outsiders and visitors may not', async () => {
    for (const user of [actors.bob, actors.eve, actors.carol, actors.dave]) {
      expect(await deactivate(user), user.email).toEqual(DENIED);
    }
    expect((await deactivate(undefined)).status).toBe(401);
    expect((await read(`companies/${COMPANY_A}`))?.['status']).toBe('active');
  });

  it('deactivated: read-only for everyone, with the reason; writes refused, reads allowed', async () => {
    await deactivate(actors.alice);
    for (const user of [actors.alice, actors.bob]) {
      const res = await entitlement(user);
      expect(res.body.result).toMatchObject({
        accessMode: 'read_only',
        readOnlyReason: 'deactivated',
        // The deactivation is what the page says, not the trial.
        showTrialBanner: false,
      });
    }
    expect(
      await call(
        'updateCompany',
        { companyId: COMPANY_A, expectedVersion: 2, changes: { name: 'Nope Co' } },
        actors.alice.idToken,
      ),
    ).toEqual(READ_ONLY);
  });

  it('a trial-ended (read-only) company can still be deactivated', async () => {
    await seedSubscription(env, COMPANY_A, {
      status: 'trial_expired',
      trialEndsAt: Timestamp.fromMillis(Date.now() - 86_400_000),
    });
    expect(await deactivate(actors.alice)).toEqual(ok('deactivated', true));
  });

  it('refused while an operator has suspended the company', async () => {
    await seedSubscription(env, COMPANY_A, { status: 'suspended' });
    expect(await deactivate(actors.alice)).toEqual(BLOCKED);
    expect((await read(`companies/${COMPANY_A}`))?.['status']).toBe('active');
  });

  it('an invite to a deactivated company cannot be accepted', async () => {
    const sent = await call(
      'inviteMember',
      { companyId: COMPANY_A, email: 'late.joiner@example.com', role: 'employee' },
      actors.alice.idToken,
    );
    const { inviteId, token } = sent.body.result as { inviteId: string; token: string };
    await deactivate(actors.alice);
    const joiner = await markEmailVerified(
      await createUser('late.joiner@example.com', 'Late Joiner'),
    );
    const res = await call(
      'acceptInvite',
      { companyId: COMPANY_A, inviteId, token },
      joiner.idToken,
    );
    expect(res.body.error?.message).toBe('INVITE_INVALID');
    expect(await read(`companies/${COMPANY_A}/members/${joiner.uid}`)).toBeUndefined();
  });
});

describe('reactivateCompany (D-120)', () => {
  it('a manager reactivates: active, who-and-when removed, mirrors, audit, event, full again', async () => {
    await deactivate(actors.alice);
    expect(await reactivate(actors.alice)).toEqual(ok('active', true));

    const company = companyDocSchema.parse(await read(`companies/${COMPANY_A}`));
    expect(company.status).toBe('active');
    expect(company.deactivation).toBeUndefined();
    expect(company.accessMode).toBe('full');
    expect(await mirrorStatus(actors.alice)).toBe('active');
    expect(await mirrorStatus(actors.bob)).toBe('active');
    expect(await auditActions()).toEqual(
      expect.arrayContaining(['company.deactivated', 'company.reactivated']),
    );
    expect((await events()).map((e) => e.data['type'] as unknown)).toEqual(
      expect.arrayContaining(['company.deactivated', 'company.reactivated']),
    );
    expect((await entitlement(actors.bob)).body.result).toMatchObject({
      accessMode: 'full',
      readOnlyReason: null,
    });
    // Already active: changed false, nothing more.
    expect(await reactivate(actors.alice)).toEqual(ok('active', false));
    expect(await auditActions()).toHaveLength(2);
  });

  it('employees may not', async () => {
    await deactivate(actors.alice);
    expect(await reactivate(actors.bob)).toEqual(DENIED);
  });

  it('a trial that ended while deactivated: "deactivated", then trial-ended read-only after', async () => {
    await deactivate(actors.alice);
    // The trial ends meanwhile (the hourly sweep marks it).
    await seedSubscription(env, COMPANY_A, {
      status: 'trial_expired',
      trialEndsAt: Timestamp.fromMillis(Date.now() - 86_400_000),
    });
    expect((await entitlement(actors.bob)).body.result).toMatchObject({
      accessMode: 'read_only',
      readOnlyReason: 'deactivated',
    });
    expect(await reactivate(actors.alice)).toEqual(ok('active', true));
    expect((await read(`companies/${COMPANY_A}`))?.['accessMode']).toBe('read_only');
    expect((await entitlement(actors.bob)).body.result).toMatchObject({
      accessMode: 'read_only',
      readOnlyReason: 'trial',
      showTrialBanner: true,
    });
    expect(
      await call(
        'updateCompany',
        { companyId: COMPANY_A, expectedVersion: 3, changes: { name: 'Nope Co' } },
        actors.alice.idToken,
      ),
    ).toEqual(READ_ONLY);
  });

  it('refused while an operator has suspended it: the company stays deactivated', async () => {
    await deactivate(actors.alice);
    await seedSubscription(env, COMPANY_A, { status: 'suspended' });
    expect(await reactivate(actors.alice)).toEqual(BLOCKED);
    expect((await read(`companies/${COMPANY_A}`))?.['status']).toBe('deactivated');
    expect(await mirrorStatus(actors.bob)).toBe('deactivated');
  });
});
