import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { planDocSchema, platformConfigDocSchema } from '@pilotbin/shared';
import { doc, getDoc, setDoc, type DocumentData } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { asAdmin } from '../support/actors';
import { SEED } from '../support/config';
import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
} from '../support/emulators';

const run = promisify(execFile);
const EMULATOR_HOST = `${emulators.firestore.host}:${String(emulators.firestore.port)}`;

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
});

async function seed(args: string[], extraEnv: Record<string, string> = {}) {
  return run(process.execPath, ['scripts/seed-config.mjs', ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, FIRESTORE_EMULATOR_HOST: EMULATOR_HOST, ...extraEnv },
  });
}

async function read(path: string): Promise<DocumentData | undefined> {
  let data: DocumentData | undefined;
  await asAdmin(env, async (db) => {
    data = (await getDoc(doc(db, path))).data();
  });
  return data;
}

describe('scripts/seed-config.mjs (D-031)', () => {
  it('creates the paid plans (D-178) and the inactive placeholder (D-061) with --apply', async () => {
    await seed(['--project', PROJECT_ID, '--apply']);
    for (const path of [
      'plans/starter',
      'plans/ultra',
      'plans/premium',
      'plans/business',
    ] as const) {
      const plan = planDocSchema.parse(await read(path));
      expect(plan.active, path).toBe(path !== 'plans/business');
      expect(plan).toMatchObject(SEED[path] ?? {});
    }
  });

  it('--doc plans/starter --overwrite replaces only that plan (the old placeholder, D-178)', async () => {
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, 'plans/starter'), { name: 'Starter (placeholder)', active: false });
      await setDoc(doc(db, 'platformConfig/global'), { trialDays: 99 });
    });
    await seed(['--project', PROJECT_ID, '--doc', 'plans/starter', '--overwrite', '--apply']);
    expect(planDocSchema.parse(await read('plans/starter'))).toMatchObject(
      SEED['plans/starter'] ?? {},
    );
    expect(await read('platformConfig/global')).toEqual({ trialDays: 99 });
  });

  it('--add-missing adds the Phase 2 config keys to a live config without changing values', async () => {
    await seed(['--project', PROJECT_ID, '--apply']);
    await asAdmin(env, async (db) => {
      const live = Object.fromEntries(
        Object.entries(SEED['platformConfig/global'] ?? {}).filter(
          ([key]) =>
            !['rateLimits', 'inviteExpiryDays', 'recentSignInMinutes', 'trialBannerDays'].includes(
              key,
            ),
        ),
      );
      await setDoc(doc(db, 'platformConfig/global'), {
        ...live,
        trialDays: 14,
        updatedBy: 'owner',
      });
    });
    const { stdout } = await seed(['--project', PROJECT_ID, '--add-missing', '--apply']);
    expect(stdout).toContain(
      'added  platformConfig/global: rateLimits, inviteExpiryDays, recentSignInMinutes, trialBannerDays',
    );
    const after = platformConfigDocSchema.parse(await read('platformConfig/global'));
    expect(after).toMatchObject({ trialDays: 14, inviteExpiryDays: 7, recentSignInMinutes: 5 });
  });

  it('writes schema-valid platformConfig/global and plans/trial with --apply', async () => {
    const { stdout } = await seed(['--project', PROJECT_ID, '--apply']);
    expect(stdout).toContain('create platformConfig/global');
    const config = platformConfigDocSchema.parse(await read('platformConfig/global'));
    expect(config).toMatchObject({ ...SEED['platformConfig/global'], updatedBy: 'seed-config' });
    expect(planDocSchema.parse(await read('plans/trial'))).toMatchObject(SEED['plans/trial'] ?? {});
  });

  it('is a dry run without --apply', async () => {
    const { stdout } = await seed(['--project', PROJECT_ID]);
    expect(stdout).toContain('dry run');
    expect(await read('platformConfig/global')).toBeUndefined();
  });

  it('leaves existing documents alone unless --overwrite', async () => {
    await asAdmin(env, async (db) => {
      await setDoc(doc(db, 'platformConfig/global'), { trialDays: 14 });
    });
    const { stdout } = await seed(['--project', PROJECT_ID, '--apply']);
    expect(stdout).toContain('skip   platformConfig/global');
    expect(await read('platformConfig/global')).toEqual({ trialDays: 14 });
    await seed(['--project', PROJECT_ID, '--apply', '--overwrite']);
    expect((await read('platformConfig/global'))?.['trialDays']).toBe(30);
  });

  describe('--add-missing (D-057: adding a new config key to a live project)', () => {
    /** A config seeded before repeatTrialDays existed, with an owner-changed trialDays. */
    async function legacyConfig() {
      const legacy = Object.fromEntries(
        Object.entries(SEED['platformConfig/global'] ?? {}).filter(
          ([key]) => key !== 'repeatTrialDays',
        ),
      );
      await asAdmin(env, async (db) => {
        await setDoc(doc(db, 'platformConfig/global'), {
          ...legacy,
          trialDays: 14,
          updatedBy: 'owner',
        });
      });
    }

    it('adds only the missing keys and never changes existing values', async () => {
      await legacyConfig();
      const before = await read('platformConfig/global');
      const { stdout } = await seed(['--project', PROJECT_ID, '--add-missing', '--apply']);
      expect(stdout).toContain('added  platformConfig/global: repeatTrialDays');
      const after = await read('platformConfig/global');
      expect(after?.['repeatTrialDays']).toBe(0);
      expect(after?.['trialDays']).toBe(14);
      expect(after?.['defaultUnits']).toEqual(before?.['defaultUnits']);
      expect(after?.['updatedBy']).toBe('seed-config');
      expect(platformConfigDocSchema.safeParse(after).success).toBe(true);
      // plans/trial was missing, so it is created as usual.
      expect(planDocSchema.parse(await read('plans/trial'))).toMatchObject(
        SEED['plans/trial'] ?? {},
      );
    });

    it('is a dry run without --apply, and a no-op once nothing is missing', async () => {
      await legacyConfig();
      const before = await read('platformConfig/global');
      const dry = await seed(['--project', PROJECT_ID, '--add-missing']);
      expect(dry.stdout).toContain('would add to platformConfig/global: {"repeatTrialDays":0');
      expect(await read('platformConfig/global')).toEqual(before);
      await seed(['--project', PROJECT_ID, '--add-missing', '--apply']);
      const again = await seed(['--project', PROJECT_ID, '--add-missing', '--apply']);
      expect(again.stdout).toContain('ok     platformConfig/global (no missing keys)');
    });
  });

  describe('--set <key>', () => {
    it('replaces exactly the named key with the fixture value', async () => {
      await seed(['--project', PROJECT_ID, '--apply']);
      await asAdmin(env, async (db) => {
        await setDoc(
          doc(db, 'platformConfig/global'),
          { repeatTrialDays: 7, trialDays: 21 },
          { merge: true },
        );
      });
      const dry = await seed(['--project', PROJECT_ID, '--set', 'repeatTrialDays']);
      expect(dry.stdout).toContain('would set platformConfig/global.repeatTrialDays: 7 → 0');
      expect((await read('platformConfig/global'))?.['repeatTrialDays']).toBe(7);
      await seed(['--project', PROJECT_ID, '--set', 'repeatTrialDays', '--apply']);
      const after = await read('platformConfig/global');
      expect(after?.['repeatTrialDays']).toBe(0);
      expect(after?.['trialDays']).toBe(21);
    });

    it.each([
      ['a key no seed document defines', ['--set', 'freeForever']],
      ['a script-owned key', ['--set', 'updatedBy']],
      ['a missing key name', ['--set']],
      ['two modes at once', ['--set', 'repeatTrialDays', '--add-missing']],
      ['--overwrite with --add-missing', ['--overwrite', '--add-missing']],
    ])('refuses %s and writes nothing', async (_label, args) => {
      await seed(['--project', PROJECT_ID, '--apply']);
      const before = await read('platformConfig/global');
      await expect(seed(['--project', PROJECT_ID, ...args, '--apply'])).rejects.toMatchObject({
        code: 1,
      });
      expect(await read('platformConfig/global')).toEqual(before);
    });

    it('refuses when the document does not exist yet', async () => {
      await expect(
        seed(['--project', PROJECT_ID, '--set', 'repeatTrialDays', '--apply']),
      ).rejects.toMatchObject({ code: 1 });
      expect(await read('platformConfig/global')).toBeUndefined();
    });
  });

  it.each([
    ['no --project', []],
    ['a non-demo project under the emulator', ['--project', 'pilotbin-prod', '--apply']],
    ['an unknown flag', ['--project', PROJECT_ID, '--force']],
  ])('refuses %s', async (_label, args) => {
    await expect(seed(args)).rejects.toMatchObject({ code: 1 });
    expect(await read('platformConfig/global')).toBeUndefined();
  });
});
