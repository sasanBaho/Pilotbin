import { closeSync, openSync, writeSync } from 'node:fs';

import {
  csvField,
  siteBookingRequestDocSchema,
  siteContactMessageDocSchema,
  siteEmailKey,
  siteWaitlistDocSchema,
} from '@pilotbin/shared';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';

import { db } from '../core/admin';
import { waitlistDocId } from '../features/site-forms/service/waitlist-id';
import { checkTarget, Refusal, SITE_FORMS_PROJECTS, type Target } from './guards';

/**
 * The marketing site's forms, for the owner (docs/design/marketing-site.md §4):
 *
 *   node scripts/operator/dist/export-site-forms.mjs --project <id> --export waitlist|contact|booking --out <file.csv>
 *   node scripts/operator/dist/export-site-forms.mjs --project <id> --delete <email> [--apply]
 *   node scripts/operator/dist/export-site-forms.mjs --project <id> --cancel <request ID> [--apply]
 *
 * `--export` writes a CSV with every cell neutralised against formulas (as the import report),
 * created only at the path given (never over an existing file), readable only by the owner, and
 * prints a count, never a row. `--delete` shows what that address has stored (the waitlist entry,
 * its contact messages and its booking requests, D-203) and removes it only with `--apply` and a typed confirmation, in one
 * transaction: for an unsubscribe or a deletion request. `--cancel` marks one booking request
 * `cancelled` (the person cancelled by email, owner 2026-11-23), by the request ID the email to
 * hello@ ends with; the request is kept until its `deleteAt`. Both projects by name; never an alias.
 */
export interface SiteFormsIo {
  env: NodeJS.ProcessEnv;
  isTty: boolean;
  print: (line: string) => void;
  prompt: (question: string) => Promise<string>;
  /** Points the Admin SDK at the target (the default app). */
  connect: (target: Target) => void;
  /** The verified email of the credentials (cloud only). */
  identity: (target: Target) => Promise<string>;
}

const USAGE = [
  'Usage:',
  '  export-site-forms.mjs --project <id> --export waitlist|contact|booking --out <file.csv>',
  '  export-site-forms.mjs --project <id> --delete <email> [--apply]',
  '  export-site-forms.mjs --project <id> --cancel <request ID> [--apply]',
].join('\n');

type List = 'waitlist' | 'contact' | 'booking';
const LISTS: readonly List[] = ['waitlist', 'contact', 'booking'];

type Args =
  | { kind: 'export'; project: string | undefined; list: List; out: string }
  | { kind: 'delete'; project: string | undefined; email: string; apply: boolean }
  | { kind: 'cancel'; project: string | undefined; requestId: string; apply: boolean };

export function parseArgs(argv: readonly string[]): Args {
  const rest = argv[0] === '--' ? argv.slice(1) : [...argv];
  const values: Record<string, string> = {};
  let apply = false;
  while (rest.length > 0) {
    const flag = rest.shift() ?? '';
    if (flag === '--apply') {
      apply = true;
      continue;
    }
    const value = rest.shift();
    const known = ['--project', '--export', '--out', '--delete', '--cancel'].includes(flag);
    if (!known || value === undefined || values[flag] !== undefined) throw new Refusal(USAGE);
    values[flag] = value;
  }
  const project = values['--project'];
  const list = values['--export'];
  const email = values['--delete'];
  const requestId = values['--cancel'];
  if ([list, email, requestId].filter((v) => v !== undefined).length !== 1)
    throw new Refusal(USAGE);
  if (requestId !== undefined) {
    if (values['--out'] !== undefined) throw new Refusal(USAGE);
    // Firestore auto IDs: 20 letters and digits.
    if (!/^[A-Za-z0-9]{1,40}$/.test(requestId)) {
      throw new Refusal('--cancel needs the request ID from the booking email.');
    }
    return { kind: 'cancel', project, requestId, apply };
  }
  if (list !== undefined) {
    const known = LISTS.find((l) => l === list);
    if (known === undefined) throw new Refusal(USAGE);
    const out = values['--out'];
    if (out === undefined || out === '' || apply) throw new Refusal(USAGE);
    return { kind: 'export', project, list: known, out };
  }
  if (values['--out'] !== undefined) throw new Refusal(USAGE);
  const key = siteEmailKey(email ?? '');
  if (!/^[^\s@]+@[^\s@]+$/.test(key)) throw new Refusal('--delete needs an email address.');
  return { kind: 'delete', project, email: key, apply };
}

const iso = (value: { toMillis(): number }) => new Date(value.toMillis()).toISOString();

/** UTF-8 with a BOM (Excel reads it as UTF-8) and CRLF line ends, as the import report. */
function csv(rows: ReadonlyArray<readonly string[]>): string {
  return `\uFEFF${rows.map((row) => row.map(csvField).join(',')).join('\r\n')}\r\n`;
}

async function waitlistCsv(): Promise<{ text: string; count: number }> {
  const snapshot = await db().collection('siteWaitlist').get();
  const entries = snapshot.docs
    .map((doc) => siteWaitlistDocSchema.parse(doc.data()))
    .sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis());
  const header = [
    'Email',
    'Shop answer',
    'Consent version',
    'Consent text',
    'Page',
    'First joined',
    'Last submitted',
    'Submissions',
  ];
  const rows = entries.map((e) => [
    e.email,
    e.shopAnswer ?? '',
    e.consentVersion,
    e.consentText,
    e.page,
    iso(e.createdAt),
    iso(e.lastSubmittedAt),
    String(e.submissions),
  ]);
  return { text: csv([header, ...rows]), count: rows.length };
}

async function contactCsv(): Promise<{ text: string; count: number }> {
  const snapshot = await db().collection('siteContactMessages').get();
  const messages = snapshot.docs
    .map((doc) => siteContactMessageDocSchema.parse(doc.data()))
    .sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis());
  const header = [
    'Sent',
    'Name',
    'Email',
    'Business',
    'Topic',
    'Message',
    'Consent version',
    'Page',
    'Status',
    'Deleted after',
  ];
  const rows = messages.map((m) => [
    iso(m.createdAt),
    m.name,
    m.email,
    m.business ?? '',
    m.topic,
    m.message,
    m.consentVersion,
    m.page,
    m.status,
    iso(m.deleteAt),
  ]);
  return { text: csv([header, ...rows]), count: rows.length };
}

async function bookingCsv(): Promise<{ text: string; count: number }> {
  const snapshot = await db().collection('siteBookingRequests').get();
  const requests = snapshot.docs
    .map((doc) => siteBookingRequestDocSchema.parse(doc.data()))
    .sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis());
  const header = [
    'Sent',
    'Name',
    'Email',
    'Business',
    'Phone',
    'About',
    'Import',
    'Items',
    'Meeting',
    'City',
    'Times',
    'Industry',
    'Locations',
    'People using the app',
    'Note',
    'Consent version',
    'Email to hello@',
    'Status',
    'Cancelled',
    'Deleted after',
  ];
  const rows = requests.map((b) => [
    iso(b.createdAt),
    b.name,
    b.email,
    b.business,
    b.phone ?? '',
    b.topic,
    b.importMethod ?? '',
    b.itemCount ?? '',
    b.meeting,
    b.city ?? '',
    b.times.map((t) => `${t.date} ${t.period}`).join('; '),
    b.industry,
    b.locations,
    b.teamSize,
    b.note ?? '',
    b.consentVersion,
    b.emailStatus,
    b.status,
    b.cancelledAt === undefined ? '' : iso(b.cancelledAt),
    iso(b.deleteAt),
  ]);
  return { text: csv([header, ...rows]), count: rows.length };
}

const LIST_WORDS: Record<List, [string, string]> = {
  waitlist: ['waitlist entry', 'waitlist entries'],
  contact: ['contact message', 'contact messages'],
  booking: ['booking request', 'booking requests'],
};
const EXPORTS: Record<List, () => Promise<{ text: string; count: number }>> = {
  waitlist: waitlistCsv,
  contact: contactCsv,
  booking: bookingCsv,
};

/** Creates the file (never over an existing one), readable only by the owner. */
function writeNew(path: string, text: string): void {
  let fd: number;
  try {
    fd = openSync(path, 'wx', 0o600);
  } catch (error) {
    if ((error as { code?: unknown }).code === 'EEXIST') {
      throw new Refusal('Refusing: that file already exists; give a new --out path.');
    }
    throw error;
  }
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

const plural = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

/** "1 waitlist entry, 2 contact messages and 0 booking requests". */
function summaryOf(counts: Record<List, number>): string {
  const parts = LISTS.map((list) => plural(counts[list], ...LIST_WORDS[list]));
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1) ?? ''}`;
}

async function remove(email: string, apply: boolean, io: SiteFormsIo): Promise<number> {
  const entryRef = db().doc(`siteWaitlist/${waitlistDocId(email)}`);
  const messages = db().collection('siteContactMessages').where('email', '==', email);
  const bookings = db().collection('siteBookingRequests').where('email', '==', email);
  const found = async (tx?: Transaction) => {
    const [entry, list, booked] = tx
      ? await Promise.all([tx.get(entryRef), tx.get(messages), tx.get(bookings)])
      : await Promise.all([entryRef.get(), messages.get(), bookings.get()]);
    return {
      entry: entry.exists ? 1 : 0,
      messageRefs: list.docs.map((doc) => doc.ref),
      bookingRefs: booked.docs.map((doc) => doc.ref),
    };
  };
  const counts = (f: Awaited<ReturnType<typeof found>>): Record<List, number> => ({
    waitlist: f.entry,
    contact: f.messageRefs.length,
    booking: f.bookingRefs.length,
  });
  const shown = await found();
  if (shown.entry === 0 && shown.messageRefs.length === 0 && shown.bookingRefs.length === 0) {
    io.print('Nothing stored for that address.');
    return 0;
  }
  io.print(`Stored for that address: ${summaryOf(counts(shown))}.`);
  if (!apply) {
    io.print('Dry run: nothing was removed. Add --apply to remove them.');
    return 0;
  }
  const typed = (await io.prompt('Type "delete" to remove them: ')).trim();
  if (typed !== 'delete') {
    io.print('Not confirmed. Nothing was removed.');
    return 1;
  }
  const removed = await db().runTransaction(async (tx) => {
    const now = await found(tx);
    if (now.entry === 1) tx.delete(entryRef);
    for (const ref of [...now.messageRefs, ...now.bookingRefs]) tx.delete(ref);
    return now;
  });
  io.print(`Removed ${summaryOf(counts(removed))}.`);
  return 0;
}

/** Marks one booking request cancelled: shown first, changed only with --apply and "cancel". */
async function cancel(requestId: string, apply: boolean, io: SiteFormsIo): Promise<number> {
  const ref = db().doc(`siteBookingRequests/${requestId}`);
  const snap = await ref.get();
  if (!snap.exists) {
    io.print('No booking request with that ID.');
    return 1;
  }
  const request = siteBookingRequestDocSchema.parse(snap.data());
  io.print(
    `Booking request ${requestId}: sent ${iso(request.createdAt).slice(0, 10)}, ${request.meeting === 'zoom' ? 'Zoom call' : 'in-person visit'}, ${request.status}.`,
  );
  if (request.status === 'cancelled') {
    io.print('Already cancelled. Nothing changed.');
    return 0;
  }
  if (!apply) {
    io.print('Dry run: nothing changed. Add --apply to mark it cancelled.');
    return 0;
  }
  const typed = (await io.prompt('Type "cancel" to mark it cancelled: ')).trim();
  if (typed !== 'cancel') {
    io.print('Not confirmed. Nothing changed.');
    return 1;
  }
  await db().runTransaction(async (tx) => {
    const now = await tx.get(ref);
    if (!now.exists) throw new Refusal('That booking request is gone. Nothing changed.');
    if (siteBookingRequestDocSchema.parse(now.data()).status === 'cancelled') return;
    tx.update(ref, { status: 'cancelled', cancelledAt: Timestamp.now() });
  });
  io.print('Marked cancelled. It is deleted with the others, 12 months after it was sent.');
  return 0;
}

/** Runs one command; returns the exit code. Prints no address, answer or message. */
export async function runSiteForms(argv: readonly string[], io: SiteFormsIo): Promise<number> {
  try {
    const args = parseArgs(argv);
    const target = checkTarget(args.project, io.env, SITE_FORMS_PROJECTS);
    if (args.kind !== 'export' && args.apply && !io.isTty) {
      throw new Refusal('Refusing: --apply needs an interactive terminal to confirm.');
    }
    io.print(
      `site forms → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}`,
    );
    io.connect(target);
    if (target.mode === 'cloud') io.print(`Running as ${await io.identity(target)}`);
    if (args.kind === 'delete') return await remove(args.email, args.apply, io);
    if (args.kind === 'cancel') return await cancel(args.requestId, args.apply, io);
    const { text, count } = await EXPORTS[args.list]();
    writeNew(args.out, text);
    io.print(`Wrote ${plural(count, ...LIST_WORDS[args.list])}.`);
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      io.print(error.message);
      return 1;
    }
    // Never the message: it could carry an address or a path. Only a code, if it has one.
    const code = (error as { code?: unknown } | null)?.code;
    io.print(
      `Failed${typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code)) ? ` (${String(code)})` : ''}. Nothing was ${argv.includes('--cancel') ? 'changed' : 'removed'}.`,
    );
    return 1;
  }
}
