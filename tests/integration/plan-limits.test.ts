import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDocs, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PROBE_MARKER } from '../../functions/src/testing/probe-manifest';
import {
  asAdmin,
  COMPANY_A,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { SEED, seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * D-061: effective plan limits, through the real callable pipeline. The test probe
 * `probePlanLimit` reads the limits in a transaction and writes one audit entry only when
 * `current + 1` is within the limit, until a product operation (inviteMember) uses them.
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
  await asAdmin(env, async (db) => {
    for (const path of ['plans/starter', 'plans/business'] as const) {
      await setDoc(doc(db, path), { ...SEED[path], updatedAt: new Date(), updatedBy: 'test' });
    }
  });
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
});

const trialMembers = (SEED['plans/trial'] as { limits: { maxMembers: number } }).limits.maxMembers;
const businessItems = (SEED['plans/business'] as { limits: { maxItems: number } }).limits.maxItems;

const check = (user: TestUser, key: string, current: number) =>
  call('probePlanLimit', { companyId: COMPANY_A, key, current }, user.idToken);

async function auditCount(): Promise<number> {
  let n = 0;
  await asAdmin(env, async (db) => {
    n = (await getDocs(collection(db, `companies/${COMPANY_A}/auditLog`))).size;
  });
  return n;
}

const failure = (status: number, code: string, message: string): CallResult => ({
  status,
  body: { error: { status: code, message } },
});
const EXCEEDED = failure(400, 'FAILED_PRECONDITION', 'PLAN_LIMIT_EXCEEDED');
const INTERNAL = failure(500, 'INTERNAL', 'INTERNAL');
const allowed = (limit: number) => ({
  status: 200,
  body: {
    result: { probe: PROBE_MARKER, companyId: COMPANY_A, role: 'manager', limit },
  },
});

describe('plan limits (D-061)', () => {
  it('allows up to the plan limit and refuses beyond it, writing nothing when refused', async () => {
    expect(await check(actors.alice, 'maxMembers', trialMembers - 1)).toEqual(
      allowed(trialMembers),
    );
    expect(await auditCount()).toBe(1);
    expect(await check(actors.alice, 'maxMembers', trialMembers)).toEqual(EXCEEDED);
    expect(await auditCount()).toBe(1);
  });

  it('uses the subscription override, lower or higher than the plan', async () => {
    await seedSubscription(env, COMPANY_A, { limitOverrides: { maxMembers: 2 } });
    expect(await check(actors.alice, 'maxMembers', 2)).toEqual(EXCEEDED);
    await seedSubscription(env, COMPANY_A, { limitOverrides: { maxMembers: 40 } });
    expect(await check(actors.alice, 'maxMembers', 39)).toEqual(allowed(40));
  });

  it('an override of 0 blocks even the first one', async () => {
    await seedSubscription(env, COMPANY_A, { limitOverrides: { maxMembers: 0 } });
    expect(await check(actors.alice, 'maxMembers', 0)).toEqual(EXCEEDED);
    expect(await auditCount()).toBe(0);
  });

  it('reads the plan named by the subscription, even an inactive placeholder', async () => {
    await seedSubscription(env, COMPANY_A, { planId: 'business' });
    expect(await check(actors.alice, 'maxItems', businessItems - 1)).toEqual(
      allowed(businessItems),
    );
  });

  it.each([
    [
      'the plan document is missing',
      async () => {
        await asAdmin(env, async (db) => {
          await deleteDoc(doc(db, 'plans/trial'));
        });
      },
    ],
    [
      'the plan has no maxMembers',
      async () => {
        const { limits } = SEED['plans/trial'] as { limits: Record<string, number> };
        const rest = Object.fromEntries(
          Object.entries(limits).filter(([key]) => key !== 'maxMembers'),
        );
        await seedConfig(env, { plan: { limits: rest } });
      },
    ],
    [
      'the subscription points at a plan that does not exist',
      () => seedSubscription(env, COMPANY_A, { planId: 'enterprise' }),
    ],
    [
      'the subscription is missing',
      async () => {
        await asAdmin(env, async (db) => {
          await deleteDoc(doc(db, `companies/${COMPANY_A}/billing/subscription`));
        });
      },
    ],
  ])('refuses and writes nothing when %s', async (_label, breakIt) => {
    await breakIt();
    expect(await check(actors.alice, 'maxMembers', 0)).toEqual(INTERNAL);
    expect(await auditCount()).toBe(0);
  });

  it('is manager-only and denies other companies (uniform PERMISSION_DENIED)', async () => {
    const denied = failure(403, 'PERMISSION_DENIED', 'PERMISSION_DENIED');
    expect(await check(actors.bob, 'maxMembers', 0)).toEqual(denied);
    expect(await check(actors.carol, 'maxMembers', 0)).toEqual(denied);
    expect(await auditCount()).toBe(0);
  });

  it('rejects an unknown limit key and a negative count as INVALID_INPUT', async () => {
    const invalid = failure(400, 'INVALID_ARGUMENT', 'INVALID_INPUT');
    expect(await check(actors.alice, 'maxEverything', 0)).toEqual(invalid);
    expect(await check(actors.alice, 'maxMembers', -1)).toEqual(invalid);
  });
});
