import {
  COLLECTION_REGISTRY,
  COMPANY_PURGE_EXTRA_PHASES,
  COMPANY_PURGE_PHASES,
  companyStoragePrefixes,
  deletionReasonCodeSchema,
  IMPORT_OPEN_STATUSES,
  isCompanyId,
  OPEN_REQUEST_STATUSES,
  siteEmailKey,
  type CompanyId,
  type CompanyPurgePhase,
  type DeletionReasonCode,
} from '@pilotbin/shared';

import { jobCompanyPath } from '../core/repo';
import {
  PurgeStopped,
  runPurge,
  type FenceInput,
  type FencePlan,
  type PurgeCounts,
  type PurgeWriter,
} from './company-purge';
import { checkTarget, confirmProject, DELETION_PROJECTS, Refusal, type Target } from './guards';
import { StripeOperatorError, type OperatorStripe } from './stripe-rest';

/**
 * Deleting a company, the operator tool (D-177, docs/design/deletion-tools.md §5):
 *
 *   pnpm delete-company --project <id> --company <cid> [--reason <code>] [--requester <email>] [--bucket <name>]
 *   pnpm delete-company --project <id> --company <cid> --apply --reason <code> [--requester <email>] [--max-writes <n>]
 *   pnpm delete-company --project <id> --company <cid> --verify [--bucket <name>]
 *
 * The dry run (the default) counts what a deletion would remove. `--apply` shows the dry run
 * again, asks for `delete <first 8 characters of the ID>`, fences the company in one transaction
 * (`deletion_pending`, idle imports cancelled, the creator's slot returned, the tombstone, the
 * operator audit entry), then purges phase by phase from the tombstone's checkpoint: the same
 * command resumes after a crash. `--verify` exits 0 only when nothing is left. **Prints counts
 * only:** never a name, an email, a note, an item or the company's name (Q12); `--requester` is
 * answered yes or no. `pilotbin-dev` only until slice 6 (Q13), refused before any network call.
 */

/** One equality (or `in`) filter of a count. */
export interface Filter {
  field: string;
  op: '==' | 'in';
  value: unknown;
}

/** The member fields the tool reads: role and status, never the email or name. */
export interface MemberRole {
  uid: string;
  role: string;
  status: string;
}

/**
 * Everything the tool reads, behind one small port: the Admin SDK in the bin, an in-memory fake in
 * the unit tests. Read-only by construction: no method writes.
 */
export interface DeletionReader {
  exists(docPath: string): Promise<boolean>;
  /** A few named fields of one document (no others are fetched); undefined when it doesn't exist. */
  fields(docPath: string, names: readonly string[]): Promise<Record<string, unknown> | undefined>;
  count(collectionPath: string, filters?: readonly Filter[]): Promise<number>;
  /** IDs in a collection, including documents that don't exist but have subcollections. */
  listDocIds(collectionPath: string): Promise<string[]>;
  listCollectionIds(docPath: string): Promise<string[]>;
  members(companyId: CompanyId): Promise<MemberRole[]>;
  /** Users scanned, and how many still have `memberships/{companyId}` (Q14: no new index). */
  mirrorScan(companyId: CompanyId): Promise<{ users: number; mirrors: number }>;
  storage(prefix: string): Promise<{ files: number; bytes: number }>;
}

/** Reads, the fence transaction and the purge's writes: the Admin SDK, or the tests' fake. */
export interface DeletionStore extends DeletionReader, PurgeWriter {
  /** Reads, decides with planFence, and writes the fence in one transaction (§5.5 step 1). */
  fence(input: FenceInput): Promise<FencePlan>;
}

/** firebase/web-apps.json: each project's default bucket, the repo's record of it. */
export type WebApps = Readonly<Record<string, { storageBucket?: string } | undefined>>;

export interface DeleteCompanyIo {
  env: NodeJS.ProcessEnv;
  isTty: boolean;
  print: (line: string) => void;
  prompt: (question: string) => Promise<string>;
  /** Points the Admin SDK at the target (the default app). */
  connect: (target: Target) => void;
  /** The verified email of the credentials (cloud only). */
  identity: (target: Target) => Promise<string>;
  store: (bucket: string, maxWrites: number) => DeletionStore;
  /**
   * Stripe, for a company that has a Stripe subscription or customer (D-178 slice 5): made only
   * when one is there, after the fence.
   */
  stripe: (target: Target) => Promise<OperatorStripe>;
  webApps: WebApps;
  now: () => number;
  requestId: () => string;
}

/** The operator named in the audit entry when the target is the emulator (no credentials). */
export const EMULATOR_OPERATOR = 'emulator-operator@example.com';

/** BulkWriter's ceiling (design §5.8): the 500/50/5 rule's starting rate. */
export const MAX_WRITES_DEFAULT = 500;

/** Reasons that answer a customer's request, so the requester must be an active manager (Q6). */
const REQUESTED_REASONS: readonly DeletionReasonCode[] = ['owner_request', 'user_request'];

const USAGE = [
  'Usage:',
  '  pnpm delete-company --project <id> --company <cid> [--reason <code>] [--requester <email>] [--bucket <name>]',
  '  pnpm delete-company --project <id> --company <cid> --apply --reason <code> [--requester <email>] [--bucket <name>] [--max-writes <n>]',
  '  pnpm delete-company --project <id> --company <cid> --verify [--bucket <name>]',
  `  Reason codes: ${deletionReasonCodeSchema.options.join(', ')}`,
].join('\n');

export interface Args {
  mode: 'dry-run' | 'apply' | 'verify';
  project: string | undefined;
  companyId: CompanyId;
  reason: DeletionReasonCode | undefined;
  requester: string | undefined;
  bucket: string | undefined;
  maxWrites: number;
}

export function parseArgs(argv: readonly string[]): Args {
  const rest = argv[0] === '--' ? argv.slice(1) : [...argv];
  const values: Record<string, string> = {};
  let verify = false;
  let apply = false;
  while (rest.length > 0) {
    const flag = rest.shift() ?? '';
    if (flag === '--apply' || flag === '--verify') {
      if (flag === '--apply' ? apply : verify) throw new Refusal(USAGE);
      if (flag === '--apply') apply = true;
      else verify = true;
      continue;
    }
    const value = rest.shift();
    const known = [
      '--project',
      '--company',
      '--reason',
      '--requester',
      '--bucket',
      '--max-writes',
    ].includes(flag);
    if (!known || value === undefined || values[flag] !== undefined) throw new Refusal(USAGE);
    values[flag] = value;
  }
  const companyId = values['--company'];
  if (companyId === undefined) throw new Refusal(USAGE);
  if (!isCompanyId(companyId)) {
    throw new Refusal('--company needs a company ID (32 lowercase hex characters).');
  }
  const reasonText = values['--reason'];
  let reason: DeletionReasonCode | undefined;
  if (reasonText !== undefined) {
    const parsed = deletionReasonCodeSchema.safeParse(reasonText);
    if (!parsed.success) {
      throw new Refusal(`--reason must be one of: ${deletionReasonCodeSchema.options.join(', ')}.`);
    }
    reason = parsed.data;
  }
  const requesterText = values['--requester'];
  const requester = requesterText === undefined ? undefined : siteEmailKey(requesterText);
  if (requester !== undefined && !/^[^\s@]+@[^\s@]+$/.test(requester)) {
    throw new Refusal('--requester needs an email address.');
  }
  if (apply && verify) throw new Refusal(USAGE);
  if (verify && (reason !== undefined || requester !== undefined)) throw new Refusal(USAGE);
  if (apply && reason === undefined) {
    throw new Refusal(
      `--apply needs --reason (${deletionReasonCodeSchema.options.join(', ')}). Nothing was changed.`,
    );
  }
  const maxText = values['--max-writes'];
  if (maxText !== undefined && !apply) throw new Refusal(USAGE);
  const maxWrites = maxText === undefined ? MAX_WRITES_DEFAULT : Number(maxText);
  if (!Number.isInteger(maxWrites) || maxWrites < 1 || maxWrites > MAX_WRITES_DEFAULT) {
    throw new Refusal(
      `--max-writes must be a whole number from 1 to ${String(MAX_WRITES_DEFAULT)}.`,
    );
  }
  return {
    mode: apply ? 'apply' : verify ? 'verify' : 'dry-run',
    project: values['--project'],
    companyId,
    reason,
    requester,
    bucket: values['--bucket'],
    maxWrites,
  };
}

/**
 * The bucket (owner, 2026-11-10: read from the repo's config, never assumed). In the cloud, the
 * project's `storageBucket` in firebase/web-apps.json; a `--bucket` given must be that same
 * bucket, and without an entry `--bucket` is required (still the project's own). On the emulator,
 * `--bucket` or the emulator's `<project>.appspot.com`.
 */
export function resolveBucket(target: Target, named: string | undefined, webApps: WebApps): string {
  const project = target.project;
  const own = new RegExp(
    `^${project.replace(/[-.]/g, '\\$&')}\\.(firebasestorage\\.app|appspot\\.com)$`,
  );
  if (target.mode === 'emulator') {
    const bucket = named ?? `${project}.appspot.com`;
    if (!own.test(bucket)) throw new Refusal(`Refusing: --bucket must be ${project}'s own bucket.`);
    return bucket;
  }
  const recorded = webApps[project]?.storageBucket;
  if (recorded !== undefined) {
    if (named !== undefined && named !== recorded) {
      throw new Refusal(
        `Refusing: --bucket differs from ${project}'s bucket in firebase/web-apps.json.`,
      );
    }
    return recorded;
  }
  if (named === undefined) {
    throw new Refusal(
      `--bucket is required: firebase/web-apps.json records no bucket for ${project}.`,
    );
  }
  if (!own.test(named)) throw new Refusal(`Refusing: --bucket must be ${project}'s own bucket.`);
  return named;
}

/** The company's top-level subcollections, in purge order (the shared phase list, D-177). */
const SUBCOLLECTIONS = COMPANY_PURGE_PHASES.filter(
  (phase) => !(COMPANY_PURGE_EXTRA_PHASES as readonly string[]).includes(phase),
);

/**
 * Nested subcollections by their parent, from the registry (e.g. importJobs → rows), so a nested
 * collection added later is counted without a change here.
 */
export const NESTED: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const { path } of COLLECTION_REGISTRY) {
    const segments = path.split('/');
    // Only company paths have a {cid} second segment and three collection levels.
    if (segments.length !== 6 || segments[1] !== '{cid}') continue;
    const parent = segments[2] ?? '';
    const child = segments[4] ?? '';
    map.set(parent, [...(map.get(parent) ?? []), child]);
  }
  return map;
})();

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

function size(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Documents in one company subcollection and, below it, in each nested one. */
async function countCollection(
  reader: DeletionReader,
  companyId: CompanyId,
  name: string,
): Promise<{ top: number; nested: Array<{ name: string; count: number }> }> {
  const path = `${jobCompanyPath(companyId)}/${name}`;
  const top = await reader.count(path);
  const nested: Array<{ name: string; count: number }> = [];
  for (const child of NESTED.get(name) ?? []) {
    let count = 0;
    // Parents that don't exist but still have children count too (a purge stopped halfway).
    for (const id of await reader.listDocIds(path)) {
      count += await reader.count(`${path}/${id}/${child}`);
    }
    nested.push({ name: child, count });
  }
  return { top, nested };
}

interface StorageCount {
  prefix: string;
  files: number;
  bytes: number;
}

async function countStorage(reader: DeletionReader, companyId: CompanyId) {
  const out: StorageCount[] = [];
  for (const prefix of companyStoragePrefixes(companyId)) {
    out.push({ prefix, ...(await reader.storage(prefix)) });
  }
  return out;
}

function printStorage(io: DeleteCompanyIo, storage: readonly StorageCount[]) {
  io.print('Storage:');
  for (const s of storage) {
    io.print(`  ${s.prefix.padEnd(46)} ${plural(s.files, 'file')}, ${size(s.bytes)}`);
  }
}

interface DryRunResult {
  code: number;
  counts: PurgeCounts;
  /** Undefined when no --requester was given. */
  requesterIsManager: boolean | undefined;
  tombstone: { status: string; phase: string } | undefined;
  /** The company's Stripe IDs, from its subscription document (D-178), if any. */
  stripe: { subscriptionId?: string; customerId?: string };
}

async function dryRun(
  args: Args,
  reader: DeletionReader,
  io: DeleteCompanyIo,
): Promise<DryRunResult> {
  const cid = args.companyId;
  const counts: PurgeCounts = {};
  const company = await reader.fields(jobCompanyPath(cid), ['status']);
  const tombstone = await reader.fields(`deletedCompanies/${cid}`, ['status', 'phase']);
  if (tombstone !== undefined) {
    io.print(
      `This company is already being deleted: tombstone ${String(tombstone['status'])}, next phase ${String(tombstone['phase'])}.`,
    );
  }
  if (company === undefined && tombstone === undefined) {
    const left = await reader.listCollectionIds(jobCompanyPath(cid));
    if (left.length === 0) {
      io.print('No company with that ID. Nothing was read beyond that.');
      return { code: 1, counts, requesterIsManager: undefined, tombstone: undefined, stripe: {} };
    }
  }
  const subscription = await reader.fields(`${jobCompanyPath(cid)}/billing/subscription`, [
    'status',
    'providerSubscriptionId',
    'providerCustomerId',
  ]);
  io.print(
    `Company ${cid}: ${company === undefined ? 'no company document' : `status ${String(company['status'])}`}; subscription ${subscription === undefined ? 'none' : String(subscription['status'])}.`,
  );
  const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);
  const subscriptionId = text(subscription?.['providerSubscriptionId']);
  const customerId = text(subscription?.['providerCustomerId']);
  const stripe = {
    ...(subscriptionId === undefined ? {} : { subscriptionId }),
    ...(customerId === undefined ? {} : { customerId }),
  };
  if (subscriptionId !== undefined) {
    io.print(
      'Stripe: a subscription, cancelled at once with --apply (no refund), before anything is deleted.',
    );
  }
  if (customerId !== undefined) {
    io.print(
      'Stripe: a customer, kept with its invoices (tax records); only our company ID is cleared from it.',
    );
  }

  // Members: role and status only; whose mirrors exist; who belongs elsewhere.
  const members = await reader.members(cid);
  const active = members.filter((m) => m.status === 'active');
  const managers = active.filter((m) => m.role === 'manager').length;
  let mirrors = 0;
  let elsewhere = 0;
  for (const member of members) {
    const here = await reader.exists(`users/${member.uid}/memberships/${cid}`);
    if (here) mirrors += 1;
    const activeMirrors = await reader.count(`users/${member.uid}/memberships`, [
      { field: 'status', op: '==', value: 'active' },
    ]);
    if (activeMirrors - (here && member.status === 'active' ? 1 : 0) > 0) elsewhere += 1;
  }
  io.print(
    `Members: ${String(active.length)} active (${plural(managers, 'manager')}, ${plural(active.length - managers, 'employee')}), ${String(members.length - active.length)} removed; ${plural(elsewhere, 'member')} also in other companies.`,
  );

  let requesterIsManager: boolean | undefined;
  if (args.requester !== undefined) {
    const isManager =
      (await reader.count(`${jobCompanyPath(cid)}/members`, [
        { field: 'email', op: '==', value: args.requester },
        { field: 'status', op: '==', value: 'active' },
        { field: 'role', op: '==', value: 'manager' },
      ])) > 0;
    io.print(
      `Requester: ${isManager ? 'is' : 'is NOT'} an active manager of this company.${isManager ? '' : ' Do not delete on this request (Q6).'}`,
    );
    requesterIsManager = isManager;
  }

  const path = (name: string) => `${jobCompanyPath(cid)}/${name}`;
  const committing = await reader.count(path('importJobs'), [
    { field: 'status', op: '==', value: 'committing' },
  ]);
  const openImports = await reader.count(path('importJobs'), [
    { field: 'status', op: 'in', value: [...IMPORT_OPEN_STATUSES, 'paused'] },
  ]);
  const openRequests = await reader.count(path('purchaseRequests'), [
    { field: 'status', op: 'in', value: [...OPEN_REQUEST_STATUSES] },
  ]);
  const openConfirm = await reader.count(path('confirmRequests'), [
    { field: 'status', op: '==', value: 'open' },
  ]);
  io.print(
    `Open work: ${plural(committing, 'import')} committing, ${plural(openImports, 'other open import')}, ${plural(openRequests, 'open restock request')}, ${plural(openConfirm, 'open stock count request')}.`,
  );
  if (committing > 0) {
    io.print('  A committing import must finish or stall before --apply (design §4.4).');
  }

  io.print('Documents to delete, in purge order:');
  let total = 0;
  io.print(`  ${'mirrors'.padEnd(18)} ${String(mirrors)}`);
  total += mirrors;
  counts.mirrors = mirrors;
  for (const name of SUBCOLLECTIONS) {
    const { top, nested } = await countCollection(reader, cid, name);
    const extra = nested.map((n) => ` + ${String(n.count)} ${n.name}`).join('');
    io.print(`  ${name.padEnd(18)} ${String(top)}${extra}`);
    const all = top + nested.reduce((sum, n) => sum + n.count, 0);
    total += all;
    counts[name] = all;
  }
  const companyDocs = company === undefined ? 0 : 1;
  io.print(`  ${'company'.padEnd(18)} ${String(companyDocs)}`);
  total += companyDocs;
  counts.company = companyDocs;

  const storage = await countStorage(reader, cid);
  printStorage(io, storage);
  const files = storage.reduce((sum, s) => sum + s.files, 0);
  counts.storage = files;
  io.print(`Total: ${plural(total, 'document')} and ${plural(files, 'file')}.`);
  if (args.mode === 'dry-run') {
    if (args.reason === undefined) io.print('No --reason given: --apply will need one.');
    io.print('Dry run: nothing was deleted. Add --apply to delete.');
  }
  return {
    code: 0,
    counts,
    requesterIsManager,
    stripe,
    tombstone:
      tombstone === undefined
        ? undefined
        : { status: String(tombstone['status']), phase: String(tombstone['phase']) },
  };
}

const NOT_DELETED = 'Nothing was deleted.';

/**
 * Cancels the subscription at once and detaches the customer (D-178 slice 5). False, with the
 * reason printed, when Stripe can't be reached or refuses: the company stays fenced and nothing is
 * deleted, so the same command resumes. Prints outcomes, never an ID.
 */
async function settleStripe(
  ids: DryRunResult['stripe'],
  target: Target,
  io: DeleteCompanyIo,
): Promise<boolean> {
  if (ids.subscriptionId === undefined && ids.customerId === undefined) return true;
  try {
    const stripe = await io.stripe(target);
    if (ids.subscriptionId !== undefined) {
      const outcome = await stripe.cancelSubscriptionNow(ids.subscriptionId);
      io.print(
        outcome === 'canceled'
          ? 'Stripe: the subscription is cancelled (no refund).'
          : outcome === 'already_ended'
            ? 'Stripe: the subscription had already ended.'
            : 'Stripe: no such subscription (nothing to cancel).',
      );
    }
    if (ids.customerId !== undefined) {
      const outcome = await stripe.detachCustomer(ids.customerId);
      io.print(
        outcome === 'detached'
          ? 'Stripe: the customer is kept with its invoices; our company ID is cleared from it.'
          : 'Stripe: no such customer.',
      );
    }
    return true;
  } catch (error) {
    if (error instanceof Refusal) io.print(error.message);
    const status =
      error instanceof StripeOperatorError ? ` (Stripe answered ${String(error.status)})` : '';
    io.print(
      `Stopped before deleting anything${status}: the company stays blocked; run the same command again once Stripe can be reached.`,
    );
    return false;
  }
}

/** `--apply` (§5.4, §5.5): the dry run again, the typed confirmation, the fence, the purge. */
async function apply(
  args: Args,
  store: DeletionStore,
  io: DeleteCompanyIo,
  operatorEmail: string,
  target: Target,
): Promise<number> {
  const cid = args.companyId;
  const shown = await dryRun(args, store, io);
  if (shown.code !== 0) return shown.code;
  const resuming = shown.tombstone?.status === 'purging';
  if (shown.tombstone?.status === 'done') {
    io.print('This company is already deleted. Run --verify to confirm nothing is left.');
    return 0;
  }
  // Q6: a customer's request comes from an active manager of that company. A resume was checked
  // when it started.
  if (!resuming && args.reason !== undefined && REQUESTED_REASONS.includes(args.reason)) {
    if (args.requester === undefined) {
      io.print(`Refusing: --reason ${args.reason} needs --requester <email> (Q6). ${NOT_DELETED}`);
      return 1;
    }
    if (shown.requesterIsManager !== true) {
      io.print(`Refusing: the requester is not an active manager of this company. ${NOT_DELETED}`);
      return 1;
    }
  }
  // D-189: production asks for its name first; a wrong answer stops before anything is written.
  if (!(await confirmProject(target, (question) => io.prompt(question)))) {
    io.print(`Not confirmed. ${NOT_DELETED}`);
    return 1;
  }
  const expected = `delete ${cid.slice(0, 8)}`;
  const typed = (
    await io.prompt(
      `Type "${expected}" to ${resuming ? 'resume deleting' : 'delete'} this company: `,
    )
  ).trim();
  if (typed !== expected) {
    io.print(`Not confirmed. ${NOT_DELETED}`);
    return 1;
  }
  const plan = await store.fence({
    companyId: cid,
    reasonCode: args.reason ?? 'owner_request',
    requestId: io.requestId(),
    operatorEmail,
    counts: shown.counts,
    nowMs: io.now(),
  });
  if (plan.kind === 'refused') {
    io.print(
      plan.reason === 'import_committing'
        ? `Refusing: an import is committing and moved in the last 15 minutes; let it finish or stall (§4.4). ${NOT_DELETED}`
        : `Refusing: no company with that ID. ${NOT_DELETED}`,
    );
    return 1;
  }
  if (plan.kind === 'already_done') {
    io.print('This company is already deleted. Run --verify to confirm nothing is left.');
    return 0;
  }
  io.print(
    plan.kind === 'resume'
      ? `Resuming the purge at phase ${plan.phase}.`
      : 'Fenced: the company is blocked for everyone, the tombstone and audit entry are written.',
  );
  // D-178 slice 5: Stripe first, so a company is never deleted while still being charged. Both
  // calls are safe to repeat: a resume calls them again until they've answered.
  if (!(await settleStripe(shown.stripe, target, io))) return 1;
  try {
    await runPurge(store, cid, io.now, (phase: CompanyPurgePhase, count: number) => {
      io.print(`  deleted ${phase.padEnd(18)} ${String(count)}`);
    });
  } catch (error) {
    if (error instanceof PurgeStopped) {
      io.print(
        `Stopped during phase ${error.phase} (${error.code}). The company stays blocked; run the same command again to resume.`,
      );
      return 1;
    }
    throw error;
  }
  io.print('Deleted. Run --verify to confirm nothing is left.');
  return 0;
}

async function verify(args: Args, reader: DeletionReader, io: DeleteCompanyIo): Promise<number> {
  const cid = args.companyId;
  const problems: string[] = [];
  if (await reader.exists(jobCompanyPath(cid))) problems.push('the company document still exists');
  const left: string[] = [];
  for (const name of await reader.listCollectionIds(jobCompanyPath(cid))) {
    const { top, nested } = await countCollection(reader, cid, name);
    const parts = [
      `${String(top)} ${name}`,
      ...nested.filter((n) => n.count > 0).map((n) => `${String(n.count)} ${n.name}`),
    ];
    left.push(parts.join(' + '));
  }
  if (left.length > 0) problems.push(`documents left: ${left.join(', ')}`);
  const storage = await countStorage(reader, cid);
  for (const s of storage) {
    if (s.files > 0) problems.push(`${plural(s.files, 'file')} left under ${s.prefix}`);
  }
  const scan = await reader.mirrorScan(cid);
  if (scan.mirrors > 0) problems.push(`${plural(scan.mirrors, 'membership mirror')} left`);
  const tombstone = await reader.fields(`deletedCompanies/${cid}`, ['status']);
  if (tombstone === undefined) problems.push('no tombstone (deletedCompanies) for this company');
  else if (tombstone['status'] !== 'done') {
    problems.push(`the tombstone says ${String(tombstone['status'])}, not done`);
  }
  io.print(
    `Checked: the company document and its collections, 3 Storage prefixes, ${plural(scan.users, 'user')}' memberships, the tombstone.`,
  );
  if (problems.length === 0) {
    io.print('Clean: nothing of this company is left.');
    return 0;
  }
  io.print('Not clean:');
  for (const problem of problems) io.print(`  - ${problem}`);
  return 1;
}

/** Runs one command; returns the exit code. Prints counts only (design §5.3). */
export async function runDeleteCompany(
  argv: readonly string[],
  io: DeleteCompanyIo,
): Promise<number> {
  try {
    const args = parseArgs(argv);
    const target = checkTarget(args.project, io.env, DELETION_PROJECTS);
    const bucket = resolveBucket(target, args.bucket, io.webApps);
    if (args.mode === 'apply' && !io.isTty) {
      throw new Refusal('Refusing: --apply needs an interactive terminal to confirm.');
    }
    io.print(
      `delete-company ${args.mode} → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}`,
    );
    io.connect(target);
    const operatorEmail = target.mode === 'cloud' ? await io.identity(target) : EMULATOR_OPERATOR;
    if (target.mode === 'cloud') io.print(`Running as ${operatorEmail}`);
    const store = io.store(bucket, args.maxWrites);
    if (args.mode === 'verify') return await verify(args, store, io);
    if (args.mode === 'apply') return await apply(args, store, io, operatorEmail, target);
    return (await dryRun(args, store, io)).code;
  } catch (error) {
    if (error instanceof Refusal) {
      io.print(error.message);
      return 1;
    }
    // Never the message: it could carry a path or an address. Only a code, if it has one.
    const code = (error as { code?: unknown } | null)?.code;
    io.print(
      `Failed${typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code)) ? ` (${String(code)})` : ''}. Nothing more was changed; run the same command to see where it stands.`,
    );
    return 1;
  }
}
