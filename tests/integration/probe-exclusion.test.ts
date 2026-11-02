import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PROBE_MANIFEST, PROBE_MARKER } from '../../functions/src/testing/probe-manifest';
import { REPO_ROOT } from '../support/emulators';

/**
 * D-032: the test probe can never be deployed. `pnpm test:emulators` builds both bundles first,
 * so these checks inspect the real build output.
 */

interface FunctionsConfig {
  source: string;
  codebase: string;
  ignore?: string[];
}
interface FirebaseConfig {
  functions: FunctionsConfig[];
  [key: string]: unknown;
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(join(REPO_ROOT, path), 'utf8'));

const deployConfig = readJson('firebase.json') as FirebaseConfig;
const testConfig = readJson('firebase.test.json') as FirebaseConfig;

const PROBE_SIGNATURES = [
  PROBE_MARKER,
  ...Object.keys(PROBE_MANIFEST),
  'assertProbeRuntime',
  'probe-entry',
  'src/testing/',
];

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** The subset of firebase-tools' ignore semantics used in firebase.json. */
function ignored(path: string, patterns: string[]): boolean {
  const segments = path.split('/');
  const base = segments.at(-1) ?? '';
  return patterns.some((pattern) => {
    if (pattern.startsWith('**/')) {
      // `!(name)` is minimatch's extglob "anything but name" (D-145: `**/.!(npmrc)`).
      const glob = (part: string) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      const rest = pattern
        .slice(3)
        .split(/!\(([^)]*)\)/)
        .map((part, i) => (i % 2 === 1 ? `(?!${glob(part)}$).*` : glob(part)))
        .join('');
      return segments.some((segment) => new RegExp(`^${rest}$`).test(segment)) || base === rest;
    }
    return segments[0] === pattern;
  });
}

describe('test probe exclusion (D-032)', () => {
  it('the deploy config has exactly one Functions codebase: functions/', () => {
    expect(deployConfig.functions.map(({ source, codebase }) => ({ source, codebase }))).toEqual([
      { source: 'functions', codebase: 'default' },
    ]);
    const pkg = readJson('functions/package.json') as { main: string };
    expect(pkg.main).toBe('lib/index.js');
  });

  it('firebase.test.json is the deploy config plus only the probe codebase (and its own emulator ports, D-051)', () => {
    const omit = (config: FirebaseConfig) =>
      Object.fromEntries(
        Object.entries(config).filter(([key]) => key !== 'functions' && key !== 'emulators'),
      );
    const testFunctions = testConfig.functions;
    const deployFunctions = deployConfig.functions;
    expect(omit(testConfig)).toEqual(omit(deployConfig));
    expect(testFunctions.slice(0, -1)).toEqual(deployFunctions);
    expect(testFunctions.at(-1)).toMatchObject({
      source: 'tests/probe-functions',
      codebase: 'probe',
    });
  });

  it('the deployable functions/ files are exactly package.json, its .npmrc and the production bundle', () => {
    const [functions] = deployConfig.functions;
    const root = join(REPO_ROOT, 'functions');
    const deployable = filesUnder(root)
      .map((path) => relative(root, path))
      .filter((path) => !ignored(path, functions?.ignore ?? []))
      .sort();
    // .npmrc lets Cloud Build's npm install the runtime dependencies (D-145); every other dotfile,
    // such as the emulators' .secret.local, stays out.
    expect(deployable).toEqual(['.npmrc', 'lib/index.js', 'package.json']);
    expect(readFileSync(join(root, '.npmrc'), 'utf8')).toMatch(/^legacy-peer-deps=true$/m);
  });

  it('the ignore helper reads `!(name)` as minimatch does', () => {
    const patterns = ['**/.!(npmrc)'];
    expect(ignored('.npmrc', patterns)).toBe(false);
    for (const path of ['.secret.local', '.env', '.env.pilotbin-prod', '.npmrc.bak', 'a/.git']) {
      expect(ignored(path, patterns), path).toBe(true);
    }
    expect(ignored('package.json', patterns)).toBe(false);
  });

  it('the production bundle contains no probe code', () => {
    const bundle = readFileSync(join(REPO_ROOT, 'functions/lib/index.js'), 'utf8');
    for (const signature of PROBE_SIGNATURES) expect(bundle, signature).not.toContain(signature);
  });

  it('positive control: the probe bundle does contain them, so the check above can fail', () => {
    const probe = readFileSync(join(REPO_ROOT, 'tests/probe-functions/lib/index.js'), 'utf8');
    for (const name of [PROBE_MARKER, ...Object.keys(PROBE_MANIFEST), 'assertProbeRuntime']) {
      expect(probe, name).toContain(name);
    }
  });
});
