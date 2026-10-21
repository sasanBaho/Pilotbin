import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { ERROR_CODES as SHARED_ERROR_CODES } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  codeDetail,
  COUNT_NAMES,
  countDetail,
  ERROR_CODES,
  failLine,
  FIXED_LABELS,
  fixedDetail,
  isAllowedDetail,
  responseDetail,
  UNLISTED,
} from '../../scripts/lib/check-detail.mjs';
import { readRepoFile, REPO_ROOT } from '../support/emulators';

/**
 * The guards of scripts/cloud-check-members.mjs (D-067, runbook §9). The script talks to the
 * real pilotbin-dev, so it must refuse everything else before any network call, and never print
 * a secret. These tests run it as a child process with a preload that kills it on any network
 * use (exit 99); they never reach the cloud.
 */
const run = promisify(execFile);
const SCRIPT = 'scripts/cloud-check-members.mjs';

// Sentinels shaped like the real values, so the format guards accept them.
const DEBUG_TOKEN = '0f1e2d3c-4b5a-4968-8776-655443322110';
const API_KEY = `AIza${'S'.repeat(35)}`;
const APP_ID = '1:123456789012:web:abcdef0123456789';
const VALID = {
  APP_CHECK_DEBUG_TOKEN: DEBUG_TOKEN,
  NEXT_PUBLIC_FIREBASE_API_KEY: API_KEY,
  NEXT_PUBLIC_FIREBASE_APP_ID: APP_ID,
};

/** The test process runs inside emulators:exec; strip everything that points anywhere. */
function cleanEnv(): Record<string, string> {
  const strip =
    /^(FIRESTORE_EMULATOR_HOST|FIREBASE_|FUNCTIONS_EMULATOR|GCLOUD_PROJECT|GOOGLE_CLOUD_PROJECT|NEXT_PUBLIC_|APP_CHECK_)/;
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined && !strip.test(entry[0]),
    ),
  );
}

async function script(args: string[], env: Record<string, string | undefined> = VALID) {
  const merged = { ...cleanEnv(), ...env };
  try {
    const { stdout, stderr } = await run(
      process.execPath,
      ['--import', `${REPO_ROOT}tests/support/no-network.mjs`, SCRIPT, ...args],
      {
        cwd: REPO_ROOT,
        env: Object.fromEntries(
          Object.entries(merged).filter(
            (entry): entry is [string, string] => entry[1] !== undefined,
          ),
        ),
        timeout: 20_000,
      },
    );
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? -1, out: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

/** A refusal: exit 1, no network, the expected message, and none of the secret values. */
async function expectRefusal(
  args: string[],
  message: RegExp,
  env: Record<string, string | undefined> = VALID,
) {
  const { code, out } = await script(args, env);
  expect(out).not.toContain('NETWORK-USED');
  expect(code).toBe(1);
  expect(out).toMatch(message);
  // Neither the sentinels nor whatever was actually passed (a malformed value can still be a
  // real secret with a typo) may appear in the output.
  const passed = [
    'APP_CHECK_DEBUG_TOKEN',
    'NEXT_PUBLIC_FIREBASE_API_KEY',
    'NEXT_PUBLIC_FIREBASE_APP_ID',
  ]
    .map((name) => env[name])
    .filter((value): value is string => value !== undefined && value.length >= 6);
  for (const secret of [DEBUG_TOKEN, API_KEY, APP_ID, ...passed]) {
    expect(out).not.toContain(secret);
  }
}

const DEV = ['--project', 'pilotbin-dev'];

describe('scripts/cloud-check-members.mjs guards (D-067)', () => {
  it.each([
    ['no arguments', []],
    ['a project without the flag', ['pilotbin-dev']],
    ['an extra argument', [...DEV, '--apply']],
    ['an unknown flag', ['--projects', 'pilotbin-dev']],
  ])('refuses %s with the usage line', async (_l, args) => {
    await expectRefusal(
      args,
      /Usage: node scripts\/cloud-check-members\.mjs --project pilotbin-dev/,
    );
  });

  it.each([
    'pilotbin-prod',
    'pilotbin-staging',
    'demo-pilotbin',
    'Pilotbin-dev',
    'pilotbin-dev2',
    ' pilotbin-dev',
  ])('refuses the project %j', async (project) => {
    await expectRefusal(['--project', project], /only runs against pilotbin-dev/);
  });

  it.each([
    'FIRESTORE_EMULATOR_HOST',
    'FIREBASE_AUTH_EMULATOR_HOST',
    'FIREBASE_STORAGE_EMULATOR_HOST',
    'FIREBASE_EMULATOR_HUB',
    'FUNCTIONS_EMULATOR',
  ])('refuses while %s is set', async (name) => {
    await expectRefusal(DEV, new RegExp(`${name} is set`), { ...VALID, [name]: '127.0.0.1:8080' });
  });

  it.each(['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'NEXT_PUBLIC_FIREBASE_PROJECT_ID'])(
    'refuses when %s names another project, and accepts pilotbin-dev there',
    async (name) => {
      await expectRefusal(DEV, new RegExp(`${name} names a project other than pilotbin-dev`), {
        ...VALID,
        [name]: 'pilotbin-prod',
      });
      // Naming pilotbin-dev passes this guard; the next one (no terminal) refuses instead.
      await expectRefusal(DEV, /interactive terminal/, { ...VALID, [name]: 'pilotbin-dev' });
    },
  );

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a UUID', 'debug-token-please'],
    ['a real token with a typo', `${DEBUG_TOKEN}x`],
  ])('refuses an App Check debug token that is %s', async (_l, value) => {
    await expectRefusal(DEV, /APP_CHECK_DEBUG_TOKEN is missing or not a debug token/, {
      ...VALID,
      APP_CHECK_DEBUG_TOKEN: value,
    });
  });

  it('refuses a missing or malformed web API key or app ID', async () => {
    await expectRefusal(DEV, /NEXT_PUBLIC_FIREBASE_API_KEY is missing or malformed/, {
      ...VALID,
      NEXT_PUBLIC_FIREBASE_API_KEY: undefined,
    });
    await expectRefusal(DEV, /NEXT_PUBLIC_FIREBASE_API_KEY is missing or malformed/, {
      ...VALID,
      NEXT_PUBLIC_FIREBASE_API_KEY: 'not-a-key',
    });
    await expectRefusal(DEV, /NEXT_PUBLIC_FIREBASE_APP_ID is missing or not a web app ID/, {
      ...VALID,
      NEXT_PUBLIC_FIREBASE_APP_ID: '1:123:ios:abc',
    });
  });

  it('with every input valid, still refuses without an interactive terminal (no hidden prompt)', async () => {
    await expectRefusal(DEV, /run this in an interactive terminal/);
  });
});

describe('scripts/cloud-check-members.mjs output discipline', () => {
  const source = readRepoFile(SCRIPT);

  it('writes output only through say(), and the prompt only through stdout.write', () => {
    expect(source.match(/console\.\w+\(/g)).toEqual(['console.log(']);
    expect(source).toMatch(/function say\(line\) \{\n {2}console\.log\(line\);\n\}/);
    const writes = source.match(/stdout\.write\([^)]*\)/g) ?? [];
    expect(writes.sort()).toEqual(["stdout.write('\\n')", 'stdout.write(question)']);
  });

  it('never passes a secret or a response to say()', () => {
    const calls = source.match(/say\([\s\S]*?\);/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call, call).not.toMatch(
        /token|password|apiKey|debugToken|appCheck|invite|body|error\.message\b(?! : failLine)/i,
      );
    }
  });

  it('never prints an error message: every check swallows its exception', () => {
    expect(source).toMatch(/} catch \{\n\s+result = fixedDetail\('exception'\);\n\s+}/);
    expect(source).toMatch(/error instanceof Refusal \? error\.message : failLine\('setup'/);
  });

  it('prints FAIL lines only through failLine, and checks return details only from the helpers', () => {
    expect(source).toContain('say(ok ? `PASS ${name}` : failLine(name, detail));');
    expect(source.match(/report\([^;]*\);/g)?.sort()).toEqual(
      [
        "report('cleanup: test company and both accounts deleted', cleaned, fixedDetail('exception'));",
        'report(name, false, notRun);',
        "report(name, ok, typeof result === 'string' ? result : fixedDetail('unexpected-result'));",
      ].sort(),
    );
    // No check returns a raw value from a response, an error, or a string of its own.
    expect(source).not.toMatch(/return [\w.?]+\.(body|message|error)[\w.?]*\s*;/);
    expect(source).not.toMatch(/return\s+['`"]/);
    expect(source).not.toMatch(/\|\|\s+['`"]/);
  });
});

describe('FAIL details: a closed allowlist (scripts/lib/check-detail.mjs)', () => {
  const CHECK = 'invite, then accept';
  const HOSTILE = [
    'Missing or insufficient permissions.',
    'permission_denied',
    'PERMISSION_DENIED ',
    'PERMISSION_DENIED: Alice is not a member',
    'NOT_A_REAL_CODE',
    'INTERNAL)\nPASS cleanup',
    'A'.repeat(43), // an invite token
    'vr1FbL3i6DmDZnfEAvhXYfcbZJmm', // a uid
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', // a company ID
    'abcdefghij0123456789', // an invite ID
    'cloud-check-1234abcd-b@example.com',
    'https://app.example/invite/#c=aaaa&i=bbbb&t=cccc',
    'managers=1; token=abc',
    'managers=01',
    'managers=10000',
    'httpStatus=-1',
    'secret=3',
    '',
  ];

  it('the code list is exactly the server error codes', () => {
    expect([...ERROR_CODES].sort()).toEqual([...SHARED_ERROR_CODES].sort());
  });

  it('codeDetail passes only exact error codes', () => {
    for (const code of ERROR_CODES) expect(codeDetail(code)).toBe(code);
    for (const value of [...HOSTILE, undefined, null, 42, { toString: () => 'INTERNAL' }]) {
      expect(codeDetail(value), String(value)).toBe('unlisted-code');
    }
  });

  it('countDetail passes only listed names with integers 0–9999', () => {
    for (const name of COUNT_NAMES) {
      expect(countDetail(name, 0)).toBe(`${name}=0`);
      expect(countDetail(name, 9999)).toBe(`${name}=9999`);
    }
    for (const value of [
      -1,
      10_000,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '3',
      3n,
      true,
      null,
    ]) {
      expect(countDetail('managers', value), String(value)).toBe('unlisted-count');
    }
    for (const name of ['secret', 'token', 'uid', '', 'managers ', 'Managers']) {
      expect(countDetail(name, 1), name).toBe('unlisted-count');
    }
  });

  it('fixedDetail passes only the fixed labels', () => {
    for (const label of FIXED_LABELS) expect(fixedDetail(label)).toBe(label);
    for (const value of [...HOSTILE, 'exception ', 'Exception']) {
      expect(fixedDetail(value), value).toBe('unlisted');
    }
  });

  it('responseDetail gives the error code, else the HTTP status, never the message text', () => {
    expect(responseDetail({ status: 400, body: { error: { message: 'LAST_MANAGER' } } })).toBe(
      'LAST_MANAGER',
    );
    expect(
      responseDetail({
        status: 403,
        body: { error: { message: 'Missing or insufficient permissions.' } },
      }),
    ).toBe('httpStatus=403');
    expect(responseDetail({ status: 200, body: { result: { token: 'A'.repeat(43) } } })).toBe(
      'httpStatus=200',
    );
    expect(responseDetail(undefined)).toBe('unlisted-count');
    expect(responseDetail({ status: '500 secret', body: {} })).toBe('unlisted-count');
  });

  it('failLine prints a hostile detail as `unlisted`, never the value itself', () => {
    for (const value of [...HOSTILE, undefined, 42]) {
      const line = failLine(CHECK, value);
      expect(line, String(value)).toBe(`FAIL ${CHECK} (unlisted)`);
    }
    expect(failLine(CHECK, 'LAST_MANAGER')).toBe(`FAIL ${CHECK} (LAST_MANAGER)`);
    expect(failLine(CHECK, 'managers=0')).toBe(`FAIL ${CHECK} (managers=0)`);
    expect(failLine(CHECK, 'token-in-logs')).toBe(`FAIL ${CHECK} (token-in-logs)`);
  });

  it('whatever goes in, the line only ever holds an allowlisted detail (5,000 random inputs)', () => {
    const allowed = new RegExp(
      `^FAIL ${CHECK} \\((${[...ERROR_CODES, ...FIXED_LABELS, ...UNLISTED]
        .map((d) => d.replace(/[-]/g, '\\-'))
        .join('|')}|(${COUNT_NAMES.join('|')})=(0|[1-9][0-9]{0,3}))\\)$`,
    );
    const alphabet = 'AZaz09_-.:/#=@ ()\n\u202e{}"\'' + ERROR_CODES.join('') + COUNT_NAMES.join('');
    let seed = 42;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T;
    for (let i = 0; i < 5000; i += 1) {
      const length = Math.floor(random() * 40);
      const text = Array.from({ length }, () => pick(alphabet.split(''))).join('');
      const number = Math.floor(random() * 20_000) - 5_000;
      for (const detail of [
        text,
        codeDetail(text),
        countDetail(pick([...COUNT_NAMES, text]), pick([number, number / 3, text])),
        fixedDetail(text),
        responseDetail({ status: pick([number, text]), body: { error: { message: text } } }),
        `${pick([...COUNT_NAMES])}=${text}`,
      ]) {
        expect(failLine(CHECK, detail)).toMatch(allowed);
        expect(isAllowedDetail(detail) ? detail : 'unlisted').not.toContain('\n');
      }
    }
  });
});
