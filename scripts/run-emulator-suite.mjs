#!/usr/bin/env node
// The emulator suite (TEST_STRATEGY §4–6) in groups, each in its own `firebase emulators:exec`
// against the TEST emulators (firebase.test.json, a demo- project), run one after another.
//
//   node scripts/run-emulator-suite.mjs            (pnpm test:emulators runs it after the builds)
//
// Why groups (D-088): the Functions emulator starts a Node worker, loading the whole bundle,
// for every concurrent call it can't serve with an idle worker, and never stops idle workers.
// Over the full suite a run grew to about 100 workers and ~15 GB, and on GitHub's runner the
// kernel killed the Firestore emulator (SIGKILL). A fresh emulator per group frees them.
//
// Every test file under tests/integration and tests/rules is in exactly one group (the list is
// read from disk and sorted). The suites that call every function (tenant isolation, the
// entitlement contract) each get a fresh emulator of their own: they start a worker per
// function. The rest go in groups of six. The rules files run last, together: their coverage
// gate reads what the rules tests evaluated (D-052).
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO = new URL('../', import.meta.url).pathname;
const TESTS = join(REPO, 'tests');
const GROUP_SIZE = 6;
/** Each calls every company-scoped function: a worker per function. */
const ALONE = ['integration/tenant-isolation.test.ts', 'integration/entitlement-contract.test.ts'];
/**
 * D-088 follow-up: run in parts, each with fresh emulators. Tenant isolation alone started a
 * worker for each of its 58 functions (~65 at once, ~17.5 GB measured locally) and ran CI's
 * runner out of memory (#206, #209). The file reads `variable` ("2/3") and keeps the tests of its
 * part, chosen by a hash of each name so none moves when others are added (tests/support/parts.ts).
 */
const SPLIT = {
  'integration/tenant-isolation.test.ts': { variable: 'TENANT_ISOLATION_PART', parts: 3 },
};

const list = (dir) =>
  readdirSync(join(TESTS, dir))
    .filter((name) => name.endsWith('.test.ts'))
    .sort()
    .map((name) => `${dir}/${name}`);

// The groups cover the top level of each folder; a test file further down would be skipped.
for (const dir of ['integration', 'rules']) {
  const nested = readdirSync(join(TESTS, dir), { recursive: true }).filter(
    (name) => String(name).includes('/') && String(name).endsWith('.test.ts'),
  );
  if (nested.length > 0) {
    console.error(
      `run-emulator-suite: test files in subfolders of tests/${dir}: ${nested.join(', ')}`,
    );
    process.exit(1);
  }
}

const integration = list('integration');
const rules = list('rules');
const rest = integration.filter((file) => !ALONE.includes(file));
/** Each group: its files, and the environment its vitest run gets (a part, for a split file). */
const groups = ALONE.filter((file) => integration.includes(file)).flatMap((file) => {
  const split = SPLIT[file];
  if (split === undefined) return [{ files: [file], env: {} }];
  return Array.from({ length: split.parts }, (_, i) => ({
    files: [file],
    env: { [split.variable]: `${String(i + 1)}/${String(split.parts)}` },
  }));
});
for (let i = 0; i < rest.length; i += GROUP_SIZE) {
  groups.push({ files: rest.slice(i, i + GROUP_SIZE), env: {} });
}
groups.push({ files: rules, env: {} });

/** D-088: the runner's free memory after each group, on Linux (CI); nothing elsewhere. */
function printMemory(label) {
  if (process.platform !== 'linux') return;
  try {
    console.log(
      `run-emulator-suite: memory after ${label}\n${execFileSync('free', ['-m'], { encoding: 'utf8' })}`,
    );
  } catch {
    console.log(`run-emulator-suite: memory after ${label}: free not available`);
  }
}

/** Minutes and seconds, for the timing lines CI logs show. */
const took = (ms) =>
  `${String(Math.floor(ms / 60_000))}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`;
const suiteStart = Date.now();
const timings = [];

const failed = [];
for (const [i, { files, env }] of groups.entries()) {
  const label = `group ${String(i + 1)}/${String(groups.length)}`;
  const part = Object.entries(env)
    .map(([key, value]) => ` (${key}=${value})`)
    .join('');
  console.log(`\nrun-emulator-suite: ${label}: ${files.join(' ')}${part}`);
  const start = Date.now();
  const result = spawnSync(
    'pnpm',
    [
      'exec',
      'firebase',
      'emulators:exec',
      '--config',
      'firebase.test.json',
      '--project',
      'emulator-tests',
      '--only',
      // tasks: the import commit's chunks run through the Cloud Tasks emulator (D-153).
      'auth,firestore,functions,storage,tasks',
      `pnpm --filter @pilotbin/tests exec vitest run ${files.join(' ')}`,
    ],
    { cwd: REPO, stdio: 'inherit', env: { ...process.env, ...env } },
  );
  if (result.status !== 0) failed.push(label);
  const ms = Date.now() - start;
  timings.push(
    `${label}  ${took(ms)}  ${result.status === 0 ? 'passed' : 'FAILED'}  (${String(files.length)} files)${part}`,
  );
  console.log(`run-emulator-suite: ${label} took ${took(ms)}`);
  printMemory(label);
}

console.log(
  `\nrun-emulator-suite: timing\n  ${timings.join('\n  ')}\n  total     ${took(Date.now() - suiteStart)}`,
);

if (failed.length > 0) {
  console.error(`\nrun-emulator-suite: failed: ${failed.join(', ')}`);
  process.exit(1);
}
console.log(`\nrun-emulator-suite: all ${String(groups.length)} groups passed`);
