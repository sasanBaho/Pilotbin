import { betaAllowlistDocSchema, siteEmailKey } from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import { db } from '../core/admin';
import { betaAllowlistDocId } from '../features/company/service/beta-allowlist-id';
import { BETA_ACCESS_PROJECTS, checkTarget, Refusal, type Target } from './guards';

/**
 * The closed beta's allowlist (D-169), for the owner:
 *
 *   node scripts/operator/dist/beta-access.mjs --project <id> --list
 *   node scripts/operator/dist/beta-access.mjs --project <id> --add <email> [--apply]
 *   node scripts/operator/dist/beta-access.mjs --project <id> --remove <email> [--apply]
 *
 * While `featureFlags.companyCreation` is off, only a listed email may create a company. `--add`
 * and `--remove` show what they would change and change it only with `--apply`; `--remove` also
 * asks for a typed confirmation, as `site-forms --delete` does. The entry is keyed by the email's
 * SHA-256 (as createCompany reads it), so the address is normalised once, here. Both projects by
 * name; never an alias. Invited people need no entry: an invite never creates a company.
 */
export interface BetaAccessIo {
  env: NodeJS.ProcessEnv;
  isTty: boolean;
  print: (line: string) => void;
  prompt: (question: string) => Promise<string>;
  /** Points the Admin SDK at the target (the default app). */
  connect: (target: Target) => void;
  /** The verified email of the credentials (cloud only). */
  identity: (target: Target) => Promise<string>;
  now: () => Date;
}

const USAGE = [
  'Usage:',
  '  beta-access.mjs --project <id> --list',
  '  beta-access.mjs --project <id> --add <email> [--apply]',
  '  beta-access.mjs --project <id> --remove <email> [--apply]',
].join('\n');

type Args =
  | { kind: 'list'; project: string | undefined }
  | { kind: 'add' | 'remove'; project: string | undefined; email: string; apply: boolean };

export function parseArgs(argv: readonly string[]): Args {
  const rest = argv[0] === '--' ? argv.slice(1) : [...argv];
  const values: Record<string, string> = {};
  let apply = false;
  let listAll = false;
  while (rest.length > 0) {
    const flag = rest.shift() ?? '';
    if (flag === '--apply' || flag === '--list') {
      if (flag === '--apply') apply = true;
      else listAll = true;
      continue;
    }
    const value = rest.shift();
    const known = ['--project', '--add', '--remove'].includes(flag);
    if (!known || value === undefined || values[flag] !== undefined) throw new Refusal(USAGE);
    values[flag] = value;
  }
  const project = values['--project'];
  const add = values['--add'];
  const remove = values['--remove'];
  if ([listAll, add !== undefined, remove !== undefined].filter(Boolean).length !== 1) {
    throw new Refusal(USAGE);
  }
  if (listAll) {
    if (apply) throw new Refusal(USAGE);
    return { kind: 'list', project };
  }
  const key = siteEmailKey(add ?? remove ?? '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(key) || key.length > 254) {
    throw new Refusal(`${add !== undefined ? '--add' : '--remove'} needs an email address.`);
  }
  return { kind: add !== undefined ? 'add' : 'remove', project, email: key, apply };
}

const iso = (value: { toMillis(): number }) => new Date(value.toMillis()).toISOString();

async function list(io: BetaAccessIo): Promise<number> {
  const snapshot = await db().collection('betaAllowlist').get();
  const entries = snapshot.docs
    .map((doc) => betaAllowlistDocSchema.safeParse(doc.data()))
    .flatMap((parsed) => (parsed.success ? [parsed.data] : []));
  const unreadable = snapshot.size - entries.length;
  entries.sort((a, b) => a.addedAt.toMillis() - b.addedAt.toMillis());
  for (const entry of entries) {
    io.print(`  ${entry.email}  added ${iso(entry.addedAt)} by ${entry.addedBy}`);
  }
  io.print(
    `${String(entries.length)} on the allowlist.${unreadable > 0 ? ` ${String(unreadable)} entries could not be read.` : ''}`,
  );
  return 0;
}

async function add(email: string, apply: boolean, by: string, io: BetaAccessIo): Promise<number> {
  const ref = db().doc(`betaAllowlist/${betaAllowlistDocId(email)}`);
  if ((await ref.get()).exists) {
    io.print(`${email} is already on the allowlist. Nothing to do.`);
    return 0;
  }
  if (!apply) {
    io.print(`Would add ${email} to the allowlist. Dry run: add --apply to add it.`);
    return 0;
  }
  const entry = betaAllowlistDocSchema.parse({
    email,
    addedAt: Timestamp.fromDate(io.now()),
    addedBy: by,
  });
  // Checked again in the transaction: a concurrent add of the same address never overwrites.
  const added = await db().runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return false;
    tx.create(ref, entry);
    return true;
  });
  io.print(
    added
      ? `Added ${email}. They can now create a company (once their email is verified).`
      : `${email} is already on the allowlist. Nothing to do.`,
  );
  return 0;
}

async function remove(email: string, apply: boolean, io: BetaAccessIo): Promise<number> {
  const ref = db().doc(`betaAllowlist/${betaAllowlistDocId(email)}`);
  if (!(await ref.get()).exists) {
    io.print(`${email} is not on the allowlist. Nothing to do.`);
    return 0;
  }
  if (!apply) {
    io.print(`Would remove ${email} from the allowlist. Dry run: add --apply to remove it.`);
    return 0;
  }
  const typed = (await io.prompt('Type "remove" to remove it: ')).trim();
  if (typed !== 'remove') {
    io.print('Not confirmed. Nothing was removed.');
    return 1;
  }
  await db().runTransaction(async (tx) => {
    tx.delete(ref);
    return Promise.resolve();
  });
  io.print(`Removed ${email}. Companies they already created are unaffected.`);
  return 0;
}

/** Runs one command; returns the exit code. */
export async function runBetaAccess(argv: readonly string[], io: BetaAccessIo): Promise<number> {
  try {
    const args = parseArgs(argv);
    const target = checkTarget(args.project, io.env, BETA_ACCESS_PROJECTS);
    if (args.kind === 'remove' && args.apply && !io.isTty) {
      throw new Refusal('Refusing: --remove --apply needs an interactive terminal to confirm.');
    }
    io.print(
      `beta access → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}`,
    );
    io.connect(target);
    const by = target.mode === 'cloud' ? await io.identity(target) : 'emulator';
    if (target.mode === 'cloud') io.print(`Running as ${by}`);
    if (args.kind === 'list') return await list(io);
    if (args.kind === 'add') return await add(args.email, args.apply, by, io);
    return await remove(args.email, args.apply, io);
  } catch (error) {
    if (error instanceof Refusal) {
      io.print(error.message);
      return 1;
    }
    const code = (error as { code?: unknown } | null)?.code;
    io.print(
      `Failed${typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code)) ? ` (${String(code)})` : ''}. Nothing was changed.`,
    );
    return 1;
  }
}
