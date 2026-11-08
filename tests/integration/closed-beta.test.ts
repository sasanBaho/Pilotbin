import { randomUUID } from 'node:crypto';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { runBetaAccess, type BetaAccessIo } from '../../functions/src/operator/beta-access';
import { connectAdmin } from '../../functions/src/operator/connect';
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
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * The closed beta (D-169) over the real callables: createCompany refused with SIGN_UP_CLOSED
 * unless featureFlags.companyCreation is exactly true or the verified email is on betaAllowlist
 * (added by the beta-access command, in-process against the emulator); invites and existing
 * companies unaffected; a flag set wrongly by hand breaks nothing else.
 */
let env: RulesTestEnvironment;
let actors: Actors;
let newcomer: TestUser;
let guest: TestUser;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
  });
  await clearAuth();
  actors = await createActors();
  newcomer = await markEmailVerified(await createUser('newcomer@example.com', 'New Comer'));
  guest = await markEmailVerified(await createUser('guest@example.com', 'Guest Person'));
});

afterAll(async () => {
  await env.cleanup();
});

const CLOSED = { featureFlags: { companyCreation: false } };

beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env, { config: CLOSED });
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
});

const create = (user: TestUser) =>
  call(
    'createCompany',
    { name: 'Newcomer Signs', timezone: 'America/Toronto', requestId: randomUUID() },
    user.idToken,
  );

const printed: string[] = [];
const io = (overrides: Partial<BetaAccessIo> = {}): BetaAccessIo => ({
  env: {
    FIRESTORE_EMULATOR_HOST: `${emulators.firestore.host}:${String(emulators.firestore.port)}`,
  },
  isTty: true,
  print: (line) => printed.push(line),
  prompt: () => Promise.resolve('remove'),
  connect: connectAdmin,
  identity: () => Promise.reject(new Error('the emulator never asks for credentials')),
  now: () => new Date(),
  ...overrides,
});
const betaAccess = (...argv: string[]) => runBetaAccess(['--project', PROJECT_ID, ...argv], io());

async function companyIds(): Promise<string[]> {
  let ids: string[] = [];
  await asAdmin(env, async (db) => {
    ids = (await getDocs(collection(db, 'companies'))).docs.map((d) => d.id).sort();
  });
  return ids;
}

async function exists(path: string): Promise<boolean> {
  let found = false;
  await asAdmin(env, async (db) => {
    found = (await getDoc(doc(db, path))).exists();
  });
  return found;
}

const SIGN_UP_CLOSED = {
  status: 400,
  body: { error: { status: 'FAILED_PRECONDITION', message: 'SIGN_UP_CLOSED' } },
};

describe('createCompany in the closed beta', () => {
  it('refuses someone not on the allowlist with SIGN_UP_CLOSED, and writes nothing', async () => {
    const before = await companyIds();
    expect(await create(newcomer)).toEqual(SIGN_UP_CLOSED);
    expect(await companyIds()).toEqual(before);
    expect(await exists(`users/${newcomer.uid}/memberships/${COMPANY_A}`)).toBe(false);
  });

  it('lets them in once the owner adds them with beta-access, with a trial as usual', async () => {
    expect(await betaAccess('--add', 'NewComer@Example.com')).toBe(0);
    expect(await create(newcomer)).toEqual(SIGN_UP_CLOSED); // the dry run added nothing
    expect(await betaAccess('--add', 'NewComer@Example.com', '--apply')).toBe(0);
    const res = await create(newcomer);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { companyId } = res.body.result as { companyId: string };
    let status: unknown;
    await asAdmin(env, async (db) => {
      status = (await getDoc(doc(db, `companies/${companyId}/billing/subscription`))).get('status');
    });
    expect(status).toBe('trialing');
  });

  it('removing them closes it again; the company they made is unaffected', async () => {
    await betaAccess('--add', 'newcomer@example.com', '--apply');
    const first = await create(newcomer);
    expect(first.status).toBe(200);
    const { companyId } = first.body.result as { companyId: string };
    expect(await betaAccess('--remove', 'newcomer@example.com', '--apply')).toBe(0);
    expect(await create(newcomer)).toEqual(SIGN_UP_CLOSED);
    const own = await call('getEntitlement', { companyId }, newcomer.idToken);
    expect(own.status, JSON.stringify(own.body)).toBe(200);
  });

  it('an existing manager may not open a second company either (unless listed)', async () => {
    expect(await create(actors.alice)).toEqual(SIGN_UP_CLOSED);
  });

  it('the flag on: anyone verified creates a company, as before', async () => {
    await seedConfig(env, { config: { featureFlags: { companyCreation: true } } });
    expect((await create(newcomer)).status).toBe(200);
  });

  it('invited people still join while it is closed', async () => {
    const sent = await call(
      'inviteMember',
      { companyId: COMPANY_A, email: 'guest@example.com', role: 'employee' },
      actors.alice.idToken,
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const { inviteId, token } = sent.body.result as { inviteId: string; token: string };
    const accepted = await call(
      'acceptInvite',
      { companyId: COMPANY_A, inviteId, token },
      guest.idToken,
    );
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(await exists(`companies/${COMPANY_A}/members/${guest.uid}`)).toBe(true);
  });
});

describe('a flag set wrongly by hand fails closed for createCompany only', () => {
  it.each([
    ['a string value', { featureFlags: { companyCreation: 'true' } }],
    ['a top-level field', { featureFlags: {}, companyCreation: true }],
    ['featureFlags not a map', { featureFlags: 'on' }],
  ])('%s: createCompany is closed, and other functions still work', async (_, config) => {
    await seedConfig(env, { config });
    expect(await create(newcomer)).toEqual(SIGN_UP_CLOSED);
    // Functions that read the config (the rate limiter on every call, invites' expiry) work.
    expect((await call('ensureProfile', {}, newcomer.idToken)).status).toBe(200);
    const sent = await call(
      'inviteMember',
      { companyId: COMPANY_A, email: 'guest@example.com', role: 'employee' },
      actors.alice.idToken,
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const entitlement = await call(
      'getEntitlement',
      { companyId: COMPANY_A },
      actors.alice.idToken,
    );
    expect(entitlement.status, JSON.stringify(entitlement.body)).toBe(200);
  });
});
