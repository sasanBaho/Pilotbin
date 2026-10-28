import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  auditEntryDocSchema,
  operatorAuditEntryDocSchema,
  subscriptionDocSchema,
  systemClock,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, Timestamp, updateDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { runOperator, type OperatorIo } from '../../functions/src/operator/cli';
import { connectAdmin } from '../../functions/src/operator/connect';
import { dateInZone, endOfDayMs } from '../../functions/src/operator/plans';
import {
  asAdmin,
  COMPANY_A,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * The operator commands (D-069) against the test emulator, in-process with a scripted
 * confirmation: the real transaction, schemas and rules. The command line's own guards and the
 * bundle's no-network refusals are in operator-guards.test.ts.
 */
let env: RulesTestEnvironment;
let actors: Actors;
const TZ = 'America/Toronto';
const REASON = 'Pilot extension, emulator test';
const SUB = `companies/${COMPANY_A}/billing/subscription`;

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
  await seedSubscription(env, COMPANY_A, {
    status: 'trial_expired',
    trialStartedAt: Timestamp.fromMillis(Date.now() - 40 * 86_400_000),
    trialEndsAt: Timestamp.fromMillis(Date.now() - 10 * 86_400_000),
  });
});

let printed: string[] = [];
const io = (overrides: Partial<OperatorIo> = {}): OperatorIo => ({
  env: {
    FIRESTORE_EMULATOR_HOST: `${emulators.firestore.host}:${String(emulators.firestore.port)}`,
  },
  isTty: true,
  print: (line) => printed.push(line),
  prompt: () => Promise.resolve(COMPANY_A.slice(-6)),
  clock: systemClock,
  connect: connectAdmin,
  identity: () => Promise.reject(new Error('the emulator never asks for credentials')),
  ...overrides,
});
const args = (command: string, ...extra: string[]) => [
  command,
  '--project',
  PROJECT_ID,
  '--company',
  COMPANY_A,
  '--reason',
  REASON,
  ...extra,
];
const until = () => dateInZone(Date.now(), TZ, 30);

async function read(path: string) {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}
async function list(path: string) {
  let docs: Array<{ id: string; data: Record<string, unknown> }> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => ({ id: d.id, data: d.data() }));
  });
  return docs;
}

beforeEach(() => {
  printed = [];
});

describe('dry run', () => {
  it('writes nothing anywhere', async () => {
    expect(await runOperator(args('extend-trial', '--until', until()), io())).toBe(0);
    expect(printed).toContain('Dry run: nothing was changed.');
    expect((await read(SUB))?.['version']).toBe(1);
    expect(await list(`companies/${COMPANY_A}/auditLog`)).toEqual([]);
    expect(await list('operatorAuditLog')).toEqual([]);
  });
});

describe('extend-trial --apply', () => {
  it('reopens the trial; all four documents are schema-valid and share one requestId', async () => {
    expect(await runOperator(args('extend-trial', '--until', until(), '--apply'), io())).toBe(0);

    const sub = subscriptionDocSchema.parse(await read(SUB));
    expect(sub.status).toBe('trialing');
    expect(sub.trialEndsAt.toMillis()).toBe(endOfDayMs(until(), TZ));
    expect(sub.version).toBe(2);
    expect((await read(`companies/${COMPANY_A}`))?.['accessMode']).toBe('full');

    const [companyEntry] = (await list(`companies/${COMPANY_A}/auditLog`)).map((d) =>
      auditEntryDocSchema.parse(d.data),
    );
    const operatorEntries = await list('operatorAuditLog');
    expect(operatorEntries).toHaveLength(1);
    const operator = operatorAuditEntryDocSchema.parse(operatorEntries[0]?.data);
    expect(sub.trialExtendedBy).toBe(`operatorAuditLog/${operatorEntries[0]?.id ?? ''}`);
    expect(operator).toMatchObject({
      action: 'operator.trial_extended',
      companyId: COMPANY_A,
      operatorEmail: 'emulator-operator@example.com',
      reason: REASON,
      requestId: companyEntry?.requestId,
    });
    expect(companyEntry).toMatchObject({
      action: 'operator.trial_extended',
      actorType: 'operator',
      actorName: 'Pilotbin',
    });
    expect(JSON.stringify(companyEntry)).not.toContain(REASON);
    expect(JSON.stringify(sub)).not.toContain(REASON);

    // The company's managers see the mirrored entry; nobody reads operatorAuditLog or events.
    const alice = env.authenticatedContext(actors.alice.uid, { email_verified: true }).firestore();
    const auditId = (await list(`companies/${COMPANY_A}/auditLog`))[0]?.id ?? '';
    await assertSucceeds(getDoc(doc(alice, `companies/${COMPANY_A}/auditLog/${auditId}`)));
    await assertFails(getDoc(doc(alice, `operatorAuditLog/${operatorEntries[0]?.id ?? ''}`)));

    // Writes work again, through the real callable.
    const write = await call(
      'updateCompanySettings',
      { companyId: COMPANY_A, expectedVersion: 1, changes: { allowNegativeStock: true } },
      actors.alice.idToken,
    );
    expect(write.status).toBe(200);
  });

  it('running it again changes nothing', async () => {
    await runOperator(args('extend-trial', '--until', until(), '--apply'), io());
    printed = [];
    expect(await runOperator(args('extend-trial', '--until', until(), '--apply'), io())).toBe(0);
    expect(printed.join('\n')).toMatch(/already ends then/);
    expect((await read(SUB))?.['version']).toBe(2);
    expect(await list('operatorAuditLog')).toHaveLength(1);
  });

  it('refuses when the subscription changed after it was shown', async () => {
    const prompt = async () => {
      await asAdmin(env, async (db) => {
        await updateDoc(doc(db, SUB), { version: 9 });
      });
      return COMPANY_A.slice(-6);
    };
    expect(
      await runOperator(args('extend-trial', '--until', until(), '--apply'), io({ prompt })),
    ).toBe(1);
    expect(printed.join('\n')).toMatch(/changed since it was shown/);
    expect(await list('operatorAuditLog')).toEqual([]);
    expect((await read(SUB))?.['status']).toBe('trial_expired');
  });

  it('refuses a paid subscription', async () => {
    await seedSubscription(env, COMPANY_A, {
      status: 'active',
      currentPeriodEnd: Timestamp.fromMillis(Date.now() + 86_400_000),
    });
    expect(await runOperator(args('extend-trial', '--until', until(), '--apply'), io())).toBe(1);
    expect(await list('operatorAuditLog')).toEqual([]);
  });
});

describe('suspend-company and unsuspend-company --apply', () => {
  it('blocks the company, then restores exactly the status it had', async () => {
    expect(await runOperator(args('suspend-company', '--apply'), io())).toBe(0);
    const suspended = subscriptionDocSchema.parse(await read(SUB));
    expect([suspended.status, suspended.suspendedFromStatus]).toEqual([
      'suspended',
      'trial_expired',
    ]);
    expect((await read(`companies/${COMPANY_A}`))?.['accessMode']).toBe('blocked');
    const blocked = await call('getEntitlement', { companyId: COMPANY_A }, actors.alice.idToken);
    expect(blocked.body.error?.message).toBe('ENTITLEMENT_BLOCKED');

    expect(await runOperator(args('unsuspend-company', '--apply'), io())).toBe(0);
    const restored = subscriptionDocSchema.parse(await read(SUB));
    expect(restored.status).toBe('trial_expired');
    expect(restored).not.toHaveProperty('suspendedFromStatus');
    expect(restored).not.toHaveProperty('suspendedAt');
    expect((await read(`companies/${COMPANY_A}`))?.['accessMode']).toBe('read_only');

    const actions = (await list(`companies/${COMPANY_A}/auditLog`))
      .map((d) => auditEntryDocSchema.parse(d.data).action)
      .sort();
    expect(actions).toEqual(['operator.suspended', 'operator.unsuspended']);
    expect(await list('operatorAuditLog')).toHaveLength(2);
  });

  it('a deactivated company stays read-only after unsuspend, even in a running trial (D-120)', async () => {
    await asAdmin(env, async (db) => {
      await updateDoc(doc(db, SUB), {
        status: 'trialing',
        trialEndsAt: Timestamp.fromMillis(Date.now() + 5 * 86_400_000),
      });
      await updateDoc(doc(db, `companies/${COMPANY_A}`), {
        status: 'deactivated',
        deactivation: { by: actors.alice.uid, at: Timestamp.now() },
      });
    });
    expect(await runOperator(args('suspend-company', '--apply'), io())).toBe(0);
    expect((await read(`companies/${COMPANY_A}`))?.['accessMode']).toBe('blocked');
    expect(await runOperator(args('unsuspend-company', '--apply'), io())).toBe(0);
    expect(subscriptionDocSchema.parse(await read(SUB)).status).toBe('trialing');
    // The company's own status counts: deactivated, so the hint is read-only, not full.
    expect((await read(`companies/${COMPANY_A}`))?.['accessMode']).toBe('read_only');
    expect((await read(`companies/${COMPANY_A}`))?.['status']).toBe('deactivated');
  });

  it('suspending twice writes once', async () => {
    await runOperator(args('suspend-company', '--apply'), io());
    expect(await runOperator(args('suspend-company', '--apply'), io())).toBe(0);
    expect(await list('operatorAuditLog')).toHaveLength(1);
  });
});
