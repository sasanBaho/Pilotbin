import {
  deletionReasonCodeSchema,
  siteEmailKey,
  type CompanyId,
  type DeletionReasonCode,
} from '@pilotbin/shared';

import { jobCompanyPath } from '../core/repo';
import type { DeleteCompanyIo, DeletionReader, DeletionStore } from './delete-company';
import { runDeleteCompany } from './delete-company';
import { checkTarget, confirmProject, DELETION_PROJECTS, Refusal, type Target } from './guards';

/**
 * Deleting a user, the operator tool (D-177, docs/design/deletion-tools.md §3.2, §4, §5):
 *
 *   pnpm delete-user --project <id> (--uid <uid> | --email <email>) [--reason <code>] [--delete-sole-companies]
 *   pnpm delete-user --project <id> (--uid <uid> | --email <email>) --apply --reason <code> [--delete-sole-companies]
 *   pnpm delete-user --project <id> [--uid <uid>] [--email <email>] --verify
 *
 * The dry run says what the person has, as counts and company IDs. `--apply` refuses a last
 * manager of a company with other active members (the company promotes someone first, Q7);
 * deletes companies where they are the only member only with `--delete-sole-companies`, each with
 * its own confirmation; then, in each company, marks them removed with the email and name
 * replaced (Q1: the history keeps the uid); revokes and scrubs invites to their email; deletes
 * their site-form and beta-allowlist entries (Q9); writes the operator entry (no uid, no email);
 * deletes the Auth account, then the profile. Every step checks the state first, so the same
 * command resumes. **Prints counts and company IDs only**, never an email or a name.
 */

export interface AuthAccount {
  uid: string;
  email: string | undefined;
  providers: string[];
}

/** The person's place in one company. `scrubbed`: email and name already the placeholders. */
export interface Membership {
  role: string;
  status: string;
  scrubbed: boolean;
}

export interface SiteEntries {
  waitlist: number;
  contact: number;
  /** The Book page's requests (D-203). */
  booking: number;
  allowlist: number;
}

export type RemoveOutcome = 'removed' | 'scrubbed' | 'unchanged' | 'last_manager';

/** Reads and writes of a user deletion: the Admin SDK, or the unit tests' fake. */
export interface UserDeletionStore extends DeletionReader {
  account(lookup: { uid: string } | { email: string }): Promise<AuthAccount | undefined>;
  /** Every company's ID (the scans of Q14: no collection-group index). */
  companyIds(): Promise<CompanyId[]>;
  membership(companyId: CompanyId, uid: string): Promise<Membership | undefined>;
  invitesTo(companyId: CompanyId, email: string): Promise<{ total: number; pending: number }>;
  siteEntries(email: string): Promise<SiteEntries>;
  /** One transaction: removed, scrubbed, mirror deleted, usage, `member.removed` (§4.1). */
  removeMember(
    companyId: CompanyId,
    uid: string,
    at: { nowMs: number; requestId: string },
  ): Promise<RemoveOutcome>;
  /** Every invite to the email: scrubbed; pending ones revoked and uncounted. */
  scrubInvites(companyId: CompanyId, email: string, nowMs: number): Promise<number>;
  deleteSiteEntries(email: string): Promise<SiteEntries>;
  writeUserDeletedEntry(entry: {
    operatorEmail: string;
    reasonCode: DeletionReasonCode;
    requestId: string;
    companies: CompanyId[];
    soleCompaniesDeleted: CompanyId[];
    counts: { memberships: number; siteEntries: number; allowlist: number };
    nowMs: number;
  }): Promise<void>;
  /** Deletes the Auth account; false when it was already gone. */
  deleteAccount(uid: string): Promise<boolean>;
  /** Deletes `users/{uid}` and everything under it; how many documents there were. */
  deleteProfile(uid: string): Promise<number>;
}

export interface DeleteUserIo extends Omit<DeleteCompanyIo, 'store'> {
  userStore: () => UserDeletionStore;
  /** The company tool's store, for --delete-sole-companies. */
  store: (bucket: string, maxWrites: number) => DeletionStore;
}

const USAGE = [
  'Usage:',
  '  pnpm delete-user --project <id> (--uid <uid> | --email <email>) [--reason <code>] [--delete-sole-companies]',
  '  pnpm delete-user --project <id> (--uid <uid> | --email <email>) --apply --reason <code> [--delete-sole-companies]',
  '  pnpm delete-user --project <id> [--uid <uid>] [--email <email>] --verify',
  `  Reason codes: ${deletionReasonCodeSchema.options.join(', ')}`,
].join('\n');

export interface UserArgs {
  mode: 'dry-run' | 'apply' | 'verify';
  project: string | undefined;
  uid: string | undefined;
  email: string | undefined;
  reason: DeletionReasonCode | undefined;
  deleteSoleCompanies: boolean;
  bucket: string | undefined;
}

export function parseUserArgs(argv: readonly string[]): UserArgs {
  const rest = argv[0] === '--' ? argv.slice(1) : [...argv];
  const values: Record<string, string> = {};
  const flags = new Set<string>();
  while (rest.length > 0) {
    const flag = rest.shift() ?? '';
    if (['--apply', '--verify', '--delete-sole-companies'].includes(flag)) {
      if (flags.has(flag)) throw new Refusal(USAGE);
      flags.add(flag);
      continue;
    }
    const value = rest.shift();
    const known = ['--project', '--uid', '--email', '--reason', '--bucket'].includes(flag);
    if (!known || value === undefined || values[flag] !== undefined) throw new Refusal(USAGE);
    values[flag] = value;
  }
  const apply = flags.has('--apply');
  const verify = flags.has('--verify');
  if (apply && verify) throw new Refusal(USAGE);
  const uid = values['--uid'];
  if (uid !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
    throw new Refusal('--uid needs a user ID (letters, digits, - and _).');
  }
  const emailText = values['--email'];
  const email = emailText === undefined ? undefined : siteEmailKey(emailText);
  if (email !== undefined && !/^[^\s@]+@[^\s@]+$/.test(email)) {
    throw new Refusal('--email needs an email address.');
  }
  if (uid === undefined && email === undefined) throw new Refusal(USAGE);
  // One way to name the person, except for --verify, which may check both.
  if (!verify && uid !== undefined && email !== undefined) throw new Refusal(USAGE);
  const reasonText = values['--reason'];
  let reason: DeletionReasonCode | undefined;
  if (reasonText !== undefined) {
    const parsed = deletionReasonCodeSchema.safeParse(reasonText);
    if (!parsed.success) {
      throw new Refusal(`--reason must be one of: ${deletionReasonCodeSchema.options.join(', ')}.`);
    }
    reason = parsed.data;
  }
  if (verify && (reason !== undefined || flags.has('--delete-sole-companies'))) {
    throw new Refusal(USAGE);
  }
  if (apply && reason === undefined) {
    throw new Refusal(
      `--apply needs --reason (${deletionReasonCodeSchema.options.join(', ')}). Nothing was changed.`,
    );
  }
  return {
    mode: apply ? 'apply' : verify ? 'verify' : 'dry-run',
    project: values['--project'],
    uid,
    email,
    reason,
    deleteSoleCompanies: flags.has('--delete-sole-companies'),
    bucket: values['--bucket'],
  };
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** "1 company", "2 companies" (a template, not the bare word, which the D-047 lint rule reserves). */
const companiesText = (n: number) =>
  n === 1 ? '1 company' : `${n.toLocaleString('en-US')} companies`;

/** One company the person belongs to, as the dry run sees it. */
interface Place {
  companyId: CompanyId;
  membership: Membership;
  /** Active managers and active members of the company, the person included. */
  activeManagers: number;
  activeMembers: number;
  /** The company pays through Stripe (D-178 slice 5): its billing email may be this person's. */
  paying: boolean;
}

/** Stripe is not touched: the billing email is the company's to change (D-178 §17). */
const BILLING_EMAIL_NOTE =
  'the billing email in Stripe may be theirs: ask a remaining manager to change it in Manage billing';

type Blocker = 'last_manager_with_others' | 'sole_member';

const blockerOf = (place: Place): Blocker | null => {
  const m = place.membership;
  if (m.status !== 'active' || m.role !== 'manager' || place.activeManagers > 1) return null;
  return place.activeMembers > 1 ? 'last_manager_with_others' : 'sole_member';
};

interface Found {
  account: AuthAccount | undefined;
  uid: string | undefined;
  email: string | undefined;
  profile: boolean;
  places: Place[];
  invites: { total: number; pending: number };
  site: SiteEntries | undefined;
}

async function find(args: UserArgs, store: UserDeletionStore): Promise<Found> {
  const account = await store.account(
    args.uid !== undefined ? { uid: args.uid } : { email: args.email ?? '' },
  );
  const uid = account?.uid ?? args.uid;
  const profileEmail =
    uid === undefined ? undefined : (await store.fields(`users/${uid}`, ['email']))?.['email'];
  const email =
    args.email ??
    account?.email ??
    (typeof profileEmail === 'string' ? siteEmailKey(profileEmail) : undefined);
  const profile = uid !== undefined && (await store.exists(`users/${uid}`));
  const places: Place[] = [];
  const invites = { total: 0, pending: 0 };
  for (const companyId of await store.companyIds()) {
    if (uid !== undefined) {
      const membership = await store.membership(companyId, uid);
      if (membership !== undefined) {
        const members = `${jobCompanyPath(companyId)}/members`;
        const active = { field: 'status', op: '==', value: 'active' } as const;
        places.push({
          companyId,
          membership,
          activeManagers: await store.count(members, [
            active,
            { field: 'role', op: '==', value: 'manager' },
          ]),
          activeMembers: await store.count(members, [active]),
          paying:
            typeof (
              await store.fields(`${jobCompanyPath(companyId)}/billing/subscription`, [
                'providerCustomerId',
              ])
            )?.['providerCustomerId'] === 'string',
        });
      }
    }
    if (email !== undefined) {
      const found = await store.invitesTo(companyId, email);
      invites.total += found.total;
      invites.pending += found.pending;
    }
  }
  const site = email === undefined ? undefined : await store.siteEntries(email);
  return { account, uid, email, profile, places, invites, site };
}

function describeFound(found: Found, io: DeleteUserIo): void {
  io.print(
    found.account === undefined
      ? 'Account: none in Auth.'
      : `Account: exists (${found.account.providers.join(', ') || 'no sign-in method'}).`,
  );
  io.print(`Profile: ${found.profile ? 'exists' : 'none'}.`);
  io.print(`Memberships: ${String(found.places.length)}.`);
  for (const place of found.places) {
    const m = place.membership;
    const blocker = blockerOf(place);
    const others = place.activeMembers - (m.status === 'active' ? 1 : 0);
    const note =
      blocker === 'last_manager_with_others'
        ? ` — the last manager, with ${plural(others, 'other active member')}: refused until the company promotes someone (Q7)`
        : blocker === 'sole_member'
          ? ' — the only member: the company is deleted too, only with --delete-sole-companies'
          : place.paying && m.role === 'manager'
            ? ` — ${BILLING_EMAIL_NOTE}`
            : '';
    io.print(
      `  company ${place.companyId}: ${m.status} ${m.role}${m.scrubbed ? ' (already scrubbed)' : ''}${note}`,
    );
  }
  if (found.email === undefined) {
    io.print('Email unknown (no account or profile): invites and site entries not checked.');
    return;
  }
  io.print(
    `Invites to their email: ${String(found.invites.total)} (${String(found.invites.pending)} pending).`,
  );
  const site = found.site ?? { waitlist: 0, contact: 0, booking: 0, allowlist: 0 };
  io.print(
    `Site entries: ${plural(site.waitlist, 'waitlist entry', 'waitlist entries')}, ${plural(site.contact, 'contact message')}, ${plural(site.booking, 'booking request')}; beta allowlist: ${site.allowlist > 0 ? 'yes' : 'no'}.`,
  );
}

const nothingStored = (found: Found) =>
  found.account === undefined &&
  !found.profile &&
  found.places.every((p) => p.membership.status === 'removed' && p.membership.scrubbed) &&
  found.invites.total === 0 &&
  (found.site === undefined ||
    found.site.waitlist + found.site.contact + found.site.booking + found.site.allowlist === 0);

const NOT_DELETED = 'Nothing was deleted.';

async function apply(
  args: UserArgs,
  store: UserDeletionStore,
  io: DeleteUserIo,
  operatorEmail: string,
  target: Target,
): Promise<number> {
  const found = await find(args, store);
  describeFound(found, io);
  if (found.uid === undefined) {
    io.print(
      `No account with that email. For a waitlist or contact entry only, use pnpm site-forms --delete. ${NOT_DELETED}`,
    );
    return 1;
  }
  if (nothingStored(found)) {
    io.print('Nothing of this account is left. Run --verify to confirm.');
    return 0;
  }
  const blocked = found.places.filter((p) => blockerOf(p) === 'last_manager_with_others');
  if (blocked.length > 0) {
    io.print(
      `Refusing: the last manager of ${companiesText(blocked.length)} with other active members. The company promotes another manager first (Q7). ${NOT_DELETED}`,
    );
    return 1;
  }
  const sole = found.places.filter((p) => blockerOf(p) === 'sole_member');
  if (sole.length > 0 && !args.deleteSoleCompanies) {
    io.print(
      `Refusing: the only member of ${companiesText(sole.length)}; add --delete-sole-companies to delete ${sole.length === 1 ? 'it' : 'them'} first. ${NOT_DELETED}`,
    );
    return 1;
  }
  // D-189: production asks for its name first; a wrong answer stops before anything is written.
  if (!(await confirmProject(target, (question) => io.prompt(question)))) {
    io.print(`Not confirmed. ${NOT_DELETED}`);
    return 1;
  }
  const uid = found.uid;
  const expected = `delete ${uid.slice(0, 8)}`;
  if ((await io.prompt(`Type "${expected}" to delete this account: `)).trim() !== expected) {
    io.print(`Not confirmed. ${NOT_DELETED}`);
    return 1;
  }
  const requestId = io.requestId();

  // 1. Companies where they are the only member: the company tool, each confirmed on its own.
  const soleDeleted: CompanyId[] = [];
  for (const place of sole) {
    io.print(`Deleting company ${place.companyId} (they are its only member):`);
    const code = await runDeleteCompany(
      [
        '--project',
        args.project ?? '',
        '--company',
        place.companyId,
        '--apply',
        '--reason',
        args.reason ?? 'user_request',
        ...(found.email === undefined ? [] : ['--requester', found.email]),
        ...(args.bucket === undefined ? [] : ['--bucket', args.bucket]),
      ],
      {
        ...io,
        print: (line) => {
          io.print(`  | ${line}`);
        },
      },
    );
    if (code !== 0) {
      io.print(
        'Stopped: that company was not fully deleted. Run the same command again to resume.',
      );
      return 1;
    }
    soleDeleted.push(place.companyId);
  }

  // 2. Every other company: removed, email and name replaced, mirror gone, audited.
  const companies: CompanyId[] = [];
  for (const place of found.places.filter((p) => !soleDeleted.includes(p.companyId))) {
    const outcome = await store.removeMember(place.companyId, uid, {
      nowMs: io.now(),
      requestId,
    });
    if (outcome === 'last_manager') {
      io.print(
        `Stopped: in company ${place.companyId} they became the last manager meanwhile. Run the same command again.`,
      );
      return 1;
    }
    io.print(`  company ${place.companyId}: ${outcome}`);
    if (place.paying && place.membership.role === 'manager') {
      io.print(`  company ${place.companyId}: ${BILLING_EMAIL_NOTE}`);
    }
    companies.push(place.companyId);
  }

  // 3. Invites to their email, in every company; 4. site forms and the allowlist.
  let siteDeleted: SiteEntries = { waitlist: 0, contact: 0, booking: 0, allowlist: 0 };
  if (found.email !== undefined) {
    let scrubbed = 0;
    for (const companyId of await store.companyIds()) {
      scrubbed += await store.scrubInvites(companyId, found.email, io.now());
    }
    io.print(`  invites scrubbed: ${String(scrubbed)}`);
    siteDeleted = await store.deleteSiteEntries(found.email);
    io.print(
      `  site entries deleted: ${String(siteDeleted.waitlist + siteDeleted.contact + siteDeleted.booking)}; allowlist: ${String(siteDeleted.allowlist)}`,
    );
  }

  // 5. The record (no uid, no email), then the account, then the profile (§4.7: Auth first).
  await store.writeUserDeletedEntry({
    operatorEmail,
    reasonCode: args.reason ?? 'user_request',
    requestId,
    companies,
    soleCompaniesDeleted: soleDeleted,
    counts: {
      memberships: companies.length + soleDeleted.length,
      siteEntries: siteDeleted.waitlist + siteDeleted.contact + siteDeleted.booking,
      allowlist: siteDeleted.allowlist,
    },
    nowMs: io.now(),
  });
  const accountDeleted = await store.deleteAccount(uid);
  const profileDocs = await store.deleteProfile(uid);
  io.print(
    `  account: ${accountDeleted ? 'deleted' : 'already gone'}; profile documents deleted: ${String(profileDocs)}`,
  );
  const again = new Date(io.now() + 60 * 60 * 1000).toISOString().slice(11, 16);
  io.print(
    `Deleted. Run --verify now, and again after ${again} UTC: a sign-in token can stay valid for up to an hour (§4.7).`,
  );
  return 0;
}

async function verify(args: UserArgs, store: UserDeletionStore, io: DeleteUserIo): Promise<number> {
  const problems: string[] = [];
  const account = await store.account(
    args.uid !== undefined ? { uid: args.uid } : { email: args.email ?? '' },
  );
  if (account !== undefined) problems.push('the Auth account still exists');
  if (args.uid !== undefined && args.email !== undefined && account?.email !== undefined) {
    if (account.email !== args.email) problems.push('the email is not this account’s');
  }
  const uid = args.uid ?? account?.uid;
  let companies = 0;
  if (uid !== undefined) {
    if (await store.exists(`users/${uid}`)) problems.push('the profile still exists');
    const left = await store.listCollectionIds(`users/${uid}`);
    if (left.length > 0) problems.push(`documents left under the profile: ${left.join(', ')}`);
    for (const companyId of await store.companyIds()) {
      companies += 1;
      const m = await store.membership(companyId, uid);
      if (m !== undefined && (m.status !== 'removed' || !m.scrubbed)) {
        problems.push(
          `company ${companyId}: the member is ${m.status}, ${m.scrubbed ? 'scrubbed' : 'not scrubbed'}`,
        );
      }
    }
  } else {
    io.print('No uid (give --uid): profile and memberships not checked.');
  }
  if (args.email !== undefined) {
    let invites = 0;
    for (const companyId of await store.companyIds()) {
      invites += (await store.invitesTo(companyId, args.email)).total;
    }
    if (invites > 0) problems.push(`${plural(invites, 'invite')} still to that email`);
    const site = await store.siteEntries(args.email);
    if (site.waitlist + site.contact + site.booking > 0) problems.push('site-form entries left');
    if (site.allowlist > 0) problems.push('the beta allowlist entry is left');
  } else {
    io.print('No --email: invites and site entries not checked.');
  }
  io.print(
    `Checked: the account, the profile, ${companiesText(companies)}, invites and site entries.`,
  );
  if (problems.length === 0) {
    io.print('Clean: nothing of this account is left (removed memberships keep the uid, Q1).');
    return 0;
  }
  io.print('Not clean:');
  for (const problem of problems) io.print(`  - ${problem}`);
  return 1;
}

/** Runs one command; returns the exit code. Prints counts and company IDs only. */
export async function runDeleteUser(argv: readonly string[], io: DeleteUserIo): Promise<number> {
  try {
    const args = parseUserArgs(argv);
    const target: Target = checkTarget(args.project, io.env, DELETION_PROJECTS);
    if (args.mode === 'apply' && !io.isTty) {
      throw new Refusal('Refusing: --apply needs an interactive terminal to confirm.');
    }
    io.print(
      `delete-user ${args.mode} → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}`,
    );
    io.connect(target);
    const operatorEmail =
      target.mode === 'cloud' ? await io.identity(target) : 'emulator-operator@example.com';
    if (target.mode === 'cloud') io.print(`Running as ${operatorEmail}`);
    const store = io.userStore();
    if (args.mode === 'verify') return await verify(args, store, io);
    if (args.mode === 'apply') return await apply(args, store, io, operatorEmail, target);
    const found = await find(args, store);
    describeFound(found, io);
    if (found.uid === undefined && found.account === undefined) {
      io.print(
        'No account with that email. For a waitlist or contact entry only, use pnpm site-forms --delete.',
      );
    }
    if (args.reason === undefined) io.print('No --reason given: --apply will need one.');
    io.print('Dry run: nothing was deleted. Add --apply to delete.');
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      io.print(error.message);
      return 1;
    }
    const code = (error as { code?: unknown } | null)?.code;
    io.print(
      `Failed${typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code)) ? ` (${String(code)})` : ''}. Run the same command to see where it stands.`,
    );
    return 1;
  }
}
