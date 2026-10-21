import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteDoc, doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedSubscription,
  seedTenants,
  seedUsage,
  type Actors,
} from '../support/actors';
import { clearAuth } from '../support/auth-emulator';
import { call } from '../support/callables';
import { seedConfig } from '../support/config';
import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
} from '../support/emulators';

/** scripts/operator/backfill-usage.mjs (D-067, amendment a), run against the test emulator. */
const run = promisify(execFile);
const EMULATOR_HOST = `${emulators.firestore.host}:${String(emulators.firestore.port)}`;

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

/** Companies as they are on pilotbin-dev before this slice: no meta/usage. */
beforeEach(async () => {
  await env.clearFirestore();
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
  const expires = Timestamp.fromMillis(Date.now() + 86_400_000);
  const invite = (status: string, email: string) => ({
    email,
    role: 'employee',
    status,
    tokenHash: 'ab'.repeat(32),
    expiresAt: expires,
    createdBy: actors.alice.uid,
    createdAt: Timestamp.now(),
  });
  await asAdmin(env, async (db) => {
    for (const cid of [COMPANY_A, COMPANY_B]) {
      await deleteDoc(doc(db, `companies/${cid}/meta/usage`));
    }
    await setDoc(
      doc(db, `companies/${COMPANY_A}/invites/aaaaaaaaaaaaaaaaaaa1`),
      invite('pending', 'p1@example.com'),
    );
    await setDoc(
      doc(db, `companies/${COMPANY_A}/invites/aaaaaaaaaaaaaaaaaaa2`),
      invite('pending', 'p2@example.com'),
    );
    await setDoc(
      doc(db, `companies/${COMPANY_A}/invites/aaaaaaaaaaaaaaaaaaa3`),
      invite('revoked', 'r@example.com'),
    );
  });
});

async function backfill(args: string[], extraEnv: Record<string, string> = {}) {
  return run(process.execPath, ['scripts/operator/backfill-usage.mjs', ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, FIRESTORE_EMULATOR_HOST: EMULATOR_HOST, ...extraEnv },
  });
}

async function usage(companyId: string) {
  let data: Record<string, unknown> | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, `companies/${companyId}/meta/usage`))).data();
  });
  return data;
}

describe('scripts/operator/backfill-usage.mjs', () => {
  it('without the counter, member operations fail closed (INTERNAL)', async () => {
    const res = await call(
      'inviteMember',
      { companyId: COMPANY_A, email: 'new@example.com', role: 'employee' },
      actors.alice.idToken,
    );
    expect(res).toEqual({
      status: 500,
      body: { error: { status: 'INTERNAL', message: 'INTERNAL' } },
    });
  });

  it('dry run by default: reports what it would create and writes nothing', async () => {
    const { stdout } = await backfill(['--project', PROJECT_ID]);
    expect(stdout).toContain('[dry run: pass --apply to write]');
    expect(stdout).toContain(
      `would create companies/${COMPANY_A}/meta/usage: {"activeMemberCount":2,"pendingInviteCount":2,"itemCount":0,"storageBytes":0}`,
    );
    expect(await usage(COMPANY_A)).toBeUndefined();
    expect(await usage(COMPANY_B)).toBeUndefined();
  });

  it('--apply creates the counted values; member operations then work', async () => {
    await backfill(['--project', PROJECT_ID, '--apply']);
    expect(await usage(COMPANY_A)).toEqual({
      activeMemberCount: 2, // Alice and Bob; Eve is removed
      pendingInviteCount: 2, // the revoked invite does not count
      itemCount: 0,
      storageBytes: 0,
    });
    expect(await usage(COMPANY_B)).toEqual({
      activeMemberCount: 1,
      pendingInviteCount: 0,
      itemCount: 0,
      storageBytes: 0,
    });
    const res = await call(
      'inviteMember',
      { companyId: COMPANY_A, email: 'new@example.com', role: 'employee' },
      actors.alice.idToken,
    );
    expect(res.status).toBe(200);
  });

  it('never overwrites: an existing counter is reported ok, drift, or malformed and left alone', async () => {
    await asAdmin(env, async (db) => {
      await seedUsage(db, COMPANY_A, { activeMemberCount: 9, pendingInviteCount: 2 });
      await setDoc(doc(db, `companies/${COMPANY_B}/meta/usage`), { activeMemberCount: 'one' });
    });
    const { stdout } = await backfill(['--project', PROJECT_ID, '--apply']);
    expect(stdout).toContain(`drift  companies/${COMPANY_A}/meta/usage`);
    expect(stdout).toContain(`malformed companies/${COMPANY_B}/meta/usage`);
    expect(await usage(COMPANY_A)).toMatchObject({ activeMemberCount: 9 });
    expect(await usage(COMPANY_B)).toEqual({ activeMemberCount: 'one' });

    await asAdmin(env, (db) =>
      seedUsage(db, COMPANY_A, { activeMemberCount: 2, pendingInviteCount: 2 }),
    );
    expect((await backfill(['--project', PROJECT_ID])).stdout).toContain(
      `ok     companies/${COMPANY_A}/meta/usage`,
    );
  });

  it('refuses a non-demo project against the emulator, and a demo project without it', async () => {
    await expect(backfill(['--project', 'pilotbin-dev', '--apply'])).rejects.toThrow(/not demo-\*/);
    await expect(
      backfill(['--project', PROJECT_ID], { FIRESTORE_EMULATOR_HOST: '' }),
    ).rejects.toThrow(/exist only in the emulator/);
    expect(await usage(COMPANY_A)).toBeUndefined();
  });

  it('requires --project and rejects unknown flags', async () => {
    await expect(backfill([])).rejects.toThrow(/--project <id> is required/);
    await expect(backfill(['--project', PROJECT_ID, '--overwrite'])).rejects.toThrow(
      /Unknown argument/,
    );
  });
});
