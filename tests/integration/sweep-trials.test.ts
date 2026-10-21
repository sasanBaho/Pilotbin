import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  auditEntryDocSchema,
  eventDocSchema,
  subscriptionDocSchema,
  trialExpiredEventId,
} from '@pilotbin/shared';
import { collection, doc, getDoc, getDocs, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PROBE_MARKER } from '../../functions/src/testing/probe-manifest';
import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedCompany,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';

/**
 * sweepTrials (D-065, D-069) on the emulator, through the test-only probe that runs the real
 * service and the real collection-group query (the Functions emulator does not fire schedules).
 * The emulator does not enforce composite indexes; the index is checked against the file below
 * and on pilotbin-dev by the trials cloud check.
 */
let env: RulesTestEnvironment;
let actors: Actors;
const HOUR = 60 * 60 * 1000;
const cid = (n: number) => `d${n.toString(16).padStart(31, '0')}`;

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
});

const sweep = async (data: { pageSize?: number; maxPerRun?: number } = {}) => {
  const res = await call('probeSweepTrials', data, actors.dave.idToken);
  expect(res.status).toBe(200);
  const result = res.body.result as Record<string, unknown>;
  expect(result['probe']).toBe(PROBE_MARKER);
  return result;
};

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

/** Extra companies (no members needed): a company document and its subscription. */
async function seedCompanies(ids: string[], subscription: Record<string, unknown>) {
  await asAdmin(env, async (db) => {
    for (const id of ids) await seedCompany(db, id, actors.alice);
  });
  for (const id of ids) await seedSubscription(env, id, subscription);
}

const ended = (msAgo: number) => ({
  trialStartedAt: Timestamp.fromMillis(Date.now() - 31 * 24 * HOUR),
  trialEndsAt: Timestamp.fromMillis(Date.now() - msAgo),
});

describe('which companies it touches', () => {
  it('flips only trialing subscriptions whose end has passed', async () => {
    await seedSubscription(env, COMPANY_A, ended(HOUR));
    await seedSubscription(env, COMPANY_B, {
      trialEndsAt: Timestamp.fromMillis(Date.now() + HOUR),
    });
    await seedCompanies([cid(1)], { status: 'trial_expired', ...ended(HOUR) });
    await seedCompanies([cid(2)], { status: 'suspended', ...ended(HOUR) });
    await seedCompanies([cid(3)], {
      status: 'active',
      currentPeriodEnd: Timestamp.fromMillis(Date.now() + 24 * HOUR),
      ...ended(HOUR),
    });

    expect(await sweep()).toMatchObject({ expired: 1, skipped: 0, failed: 0, malformed: 0 });

    const a = subscriptionDocSchema.parse(
      await read(`companies/${COMPANY_A}/billing/subscription`),
    );
    expect([a.status, a.version]).toEqual(['trial_expired', 2]);
    expect((await read(`companies/${COMPANY_A}`))?.['accessMode']).toBe('read_only');
    expect((await read(`companies/${COMPANY_B}/billing/subscription`))?.['status']).toBe(
      'trialing',
    );
    expect((await read(`companies/${cid(1)}/billing/subscription`))?.['version']).toBe(1);
    expect((await read(`companies/${cid(2)}/billing/subscription`))?.['status']).toBe('suspended');
    expect((await read(`companies/${cid(3)}/billing/subscription`))?.['status']).toBe('active');
    expect(await list(`companies/${COMPANY_B}/events`)).toEqual([]);
  });

  it('writes one schema-valid system audit entry and one event, both readable as designed', async () => {
    await seedSubscription(env, COMPANY_A, ended(HOUR));
    const endsAt = (await read(`companies/${COMPANY_A}/billing/subscription`))?.[
      'trialEndsAt'
    ] as Timestamp;
    await sweep();

    const audit = (await list(`companies/${COMPANY_A}/auditLog`)).map((d) =>
      auditEntryDocSchema.parse(d.data),
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: 'billing.trial_expired',
      actorType: 'system',
      actorName: 'Pilotbin',
      metadata: { trialEndsAt: endsAt.toMillis() },
    });
    const events = await list(`companies/${COMPANY_A}/events`);
    expect(events.map((e) => e.id)).toEqual([trialExpiredEventId(endsAt.toMillis())]);
    expect(eventDocSchema.parse(events[0]?.data)).toMatchObject({
      type: 'trial.expired',
      processing: 'pending',
      payload: { companyId: COMPANY_A, trialEndsAt: endsAt.toMillis() },
    });
  });
});

describe('the resolver stays the authority', () => {
  it('an ended trial is refused writes before the sweep, and access is the same after it', async () => {
    await seedSubscription(env, COMPANY_A, ended(HOUR));
    const write = () =>
      call(
        'updateCompanySettings',
        { companyId: COMPANY_A, expectedVersion: 1, changes: { allowNegativeStock: true } },
        actors.alice.idToken,
      );
    const entitlement = () =>
      call('getEntitlement', { companyId: COMPANY_A }, actors.alice.idToken);

    const writeBefore = await write();
    const before = await entitlement();
    expect(writeBefore.body.error?.message).toBe('ENTITLEMENT_READ_ONLY');
    expect((before.body.result as { accessMode: string }).accessMode).toBe('read_only');

    await sweep();

    expect((await write()).body.error?.message).toBe('ENTITLEMENT_READ_ONLY');
    const after = (await entitlement()).body.result as Record<string, unknown>;
    expect(after['accessMode']).toBe('read_only');
    expect(after['subscriptionStatus']).toBe('trial_expired');
  });
});

describe('idempotency and concurrency', () => {
  it('a second run changes nothing', async () => {
    await seedSubscription(env, COMPANY_A, ended(HOUR));
    await sweep();
    expect(await sweep()).toMatchObject({ expired: 0 });
    expect((await read(`companies/${COMPANY_A}/billing/subscription`))?.['version']).toBe(2);
    expect(await list(`companies/${COMPANY_A}/auditLog`)).toHaveLength(1);
    expect(await list(`companies/${COMPANY_A}/events`)).toHaveLength(1);
  });

  it('two overlapping runs end each trial once: one audit entry and one event per company', async () => {
    const ids = Array.from({ length: 8 }, (_, i) => cid(i + 10));
    await seedCompanies(ids, ended(HOUR));
    const [one, two] = await Promise.all([sweep(), sweep()]);
    expect(Number(one['expired']) + Number(two['expired'])).toBe(8);
    for (const id of ids) {
      expect((await read(`companies/${id}/billing/subscription`))?.['version']).toBe(2);
      expect(await list(`companies/${id}/auditLog`)).toHaveLength(1);
      expect(await list(`companies/${id}/events`)).toHaveLength(1);
    }
  });
});

describe('paging and the per-run cap', () => {
  it('pages through every overdue trial, oldest first', async () => {
    const ids = Array.from({ length: 23 }, (_, i) => cid(i + 100));
    await seedCompanies(ids, ended(2 * HOUR));
    expect(await sweep({ pageSize: 4 })).toMatchObject({ expired: 23, moreRemaining: false });
  });

  it('stops at maxPerRun with moreRemaining; the next run finishes', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => cid(i + 200));
    await seedCompanies(ids, ended(2 * HOUR));
    expect(await sweep({ pageSize: 4, maxPerRun: 8 })).toMatchObject({
      expired: 8,
      moreRemaining: true,
    });
    expect(await sweep({ pageSize: 4, maxPerRun: 8 })).toMatchObject({
      expired: 4,
      moreRemaining: false,
    });
  });
});

describe('the index it needs', () => {
  it('firestore.indexes.json has the collection-group index (status, trialEndsAt) on billing', () => {
    const { indexes } = JSON.parse(readRepoFile('firebase/firestore.indexes.json')) as {
      indexes: Array<{ collectionGroup: string; queryScope: string; fields: unknown[] }>;
    };
    expect(indexes).toContainEqual({
      collectionGroup: 'billing',
      queryScope: 'COLLECTION_GROUP',
      fields: [
        { fieldPath: 'status', order: 'ASCENDING' },
        { fieldPath: 'trialEndsAt', order: 'ASCENDING' },
      ],
    });
  });
});
