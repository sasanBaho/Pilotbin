#!/usr/bin/env node
// ESLint over the whole repo, one process per TypeScript project, then one for everything else.
//
//   node scripts/lint.mjs [eslint options, e.g. --fix]      (pnpm lint runs it)
//
// Why (2026-10-27): typed linting keeps a TypeScript program per project in memory, and one
// `eslint .` held all four at once: about 3.4 GB at its peak, over the ~2 GB heap Node gets on
// GitHub's 2-core runner, so CI's lint died out of memory. Measured alone: apps/web 1.4 GB,
// functions 1.5 GB, packages/shared 0.8 GB, tests 1.2 GB (peak resident). Every run gets the
// same 2 GB heap here as on the runner, so a project that outgrows it fails locally too.
//
// Every tsconfig.json in the repo must be one of the projects (checked below), and the last run
// lints everything outside them, so no file is skipped (scripts/lib/lint-plan.mjs, tested).
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { failedRuns, HEAP_MB, lintRuns, PROJECTS, tsconfigDirs } from './lib/lint-plan.mjs';

const REPO = new URL('../', import.meta.url).pathname;

const unlisted = tsconfigDirs(REPO).filter((dir) => !PROJECTS.includes(dir));
if (unlisted.length > 0) {
  console.error(
    `lint: TypeScript projects not in scripts/lib/lint-plan.mjs: ${unlisted.join(', ')}`,
  );
  process.exit(1);
}

const eslint = join(
  dirname(createRequire(import.meta.url).resolve('eslint/package.json')),
  'bin/eslint.js',
);
const passThrough = process.argv.slice(2);
const runs = lintRuns();
const results = runs.map((args) => {
  console.log(`lint: ${args[0]}`);
  return spawnSync(
    process.execPath,
    [`--max-old-space-size=${String(HEAP_MB)}`, eslint, ...args, ...passThrough],
    { cwd: REPO, stdio: 'inherit' },
  );
});
const failed = failedRuns(runs, results);
if (failed.length > 0) {
  console.error(`lint: failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log('lint: all passed');
