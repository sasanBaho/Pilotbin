import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  assertProjectIsDemo,
  emulators,
  PROJECT_ID,
  readRepoFile,
  REPO_ROOT,
  TEST_CONFIG,
} from '../support/emulators';

/**
 * D-051: the test emulators (firebase.test.json, `emulator-tests` project) share no port or
 * project with the dev emulators (firebase.json, `default` project), so tests can run while
 * `pnpm dev:emulators` is up. scripts/check-emulator-isolation.mjs enforces it before every run.
 */
const run = promisify(execFile);
const GUARD = 'scripts/check-emulator-isolation.mjs';

type Json = Record<string, unknown>;
const readJson = (path: string) => JSON.parse(readRepoFile(path)) as Json;

/** Runs the guard against edited copies of the three files. */
async function guard(edit: { dev?: Json; test?: Json; rc?: Json } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'emulator-isolation-'));
  const files = {
    dev: edit.dev ?? readJson('firebase.json'),
    test: edit.test ?? readJson(TEST_CONFIG),
    rc: edit.rc ?? readJson('.firebaserc'),
  };
  const args: string[] = [GUARD];
  for (const [key, value] of Object.entries(files)) {
    const path = join(dir, `${key}.json`);
    writeFileSync(path, JSON.stringify(value));
    args.push(`--${key}`, path);
  }
  return run(process.execPath, args, { cwd: REPO_ROOT }).then(
    () => ({ ok: true, stderr: '' }),
    (error: unknown) => ({ ok: false, stderr: (error as { stderr: string }).stderr }),
  );
}

function withTestEmulator(name: string, value: unknown): Json {
  const config = readJson(TEST_CONFIG);
  return { ...config, emulators: { ...(config['emulators'] as Json), [name]: value } };
}

const devEmulators = readJson('firebase.json')['emulators'] as Record<string, { port?: number }>;
const devPort = (name: string) => {
  const port = devEmulators[name]?.port;
  if (port === undefined) throw new Error(`firebase.json has no ${name} port`);
  return port;
};

beforeAll(() => {
  assertProjectIsDemo();
});

describe('test and dev emulators are isolated (D-051)', () => {
  it('this run is on the test project and the test emulator hosts', () => {
    expect(process.env['GCLOUD_PROJECT']).toBe(PROJECT_ID);
    expect(process.env['FIRESTORE_EMULATOR_HOST']).toBe(
      `${emulators.firestore.host}:${String(emulators.firestore.port)}`,
    );
  });

  it('the real configs pass the guard', async () => {
    expect(await guard()).toEqual({ ok: true, stderr: '' });
  });

  it.each(['firestore', 'auth', 'functions', 'storage', 'hub', 'logging'])(
    'fails when the test %s emulator reuses its dev port',
    async (name) => {
      const current = (readJson(TEST_CONFIG)['emulators'] as Json)[name] as Json;
      const result = await guard({
        test: withTestEmulator(name, { ...current, port: devPort(name) }),
      });
      expect(result.ok).toBe(false);
      expect(result.stderr).toContain(`test ${name}.port uses port ${String(devPort(name))}`);
    },
  );

  it('fails when the test Firestore websocket reuses the dev one', async () => {
    const firestore = (readJson(TEST_CONFIG)['emulators'] as Json)['firestore'] as Json;
    const devWebsocket = (devEmulators['firestore'] as { websocketPort: number }).websocketPort;
    const result = await guard({
      test: withTestEmulator('firestore', { ...firestore, websocketPort: devWebsocket }),
    });
    expect(result.stderr).toContain('firestore.websocketPort');
  });

  it('fails when a test port is left to the CLI default', async () => {
    const config = readJson(TEST_CONFIG);
    const rest = Object.fromEntries(
      Object.entries(config['emulators'] as Json).filter(([name]) => name !== 'hub'),
    );
    const result = await guard({ test: { ...config, emulators: rest } });
    expect(result.stderr).toContain('test hub.port must be set explicitly');
  });

  it('fails when the test emulator UI is enabled', async () => {
    const result = await guard({
      test: withTestEmulator('ui', { enabled: true, host: '127.0.0.1', port: devPort('ui') + 1 }),
    });
    expect(result.stderr).toContain('test emulator UI must be disabled');
  });

  it.each([
    ['the dev project ID', (rc: Json) => rc['default'] as string],
    ['a non-demo project ID', () => 'pilotbin-dev'],
  ])('fails when the test project is %s', async (_label, pick) => {
    const rc = readJson('.firebaserc');
    const projects = rc['projects'] as Json;
    const result = await guard({
      rc: { ...rc, projects: { ...projects, 'emulator-tests': pick(projects) } },
    });
    expect(result.ok).toBe(false);
  });
});

describe('the port tables in the docs mirror the config files (D-051)', () => {
  const ROWS: Record<string, [string, 'port' | 'websocketPort']> = {
    Auth: ['auth', 'port'],
    Firestore: ['firestore', 'port'],
    'Firestore websocket': ['firestore', 'websocketPort'],
    Functions: ['functions', 'port'],
    Storage: ['storage', 'port'],
    Eventarc: ['eventarc', 'port'],
    'Cloud Tasks': ['tasks', 'port'],
    Hub: ['hub', 'port'],
    Logging: ['logging', 'port'],
    'Emulator UI': ['ui', 'port'],
  };
  type Block = Record<string, { port?: number; websocketPort?: number; enabled?: boolean }>;
  const devBlock = readJson('firebase.json')['emulators'] as Block;
  const testBlock = readJson(TEST_CONFIG)['emulators'] as Block;
  const cell = (block: Block, [name, key]: [string, 'port' | 'websocketPort']) =>
    block[name]?.enabled === false ? 'off' : String(block[name]?.[key]);

  it.each(['README.md', 'docs/ENVIRONMENT_SETUP.md', 'docs/TEST_STRATEGY.md'])('%s', (file) => {
    const rows = new Map(
      readRepoFile(file)
        .split('\n')
        .map((line) => line.split('|').map((c) => c.trim()))
        .filter((cells) => cells.length === 5 && (cells[1] ?? '') in ROWS)
        .map((cells) => [cells[1] ?? '', [cells[2], cells[3]]]),
    );
    expect([...rows.keys()].sort()).toEqual(Object.keys(ROWS).sort());
    for (const [label, source] of Object.entries(ROWS)) {
      expect(rows.get(label), `${file}: ${label}`).toEqual([
        cell(devBlock, source),
        cell(testBlock, source),
      ]);
    }
  });
});
