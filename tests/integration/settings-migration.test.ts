import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  auditEntryDocSchema,
  companyDocSchema,
  operatorAuditEntryDocSchema,
  systemClock,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, setDoc } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { runOperator, type OperatorIo } from '../../functions/src/operator/cli';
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
import { clearAuth } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * The D-070 settings migration against the test emulator, in-process with a scripted
 * confirmation; and the old shape still working through the tolerant read before it runs.
 */
let env: RulesTestEnvironment;
let actors: Actors;
const PHONE = '+1 416 555 0100';
const OLD_FOLLOW_UP = { minHoursBeforeFirst: 36, minHoursBetween: 720, maxPerRequest: 4 };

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

/** A: follow-up in hours, phone and address. B: phone only. Written raw, as stored before D-070. */
beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
  await asAdmin(env, async (db) => {
    const a = doc(db, `companies/${COMPANY_A}`);
    const aData = (await getDoc(a)).data() ?? {};
    await setDoc(a, {
      ...aData,
      settings: { ...(aData['settings'] as object), followUp: OLD_FOLLOW_UP },
      phone: PHONE,
      address: { line1: '12 Main St', city: 'Brampton', country: 'CA' },
    });
    const b = doc(db, `companies/${COMPANY_B}`);
    await setDoc(b, { ...(await getDoc(b)).data(), phone: PHONE });
  });
});

let printed: string[] = [];
const io = (overrides: Partial<OperatorIo> = {}): OperatorIo => ({
  env: {
    FIRESTORE_EMULATOR_HOST: `${emulators.firestore.host}:${String(emulators.firestore.port)}`,
  },
  isTty: true,
  print: (line) => printed.push(line),
  prompt: () => Promise.resolve('2'),
  clock: systemClock,
  connect: connectAdmin,
  identity: () => Promise.reject(new Error('the emulator never asks for credentials')),
  ...overrides,
});
const migrate = (...extra: string[]) => [
  'migrate-company-settings',
  '--project',
  PROJECT_ID,
  ...extra,
];

async function raw(path: string) {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}
async function list(path: string) {
  let docs: Array<Record<string, unknown>> = [];
  await asAdmin(env, async (db) => {
    docs = (await getDocs(collection(db, path))).docs.map((d) => d.data());
  });
  return docs;
}

beforeEach(() => {
  printed = [];
});

describe('before the migration: the old shape still works (tolerant read)', () => {
  it('an invite into an old-shape company can still be accepted', async () => {
    const invited = await call(
      'inviteMember',
      { companyId: COMPANY_A, email: actors.dave.email, role: 'employee' },
      actors.alice.idToken,
    );
    expect(invited.status).toBe(200);
    const { inviteId, token } = invited.body.result as { inviteId: string; token: string };
    const accepted = await call(
      'acceptInvite',
      { companyId: COMPANY_A, inviteId, token },
      actors.dave.idToken,
    );
    expect(accepted.status).toBe(200);
    expect((accepted.body.result as { joined: boolean }).joined).toBe(true);
  });

  it('getEntitlement answers for an old-shape company', async () => {
    const res = await call('getEntitlement', { companyId: COMPANY_A }, actors.alice.idToken);
    expect(res.status).toBe(200);
  });
});

describe('migrate-company-settings', () => {
  it('a dry run counts by field and writes nothing', async () => {
    expect(await runOperator(migrate(), io())).toBe(0);
    expect(printed).toContain('Companies to migrate: 2');
    expect(printed).toContain('  followUp: 1, phone: 2, address: 1');
    expect((await raw(`companies/${COMPANY_A}`))?.['phone']).toBe(PHONE);
    expect(await list('operatorAuditLog')).toEqual([]);
  });

  it('--apply converts and deletes, bumps versions, and writes schema-valid audit entries', async () => {
    expect(await runOperator(migrate('--apply'), io())).toBe(0);
    expect(printed.at(-1)).toBe('Done: migrated 2, already migrated 0, left alone 0, failed 0.');

    const a = await raw(`companies/${COMPANY_A}`);
    expect(a).not.toHaveProperty('phone');
    expect(a).not.toHaveProperty('address');
    expect((a?.['settings'] as { followUp: object }).followUp).toEqual({
      minDaysBeforeFirst: 2,
      minDaysBetween: 30,
      maxPerRequest: 4,
    });
    expect(a?.['version']).toBe(2);
    // The stored document is now exactly the new strict shape.
    expect(companyDocSchema.parse(a)).toMatchObject({ version: 2 });
    expect(await raw(`companies/${COMPANY_B}`)).not.toHaveProperty('phone');

    const [entry] = (await list(`companies/${COMPANY_A}/auditLog`)).map((e) =>
      auditEntryDocSchema.parse(e),
    );
    expect(entry).toMatchObject({
      action: 'operator.settings_migrated',
      actorType: 'operator',
      actorName: 'Pilotbin',
      metadata: { changedFields: 'followUp,phone,address' },
    });
    const operator = (await list('operatorAuditLog')).map((e) =>
      operatorAuditEntryDocSchema.parse(e),
    );
    expect(operator.map((e) => e.companyId).sort()).toEqual([COMPANY_A, COMPANY_B].sort());
    const trail = JSON.stringify([operator, entry]);
    for (const value of [PHONE, '12 Main St', 'Brampton']) expect(trail).not.toContain(value);
  });

  it('running it again changes nothing', async () => {
    await runOperator(migrate('--apply'), io());
    printed = [];
    expect(await runOperator(migrate('--apply'), io())).toBe(0);
    expect(printed).toContain('Nothing to migrate.');
    expect((await raw(`companies/${COMPANY_A}`))?.['version']).toBe(2);
    expect(await list('operatorAuditLog')).toHaveLength(2);
  });

  it('a wrong confirmation changes nothing', async () => {
    expect(await runOperator(migrate('--apply'), io({ prompt: () => Promise.resolve('1') }))).toBe(
      1,
    );
    expect((await raw(`companies/${COMPANY_A}`))?.['phone']).toBe(PHONE);
  });

  it('the managers see the migration in the Activity log as "Pilotbin …"; nobody reads operatorAuditLog', async () => {
    await runOperator(migrate('--apply'), io());
    const alice = env.authenticatedContext(actors.alice.uid, { email_verified: true }).firestore();
    const entries = await getDocs(collection(alice, `companies/${COMPANY_A}/auditLog`));
    expect(entries.size).toBe(1);
    await expect(getDocs(collection(alice, 'operatorAuditLog'))).rejects.toMatchObject({
      code: 'permission-denied',
    });
  });
});
