// The plan of scripts/lint.mjs: one ESLint run per TypeScript project, then one for the rest.
// Pure, so tests/integration/lint-plan.test.ts can check it without running ESLint.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Every TypeScript project, each linted in a process of its own. */
export const PROJECTS = Object.freeze([
  'apps/site',
  'apps/web',
  'functions',
  'packages/shared',
  'tests',
]);
/** The heap of each run: what Node gets on GitHub's 2-core runner. */
export const HEAP_MB = 2048;

const SKIP = new Set(['node_modules', '.git', '.next', 'out', 'lib', 'dist', 'coverage']);

/** Folders under `root` holding a tsconfig.json (the root's own base config aside). */
export function tsconfigDirs(root, dir = '', found = []) {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.isDirectory() && !SKIP.has(entry.name)) {
      tsconfigDirs(root, join(dir, entry.name), found);
    } else if (entry.name === 'tsconfig.json' && dir !== '') {
      found.push(dir);
    }
  }
  return found;
}

/** The ESLint arguments of each run: each project, then everything outside them. */
export function lintRuns(projects = PROJECTS) {
  return [
    ...projects.map((project) => [project]),
    ['.', ...projects.flatMap((project) => ['--ignore-pattern', `${project}/**`])],
  ];
}

/** The runs that failed, from each run's exit status (null with a signal is a failure too). */
export function failedRuns(runs, results) {
  return runs
    .map((args, i) => ({ target: args[0], result: results[i] }))
    .filter(({ result }) => result === undefined || result.status !== 0)
    .map(({ target, result }) => `${target} (exit ${String(result?.status ?? result?.signal)})`);
}
