// Cloud-dev mode (D-053): runs a command (e.g. `next dev`) with the public web config of a real
// Firebase project, read only from apps/web/.env.cloud.local (gitignored; template in
// .env.example). Every NEXT_PUBLIC_* variable the app reads (apps/web/env.d.ts) is set: from
// the file, or to '' so Next cannot fill it from apps/web/.env.local (Next only loads env-file
// values for variables not already in process.env). The app's own guards (lib/firebase/setup.ts)
// stay authoritative; the checks here only fail early with a clearer message.
//
//   node scripts/with-cloud-env.ts next dev
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { delimiter } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const CLOUD_ENV_FILE = '.env.cloud.local';

const WEB_DIR = fileURLToPath(new URL('../', import.meta.url));

export class CloudEnvError extends Error {
  override readonly name = 'CloudEnvError';
}

/** KEY=VALUE lines; blank lines and # comments ignored; optional matching quotes stripped. */
export function parseEnvFile(text: string): Record<string, string> {
  const vars: Record<string, string> = {};
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match === null)
      throw new CloudEnvError(`${CLOUD_ENV_FILE}:${String(index + 1)}: not KEY=VALUE`);
    const [, key = '', rawValue = ''] = match;
    if (key in vars) throw new CloudEnvError(`${CLOUD_ENV_FILE}: ${key} is set twice`);
    vars[key] = rawValue.replace(/^(['"])(.*)\1$/, '$2');
  });
  return vars;
}

/** The NEXT_PUBLIC_* names the app reads, as declared in env.d.ts. */
export function publicVarNames(envDts: string): string[] {
  return [...envDts.matchAll(/readonly (NEXT_PUBLIC_[A-Z0-9_]+)\?:/g)].map((m) => m[1] ?? '');
}

export function buildCloudEnv(
  fileVars: Record<string, string>,
  known: readonly string[],
): Record<string, string> {
  for (const key of Object.keys(fileVars)) {
    if (!known.includes(key)) {
      throw new CloudEnvError(
        `${CLOUD_ENV_FILE}: ${key} is not read by the web app (only ${known.join(', ')})`,
      );
    }
  }
  if (fileVars['NEXT_PUBLIC_USE_EMULATORS'] !== 'false') {
    throw new CloudEnvError(`${CLOUD_ENV_FILE}: cloud mode needs NEXT_PUBLIC_USE_EMULATORS=false`);
  }
  if ((fileVars['NEXT_PUBLIC_APP_CHECK_SITE_KEY'] ?? '') === '') {
    throw new CloudEnvError(
      `${CLOUD_ENV_FILE}: NEXT_PUBLIC_APP_CHECK_SITE_KEY is required in cloud mode. Register the ` +
        'web app with App Check (reCAPTCHA Enterprise) first; see docs/CLOUD_DEV_RUNBOOK.md.',
    );
  }
  return Object.fromEntries(known.map((name) => [name, fileVars[name] ?? '']));
}

function main(argv: string[]): void {
  const [command, ...args] = argv;
  if (command === undefined) throw new CloudEnvError('usage: with-cloud-env.ts <command> [args…]');
  let text: string;
  try {
    text = readFileSync(`${WEB_DIR}${CLOUD_ENV_FILE}`, 'utf8');
  } catch {
    throw new CloudEnvError(
      `apps/web/${CLOUD_ENV_FILE} not found; copy the cloud-dev section of .env.example into it`,
    );
  }
  const env = buildCloudEnv(
    parseEnvFile(text),
    publicVarNames(readFileSync(`${WEB_DIR}env.d.ts`, 'utf8')),
  );
  console.log(`cloud-dev mode: ${env['NEXT_PUBLIC_FIREBASE_PROJECT_ID'] ?? '?'} (no emulators)`);
  // Like `pnpm run`, find the web package's own binaries (next) first.
  const path = [`${WEB_DIR}node_modules/.bin`, process.env['PATH'] ?? ''].join(delimiter);
  const child = spawn(command, args, {
    cwd: WEB_DIR,
    env: { ...process.env, PATH: path, ...env },
    stdio: 'inherit',
  });
  child.on('error', (error) => {
    console.error(`could not start ${command}: ${error.message}`);
    process.exit(1);
  });
  child.on('exit', (code) => process.exit(code ?? 1));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
