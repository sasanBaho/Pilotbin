#!/usr/bin/env node
// Seeds platformConfig/global and plans/trial from scripts/seed/config.json (D-031).
//
//   node scripts/seed-config.mjs --project <id> [--apply] [--overwrite]
//
// - Emulator (FIRESTORE_EMULATOR_HOST set): the project must start with `demo-`.
// - Cloud: Application Default Credentials (the owner's IAM identity; no key files). Without
//   --apply it only prints what it would do (dry run).
// - Existing documents are left alone unless --overwrite is given; the output says which.
// Values are validated by the shared schemas in packages/shared (config-seed.test.ts) and in the
// emulator suite, which runs this script.
import { readFileSync } from 'node:fs';

import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const SEED = JSON.parse(readFileSync(new URL('./seed/config.json', import.meta.url), 'utf8'));
const UPDATED_BY = 'seed-config';

function parseArgs(argv) {
  const args = { project: undefined, apply: false, overwrite: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--project') args.project = argv[(i += 1)];
    else if (arg === '--apply') args.apply = true;
    else if (arg === '--overwrite') args.overwrite = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.project) throw new Error('--project <id> is required (no default project).');
  return args;
}

async function main() {
  const { project, apply, overwrite } = parseArgs(process.argv.slice(2));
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
  console.log(`seed-config → ${target}${apply ? '' : ' [dry run: pass --apply to write]'}`);

  const db = getFirestore(initializeApp({ projectId: project }));
  for (const [path, values] of Object.entries(SEED)) {
    const ref = db.doc(path);
    const exists = (await ref.get()).exists;
    if (exists && !overwrite) {
      console.log(`  skip   ${path} (exists; --overwrite to replace)`);
      continue;
    }
    const verb = exists ? 'replace' : 'create';
    if (!apply) {
      console.log(`  would ${verb} ${path}: ${JSON.stringify(values)}`);
      continue;
    }
    await ref.set({ ...values, updatedAt: FieldValue.serverTimestamp(), updatedBy: UPDATED_BY });
    console.log(`  ${verb} ${path}`);
  }
}

main().catch((error) => {
  console.error(`seed-config failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
