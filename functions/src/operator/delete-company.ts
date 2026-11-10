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
  type DeletionReasonCode,
} from '@pilotbin/shared';

import { jobCompanyPath } from '../core/repo';
import { checkTarget, DELETION_PROJECTS, Refusal, type Target } from './guards';

/**
 * Deleting a company, the operator tool (D-177, docs/design/deletion-tools.md §5). Slice 2 builds
 * the two read-only modes:
 *
 *   pnpm delete-company --project <id> --company <cid> [--reason <code>] [--requester <email>] [--bucket <name>]
 *   pnpm delete-company --project <id> --company <cid> --verify [--bucket <name>]
 *
 * The dry run counts what a deletion would remove; `--verify` says whether anything is left and
 * exits 0 only when nothing is. Neither writes anything. `--apply` arrives with slice 3 and is
 * refused before any network call. **Prints counts only:** never a name, an email, a note, an item
 * or the company's name (Q12); `--requester` is answered yes or no.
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

export interface DeleteCompanyIo {
  env: NodeJS.ProcessEnv;
  isTty: boolean;
  print: (line: string) => void;
  /** Points the Admin SDK at the target (the default app). */
  connect: (target: Target) => void;
  /** The verified email of the credentials (cloud only). */
  identity: (target: Target) => Promise<string>;
  reader: (bucket: string) => DeletionReader;
}

const USAGE = [
  'Usage:',
  '  pnpm delete-company --project <id> --company <cid> [--reason <code>] [--requester <email>] [--bucket <name>]',
  '  pnpm delete-company --project <id> --company <cid> --verify [--bucket <name>]',
  `  Reason codes: ${deletionReasonCodeSchema.options.join(', ')}`,
].join('\n');

export interface Args {
  mode: 'dry-run' | 'verify';
  project: string | undefined;
  companyId: CompanyId;
  reason: DeletionReasonCode | undefined;
  requester: string | undefined;
  bucket: string | undefined;
}

export function parseArgs(argv: readonly string[]): Args {
  const rest = argv[0] === '--' ? argv.slice(1) : [...argv];
  const values: Record<string, string> = {};
  let verify = false;
  while (rest.length > 0) {
    const flag = rest.shift() ?? '';
    if (flag === '--apply') {
      throw new Refusal(
        'Refusing: --apply is not built yet (D-177 slice 3). Nothing was read or changed.',
      );
    }
    if (flag === '--verify') {
      verify = true;
      continue;
    }
    const value = rest.shift();
    const known = ['--project', '--company', '--reason', '--requester', '--bucket'].includes(flag);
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
  if (verify && (reason !== undefined || requester !== undefined)) throw new Refusal(USAGE);
  return {
    mode: verify ? 'verify' : 'dry-run',
    project: values['--project'],
    companyId,
    reason,
    requester,
    bucket: values['--bucket'],
  };
}

/**
 * The project's default bucket unless named; a named one must still be that project's (never
 * another project's files).
 */
export function bucketFor(project: string, named: string | undefined): string {
  const bucket = named ?? `${project}.firebasestorage.app`;
  const escaped = project.replace(/[-.]/g, '\\$&');
  if (!new RegExp(`^${escaped}\\.(firebasestorage\\.app|appspot\\.com)$`).test(bucket)) {
    throw new Refusal(`Refusing: --bucket must be ${project}'s own default bucket.`);
  }
  return bucket;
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

async function dryRun(args: Args, reader: DeletionReader, io: DeleteCompanyIo): Promise<number> {
  const cid = args.companyId;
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
      return 1;
    }
  }
  const subscription = await reader.fields(`${jobCompanyPath(cid)}/billing/subscription`, [
    'status',
  ]);
  io.print(
    `Company ${cid}: ${company === undefined ? 'no company document' : `status ${String(company['status'])}`}; subscription ${subscription === undefined ? 'none' : String(subscription['status'])}.`,
  );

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
  for (const name of SUBCOLLECTIONS) {
    const { top, nested } = await countCollection(reader, cid, name);
    const extra = nested.map((n) => ` + ${String(n.count)} ${n.name}`).join('');
    io.print(`  ${name.padEnd(18)} ${String(top)}${extra}`);
    total += top + nested.reduce((sum, n) => sum + n.count, 0);
  }
  const companyDocs = company === undefined ? 0 : 1;
  io.print(`  ${'company'.padEnd(18)} ${String(companyDocs)}`);
  total += companyDocs;

  const storage = await countStorage(reader, cid);
  printStorage(io, storage);
  const files = storage.reduce((sum, s) => sum + s.files, 0);
  io.print(`Total: ${plural(total, 'document')} and ${plural(files, 'file')}.`);
  if (args.reason === undefined) io.print('No --reason given: --apply will need one.');
  io.print('Dry run: nothing was deleted. (--apply arrives with D-177 slice 3.)');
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
    const bucket = bucketFor(target.project, args.bucket);
    io.print(
      `delete-company ${args.mode} → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}`,
    );
    io.connect(target);
    if (target.mode === 'cloud') io.print(`Running as ${await io.identity(target)}`);
    const reader = io.reader(bucket);
    return args.mode === 'verify' ? await verify(args, reader, io) : await dryRun(args, reader, io);
  } catch (error) {
    if (error instanceof Refusal) {
      io.print(error.message);
      return 1;
    }
    // Never the message: it could carry a path or an address. Only a code, if it has one.
    const code = (error as { code?: unknown } | null)?.code;
    io.print(
      `Failed${typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code)) ? ` (${String(code)})` : ''}. Nothing was changed.`,
    );
    return 1;
  }
}
