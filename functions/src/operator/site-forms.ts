import { closeSync, openSync, writeSync } from 'node:fs';

import {
  csvField,
  siteContactMessageDocSchema,
  siteEmailKey,
  siteWaitlistDocSchema,
} from '@pilotbin/shared';
import type { Transaction } from 'firebase-admin/firestore';

import { db } from '../core/admin';
import { waitlistDocId } from '../features/site-forms/service/waitlist-id';
import { checkTarget, Refusal, SITE_FORMS_PROJECTS, type Target } from './guards';

/**
 * The marketing site's forms, for the owner (docs/design/marketing-site.md §4):
 *
 *   node scripts/operator/dist/export-site-forms.mjs --project <id> --export waitlist|contact --out <file.csv>
 *   node scripts/operator/dist/export-site-forms.mjs --project <id> --delete <email> [--apply]
 *
 * `--export` writes a CSV with every cell neutralised against formulas (as the import report),
 * created only at the path given (never over an existing file), readable only by the owner, and
 * prints a count, never a row. `--delete` shows what that address has stored (the waitlist entry
 * and its contact messages) and removes it only with `--apply` and a typed confirmation, in one
 * transaction: for an unsubscribe or a deletion request. Both projects by name; never an alias.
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
  '  export-site-forms.mjs --project <id> --export waitlist|contact --out <file.csv>',
  '  export-site-forms.mjs --project <id> --delete <email> [--apply]',
].join('\n');

type Args =
  | { kind: 'export'; project: string | undefined; list: 'waitlist' | 'contact'; out: string }
  | { kind: 'delete'; project: string | undefined; email: string; apply: boolean };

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
    const known = ['--project', '--export', '--out', '--delete'].includes(flag);
    if (!known || value === undefined || values[flag] !== undefined) throw new Refusal(USAGE);
    values[flag] = value;
  }
  const project = values['--project'];
  const list = values['--export'];
  const email = values['--delete'];
  if ((list === undefined) === (email === undefined)) throw new Refusal(USAGE);
  if (list !== undefined) {
    if (list !== 'waitlist' && list !== 'contact') throw new Refusal(USAGE);
    const out = values['--out'];
    if (out === undefined || out === '' || apply) throw new Refusal(USAGE);
    return { kind: 'export', project, list, out };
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

async function remove(email: string, apply: boolean, io: SiteFormsIo): Promise<number> {
  const entryRef = db().doc(`siteWaitlist/${waitlistDocId(email)}`);
  const messages = db().collection('siteContactMessages').where('email', '==', email);
  const found = async (tx?: Transaction) => {
    const [entry, list] = tx
      ? await Promise.all([tx.get(entryRef), tx.get(messages)])
      : await Promise.all([entryRef.get(), messages.get()]);
    return { entry: entry.exists ? 1 : 0, messageRefs: list.docs.map((doc) => doc.ref) };
  };
  const shown = await found();
  const summary = `${plural(shown.entry, 'waitlist entry', 'waitlist entries')} and ${plural(
    shown.messageRefs.length,
    'contact message',
    'contact messages',
  )}`;
  if (shown.entry === 0 && shown.messageRefs.length === 0) {
    io.print('Nothing stored for that address.');
    return 0;
  }
  io.print(`Stored for that address: ${summary}.`);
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
    for (const ref of now.messageRefs) tx.delete(ref);
    return now;
  });
  io.print(
    `Removed ${plural(removed.entry, 'waitlist entry', 'waitlist entries')} and ${plural(
      removed.messageRefs.length,
      'contact message',
      'contact messages',
    )}.`,
  );
  return 0;
}

/** Runs one command; returns the exit code. Prints no address, answer or message. */
export async function runSiteForms(argv: readonly string[], io: SiteFormsIo): Promise<number> {
  try {
    const args = parseArgs(argv);
    const target = checkTarget(args.project, io.env, SITE_FORMS_PROJECTS);
    if (args.kind === 'delete' && args.apply && !io.isTty) {
      throw new Refusal('Refusing: --apply needs an interactive terminal to confirm.');
    }
    io.print(
      `site forms → ${target.mode === 'emulator' ? 'emulator' : 'project'} ${target.project}`,
    );
    io.connect(target);
    if (target.mode === 'cloud') io.print(`Running as ${await io.identity(target)}`);
    if (args.kind === 'delete') return await remove(args.email, args.apply, io);
    const { text, count } = args.list === 'waitlist' ? await waitlistCsv() : await contactCsv();
    writeNew(args.out, text);
    io.print(
      `Wrote ${args.list === 'waitlist' ? plural(count, 'waitlist entry', 'waitlist entries') : plural(count, 'contact message', 'contact messages')}.`,
    );
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      io.print(error.message);
      return 1;
    }
    // Never the message: it could carry an address or a path. Only a code, if it has one.
    const code = (error as { code?: unknown } | null)?.code;
    io.print(
      `Failed${typeof code === 'number' || (typeof code === 'string' && /^[\w/.-]{1,40}$/.test(code)) ? ` (${String(code)})` : ''}. Nothing was removed.`,
    );
    return 1;
  }
}
