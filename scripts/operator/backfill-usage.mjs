#!/usr/bin/env node
// Creates companies/{cid}/meta/usage for companies created before Phase 2 slice 3 (D-067).
//
//   node scripts/operator/backfill-usage.mjs --project <id> [--apply]
//
// - Emulator (FIRESTORE_EMULATOR_HOST set): the project must start with `demo-`.
// - Cloud: Application Default Credentials (the owner's IAM identity; no key files).
// - Dry run unless --apply: prints what it would create.
// - Never overwrites. A company that already has meta/usage is reported and left alone: `ok`
//   when the stored counts match a fresh count, `drift` (both shown) when they differ, and
//   `malformed` when the document is not valid. Fixing drift is a separate, deliberate step.
// - Counts with aggregation queries: active members, pending invites, items. storageBytes is 0
//   (nothing is stored in Storage yet). Writes with create(), so it can never replace a counter
//   another writer created in the meantime.
// While a company has no meta/usage, every operation that changes its counts fails closed
// (INTERNAL), so the counts cannot change between counting and creating.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const COUNT_KEYS = ['activeMemberCount', 'pendingInviteCount', 'itemCount', 'storageBytes'];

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

function validUsage(data) {
  return (
    data !== undefined &&
    Object.keys(data).length === COUNT_KEYS.length &&
    COUNT_KEYS.every((key) => Number.isInteger(data[key]) && data[key] >= 0)
  );
}

async function count(query) {
  return (await query.count().get()).data().count;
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
  console.log(`backfill-usage → ${target}${apply ? '' : ' [dry run: pass --apply to write]'}`);

  const db = getFirestore(initializeApp({ projectId: project }));
  const companies = await db.collection('companies').select().get();
  const totals = { created: 0, wouldCreate: 0, ok: 0, drift: 0, malformed: 0 };
  for (const company of companies.docs) {
    const ref = company.ref.collection('meta').doc('usage');
    const counted = {
      activeMemberCount: await count(
        company.ref.collection('members').where('status', '==', 'active'),
      ),
      pendingInviteCount: await count(
        company.ref.collection('invites').where('status', '==', 'pending'),
      ),
      itemCount: await count(company.ref.collection('items')),
      storageBytes: 0,
    };
    const snapshot = await ref.get();
    const path = ref.path;
    if (snapshot.exists) {
      const stored = snapshot.data();
      if (!validUsage(stored)) {
        totals.malformed += 1;
        console.log(
          `  malformed ${path} (left unchanged; member operations fail closed until fixed)`,
        );
      } else if (COUNT_KEYS.every((key) => stored[key] === counted[key])) {
        totals.ok += 1;
        console.log(`  ok     ${path}`);
      } else {
        totals.drift += 1;
        console.log(
          `  drift  ${path}: stored ${JSON.stringify(stored)} counted ${JSON.stringify(counted)} (left unchanged)`,
        );
      }
      continue;
    }
    if (!apply) {
      totals.wouldCreate += 1;
      console.log(`  would create ${path}: ${JSON.stringify(counted)}`);
      continue;
    }
    await ref.create(counted);
    totals.created += 1;
    console.log(`  create ${path}: ${JSON.stringify(counted)}`);
  }
  console.log(
    `done: ${companies.size} companies; ${apply ? `created ${totals.created}` : `would create ${totals.wouldCreate}`}, ok ${totals.ok}, drift ${totals.drift}, malformed ${totals.malformed}`,
  );
}

main().catch((error) => {
  console.error(`backfill-usage failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
