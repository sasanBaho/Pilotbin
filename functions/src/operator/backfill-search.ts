import { companyDocSchema, isCompanyId, nameWords, type CompanyId } from '@pilotbin/shared';

import { jobCompanyCollection, jobCompanyDoc, jobCompanyIds } from '../core/repo';
import { checkTarget, confirmProject, Refusal, type Target } from './guards';

/**
 * The search backfill (D-214):
 *
 *   pnpm backfill-search --project <id> [--company <cid>] [--apply]
 *
 * Writes `nameWords` (the name's word-start keys) on every item that lacks it or holds an old
 * value, so search finds the start of any word of the name. A dry run unless `--apply`; then it
 * writes only what differs, so a second run writes nothing.
 *
 * - **Only `nameWords`:** never `updatedAt`, `version` or anything a person sees; it is derived
 *   from the name, like `nameLower`.
 * - **Each write checks the item is unchanged since it was read** (its update time). A rename
 *   meanwhile ("changed meanwhile") has already written its own keys; nothing is lost, and a
 *   second run counts it unchanged.
 * - **Prints counts only:** never a name.
 * - Dev and production by name; production's `--apply` asks for the project's name first.
 */

export const SEARCH_BACKFILL_PROJECTS: readonly string[] = ['pilotbin-dev', 'pilotbin-prod'];

const USAGE = 'Usage: pnpm backfill-search --project <id> [--company <cid>] [--apply]';

export interface BackfillSearchIo {
  env: NodeJS.ProcessEnv;
  isTty: boolean;
  print: (line: string) => void;
  prompt: (question: string) => Promise<string>;
  connect: (target: Target) => void;
  identity: (target: Target) => Promise<string>;
}

interface Args {
  project: string | undefined;
  companyId: CompanyId | undefined;
  apply: boolean;
}

export function parseSearchBackfillArgs(argv: readonly string[]): Args {
  const rest = argv[0] === '--' ? argv.slice(1) : [...argv];
  const args: Args = { project: undefined, companyId: undefined, apply: false };
  while (rest.length > 0) {
    const flag = rest.shift() ?? '';
    if (flag === '--apply') {
      if (args.apply) throw new Refusal(USAGE);
      args.apply = true;
      continue;
    }
    const value = rest.shift();
    if (value === undefined) throw new Refusal(USAGE);
    if (flag === '--project' && args.project === undefined) args.project = value;
    else if (flag === '--company' && args.companyId === undefined) {
      if (!isCompanyId(value)) {
        throw new Refusal('--company needs a company ID (32 lowercase hex characters).');
      }
      args.companyId = value;
    } else throw new Refusal(USAGE);
  }
  return args;
}

interface Totals {
  items: number;
  write: number;
  unchanged: number;
  unreadable: number;
  changedMeanwhile: number;
}

const emptyTotals = (): Totals => ({
  items: 0,
  write: 0,
  unchanged: 0,
  unreadable: 0,
  changedMeanwhile: 0,
});

function summary(totals: Totals, apply: boolean): string {
  return [
    `${String(totals.items)} items`,
    `${apply ? 'wrote' : 'would write'} ${String(totals.write)}`,
    `unchanged ${String(totals.unchanged)}`,
    `unreadable ${String(totals.unreadable)}`,
    `changed meanwhile ${String(totals.changedMeanwhile)}`,
  ].join('; ');
}

const sameWords = (stored: unknown, next: readonly string[]) =>
  Array.isArray(stored) &&
  stored.length === next.length &&
  stored.every((word, i) => word === next[i]);

/** A write refused because the item changed after it was read. */
const changedMeanwhile = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 9 || code === 'failed-precondition';
};

async function backfillCompany(companyId: CompanyId, apply: boolean): Promise<Totals> {
  const totals = emptyTotals();
  const items = await jobCompanyCollection(companyId, 'items').select('name', 'nameWords').get();
  for (const item of items.docs) {
    totals.items += 1;
    const name: unknown = item.get('name');
    if (typeof name !== 'string' || name.trim() === '') {
      totals.unreadable += 1;
      continue;
    }
    const next = nameWords(name);
    if (sameWords(item.get('nameWords'), next)) {
      totals.unchanged += 1;
      continue;
    }
    if (!apply) {
      totals.write += 1;
      continue;
    }
    try {
      await item.ref.update({ nameWords: next }, { lastUpdateTime: item.updateTime });
      totals.write += 1;
    } catch (error) {
      if (!changedMeanwhile(error)) throw error;
      totals.changedMeanwhile += 1;
    }
  }
  return totals;
}

export async function runBackfillSearch(
  argv: readonly string[],
  io: BackfillSearchIo,
): Promise<number> {
  try {
    const args = parseSearchBackfillArgs(argv);
    const target = checkTarget(args.project, io.env, SEARCH_BACKFILL_PROJECTS);
    io.print(
      `backfill-search ${args.apply ? 'apply' : 'dry run'} → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}${args.apply ? '' : ' (pass --apply to write)'}`,
    );
    if (args.apply && target.mode === 'cloud') {
      if (!io.isTty) throw new Refusal('Refusing: --apply needs an interactive terminal.');
      if (!(await confirmProject(target, io.prompt))) {
        io.print('Not confirmed. Nothing was written.');
        return 1;
      }
    }
    io.connect(target);
    if (target.mode === 'cloud') io.print(`Running as ${await io.identity(target)}`);

    const companyIds = args.companyId === undefined ? await jobCompanyIds() : [args.companyId];
    const all = emptyTotals();
    let skipped = 0;
    for (const companyId of companyIds) {
      const parsed = companyDocSchema.safeParse((await jobCompanyDoc(companyId).get()).data());
      if (!parsed.success || parsed.data.status === 'deletion_pending') {
        skipped += 1;
        io.print(
          `company ${companyId}: skipped (${parsed.success ? 'being deleted' : 'not found or unreadable'})`,
        );
        continue;
      }
      const totals = await backfillCompany(companyId, args.apply);
      io.print(`company ${companyId}: ${summary(totals, args.apply)}`);
      for (const key of Object.keys(all) as Array<keyof Totals>) all[key] += totals[key];
    }
    io.print(
      `done: ${String(companyIds.length - skipped)} companies (${String(skipped)} skipped); ${summary(all, args.apply)}`,
    );
    return all.changedMeanwhile > 0 || all.unreadable > 0 ? 2 : 0;
  } catch (error) {
    if (error instanceof Refusal) {
      io.print(error.message);
      return 1;
    }
    const code = (error as { code?: unknown } | null)?.code;
    io.print(
      `Failed${typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code)) ? ` (${String(code)})` : ''}. What was written stays; run the same command again (it writes only what differs).`,
    );
    return 1;
  }
}
