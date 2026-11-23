import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Timestamp } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../core/fake-firestore.testkit';

/** export-site-forms.mjs (marketing-site.md §4) against the in-memory Firestore. */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../core/admin', async () => {
  const kit = await import('../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import { waitlistDocId } from '../features/site-forms/service/waitlist-id';
import { runSiteForms, type SiteFormsIo } from './site-forms';

const ts = (iso: string) => Timestamp.fromMillis(Date.parse(iso));
const EMULATOR = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' };
let dir: string;
let lines: string[];
const io = (overrides: Partial<SiteFormsIo> = {}): SiteFormsIo => ({
  env: EMULATOR,
  isTty: true,
  print: (line) => lines.push(line),
  prompt: () => Promise.resolve(''),
  connect: () => undefined,
  identity: () => Promise.resolve('owner@example.com'),
  ...overrides,
});
const run = (argv: string[], overrides: Partial<SiteFormsIo> = {}) =>
  runSiteForms(['--project', 'demo-pilotbin', ...argv], io(overrides));

function seed() {
  store.docs.set(`siteWaitlist/${waitlistDocId('sam@example.com')}`, {
    email: 'sam@example.com',
    shopAnswer: '=HYPERLINK("http://x","click"), and vinyl',
    consentVersion: 'waitlist-2026-11-1',
    consentText: 'By joining, you agree…',
    page: 'home',
    createdAt: ts('2026-11-04T15:00:00Z'),
    lastSubmittedAt: ts('2026-11-05T15:00:00Z'),
    submissions: 2,
  });
  store.docs.set(`siteWaitlist/${waitlistDocId('lee@example.com')}`, {
    email: 'lee@example.com',
    consentVersion: 'waitlist-2026-11-1',
    consentText: 'By joining, you agree…',
    page: 'waitlist',
    createdAt: ts('2026-11-04T16:00:00Z'),
    lastSubmittedAt: ts('2026-11-04T16:00:00Z'),
    submissions: 1,
  });
  for (const [id, email] of [
    ['m1', 'sam@example.com'],
    ['m2', 'sam@example.com'],
    ['m3', 'lee@example.com'],
  ] as const) {
    store.docs.set(`siteContactMessages/${id}`, {
      name: 'Sam Lee',
      email,
      topic: 'Pricing',
      message: 'Line one\nline two, "quoted"',
      consentVersion: 'contact-2026-11-1',
      consentText: 'We use what you send…',
      page: 'contact',
      status: 'new',
      createdAt: ts('2026-11-04T15:00:00Z'),
      deleteAt: ts('2027-11-04T15:00:00Z'),
    });
  }
  for (const [id, email] of [
    ['b1', 'sam@example.com'],
    ['b2', 'lee@example.com'],
  ] as const) {
    store.docs.set(`siteBookingRequests/${id}`, {
      topic: 'learn_more',
      meeting: 'zoom',
      times: [
        { date: '2026-11-24', period: 'morning' },
        { date: '2026-11-25', period: 'afternoon' },
      ],
      name: 'Sam Lee',
      email,
      business: 'Northside Print',
      industry: 'signs_printing',
      locations: 'one',
      teamSize: 'one_to_five',
      note: '=cmd|"/c calc"!A1',
      consentVersion: 'booking-2026-11-1',
      consentText: 'We use what you send…',
      page: 'book',
      status: 'new',
      emailStatus: 'sent',
      createdAt: ts('2026-11-22T15:00:00Z'),
      deleteAt: ts('2027-11-22T15:00:00Z'),
    });
  }
}

beforeEach(() => {
  store.docs.clear();
  store.committed.length = 0;
  lines = [];
  dir = mkdtempSync(join(tmpdir(), 'site-forms-'));
  seed();
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('--export', () => {
  it('writes the waitlist as a neutralised CSV, readable only by the owner, and prints only a count', async () => {
    const out = join(dir, 'waitlist.csv');
    expect(await run(['--export', 'waitlist', '--out', out])).toBe(0);
    const csv = readFileSync(out, 'utf8');
    expect(csv.startsWith('﻿Email,Shop answer,Consent version,Consent text,Page,')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""click""), and vinyl"`);
    expect(csv).toContain('2026-11-04T15:00:00.000Z');
    expect(csv.split('\r\n').filter(Boolean)).toHaveLength(3);
    expect(statSync(out).mode & 0o777).toBe(0o600);
    expect(lines.join('\n')).toContain('2 waitlist entries');
    expect(lines.join('\n')).not.toContain('@example.com');
  });

  it('writes the contact messages, line breaks kept inside quotes', async () => {
    const out = join(dir, 'contact.csv');
    expect(await run(['--export', 'contact', '--out', out])).toBe(0);
    const csv = readFileSync(out, 'utf8');
    expect(csv).toContain('"Line one\nline two, ""quoted"""');
    expect(lines.join('\n')).toContain('3 contact messages');
  });

  it('writes the booking requests (D-203), formulas neutralised', async () => {
    const out = join(dir, 'booking.csv');
    expect(await run(['--export', 'booking', '--out', out])).toBe(0);
    const csv = readFileSync(out, 'utf8');
    expect(csv).toContain('2026-11-24 morning; 2026-11-25 afternoon');
    expect(csv).toContain(`"'=cmd|""/c calc""!A1"`);
    expect(lines.join('\n')).toContain('2 booking requests');
    expect(lines.join('\n')).not.toContain('@example.com');
  });

  it('never overwrites a file that is already there', async () => {
    const out = join(dir, 'there.csv');
    writeFileSync(out, 'keep');
    expect(await run(['--export', 'waitlist', '--out', out])).toBe(1);
    expect(readFileSync(out, 'utf8')).toBe('keep');
  });

  it('refuses without --out, or with an unknown list', async () => {
    expect(await run(['--export', 'waitlist'])).toBe(1);
    expect(await run(['--export', 'everyone', '--out', join(dir, 'x.csv')])).toBe(1);
  });
});

describe('--delete', () => {
  it('shows what it would remove, and removes nothing without --apply', async () => {
    expect(await run(['--delete', 'Sam@Example.com'])).toBe(0);
    expect(lines.join('\n')).toMatch(/1 waitlist entry, 2 contact messages and 1 booking request/);
    expect(store.committed).toEqual([]);
  });

  it('with --apply and the typed confirmation, removes that person’s entry and messages only', async () => {
    expect(
      await run(['--delete', ' Sam@Example.com', '--apply'], {
        prompt: () => Promise.resolve('delete'),
      }),
    ).toBe(0);
    expect(store.docs.has(`siteWaitlist/${waitlistDocId('sam@example.com')}`)).toBe(false);
    expect(store.docs.has('siteContactMessages/m1')).toBe(false);
    expect(store.docs.has('siteContactMessages/m2')).toBe(false);
    expect(store.docs.has(`siteWaitlist/${waitlistDocId('lee@example.com')}`)).toBe(true);
    expect(store.docs.has('siteContactMessages/m3')).toBe(true);
    expect(store.docs.has('siteBookingRequests/b1')).toBe(false);
    expect(store.docs.has('siteBookingRequests/b2')).toBe(true);
    expect(lines.join('\n')).toMatch(
      /Removed 1 waitlist entry, 2 contact messages and 1 booking request/,
    );
  });

  it('without the confirmation, or outside a terminal, removes nothing', async () => {
    expect(
      await run(['--delete', 'sam@example.com', '--apply'], { prompt: () => Promise.resolve('y') }),
    ).toBe(1);
    expect(await run(['--delete', 'sam@example.com', '--apply'], { isTty: false })).toBe(1);
    expect(store.committed).toEqual([]);
  });

  it('an address with nothing stored says so', async () => {
    expect(await run(['--delete', 'nobody@example.com'])).toBe(0);
    expect(lines.join('\n')).toMatch(/Nothing stored for that address/);
  });
});

describe('--cancel (owner, 2026-11-23)', () => {
  it('shows the request, and changes nothing without --apply', async () => {
    expect(await run(['--cancel', 'b1'])).toBe(0);
    expect(lines.join('\n')).toContain('Booking request b1: sent 2026-11-22, Zoom call, new.');
    expect(lines.join('\n')).not.toContain('@example.com');
    expect(store.committed).toEqual([]);
  });

  it('with --apply and "cancel", marks that one request cancelled and keeps it', async () => {
    expect(
      await run(['--cancel', 'b1', '--apply'], { prompt: () => Promise.resolve('cancel') }),
    ).toBe(0);
    expect(store.docs.get('siteBookingRequests/b1')).toMatchObject({ status: 'cancelled' });
    expect(store.docs.get('siteBookingRequests/b1')?.['cancelledAt']).toBeInstanceOf(Timestamp);
    expect(store.docs.get('siteBookingRequests/b2')).toMatchObject({ status: 'new' });
    expect(lines.join('\n')).toContain('Marked cancelled.');
    // The export shows it.
    const out = join(dir, 'booking.csv');
    expect(await run(['--export', 'booking', '--out', out])).toBe(0);
    expect(readFileSync(out, 'utf8')).toMatch(/,cancelled,\d{4}-\d{2}-\d{2}T/u);
    // A second time changes nothing.
    lines = [];
    expect(await run(['--cancel', 'b1', '--apply'])).toBe(0);
    expect(lines.join('\n')).toContain('Already cancelled. Nothing changed.');
  });

  it('without the confirmation, outside a terminal, or with an unknown ID, changes nothing', async () => {
    expect(await run(['--cancel', 'b1', '--apply'], { prompt: () => Promise.resolve('y') })).toBe(
      1,
    );
    expect(await run(['--cancel', 'b1', '--apply'], { isTty: false })).toBe(1);
    expect(await run(['--cancel', 'nope'])).toBe(1);
    expect(lines.join('\n')).toContain('No booking request with that ID.');
    expect(await run(['--cancel', 'a/b'])).toBe(1);
    expect(await run(['--cancel', 'b1', '--delete', 'a@b.co'])).toBe(1);
    expect(store.docs.get('siteBookingRequests/b1')).toMatchObject({ status: 'new' });
  });
});

describe('the target', () => {
  it.each([
    [['--project', 'prod', '--export', 'waitlist', '--out', 'x.csv'], {}],
    [['--project', 'pilotbin-staging', '--delete', 'a@b.co'], {}],
    [['--export', 'waitlist', '--out', 'x.csv'], {}],
    [['--project', 'pilotbin-prod', '--delete', 'a@b.co'], EMULATOR],
  ])('refuses %j before connecting', async (argv, env) => {
    const connect = vi.fn();
    expect(await runSiteForms(argv, io({ env, connect }))).toBe(1);
    expect(connect).not.toHaveBeenCalled();
  });

  it('runs against pilotbin-prod by name, as the credentials’ owner', async () => {
    const connect = vi.fn();
    expect(
      await runSiteForms(
        ['--project', 'pilotbin-prod', '--delete', 'nobody@example.com'],
        io({ env: {}, connect }),
      ),
    ).toBe(0);
    expect(connect).toHaveBeenCalledWith({ mode: 'cloud', project: 'pilotbin-prod' });
    expect(lines.join('\n')).toContain('Running as owner@example.com');
  });

  it('refuses both --export and --delete at once', async () => {
    expect(
      await run(['--export', 'waitlist', '--out', join(dir, 'x.csv'), '--delete', 'a@b.co']),
    ).toBe(1);
  });
});
