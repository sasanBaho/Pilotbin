#!/usr/bin/env node
// Preflight for `pnpm test:emulators` (D-051): the test emulators must never be able to touch
// the dev emulators. Checks, from the config files only (no ports are written here):
//   - firebase.test.json and firebase.json use no common port, and each has no internal clash;
//   - every port a test emulator opens is set explicitly (no silent CLI default);
//   - the test emulator UI is off;
//   - the test project (.firebaserc alias `emulator-tests`) differs from the dev project
//     (`default`), and both start with `demo-` so emulated code can never reach the cloud.
//
//   node scripts/check-emulator-isolation.mjs [--dev firebase.json] [--test firebase.test.json]
//                                             [--rc .firebaserc]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = new URL('../', import.meta.url).pathname;
const TEST_ALIAS = 'emulator-tests';

/** Emulators that `emulators:exec --only auth,firestore,functions,storage` starts (with hub/logging). */
const REQUIRED_TEST_PORTS = [
  'auth.port',
  'firestore.port',
  'firestore.websocketPort',
  'functions.port',
  'storage.port',
  'eventarc.port',
  'tasks.port',
  'hub.port',
  'logging.port',
];

function args(argv) {
  const out = { dev: 'firebase.json', test: 'firebase.test.json', rc: '.firebaserc' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (!(key in out) || argv[i + 1] === undefined) throw new Error(`Bad argument: ${argv[i]}`);
    out[key] = argv[i + 1];
  }
  return out;
}

const readJson = (path) => JSON.parse(readFileSync(resolve(ROOT, path), 'utf8'));

/** Every `port`/`websocketPort` in an emulators block, as { 'firestore.port': 8080, ... }. */
function ports(emulators) {
  const found = {};
  for (const [name, value] of Object.entries(emulators ?? {})) {
    if (typeof value !== 'object' || value === null) continue;
    if (name === 'ui' && value.enabled === false) continue;
    for (const key of ['port', 'websocketPort']) {
      if (value[key] !== undefined) found[`${name}.${key}`] = value[key];
    }
  }
  return found;
}

function check({ dev, test, rc }) {
  const problems = [];
  const devPorts = ports(readJson(dev).emulators);
  const testEmulators = readJson(test).emulators ?? {};
  const testPorts = ports(testEmulators);
  const projects = readJson(rc).projects ?? {};

  for (const [label, map] of [
    ['dev', devPorts],
    ['test', testPorts],
  ]) {
    const seen = new Map();
    for (const [name, port] of Object.entries(map)) {
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        problems.push(`${label} ${name}: invalid port ${String(port)}`);
      }
      if (seen.has(port))
        problems.push(`${label}: ${name} and ${seen.get(port)} share port ${port}`);
      seen.set(port, name);
    }
  }
  const devByPort = new Map(Object.entries(devPorts).map(([name, port]) => [port, name]));
  for (const [name, port] of Object.entries(testPorts)) {
    if (devByPort.has(port)) {
      problems.push(`test ${name} uses port ${port}, which dev uses for ${devByPort.get(port)}`);
    }
  }
  for (const name of REQUIRED_TEST_PORTS) {
    if (!(name in testPorts)) problems.push(`test ${name} must be set explicitly`);
  }
  if (testEmulators.ui?.enabled !== false) problems.push('test emulator UI must be disabled');

  const devProject = projects.default;
  const testProject = projects[TEST_ALIAS];
  if (typeof testProject !== 'string') problems.push(`.firebaserc has no "${TEST_ALIAS}" alias`);
  for (const [label, id] of [
    ['dev', devProject],
    ['test', testProject],
  ]) {
    if (typeof id === 'string' && !id.startsWith('demo-')) {
      problems.push(`${label} project "${id}" must start with demo-`);
    }
  }
  if (testProject === devProject)
    problems.push(`test and dev share project "${String(devProject)}"`);
  return problems;
}

try {
  const problems = check(args(process.argv.slice(2)));
  if (problems.length > 0) {
    console.error('Emulator isolation check FAILED (D-051):');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('Emulator isolation check passed: test and dev emulators share no port or project.');
} catch (error) {
  console.error(
    `Emulator isolation check failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
