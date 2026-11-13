import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import {
  COUNT_NAMES,
  EXCEPTION_STEPS,
  FIXED_LABELS,
  stepOf,
} from '../../scripts/lib/check-detail.mjs';
import { readRepoFile, REPO_ROOT } from '../support/emulators';

/**
 * The operator bundles (D-069, D-081) as the owner runs them, with a preload that kills the process
 * on any network use (exit 99): every refusal below happens before a single request, and prints
 * none of the secrets it was given. `pnpm test:emulators` builds the bundles first.
 */
const run = promisify(execFile);
const OPERATOR = 'scripts/operator/dist/operator.mjs';
const CHECKS = [
  'scripts/operator/dist/cloud-check-trials.mjs',
  'scripts/operator/dist/cloud-check-items.mjs',
  'scripts/operator/dist/cloud-check-photos.mjs',
  'scripts/operator/dist/cloud-check-lifecycle.mjs',
  'scripts/operator/dist/cloud-check-restock.mjs',
  'scripts/operator/dist/cloud-check-imports.mjs',
  'scripts/operator/dist/cloud-check-exports.mjs',
] as const;
const CID = '0123456789abcdef0123456789abcdef';

// Sentinels shaped like the real values, so the format guards accept them.
const DEBUG_TOKEN = '0f1e2d3c-4b5a-4968-8776-655443322110';
const API_KEY = `AIza${'S'.repeat(35)}`;
const APP_ID = '1:123456789012:web:abcdef0123456789';
const KEY_FILE = '/Users/someone/secret-key-file.json';
const VALID = {
  APP_CHECK_DEBUG_TOKEN: DEBUG_TOKEN,
  NEXT_PUBLIC_FIREBASE_API_KEY: API_KEY,
  NEXT_PUBLIC_FIREBASE_APP_ID: APP_ID,
  // Read by cloud-check-photos and cloud-check-imports (D-094, D-143).
  NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: 'pilotbin-dev.firebasestorage.app',
};
const SECRETS = [DEBUG_TOKEN, API_KEY, APP_ID, KEY_FILE];

function cleanEnv(): Record<string, string> {
  const strip =
    /^(FIRESTORE_EMULATOR_HOST|FIREBASE_|FUNCTIONS_EMULATOR|GCLOUD_PROJECT|GOOGLE_CLOUD_PROJECT|GOOGLE_APPLICATION_CREDENTIALS|NEXT_PUBLIC_|APP_CHECK_)/;
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !strip.test(entry[0]),
    ),
  );
}

async function launch(script: string, args: string[], env: Record<string, string>) {
  try {
    const { stdout, stderr } = await run(
      process.execPath,
      ['--import', `${REPO_ROOT}tests/support/no-network.mjs`, script, ...args],
      { cwd: REPO_ROOT, env: { ...cleanEnv(), ...env }, timeout: 20_000 },
    );
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

async function expectRefusal(
  script: string,
  args: string[],
  message: RegExp,
  env: Record<string, string> = {},
) {
  const { code, out } = await launch(script, args, env);
  expect(out).not.toContain('NETWORK-USED');
  expect(code).toBe(1);
  expect(out).toMatch(message);
  for (const secret of SECRETS) expect(out).not.toContain(secret);
}

const extend = (project: string, ...extra: string[]) => [
  'extend-trial',
  '--project',
  project,
  '--company',
  CID,
  '--until',
  '2026-11-30',
  '--reason',
  'test',
  ...extra,
];

describe('scripts/operator/dist/operator.mjs refuses before any network use (D-069)', () => {
  it.each([
    ['no command', [], /Usage/],
    ['an unknown command', ['delete-company', '--project', 'pilotbin-dev'], /Usage/],
    [
      'no project',
      extend('').filter((a) => a !== '--project' && a !== ''),
      /--project is required/,
    ],
    ['production', extend('pilotbin-prod'), /only against pilotbin-dev/],
    ['a lookalike', extend('pilotbin-dev2'), /only against pilotbin-dev/],
    ['demo- without the emulator', extend('demo-pilotbin'), /only in the emulator/],
    [
      'a malformed company',
      ['suspend-company', '--project', 'pilotbin-dev', '--company', 'x'],
      /company ID/,
    ],
    ['--apply without a terminal', extend('pilotbin-dev', '--apply'), /interactive terminal/],
  ])('%s', async (_label, args, message) => {
    await expectRefusal(OPERATOR, args, message);
  });

  it('a key file, without printing its path', async () => {
    await expectRefusal(OPERATOR, extend('pilotbin-dev'), /never a key file/, {
      GOOGLE_APPLICATION_CREDENTIALS: KEY_FILE,
    });
  });

  it.each(['FIREBASE_AUTH_EMULATOR_HOST', 'FUNCTIONS_EMULATOR', 'FIREBASE_EMULATOR_HUB'])(
    'pilotbin-dev while %s is set',
    async (name) => {
      await expectRefusal(OPERATOR, extend('pilotbin-dev'), new RegExp(`${name} is set`), {
        [name]: '127.0.0.1:9099',
      });
    },
  );

  it('the emulator with a real project', async () => {
    await expectRefusal(OPERATOR, extend('pilotbin-dev'), /not demo-\*/, {
      FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
    });
  });

  it('pilotbin-dev with every guard passed reaches the network only after them (dry run)', async () => {
    const { code, out } = await launch(OPERATOR, extend('pilotbin-dev'), {});
    // The next step is the credentials lookup, which the preload stops.
    expect(out).toContain('extend-trial → project pilotbin-dev [dry run');
    expect(code).toBe(99);
  });
});

const DEV = ['--project', 'pilotbin-dev'];

describe.each(CHECKS)('%s refuses before any network use (D-069, D-081)', (CHECK) => {
  it.each([
    ['no arguments', []],
    ['an extra argument', [...DEV, '--apply']],
    ['an unknown flag', ['--projects', 'pilotbin-dev']],
  ])('%s: the usage line', async (_label, args) => {
    await expectRefusal(
      CHECK,
      args,
      new RegExp(`Usage: node ${CHECK.replace(/[/.]/g, '\\$&')} --project pilotbin-dev`),
      VALID,
    );
  });

  it.each(['pilotbin-prod', 'demo-pilotbin', 'pilotbin-dev2', ' pilotbin-dev'])(
    'the project %j',
    async (project) => {
      await expectRefusal(CHECK, ['--project', project], /only runs against pilotbin-dev/, VALID);
    },
  );

  it.each([
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_AUTH_EMULATOR_HOST',
    'FIREBASE_STORAGE_EMULATOR_HOST',
    'FIREBASE_EMULATOR_HUB',
    'FUNCTIONS_EMULATOR',
  ])('while %s is set', async (name) => {
    await expectRefusal(CHECK, DEV, new RegExp(`${name} is set`), {
      ...VALID,
      [name]: '127.0.0.1:8080',
    });
  });

  it('a key file', async () => {
    await expectRefusal(CHECK, DEV, /not a key file/, {
      ...VALID,
      GOOGLE_APPLICATION_CREDENTIALS: KEY_FILE,
    });
  });

  it.each(['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'NEXT_PUBLIC_FIREBASE_PROJECT_ID'])(
    'when %s names another project',
    async (name) => {
      await expectRefusal(CHECK, DEV, new RegExp(`${name} names a project other`), {
        ...VALID,
        [name]: 'pilotbin-prod',
      });
    },
  );

  it.each([
    ['APP_CHECK_DEBUG_TOKEN', 'not-a-uuid'],
    ['NEXT_PUBLIC_FIREBASE_API_KEY', 'AIzaShort'],
    ['NEXT_PUBLIC_FIREBASE_APP_ID', '1:123:ios:abc'],
  ])('a malformed %s', async (name, value) => {
    await expectRefusal(CHECK, DEV, new RegExp(name), { ...VALID, [name]: value });
  });

  it('without an interactive terminal (the password prompt)', async () => {
    await expectRefusal(CHECK, DEV, /interactive terminal/, VALID);
  });

  // D-113: only the items check takes --sweep-leftovers, once; it gets no further than without it.
  if (CHECK.includes('cloud-check-items')) {
    it('--sweep-leftovers passes the argument guard (then the password prompt refuses)', async () => {
      await expectRefusal(CHECK, [...DEV, '--sweep-leftovers'], /interactive terminal/, VALID);
    });
    it.each([
      ['twice', [...DEV, '--sweep-leftovers', '--sweep-leftovers']],
      ['before the project', ['--sweep-leftovers', ...DEV]],
      ['beside another flag', [...DEV, '--sweep-leftovers', '--apply']],
    ])('--sweep-leftovers %s: the usage line, which names it', async (_label, args) => {
      await expectRefusal(CHECK, args, /--project pilotbin-dev \[--sweep-leftovers\]/, VALID);
    });
  } else {
    it('refuses --sweep-leftovers (not its flag)', async () => {
      await expectRefusal(CHECK, [...DEV, '--sweep-leftovers'], /Usage: node /, VALID);
    });
  }
});

describe.each([
  'cloud-check-trials',
  'cloud-check-items',
  'cloud-check-photos',
  'cloud-check-lifecycle',
  'cloud-check-restock',
  'cloud-check-imports',
  'cloud-check-exports',
])('functions/src/operator/%s.ts output discipline', (name) => {
  const source = readRepoFile(`functions/src/operator/${name}.ts`);

  it('prints only PASS lines, allowlisted FAIL lines and refusals', () => {
    expect(source).not.toMatch(/console\.\w+\(|stdout\.write\(/);
    expect((source.match(/\bsay\([\s\S]*?\);/g) ?? []).sort()).toEqual(
      [
        "say(error instanceof Refusal ? error.message : failLine('setup', exceptionDetail(step, error)));",
        'say(ok ? `PASS ${name}` : failLine(name, detail));',
        ...(name === 'cloud-check-trials'
          ? [
              "say('… forcing a second run and waiting for it to log');",
              "say('… waiting for sweepTrials');",
              "say('… waiting for the ending run to log');",
            ]
          : name === 'cloud-check-items'
            ? [
                "say('… waiting for integrityCheck (a minute or more)');",
                // Leftover and left-behind lines (D-113), built only by check-sweep-rules.ts.
                'say(line);',
                'say(line);',
              ]
            : []),
      ].sort(),
    );
  });

  it('never prints an error message, and checks return details only from the helpers', () => {
    expect(source).toMatch(
      /} catch \(error\) \{\n\s+result = exceptionDetail\(step, error\);\n\s+}/,
    );
    expect(source).not.toContain("fixedDetail('exception')");
    expect(source).not.toMatch(/return [\w.?]+\.(body|message|error)[\w.?]*\s*;/);
    expect(source).not.toMatch(/return\s+['`"]/);
    expect(source).not.toMatch(/\|\|[ \t]*['`"]/);
  });

  it('every step it can report is in the step allowlist (its CHECKS keys and its sub-steps)', () => {
    const block = /export const CHECKS = \{([\s\S]*?)\} as const;/.exec(source)?.[1] ?? '';
    const keys = [...block.matchAll(/^ {2}([A-Za-z]+):/gm)].map((m) => stepOf(m[1]));
    const subSteps = [...source.matchAll(/step = '([^']+)';/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(3);
    for (const step of [...keys, ...subSteps]) expect(EXCEPTION_STEPS, step).toContain(step);
  });

  it('every label and count name it uses is in the allowlist (else it would print `unlisted`)', () => {
    const labels = [...source.matchAll(/fixedDetail\('([^']+)'\)/g)].map((m) => m[1]);
    const counts = [...source.matchAll(/countDetail\('([^']+)'/g)].map((m) => m[1]);
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) expect(FIXED_LABELS, label).toContain(label);
    for (const count of counts) expect(COUNT_NAMES, count).toContain(count);
    if (name === 'cloud-check-photos') {
      // The verdicts it passes through fixedDetail(verdict) (photo-check-rules.ts).
      for (const kind of [
        'appcheck-not-enforced',
        'control-refused',
        'race-state',
        'orphan-files',
        'staging-left',
      ]) {
        expect(FIXED_LABELS).toContain(kind);
      }
    }
    if (name === 'cloud-check-items') {
      // The REST outcomes it passes through fixedDetail(outcome.kind).
      for (const kind of ['index-building', 'index-missing']) {
        expect(FIXED_LABELS).toContain(kind);
      }
    }
  });
});

describe.each([
  'scripts/operator/dist/cloud-check-photos.mjs',
  'scripts/operator/dist/cloud-check-imports.mjs',
])('%s: the bucket (D-094, D-143)', (PHOTOS) => {
  it.each([
    '',
    'pilotbin-prod.firebasestorage.app',
    'pilotbin-dev.evil.app',
    'demo-pilotbin.appspot.com',
  ])('refuses the bucket %j', async (bucket) => {
    await expectRefusal(
      PHOTOS,
      ['--project', 'pilotbin-dev'],
      /NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET/,
      {
        ...VALID,
        NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET: bucket,
      },
    );
  });
});

describe('cloud-check-photos setup names each sub-step (owner: which one threw)', () => {
  it('token exchange, create accounts, sign-in, create company, invite, accept invite, create item, in order', () => {
    const source = readRepoFile('functions/src/operator/cloud-check-photos.ts');
    const setup = source.slice(
      source.indexOf('check(CHECKS.setup'),
      source.indexOf('check(CHECKS.uploadAppCheck'),
    );
    expect([...setup.matchAll(/step = '([^']+)';/g)].map((m) => m[1])).toEqual([
      'token-exchange',
      'create-accounts',
      'sign-in',
      'create-company',
      'invite',
      'accept-invite',
      'create-item',
    ]);
  });
});

/**
 * The deletion tools (D-177): `pilotbin-dev` and, since slice 6 (D-189), `pilotbin-prod`. Every
 * other project is refused before any network use, as are a key file and --apply without a
 * terminal (production's included, before its typed confirmation). A production dry run or
 * --verify would connect, so they are covered by the unit tests' fakes, never here.
 */
describe.each(['scripts/operator/dist/delete-company.mjs'])(
  '%s refuses before any network use (D-177)',
  (TOOL) => {
    const company = (project: string, ...extra: string[]) => [
      '--project',
      project,
      '--company',
      CID,
      ...extra,
    ];
    it.each([
      [
        'production with --apply, without a terminal',
        company('pilotbin-prod', '--apply', '--reason', 'test_data'),
        /interactive terminal/,
      ],
      ['a lookalike', company('pilotbin-dev2'), /only against pilotbin-dev, pilotbin-prod\./],
      [
        'a production lookalike',
        company('pilotbin-prod2'),
        /only against pilotbin-dev, pilotbin-prod\./,
      ],
      ['demo- without the emulator', company('demo-pilotbin'), /only in the emulator/],
      ['a malformed company', ['--project', 'pilotbin-dev', '--company', 'x'], /company ID/],
      ['--apply without a reason', company('pilotbin-dev', '--apply'), /--apply needs --reason/],
      [
        '--apply without a terminal',
        company('pilotbin-dev', '--apply', '--reason', 'test_data'),
        /interactive terminal/,
      ],
    ])('%s', async (_label, args, message) => {
      await expectRefusal(TOOL, args, message);
    });

    it('a key file, without printing its path', async () => {
      await expectRefusal(TOOL, company('pilotbin-dev'), /never a key file/, {
        GOOGLE_APPLICATION_CREDENTIALS: KEY_FILE,
      });
    });
  },
);

describe('scripts/operator/dist/cloud-check-deletion.mjs refuses before any network use (D-177)', () => {
  const CHECK = 'scripts/operator/dist/cloud-check-deletion.mjs';
  it.each([
    ['no project', [], /Usage/],
    // The check seeds throwaway data: dev only, even though the tools now reach production (D-189).
    ['production', ['--project', 'pilotbin-prod'], /this check only runs against pilotbin-dev\./],
    ['a lookalike', ['--project', 'pilotbin-dev2'], /only against pilotbin-dev/],
    ['an extra flag', ['--project', 'pilotbin-dev', '--apply'], /Usage/],
    ['without a terminal', ['--project', 'pilotbin-dev'], /interactive terminal/],
  ])('%s', async (_label, args, message) => {
    await expectRefusal(CHECK, args, message);
  });

  it('a key file, without printing its path', async () => {
    await expectRefusal(CHECK, ['--project', 'pilotbin-dev'], /never a key file/, {
      GOOGLE_APPLICATION_CREDENTIALS: KEY_FILE,
    });
  });
});

describe('scripts/operator/dist/delete-user.mjs refuses before any network use (D-177)', () => {
  const TOOL = 'scripts/operator/dist/delete-user.mjs';
  const user = (project: string, ...extra: string[]) => [
    '--project',
    project,
    '--uid',
    'someUid0001',
    ...extra,
  ];
  it.each([
    ['no person', ['--project', 'pilotbin-dev'], /Usage/],
    [
      'production with --apply, without a terminal',
      user('pilotbin-prod', '--apply', '--reason', 'test_data'),
      /interactive terminal/,
    ],
    ['a lookalike', user('pilotbin-dev2'), /only against pilotbin-dev, pilotbin-prod\./],
    ['demo- without the emulator', user('demo-pilotbin'), /only in the emulator/],
    ['--apply without a reason', user('pilotbin-dev', '--apply'), /--apply needs --reason/],
    [
      '--apply without a terminal',
      user('pilotbin-dev', '--apply', '--reason', 'test_data'),
      /interactive terminal/,
    ],
  ])('%s', async (_label, args, message) => {
    await expectRefusal(TOOL, args, message);
  });

  it('a key file, without printing its path', async () => {
    await expectRefusal(TOOL, user('pilotbin-dev'), /never a key file/, {
      GOOGLE_APPLICATION_CREDENTIALS: KEY_FILE,
    });
  });
});

describe('the operator bundles import only what scripts/ has (Node built-ins and firebase-admin)', () => {
  // scripts/package.json installs firebase-admin only; everything else is inlined (tsup.operator).
  // A bare import that doesn't resolve from scripts/operator/dist fails the command at start-up
  // (ERR_MODULE_NOT_FOUND), as firebase-functions did through core/errors.ts.
  const DIST = `${REPO_ROOT}scripts/operator/dist/`;
  const bundles = readdirSync(DIST).filter((name) => name.endsWith('.mjs'));
  const resolveFromDist = createRequire(DIST);
  const SPECIFIER =
    /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\brequire\s*\(\s*["']([^"']+)["']\s*\)|^import\s*["']([^"']+)["']/gm;

  it('there are bundles to check', () => {
    expect(bundles.length).toBeGreaterThanOrEqual(14);
  });

  it.each(bundles)('%s', (name) => {
    const source = readFileSync(`${DIST}${name}`, 'utf8');
    const specifiers = new Set(
      [...source.matchAll(SPECIFIER)]
        .map((m) => m[1] ?? m[2] ?? m[3] ?? m[4] ?? '')
        .filter((s) => s !== '' && !s.startsWith('.') && !s.startsWith('/')),
    );
    const missing = [...specifiers].filter((specifier) => {
      if (isBuiltin(specifier)) return false;
      try {
        resolveFromDist.resolve(specifier);
        return false;
      } catch {
        return true;
      }
    });
    expect(missing).toEqual([]);
    expect([...specifiers].filter((s) => s.startsWith('firebase-functions'))).toEqual([]);
  });
});
