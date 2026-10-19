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

  it.each([
    ['no --project', []],
    ['a non-demo project under the emulator', ['--project', 'pilotbin-prod', '--apply']],
    ['an unknown flag', ['--project', PROJECT_ID, '--force']],
  ])('refuses %s', async (_label, args) => {
    await expect(seed(args)).rejects.toMatchObject({ code: 1 });
    expect(await read('platformConfig/global')).toBeUndefined();
  });
});
