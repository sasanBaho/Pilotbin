#!/usr/bin/env node
// Gives every trial claim written before D-188 its expiry: `expiresAt` = `lastClaimedAt` + 3
// years, so the TTL policy on trialClaims.expiresAt deletes it then (the Privacy policy says so).
//
//   node scripts/operator/backfill-trial-claims.mjs --project <id> [--apply]
//
// - Emulator (FIRESTORE_EMULATOR_HOST set): the project must start with `demo-`.
// - Cloud: Application Default Credentials (the owner's IAM identity; no key files).
// - Dry run unless --apply. Prints counts only: no claim ID (each is a keyed hash of a person).
// - Never changes a claim that already has `expiresAt` (createCompany writes it since D-188).
// - A claim with no readable `lastClaimedAt` uses `firstClaimedAt`; with neither, the run's own
//   time (`malformed`), so it still expires.
// - Each update is conditional on the document not having changed since it was read: a claim that
//   createCompany rewrote in between already has its expiry (`changed`).
// - The same arithmetic as `trialClaimExpiresAtMs` (packages/shared/src/constants/trial.ts); the
//   emulator test checks the two agree.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

export const TRIAL_CLAIM_RETENTION_YEARS = 3;

export function expiresAtMs(lastClaimedAtMs) {
  const at = new Date(lastClaimedAtMs);
  at.setUTCFullYear(at.getUTCFullYear() + TRIAL_CLAIM_RETENTION_YEARS);
  return at.getTime();
}

const isTimestamp = (value) => value instanceof Timestamp;

function parseArgs(argv) {
  const args = { project: undefined, apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--project') args.project = argv[(i += 1)];
    else if (arg === '--apply') args.apply = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.project) throw new Error('--project <id> is required (no default project).');
  return args;
}

async function main() {
  const { project, apply } = parseArgs(process.argv.slice(2));
  const emulator = process.env.FIRESTORE_EMULATOR_HOST;
  if (emulator && !project.startsWith('demo-')) {
    throw new Error(
      `Refusing: FIRESTORE_EMULATOR_HOST is set but project "${project}" is not demo-*.`,
    );
  }
  if (!emulator && project.startsWith('demo-')) {
    throw new Error(
      'Refusing: demo-* projects exist only in the emulator; set FIRESTORE_EMULATOR_HOST.',
    );
  }
  const target = emulator ? `emulator ${emulator} (${project})` : `project ${project}`;
  console.log(
    `backfill-trial-claims → ${target}${apply ? '' : ' [dry run: pass --apply to write]'}`,
  );

  const db = getFirestore(initializeApp({ projectId: project }));
  const claims = await db.collection('trialClaims').get();
  const nowMs = Date.now();
  const totals = { ok: 0, set: 0, wouldSet: 0, malformed: 0, changed: 0 };
  for (const claim of claims.docs) {
    const data = claim.data();
    if (isTimestamp(data.expiresAt)) {
      totals.ok += 1;
      continue;
    }
    const base = isTimestamp(data.lastClaimedAt)
      ? data.lastClaimedAt.toMillis()
      : isTimestamp(data.firstClaimedAt)
        ? data.firstClaimedAt.toMillis()
        : null;
    if (base === null) totals.malformed += 1;
    const expiresAt = Timestamp.fromMillis(expiresAtMs(base ?? nowMs));
    if (!apply) {
      totals.wouldSet += 1;
      continue;
    }
    try {
      await claim.ref.update({ expiresAt }, { lastUpdateTime: claim.updateTime });
      totals.set += 1;
    } catch (error) {
      // FAILED_PRECONDITION (9): rewritten since the read, so createCompany already set it.
      if (error?.code === 9 || error?.code === 'failed-precondition') totals.changed += 1;
      else throw error;
    }
  }
  console.log(
    `done: ${claims.size} claims; ${apply ? `set ${totals.set}` : `would set ${totals.wouldSet}`}, already set ${totals.ok}, without a claim date ${totals.malformed}, changed meanwhile ${totals.changed}`,
  );
}

// Run only as a command, so a test can import expiresAtMs.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(
      `backfill-trial-claims failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });
}
