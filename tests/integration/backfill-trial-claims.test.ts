import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { trialClaimExpiresAtMs } from '@pilotbin/shared';
import { collection, doc, getDocs, setDoc, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expiresAtMs } from '../../scripts/operator/backfill-trial-claims.mjs';
import { asAdmin } from '../support/actors';
import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
} from '../support/emulators';

/** scripts/operator/backfill-trial-claims.mjs (D-188), run against the test emulator. */
const run = promisify(execFile);
const EMULATOR_HOST = `${emulators.firestore.host}:${String(emulators.firestore.port)}`;
const ID = (n: number) => `v1_e_${String(n).padStart(64, '0')}`;
const AT = Date.UTC(2026, 9, 20, 14, 5);
const LATER = Date.UTC(2026, 10, 2, 9, 30);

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

/** Claims as they are before D-188 (no expiry), one already with one, one malformed. */
beforeEach(async () => {
  await env.clearFirestore();
  await asAdmin(env, async (db) => {
    const claim = (first: number, last: number, extra: Record<string, unknown> = {}) => ({
      kind: 'email',
      keyVersion: 1,
      firstClaimedAt: Timestamp.fromMillis(first),
      lastClaimedAt: Timestamp.fromMillis(last),
      claimCount: 1,
      ...extra,
    });
    await setDoc(doc(db, `trialClaims/${ID(1)}`), claim(AT, AT));
    await setDoc(doc(db, `trialClaims/${ID(2)}`), claim(AT, LATER, { claimCount: 2 }));
    await setDoc(
      doc(db, `trialClaims/${ID(3)}`),
      claim(AT, AT, { expiresAt: Timestamp.fromMillis(Date.UTC(2030, 0, 1)) }),
    );
    await setDoc(doc(db, `trialClaims/${ID(4)}`), { kind: 'uid', keyVersion: 1 });
  });
});

async function backfill(args: string[]) {
  return run(process.execPath, ['scripts/operator/backfill-trial-claims.mjs', ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, FIRESTORE_EMULATOR_HOST: EMULATOR_HOST },
  });
}

async function expiries(): Promise<Record<string, number | undefined>> {
  const out: Record<string, number | undefined> = {};
  await asAdmin(env, async (db) => {
    for (const d of (await getDocs(collection(db, 'trialClaims'))).docs) {
      out[d.id] = (d.get('expiresAt') as Timestamp | undefined)?.toMillis();
    }
  });
  return out;
}

describe('scripts/operator/backfill-trial-claims.mjs (D-188)', () => {
  it('the script and createCompany compute the same expiry', () => {
    for (const at of [AT, LATER, Date.UTC(2028, 1, 29, 23, 59)]) {
      expect(expiresAtMs(at)).toBe(trialClaimExpiresAtMs(at));
    }
  });

  it('dry run by default: counts only, no claim ID, nothing written', async () => {
    const { stdout } = await backfill(['--project', PROJECT_ID]);
    expect(stdout).toContain('[dry run: pass --apply to write]');
    expect(stdout).toContain(
      'done: 4 claims; would set 3, already set 1, without a claim date 1, changed meanwhile 0',
    );
    for (const n of [1, 2, 3, 4]) expect(stdout).not.toContain(ID(n));
    expect(await expiries()).toEqual({
      [ID(1)]: undefined,
      [ID(2)]: undefined,
      [ID(3)]: Date.UTC(2030, 0, 1),
      [ID(4)]: undefined,
    });
  });

  it('--apply: 3 years after the last trial; one already set is left; a malformed one still expires', async () => {
    const before = Date.now();
    const { stdout } = await backfill(['--project', PROJECT_ID, '--apply']);
    expect(stdout).toContain('set 3, already set 1, without a claim date 1');
    const set = await expiries();
    expect(set[ID(1)]).toBe(trialClaimExpiresAtMs(AT));
    expect(set[ID(2)]).toBe(trialClaimExpiresAtMs(LATER));
    expect(set[ID(3)]).toBe(Date.UTC(2030, 0, 1));
    expect(set[ID(4)]).toBeGreaterThanOrEqual(trialClaimExpiresAtMs(before));
  });

  it('a second run changes nothing', async () => {
    await backfill(['--project', PROJECT_ID, '--apply']);
    const first = await expiries();
    const { stdout } = await backfill(['--project', PROJECT_ID, '--apply']);
    expect(stdout).toContain('set 0, already set 4');
    expect(await expiries()).toEqual(first);
  });

  it('refuses a cloud project while pointed at the emulator', async () => {
    await expect(backfill(['--project', 'pilotbin-prod'])).rejects.toThrow(/not demo-\*/u);
  });
});
