import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deletedCompanyDocSchema, operatorAuditEntryDocSchema } from '@pilotbin/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { db } from '../../functions/src/core/admin';
import { connectAdmin } from '../../functions/src/operator/connect';
import {
  runDeleteCompany,
  type DeleteCompanyIo,
  type DeletionStore,
} from '../../functions/src/operator/delete-company';
import { adminDeletionStore } from '../../functions/src/operator/deletion-store';
import { COMPANY_A, COMPANY_B, createActors, seedTenants, type Actors } from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { seedConfig } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { clearAllStorage } from '../support/storage';

/**
 * delete-company --apply (D-177 slice 3) against the test emulators, in-process with a scripted
 * confirmation: the real fence transaction, recursive deletes, Storage prefix deletes and the
 * checkpoints. Isolation is checked byte for byte: every document and file outside company A is
 * the same after as before. A crash is injected into one phase, then the same command resumes.
 */
let env: RulesTestEnvironment;
let actors: Actors;
const BUCKET = `${PROJECT_ID}.appspot.com`;
const STORAGE = `http://${emulators.storage.host}:${String(emulators.storage.port)}`;
const CONFIRM = `delete ${COMPANY_A.slice(0, 8)}`;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
    storage: { ...emulators.storage, rules: readRepoFile('firebase/storage.rules') },
  });
  connectAdmin({ mode: 'emulator', project: PROJECT_ID });
  await clearAuth();
  actors = await createActors();
});

afterAll(async () => {
  await env.cleanup();
});

/** A file through the Storage emulator's REST API as the owner (rules bypassed). */
async function upload(path: string, bytes = 'x'.repeat(100)) {
  const res = await fetch(`${STORAGE}/v0/b/${BUCKET}/o?name=${encodeURIComponent(path)}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  expect(res.ok, path).toBe(true);
}

const set = (path: string, data: Record<string, unknown>) => db().doc(path).set(data);

/** Company A with something in every kind of collection; B and its files alongside. */
async function seedAll() {
  await env.clearFirestore();
  await clearAllStorage(env);
  await seedConfig(env);
  await seedTenants(env, actors);
  const a = `companies/${COMPANY_A}`;
  await set(`users/${actors.alice.uid}`, { displayName: 'Alice', companiesCreatedCount: 2 });
  await set(`users/${actors.bob.uid}/memberships/${COMPANY_B}`, { status: 'active' });
  await set(`${a}/invites/inv1`, { email: 'erin@example.com', status: 'pending' });
  for (let i = 0; i < 30; i += 1) {
    await set(`${a}/items/i${String(i)}`, { name: `Item ${String(i)}` });
    await set(`${a}/stockMovements/m${String(i)}`, { performedByName: 'Alice', delta: -1 });
  }
  await set(`${a}/purchaseRequests/r1`, { status: 'pending' });
  await set(`${a}/purchaseRequests/r1/history/0001_reported`, { actorName: 'Bob' });
  await set(`${a}/importJobs/j1`, { status: 'preview_ready' });
  await set(`${a}/importJobs/j1/rows/sheet_0001`, { kind: 'sheet' });
  await set(`${a}/confirmRequests/q1`, { status: 'open' });
  await set(`${a}/confirmRequests/q1/requestItems/i1`, { status: 'open' });
  await set(`${a}/itemCosts/i1`, { unitCostMinor: 100 });
  await set(`${a}/itemCosts/i1/costHistory/0001`, { unitCostMinor: 100 });
  await set(`${a}/movementCosts/m1`, { itemId: 'i1', usedCostMinor: 100 });
  await set(`${a}/usageMonths/i1_2026-11`, { itemId: 'i1', month: '2026-11' });
  await set(`${a}/suppliers/s1`, { contactName: 'Sam', email: 'sam@example.com' });
  await set(`${a}/auditLog/a1`, { actorName: 'Alice' });
  await set(`${a}/billing/subscription`, { status: 'trialing' });
  // B's data, which must survive byte for byte.
  await set(`companies/${COMPANY_B}/items/b1`, { name: 'B item' });
  await set(`companies/${COMPANY_B}/stockMovements/b1`, { delta: 1 });
  for (const path of [
    `companies/${COMPANY_A}/items/i1/photos/p1/photo.jpg`,
    `companies/${COMPANY_A}/items/i1/photos/p1/thumb.jpg`,
    `staging/${COMPANY_A}/p2/photo.jpg`,
    `importFiles/${COMPANY_A}/j1/source`,
    `companies/${COMPANY_B}/items/b1/photos/p3/photo.jpg`,
    `staging/${COMPANY_B}/p4/photo.jpg`,
  ]) {
    await upload(path);
  }
}

/** Every document in the database, by path, as JSON (a recursive walk). */
async function allDocs(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (cols: Awaited<ReturnType<ReturnType<typeof db>['listCollections']>>) => {
    for (const col of cols) {
      for (const ref of await col.listDocuments()) {
        const snap = await ref.get();
        if (snap.exists) out.set(ref.path, JSON.stringify(snap.data()));
        await walk(await ref.listCollections());
      }
    }
  };
  await walk(await db().listCollections());
  return out;
}

/** What may change: company A, its mirrors and tombstone, the operator log, the creator's slot. */
const touched = (path: string) =>
  path.includes(COMPANY_A) ||
  path.startsWith('operatorAuditLog/') ||
  path === `users/${actors.alice.uid}`;
const outsideA = (docs: Map<string, string>) =>
  JSON.stringify([...docs].filter(([path]) => !touched(path)).sort());

let printed: string[];
function io(store?: (bucket: string, max: number) => DeletionStore): DeleteCompanyIo {
  return {
    env: {
      FIRESTORE_EMULATOR_HOST: `${emulators.firestore.host}:${String(emulators.firestore.port)}`,
    },
    isTty: true,
    print: (line) => printed.push(line),
    prompt: () => Promise.resolve(CONFIRM),
    connect: connectAdmin,
    identity: () => Promise.reject(new Error('the emulator never asks for credentials')),
    // Overridden where a company has Stripe IDs (D-178 slice 5).
    stripe: () => Promise.reject(new Error('Stripe was not expected here')),
    store: store ?? adminDeletionStore,
    webApps: {},
    now: () => Date.now(),
    requestId: () => crypto.randomUUID(),
  };
}
const APPLY = [
  '--project',
  PROJECT_ID,
  '--company',
  COMPANY_A,
  '--apply',
  '--reason',
  'user_request',
  '--requester',
  'alice@example.com',
];
const VERIFY = ['--project', PROJECT_ID, '--company', COMPANY_A, '--verify'];
const files = (prefix: string) => adminDeletionStore(BUCKET, 500).storage(prefix);

beforeEach(async () => {
  printed = [];
  await seedAll();
});

describe('delete-company --apply on the emulator (D-177 slice 3)', () => {
  it('deletes everything of A, and every other document and file is unchanged', async () => {
    const before = await allDocs();
    expect(before.has(`companies/${COMPANY_A}/items/i29`)).toBe(true);
    expect(await runDeleteCompany(APPLY, io())).toBe(0);
    const after = await allDocs();
    expect(outsideA(after)).toBe(outsideA(before));
    expect([...after.keys()].filter((p) => p.includes(COMPANY_A))).toEqual([
      `deletedCompanies/${COMPANY_A}`,
    ]);
    for (const prefix of [
      `companies/${COMPANY_A}/`,
      `staging/${COMPANY_A}/`,
      `importFiles/${COMPANY_A}/`,
    ]) {
      expect((await files(prefix)).files, prefix).toBe(0);
    }
    expect((await files(`companies/${COMPANY_B}/`)).files).toBe(1);
    expect((await files(`staging/${COMPANY_B}/`)).files).toBe(1);
    // Bob keeps B; the creator's slot came back (Q8).
    expect(after.has(`users/${actors.bob.uid}/memberships/${COMPANY_B}`)).toBe(true);
    expect(JSON.parse(after.get(`users/${actors.alice.uid}`) ?? '{}')).toMatchObject({
      companiesCreatedCount: 1,
    });
    // The tombstone and the operator entry parse, and hold no personal data.
    const tomb = (await db().doc(`deletedCompanies/${COMPANY_A}`).get()).data();
    expect(deletedCompanyDocSchema.parse(tomb)).toMatchObject({
      status: 'done',
      reasonCode: 'user_request',
      counts: { items: 30, stockMovements: 30, storage: 4 },
    });
    const entries = await db().collection('operatorAuditLog').get();
    expect(entries.size).toBe(1);
    expect(operatorAuditEntryDocSchema.parse(entries.docs[0]?.data())).toMatchObject({
      action: 'operator.company_deleted',
      companyId: COMPANY_A,
    });
    for (const secret of ['alice@example.com', 'erin@example.com', 'sam@example.com', 'Alice']) {
      expect(JSON.stringify(tomb)).not.toContain(secret);
      expect(JSON.stringify(entries.docs[0]?.data())).not.toContain(secret);
    }
    printed = [];
    expect(await runDeleteCompany(VERIFY, io())).toBe(0);
    expect(printed.join('\n')).toContain('Clean: nothing of this company is left.');
  });

  it('a crash in one phase leaves A blocked; the same command resumes and finishes', async () => {
    let failures = 1;
    const crashing = (bucket: string, max: number): DeletionStore => {
      const real = adminDeletionStore(bucket, max);
      return {
        ...real,
        deleteSubcollection: (cid, name) => {
          if (name === 'items' && failures > 0) {
            failures -= 1;
            return Promise.reject(Object.assign(new Error('injected'), { code: 4 }));
          }
          return real.deleteSubcollection(cid, name);
        },
      };
    };
    const before = await allDocs();
    expect(await runDeleteCompany(APPLY, io(crashing))).toBe(1);
    expect(printed.join('\n')).toContain('Stopped during phase items (4)');
    const company = (await db().doc(`companies/${COMPANY_A}`).get()).data();
    expect(company?.['status']).toBe('deletion_pending');
    expect(company?.['accessMode']).toBe('blocked');
    expect((await db().doc(`deletedCompanies/${COMPANY_A}`).get()).data()).toMatchObject({
      status: 'purging',
      phase: 'items',
    });
    expect((await db().collection(`companies/${COMPANY_A}/stockMovements`).get()).size).toBe(0);
    expect((await db().collection(`companies/${COMPANY_A}/items`).get()).size).toBe(30);
    // Mirrors went first: A is already gone from everyone's company list.
    expect(
      (await db().doc(`users/${actors.alice.uid}/memberships/${COMPANY_A}`).get()).exists,
    ).toBe(false);
    printed = [];
    expect(await runDeleteCompany(APPLY, io(crashing))).toBe(0);
    expect(printed.join('\n')).toContain('Resuming the purge at phase items.');
    expect((await db().collection('operatorAuditLog').get()).size).toBe(1);
    expect(outsideA(await allDocs())).toBe(outsideA(before));
    printed = [];
    expect(await runDeleteCompany(VERIFY, io())).toBe(0);
  });

  it('refuses while an import is committing and moved in the last 15 minutes; writes nothing', async () => {
    await db()
      .doc(`companies/${COMPANY_A}/importJobs/j2`)
      .set({ status: 'committing', progressAt: new Date() });
    const before = await allDocs();
    expect(await runDeleteCompany(APPLY, io())).toBe(1);
    expect(printed.join('\n')).toMatch(/an import is committing/);
    expect([...(await allDocs())].sort()).toEqual([...before].sort());
  });

  it('a requester who is not an active manager: refused before the confirmation', async () => {
    const before = await allDocs();
    const asBob = APPLY.map((a) => (a === 'alice@example.com' ? 'bob@example.com' : a));
    expect(await runDeleteCompany(asBob, io())).toBe(1);
    expect(printed.join('\n')).toContain('the requester is not an active manager');
    expect([...(await allDocs())].sort()).toEqual([...before].sort());
  });
});
