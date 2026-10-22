import { isCompanyId, operatorReasonSchema, type Clock, type CompanyId } from '@pilotbin/shared';

import { applyCommand, plan, readView, type Command, type CompanyView } from './execute';
import { checkTarget, Refusal, type Target } from './guards';
import { MIGRATE_COMMAND, runMigration } from './migrate-settings';

/**
 * The operator command line (D-024, D-069):
 *
 *   pnpm operator extend-trial      --project <id> --company <id> --until YYYY-MM-DD --reason "…" [--apply]
 *   pnpm operator suspend-company   --project <id> --company <id> --reason "…" [--apply]
 *   pnpm operator unsuspend-company --project <id> --company <id> --reason "…" [--apply]
 *   pnpm operator migrate-company-settings --project <id> [--apply]   (D-070, temporary)
 *
 * In order: arguments, target guards and (for --apply) an interactive terminal, all before any
 * network call; then who is running it; then the dry run (what would change); then, only with
 * --apply, a typed confirmation and one transaction that refuses if the subscription changed
 * since it was shown. It prints no token, credential, member data or document dump.
 */
export interface OperatorIo {
  env: NodeJS.ProcessEnv;
  isTty: boolean;
  print: (line: string) => void;
  prompt: (question: string) => Promise<string>;
  clock: Clock;
  /** Points the Admin SDK at the target (the default app). */
  connect: (target: Target) => void;
  /** The verified email of the credentials (cloud only). */
  identity: (target: Target) => Promise<string>;
}

const COMMANDS: readonly Command[] = ['extend-trial', 'suspend-company', 'unsuspend-company'];
const EMULATOR_OPERATOR = 'emulator-operator@example.com';

const USAGE = [
  'Usage:',
  '  pnpm operator extend-trial      --project <id> --company <id> --until YYYY-MM-DD --reason "…" [--apply]',
  '  pnpm operator suspend-company   --project <id> --company <id> --reason "…" [--apply]',
  '  pnpm operator unsuspend-company --project <id> --company <id> --reason "…" [--apply]',
  '  pnpm operator migrate-company-settings --project <id> [--apply]',
].join('\n');

interface Args {
  command: Command;
  project: string | undefined;
  companyId: CompanyId;
  until: string;
  reason: string;
  apply: boolean;
}

export function parseArgs(argv: readonly string[]): Args {
  const rest = argv[0] === '--' ? argv.slice(1) : [...argv];
  const command = rest.shift();
  if (command === undefined || !(COMMANDS as readonly string[]).includes(command)) {
    throw new Refusal(USAGE);
  }
  const values: Record<string, string> = {};
  let apply = false;
  const allowed = new Set(['--project', '--company', '--reason']);
  if (command === 'extend-trial') allowed.add('--until');
  while (rest.length > 0) {
    const flag = rest.shift() ?? '';
    if (flag === '--apply') {
      apply = true;
      continue;
    }
    const value = rest.shift();
    if (!allowed.has(flag) || value === undefined || values[flag] !== undefined) {
      throw new Refusal(USAGE);
    }
    values[flag] = value;
  }
  const companyId = values['--company'] ?? '';
  if (!isCompanyId(companyId))
    throw new Refusal('--company must be a company ID (32 hex characters).');
  const reason = operatorReasonSchema.safeParse(values['--reason'] ?? '');
  if (!reason.success) {
    throw new Refusal('--reason is required: 1–300 characters of plain text.');
  }
  const until = values['--until'] ?? '';
  if (command === 'extend-trial' && !/^\d{4}-\d{2}-\d{2}$/.test(until)) {
    throw new Refusal('--until is required: the last day of the trial, as YYYY-MM-DD.');
  }
  return {
    command: command as Command,
    project: values['--project'],
    companyId,
    until,
    reason: reason.data,
    apply,
  };
}

/** "Thu, 12 Nov 2026, 23:59 (America/Toronto)". */
export function formatWhen(ms: number, timeZone: string): string {
  const text = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(ms));
  return `${text} (${timeZone})`;
}

function describe(view: CompanyView): string[] {
  const zone = view.company.timezone;
  const sub = view.subscription;
  return [
    `Company:   ${view.company.name}`,
    `Status:    ${sub.status} (subscription version ${String(sub.version)})`,
    `Trial end: ${formatWhen(sub.trialEndsAt.toMillis(), zone)}`,
  ];
}

/** Runs one command; returns the exit code. */
export async function runOperator(argv: readonly string[], io: OperatorIo): Promise<number> {
  try {
    const given = argv[0] === '--' ? argv.slice(1) : argv;
    if (given[0] === MIGRATE_COMMAND) return await runMigration(given.slice(1), io);
    const args = parseArgs(argv);
    const target = checkTarget(args.project, io.env);
    if (args.apply && !io.isTty) {
      throw new Refusal('Refusing: --apply needs an interactive terminal to confirm.');
    }
    io.print(
      `${args.command} → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}${
        args.apply ? '' : ' [dry run: add --apply to change it]'
      }`,
    );
    io.connect(target);
    const operator = target.mode === 'emulator' ? EMULATOR_OPERATOR : await io.identity(target);
    io.print(`Running as ${operator}`);

    const view = await readView(args.companyId);
    for (const line of describe(view)) io.print(line);
    const decided = plan(args.command, view, args.until, io.clock.now().getTime());
    if (decided.kind === 'refuse') throw new Refusal(decided.message);
    if (decided.kind === 'noop') {
      io.print(decided.message);
      return 0;
    }
    const zone = view.company.timezone;
    io.print(
      `Change:    → ${decided.after.status}${
        decided.action === 'operator.trial_extended'
          ? `, trial ends ${formatWhen(decided.after.trialEndsAtMs, zone)}`
          : ''
      }`,
    );
    io.print(`Reason:    ${args.reason} (kept in operatorAuditLog only)`);
    if (!args.apply) {
      io.print('Dry run: nothing was changed.');
      return 0;
    }
    const expected = args.companyId.slice(-6);
    const typed = (
      await io.prompt('Type the last 6 characters of the company ID to confirm: ')
    ).trim();
    if (typed !== expected) {
      io.print('Not confirmed. Nothing was changed.');
      return 1;
    }
    const applied = await applyCommand({
      command: args.command,
      companyId: args.companyId,
      until: args.until,
      reason: args.reason,
      operatorEmail: operator,
      expectedVersion: view.subscription.version,
      clock: io.clock,
    });
    io.print(
      `Done. operatorAuditLog/${applied.operatorAuditId} and the company audit entry ${applied.companyAuditId} were written.`,
    );
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      io.print(error.message);
      return 1;
    }
    // Never the message: it could carry a path or a value. Only a code, if it has one.
    const code = (error as { code?: unknown } | null)?.code;
    io.print(
      `Failed${typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code)) ? ` (${String(code)})` : ''}. If it failed inside the transaction, nothing was changed.`,
    );
    return 1;
  }
}
