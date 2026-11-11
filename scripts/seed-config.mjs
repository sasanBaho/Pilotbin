#!/usr/bin/env node
// Seeds platformConfig/global and plans/trial from scripts/seed/config.json (D-031).
//
//   node scripts/seed-config.mjs --project <id> [--apply] [--add-missing | --set <key> | --overwrite] [--doc <path>]
//
// - Emulator (FIRESTORE_EMULATOR_HOST set): the project must start with `demo-`.
// - Cloud: Application Default Credentials (the owner's IAM identity; no key files). Without
//   --apply it only prints what it would do (dry run).
// - Default: missing documents are created; existing documents are left alone.
// - --add-missing: also adds the top-level keys an existing document lacks, with the fixture's
//   values; keys already present are never changed (D-057: introducing repeatTrialDays).
// - --set <key>: replaces exactly one top-level key, in the one seed document that defines it,
//   with the fixture's value; the document must already exist. Nothing else changes.
// - --overwrite: replaces whole documents with the fixture (resets every value).
// - --doc <path>: only that seed document (e.g. `--doc plans/starter --overwrite` turns the old
//   placeholder into the paid plan, D-178, without touching platformConfig/global).
// Values are validated by the shared schemas in packages/shared (config-seed.test.ts) and in the
// emulator suite, which runs this script.
import { readFileSync } from 'node:fs';

import { initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const SEED = JSON.parse(readFileSync(new URL('./seed/config.json', import.meta.url), 'utf8'));
const UPDATED_BY = 'seed-config';
const STAMP_KEYS = new Set(['updatedAt', 'updatedBy']);

function parseArgs(argv) {
  const args = { project: undefined, apply: false, mode: 'create', key: undefined, doc: undefined };
  const setMode = (mode) => {
    if (args.mode !== 'create')
      throw new Error('Use only one of --add-missing, --set, --overwrite.');
    args.mode = mode;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--project') args.project = argv[(i += 1)];
    else if (arg === '--apply') args.apply = true;
    else if (arg === '--doc') {
      args.doc = argv[(i += 1)];
      if (!args.doc || !Object.hasOwn(SEED, args.doc)) {
        throw new Error(`--doc needs one of: ${Object.keys(SEED).join(', ')}`);
      }
    } else if (arg === '--overwrite') setMode('overwrite');
    else if (arg === '--add-missing') setMode('add-missing');
    else if (arg === '--set') {
      setMode('set');
      args.key = argv[(i += 1)];
      if (!args.key || args.key.startsWith('--')) throw new Error('--set needs a key name.');
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.project) throw new Error('--project <id> is required (no default project).');
  return args;
}

/** The single seed document that defines `key` at the top level. */
function documentForKey(key) {
  if (STAMP_KEYS.has(key)) throw new Error(`"${key}" is written by the script, not seeded.`);
  const paths = Object.entries(SEED)
    .filter(([, values]) => Object.hasOwn(values, key))
    .map(([path]) => path);
  if (paths.length === 0) throw new Error(`No seed document defines "${key}".`);
  if (paths.length > 1)
    throw new Error(`"${key}" is defined in several documents: ${paths.join(', ')}`);
  return paths[0];
}

const stamp = () => ({ updatedAt: FieldValue.serverTimestamp(), updatedBy: UPDATED_BY });

async function main() {
  const { project, apply, mode, key, doc } = parseArgs(process.argv.slice(2));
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
  const keyPath = mode === 'set' ? documentForKey(key) : undefined;
  const target = emulator ? `emulator ${emulator} (${project})` : `project ${project}`;
  console.log(
    `seed-config → ${target} [mode: ${mode}]${apply ? '' : ' [dry run: pass --apply to write]'}`,
  );

  const db = getFirestore(initializeApp({ projectId: project }));
  for (const [path, values] of Object.entries(SEED)) {
    if (keyPath !== undefined && path !== keyPath) continue;
    if (doc !== undefined && path !== doc) continue;
    const ref = db.doc(path);
    const snapshot = await ref.get();
    const existing = snapshot.exists ? snapshot.data() : undefined;

    if (mode === 'set') {
      if (existing === undefined) {
        throw new Error(`${path} does not exist; run without --set to create it first.`);
      }
      const change = { [key]: values[key] };
      if (!apply) {
        console.log(
          `  would set ${path}.${key}: ${JSON.stringify(existing[key])} → ${JSON.stringify(values[key])}`,
        );
        continue;
      }
      await ref.update({ ...change, ...stamp() });
      console.log(`  set    ${path}.${key} = ${JSON.stringify(values[key])}`);
      continue;
    }

    if (existing !== undefined && mode === 'add-missing') {
      const missing = Object.keys(values).filter((name) => !Object.hasOwn(existing, name));
      if (missing.length === 0) {
        console.log(`  ok     ${path} (no missing keys)`);
        continue;
      }
      const added = Object.fromEntries(missing.map((name) => [name, values[name]]));
      if (!apply) {
        console.log(`  would add to ${path}: ${JSON.stringify(added)}`);
        continue;
      }
      await ref.update({ ...added, ...stamp() });
      console.log(`  added  ${path}: ${missing.join(', ')}`);
      continue;
    }

    if (existing !== undefined && mode !== 'overwrite') {
      console.log(`  skip   ${path} (exists; --add-missing, --set <key> or --overwrite to change)`);
      continue;
    }
    const verb = existing !== undefined ? 'replace' : 'create';
    if (!apply) {
      console.log(`  would ${verb} ${path}: ${JSON.stringify(values)}`);
      continue;
    }
    await ref.set({ ...values, ...stamp() });
    console.log(`  ${verb} ${path}`);
  }
}

main().catch((error) => {
  console.error(`seed-config failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
