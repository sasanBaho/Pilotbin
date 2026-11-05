import { execFile } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { promisify } from 'node:util';

import { ERROR_CODES as SHARED_ERROR_CODES } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  codeDetail,
  COUNT_NAMES,
  countDetail,
  ERROR_CODES,
  AUTH_SERVER_REASONS,
  errorKind,
  EXCEPTION_FIXES,
  EXCEPTION_KINDS,
  EXCEPTION_STEPS,
  exceptionDetail,
  failLine,
  FIXED_LABELS,
  fixedDetail,
  isAllowedDetail,
  responseDetail,
  stepOf,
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

  it('never prints an error message: an exception becomes its step and kind only', () => {
    expect(source).toMatch(
      /} catch \(error\) \{\n\s+result = exceptionDetail\(step, error\);\n\s+}/,
    );
    expect(source).toMatch(
      /error instanceof Refusal \? error\.message : failLine\('setup', exceptionDetail\(step, error\)\)/,
    );
    expect(source).not.toContain("fixedDetail('exception')");
  });

  it('every step it can report is in the step allowlist (its CHECKS keys and its sub-steps)', () => {
    const block = /const CHECKS = \{([\s\S]*?)\n\};/.exec(source)?.[1] ?? '';
    const keys = [...block.matchAll(/^ {2}([A-Za-z]+):/gm)].map((m) => stepOf(m[1]));
    const subSteps = [...source.matchAll(/step = '([^']+)';/g)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(3);
    for (const step of [...keys, ...subSteps]) expect(EXCEPTION_STEPS, step).toContain(step);
  });

  it('prints FAIL lines only through failLine, and checks return details only from the helpers', () => {
    expect(source).toContain('say(ok ? `PASS ${name}` : failLine(name, detail));');
    expect(source.match(/report\([^;]*\);/g)?.sort()).toEqual(
      [
        "report(\n      'cleanup: test company and both accounts deleted',\n      cleaned,\n      cleanupFailure ?? fixedDetail('unexpected-result'),\n    );",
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
    const escape = (d: string) => d.replace(/[-/]/g, '\\$&');
    const allowed = new RegExp(
      `^FAIL ${CHECK} \\((${[...ERROR_CODES, ...FIXED_LABELS, ...UNLISTED]
        .map(escape)
        .join('|')}|(${COUNT_NAMES.join('|')})=(0|[1-9][0-9]{0,3})|exception:(${[
        ...EXCEPTION_STEPS,
        'unlisted',
      ]
        .map(escape)
        .join(
          '|',
        )}):(${[...EXCEPTION_KINDS, 'unlisted'].map(escape).join('|')}))\\)(\\n  (${Object.values(
        EXCEPTION_FIXES,
      )
        .map((f) => f.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&'))
        .join('|')}))?$`,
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
        exceptionDetail(pick([...EXCEPTION_STEPS, text]), {
          name: pick([...EXCEPTION_KINDS, text]),
          code: pick([...EXCEPTION_KINDS, text, number]),
          message: text,
        }),
        `exception:${pick([...EXCEPTION_STEPS, text])}:${pick([...EXCEPTION_KINDS, text])}`,
      ]) {
        expect(failLine(CHECK, detail)).toMatch(allowed);
        expect(isAllowedDetail(detail) ? detail : 'unlisted').not.toContain('\n');
      }
    }
  });
});

describe('exception details: where and what kind, never the message (scripts/lib/check-detail.mjs)', () => {
  const TOKEN = 'A'.repeat(43); // an ID token or invite token
  const EMAIL = 'cloud-check-1234abcd-photos-manager@example.com';
  const URL =
    'https://firebasestorage.googleapis.com/v0/b/x/o/y?alt=media&token=0f8fad5b-d9cb-469f-a165-70867728950e';
  const SECRETS = [
    TOKEN,
    'vr1FbL3i6DmDZnfEAvhXYfcbZJmm', // a uid
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', // a company ID
    EMAIL,
    URL,
    'correct-horse-battery', // a password
  ];
  const hostile = (fields: Record<string, unknown>) =>
    Object.assign(new Error(SECRETS.join(' ')), { stack: SECRETS.join('\n') }, fields);

  it('an exception says its step and its code or class, from the allowlist', () => {
    const auth = Object.assign(hostile({ code: 'auth/invalid-password' }), {
      name: 'FirebaseAuthError',
    });
    expect(exceptionDetail('create-accounts', auth)).toBe(
      'exception:create-accounts:auth/invalid-password',
    );
    // fetch wraps network errors: TypeError("fetch failed") with the code on its cause.
    const fetchFailed = Object.assign(new TypeError('fetch failed'), {
      cause: { code: 'ECONNRESET' },
    });
    expect(exceptionDetail('token-exchange', fetchFailed)).toBe(
      'exception:token-exchange:ECONNRESET',
    );
    // Firestore (gRPC) and Google APIs (HTTP) use numbers.
    expect(errorKind(hostile({ code: 7 }))).toBe('grpc-7');
    expect(errorKind(hostile({ code: 403 }))).toBe('http-403');
    expect(errorKind(hostile({ response: { status: 503 } }))).toBe('http-503');
    expect(errorKind(hostile({ status: 429 }))).toBe('http-429');
    // An unlisted code falls back to the class name.
    expect(errorKind(Object.assign(new RangeError('x'), { code: 'auth/some-new-code' }))).toBe(
      'RangeError',
    );
    class GaxiosError extends Error {}
    expect(errorKind(new GaxiosError('Unauthorized: token=abc'))).toBe('GaxiosError');
    expect(errorKind(Object.assign(new GaxiosError('x'), { code: 'invalid_grant' }))).toBe(
      'invalid_grant',
    );
  });

  it('anything not listed is `unlisted`: steps, codes, classes and non-errors', () => {
    class CustomLeakyError extends Error {}
    expect(errorKind(new CustomLeakyError(TOKEN))).toBe('unlisted');
    for (const [label, value] of [
      ['undefined', undefined],
      ['null', null],
      ['a string', 'a string'],
      ['a number', 42],
      ['an email', EMAIL],
      ['an object with a URL code', { code: URL }],
    ] as const) {
      expect(errorKind(value), label).toBe('unlisted');
    }
    expect(errorKind(hostile({ code: 99 }))).toBe('Error');
    expect(errorKind(hostile({ code: 418 }))).toBe('Error');
    expect(exceptionDetail('not-a-step', new TypeError('x'))).toBe('exception:unlisted:TypeError');
    for (const step of [...SECRETS, undefined, 'Setup', 'setup ', 'create_accounts']) {
      expect(exceptionDetail(step, new Error('x')), String(step)).toBe('exception:unlisted:Error');
    }
  });

  it('no secret ever reaches the detail or the FAIL line', () => {
    for (const step of [...EXCEPTION_STEPS, ...SECRETS]) {
      for (const fields of [
        {},
        { code: SECRETS[0] },
        { name: SECRETS[3] },
        { cause: { code: SECRETS[4] } },
      ]) {
        const detail = exceptionDetail(step, hostile(fields));
        const line = failLine('setup', detail);
        for (const secret of SECRETS) {
          expect(line, secret).not.toContain(secret);
        }
        expect(isAllowedDetail(detail)).toBe(true);
      }
    }
  });

  it('isAllowedDetail accepts only listed steps and kinds in the exception form', () => {
    expect(isAllowedDetail('exception:sign-in:auth/too-many-requests')).toBe(true);
    expect(isAllowedDetail('exception:unlisted:unlisted')).toBe(true);
    for (const detail of [
      'exception:sign-in:auth/secret-code',
      'exception:sign-in',
      'exception:sign in:Error',
      `exception:sign-in:${EMAIL}`,
      `exception:${TOKEN}:Error`,
      'exception:sign-in:Error\nPASS cleanup',
      'exception:sign-in:grpc-17',
      'exception:sign-in:http-418',
    ]) {
      expect(isAllowedDetail(detail), detail).toBe(false);
      expect(failLine('setup', detail)).toBe('FAIL setup (unlisted)');
    }
  });

  it('auth/internal-error: Firebase Auth’s reason, if listed; nothing else from the text', () => {
    // As the Admin SDK reports a password the project's policy refuses.
    const policy = Object.assign(
      new Error(
        `An internal error has occurred. Raw server response: "{"error":{"code":400,"message":"PASSWORD_DOES_NOT_MEET_REQUIREMENTS : Missing password requirements: [Password must contain a numeric character]"}}" ${EMAIL} ${TOKEN}`,
      ),
      { code: 'auth/internal-error', name: 'FirebaseAuthError' },
    );
    expect(exceptionDetail('create-accounts', policy)).toBe(
      'exception:create-accounts:PASSWORD_DOES_NOT_MEET_REQUIREMENTS',
    );
    for (const reason of AUTH_SERVER_REASONS) {
      const error = Object.assign(new Error(`Raw server response: ${reason}`), {
        code: 'auth/internal-error',
      });
      expect(errorKind(error)).toBe(reason);
    }
    // No listed reason in the text: the generic code, never a token from the text.
    const unknown = Object.assign(new Error(`SOME_NEW_REASON ${TOKEN.toUpperCase()} AAAA_BBBB`), {
      code: 'auth/internal-error',
    });
    expect(errorKind(unknown)).toBe('auth/internal-error');
    // Only for auth/internal-error: another error's text is never read.
    const other = Object.assign(new TypeError('QUOTA_EXCEEDED'), { code: 'ECONNRESET' });
    expect(errorKind(other)).toBe('ECONNRESET');
    expect(errorKind(new RangeError('PASSWORD_DOES_NOT_MEET_REQUIREMENTS'))).toBe('RangeError');
    expect(
      errorKind(Object.assign(new Error('EMAIL_EXISTS'), { code: 'auth/invalid-password' })),
    ).toBe('auth/invalid-password');
  });

  it('local credentials without a quota project: a fixed label, and the fix on the next line', () => {
    // As Google answers (HTTP 403) and the Admin SDK reports it, beside an email and a token.
    const quota = Object.assign(
      new Error(
        `An internal error has occurred. Raw server response: "{"error":{"code":403,"message":"Your application is authenticating by using local Application Default Credentials. The identitytoolkit.googleapis.com API requires a quota project, which is not set by default. To learn how to set your quota project, see https://cloud.google.com/docs/authentication/adc-troubleshooting/user-creds ."}}" ${EMAIL} ${TOKEN}`,
      ),
      { code: 'auth/internal-error', name: 'FirebaseAuthError' },
    );
    const detail = exceptionDetail('create-accounts', quota);
    expect(detail).toBe('exception:create-accounts:adc-quota-project-missing');
    expect(failLine('setup', detail)).toBe(
      'FAIL setup (exception:create-accounts:adc-quota-project-missing)\n  fix: your local credentials have no quota project. Run: gcloud auth application-default set-quota-project pilotbin-dev',
    );
    // Either marker alone is enough (the diagnostic saw only the link).
    for (const text of [
      'see https://cloud.google.com/docs/authentication/adc-troubleshooting/user-creds .',
      'The identitytoolkit.googleapis.com API requires a quota project, which is not set by default.',
    ]) {
      expect(errorKind(Object.assign(new Error(text), { code: 'auth/internal-error' }))).toBe(
        'adc-quota-project-missing',
      );
    }
    // Only behind auth/internal-error: the same text on another error is not read.
    const other = Object.assign(new TypeError('requires a quota project'), { code: 'ECONNRESET' });
    expect(errorKind(other)).toBe('ECONNRESET');
    // It wins over an Auth reason in the same text.
    expect(
      errorKind(
        Object.assign(new Error('PERMISSION_DENIED: requires a quota project'), {
          code: 'auth/internal-error',
        }),
      ),
    ).toBe('adc-quota-project-missing');
  });

  it('only listed kinds get a fix line, and the fix line is fixed text', () => {
    expect(Object.keys(EXCEPTION_FIXES)).toEqual(['adc-quota-project-missing']);
    for (const kind of Object.keys(EXCEPTION_FIXES)) expect(EXCEPTION_KINDS).toContain(kind);
    for (const kind of EXCEPTION_KINDS.filter((k) => !Object.hasOwn(EXCEPTION_FIXES, k))) {
      expect(failLine('setup', `exception:sign-in:${kind}`)).not.toContain('\n');
    }
    // An unlisted detail that merely names the kind gets no fix line.
    expect(failLine('setup', 'adc-quota-project-missing')).toBe('FAIL setup (unlisted)');
    for (const fix of Object.values(EXCEPTION_FIXES)) {
      expect(fix).not.toMatch(/@|https?:|[A-Za-z0-9_-]{30,}/);
    }
  });

  it('the reason list holds only uppercase Firebase reason codes', () => {
    for (const reason of AUTH_SERVER_REASONS) expect(reason).toMatch(/^[A-Z][A-Z_]{3,39}$/);
    for (const reason of AUTH_SERVER_REASONS) expect(EXCEPTION_KINDS).toContain(reason);
  });

  it('steps come from CHECKS keys in kebab case', () => {
    expect(stepOf('uploadAppCheck')).toBe('upload-app-check');
    expect(stepOf('setup')).toBe('setup');
    expect(stepOf(undefined)).toBe('');
  });

  it('the lists hold no message-like or secret-like entries', () => {
    for (const entry of [...EXCEPTION_STEPS, ...EXCEPTION_KINDS]) {
      expect(entry, entry).toMatch(/^[A-Za-z0-9_/-]{1,40}$/);
      expect(entry).not.toMatch(/@|https?:|\s/);
    }
    expect(new Set(EXCEPTION_STEPS).size).toBe(EXCEPTION_STEPS.length);
    expect(new Set(EXCEPTION_KINDS).size).toBe(EXCEPTION_KINDS.length);
  });
});

describe('the site-forms cloud check (RELEASE_RUNBOOK §7.3)', () => {
  const FIX = { 'httpStatus=401': 'fix: the fixed text' };

  it("a check's own fixes print under its FAIL line, only for a listed detail", () => {
    expect(failLine('a check', 'httpStatus=401', FIX)).toBe(
      'FAIL a check (httpStatus=401)\n  fix: the fixed text',
    );
    expect(failLine('a check', 'httpStatus=403', FIX)).toBe('FAIL a check (httpStatus=403)');
    expect(failLine('a check', 'httpStatus=401')).toBe('FAIL a check (httpStatus=401)');
    // A hostile detail is `unlisted` first, so it can never pick a fix by its text.
    expect(failLine('a check', 'httpStatus=401 x', FIX)).toBe('FAIL a check (unlisted)');
  });

  it('a 401 on a valid token names the tokenVerifier role', () => {
    const source = readRepoFile('functions/src/operator/cloud-check-site-forms.ts');
    expect(source).toContain('failLine(name, detail, SITE_FORMS_FIXES)');
    expect(source).toMatch(/'httpStatus=401': TOKEN_REFUSED_FIX/);
    expect(source).toMatch(/UNAUTHENTICATED: TOKEN_REFUSED_FIX/);
    expect(source).toContain('roles/firebaseappcheck.tokenVerifier');
  });

  // A field exempt from indexing can't be filtered on: the query fails FAILED_PRECONDITION in the
  // cloud, while the emulator, which ignores indexes, runs it. (grpc-9 on pilotbin-dev, 2026-11-05.)
  it('no cloud check filters a collection on a field exempt from indexing', () => {
    const overrides = (
      JSON.parse(readRepoFile('firebase/firestore.indexes.json')) as {
        fieldOverrides: Array<{ collectionGroup: string; fieldPath: string; indexes: unknown[] }>;
      }
    ).fieldOverrides.filter((o) => o.indexes.length === 0);
    const dir = 'functions/src/operator';
    const sources = readdirSync(`${REPO_ROOT}${dir}`)
      .filter((name) => name.startsWith('cloud-check-') && !name.includes('.test.'))
      .map((name) => [name, readRepoFile(`${dir}/${name}`)] as const);
    expect(sources.length).toBeGreaterThan(5);
    for (const [name, source] of sources) {
      for (const { collectionGroup, fieldPath } of overrides) {
        const chain = new RegExp(
          `collection\\('${collectionGroup}'\\)[^;]*?\\.where\\('${fieldPath}'`,
        );
        expect(chain.test(source), `${name}: ${collectionGroup}.${fieldPath}`).toBe(false);
      }
    }
  });
});
