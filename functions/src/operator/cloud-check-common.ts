import { Refusal } from './guards';

/**
 * What the cloud checks share (D-069 trials, D-081 items): the guards that run before any
 * network call, the hidden password prompt, and a JSON POST. Messages name the problem, never a
 * value.
 */
export const CHECK_PROJECT = 'pilotbin-dev';
export const MIN_PASSWORD = 10;

/** Variables that would point the Admin SDK at an emulator. */
const FOREIGN_TARGETS = [
  'FIRESTORE_EMULATOR_HOST',
  'FIREBASE_AUTH_EMULATOR_HOST',
  'FIREBASE_STORAGE_EMULATOR_HOST',
  'FIREBASE_EMULATOR_HUB',
  'FUNCTIONS_EMULATOR',
];

export interface CheckConfig {
  debugToken: string;
  apiKey: string;
  appId: string;
  projectNumber: string;
  /** The optional flags given, from the check's own list (`flags` in guard). */
  flags: ReadonlySet<string>;
}

/** Every guard, before any network call. `bundle` is the script's name in the usage line. */
export function guard(
  bundle: string,
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  tty: boolean,
  /** Optional flags this check accepts after `--project <id>` (none by default), each once. */
  flags: readonly string[] = [],
): CheckConfig {
  const extra = argv.slice(2);
  if (
    argv.length < 2 ||
    argv[0] !== '--project' ||
    extra.some((flag) => !flags.includes(flag)) ||
    new Set(extra).size !== extra.length
  ) {
    const optional = flags.map((flag) => ` [${flag}]`).join('');
    throw new Refusal(
      `Usage: node scripts/operator/dist/${bundle}.mjs --project ${CHECK_PROJECT}${optional}`,
    );
  }
  if (argv[1] !== CHECK_PROJECT) {
    throw new Refusal(`Refusing: this check only runs against ${CHECK_PROJECT}.`);
  }
  for (const name of FOREIGN_TARGETS) {
    if (env[name]) throw new Refusal(`Refusing: ${name} is set; unset it (emulator variables).`);
  }
  if (env['GOOGLE_APPLICATION_CREDENTIALS']) {
    throw new Refusal('Refusing: GOOGLE_APPLICATION_CREDENTIALS is set; use ADC, not a key file.');
  }
  for (const name of [
    'GCLOUD_PROJECT',
    'GOOGLE_CLOUD_PROJECT',
    'NEXT_PUBLIC_FIREBASE_PROJECT_ID',
  ]) {
    if (env[name] && env[name] !== CHECK_PROJECT) {
      throw new Refusal(`Refusing: ${name} names a project other than ${CHECK_PROJECT}.`);
    }
  }
  const debugToken = env['APP_CHECK_DEBUG_TOKEN'] ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(debugToken)) {
    throw new Refusal('Refusing: APP_CHECK_DEBUG_TOKEN is missing or not a debug token (a UUID).');
  }
  const apiKey = env['NEXT_PUBLIC_FIREBASE_API_KEY'] ?? '';
  if (!/^AIza[0-9A-Za-z_-]{35}$/.test(apiKey)) {
    throw new Refusal('Refusing: NEXT_PUBLIC_FIREBASE_API_KEY is missing or malformed.');
  }
  const appId = /^1:(\d+):web:[0-9a-f]+$/.exec(env['NEXT_PUBLIC_FIREBASE_APP_ID'] ?? '');
  if (appId === null || appId[1] === undefined) {
    throw new Refusal('Refusing: NEXT_PUBLIC_FIREBASE_APP_ID is missing or not a web app ID.');
  }
  if (!tty) {
    throw new Refusal('Refusing: run this in an interactive terminal (the password is prompted).');
  }
  return { debugToken, apiKey, appId: appId[0], projectNumber: appId[1], flags: new Set(extra) };
}

/** Reads a line without echoing it. */
export function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const finish = (error?: Error) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          finish();
          return;
        }
        if (ch === '\u0003') {
          finish(new Refusal('Cancelled.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

/** The password for the throwaway accounts: typed twice, hidden, at least MIN_PASSWORD long. */
export async function askPassword(question: string): Promise<string> {
  const password = await promptHidden(
    `${question} (at least ${String(MIN_PASSWORD)} characters): `,
  );
  if ((await promptHidden('Repeat it: ')) !== password) throw new Refusal('The passwords differ.');
  if (password.length < MIN_PASSWORD) {
    throw new Refusal(`Use at least ${String(MIN_PASSWORD)} characters (the password policy).`);
  }
  return password;
}

export interface Response {
  status: number;
  body: { result?: Record<string, unknown>; error?: { message?: string }; [key: string]: unknown };
}

export async function postJson(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Response['body'] };
}

export const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

export const say = (line: string) => {
  process.stdout.write(`${line}\n`);
};
