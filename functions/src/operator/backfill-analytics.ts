import { companyDocSchema, isCompanyId, type CompanyId } from '@pilotbin/shared';

import { jobCompanyCollection, jobCompanyDoc, jobCompanyIds } from '../core/repo';
import {
  emptyReplanTotals,
  replanItemAnalytics,
  type ReplanTotals,
} from '../features/items/service/analytics-replan';
import { checkTarget, confirmProject, Refusal, type Target } from './guards';

/**
 * The analytics backfill (D-195 commit 3, design/unit-cost-and-analytics.md §15):
 *
 *   pnpm backfill-analytics --project <id> [--company <cid>] [--apply]
 *
 * Rebuilds `movementCosts` and `usageMonths` from every movement that has usage and the item's
 * cost history, with the stock writers' own functions (`planItemAnalytics`). A dry run unless
 * `--apply`; then it writes only what differs, so a second run writes nothing.
 *
 * - **Cost documents** are facts about past movements: written in batches.
 * - **Months** are written in one transaction per item that first checks the item's `updatedAt`
 *   is what it was when the movements were read. A stock change meanwhile ("changed meanwhile")
 *   leaves that item's months as the live path wrote them: run the command again.
 * - **Prints counts only:** never an amount, an item, a name or a note.
 * - Dev and production by name; production's `--apply` asks for the project's name first.
 */

export const ANALYTICS_BACKFILL_PROJECTS: readonly string[] = ['pilotbin-dev', 'pilotbin-prod'];

const USAGE = 'Usage: pnpm backfill-analytics --project <id> [--company <cid>] [--apply]';

export interface BackfillAnalyticsIo {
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

export function parseBackfillArgs(argv: readonly string[]): Args {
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

function summary(totals: ReplanTotals, apply: boolean): string {
  const verb = apply ? 'wrote' : 'would write';
  const del = apply ? 'deleted' : 'would delete';
  return [
    `${String(totals.items)} items`,
    `changes with usage: ${String(totals.priced)} priced, ${String(totals.unpriced)} unpriced`,
    `cost documents: ${verb} ${String(totals.costsWrite)}, ${del} ${String(totals.costsDelete)}, unchanged ${String(totals.costsSame)}`,
    `months: ${verb} ${String(totals.monthsWrite)}, ${del} ${String(totals.monthsDelete)}, unchanged ${String(totals.monthsSame)}`,
    `unreadable ${String(totals.unreadable)}`,
    `changed meanwhile ${String(totals.changedMeanwhile)}`,
  ].join('; ');
}

export async function runBackfillAnalytics(
  argv: readonly string[],
  io: BackfillAnalyticsIo,
): Promise<number> {
  try {
    const args = parseBackfillArgs(argv);
    const target = checkTarget(args.project, io.env, ANALYTICS_BACKFILL_PROJECTS);
    io.print(
      `backfill-analytics ${args.apply ? 'apply' : 'dry run'} → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}${args.apply ? '' : ' (pass --apply to write)'}`,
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
    const all = emptyReplanTotals();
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
      const company = {
        timezone: parsed.data.timezone,
        currency: parsed.data.settings.currency ?? 'USD',
      };
      const totals = emptyReplanTotals();
      const items = await jobCompanyCollection(companyId, 'items').select().get();
      for (const item of items.docs) {
        totals.items += 1;
        await replanItemAnalytics(jobCompanyDoc(companyId), item.id, company, args.apply, totals);
      }
      io.print(`company ${companyId}: ${summary(totals, args.apply)}`);
      for (const key of Object.keys(all) as Array<keyof ReplanTotals>) all[key] += totals[key];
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
