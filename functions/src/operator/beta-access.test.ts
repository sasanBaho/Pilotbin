import { Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../core/fake-firestore.testkit';

/** beta-access.mjs (D-169) against the in-memory Firestore. */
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
import { betaAllowlistDocId } from '../features/company/service/beta-allowlist-id';
import { runBetaAccess, type BetaAccessIo } from './beta-access';
import { BETA_ACCESS_PROJECTS } from './guards';

const EMULATOR = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' };
const NOW = new Date('2026-11-08T15:00:00Z');
let lines: string[];
const io = (overrides: Partial<BetaAccessIo> = {}): BetaAccessIo => ({
  env: EMULATOR,
  isTty: true,
  print: (line) => lines.push(line),
  prompt: () => Promise.resolve(''),
  connect: () => undefined,
  identity: () => Promise.resolve('owner@example.com'),
  now: () => NOW,
  ...overrides,
});
const run = (argv: string[], overrides: Partial<BetaAccessIo> = {}) =>
  runBetaAccess(['--project', 'demo-pilotbin', ...argv], io(overrides));
const entryPath = (email: string) => `betaAllowlist/${betaAllowlistDocId(email)}`;
const output = () => lines.join('\n');

beforeEach(() => {
  store.docs.clear();
  store.committed.length = 0;
  lines = [];
});

describe('the entry ID', () => {
  it('is keyed like the site’s waitlist: SHA-256 of the normalised email', () => {
    expect(betaAllowlistDocId(' Sam@Example.COM ')).toBe(betaAllowlistDocId('sam@example.com'));
    expect(betaAllowlistDocId('sam@example.com')).toBe(waitlistDocId('sam@example.com'));
    expect(betaAllowlistDocId('sam@example.com')).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('--add', () => {
  it('a dry run shows what it would add and writes nothing', async () => {
    expect(await run(['--add', 'Sam@Example.com'])).toBe(0);
    expect(output()).toMatch(/Would add sam@example\.com.*--apply/);
    expect(store.committed).toEqual([]);
  });

  it('with --apply, adds the normalised email with who and when', async () => {
    expect(await run(['--add', ' Sam@Example.com ', '--apply'])).toBe(0);
    expect(store.docs.get(entryPath('sam@example.com'))).toEqual({
      email: 'sam@example.com',
      addedAt: Timestamp.fromDate(NOW),
      addedBy: 'emulator',
    });
    expect(output()).toMatch(/Added sam@example\.com/);
  });

  it('an address already listed is left as it is', async () => {
    await run(['--add', 'sam@example.com', '--apply']);
    store.committed.length = 0;
    expect(await run(['--add', 'SAM@example.com', '--apply'])).toBe(0);
    expect(output()).toMatch(/already on the allowlist/);
    expect(store.committed).toEqual([]);
  });

  it('refuses something that is not an email address', async () => {
    expect(await run(['--add', 'sam'])).toBe(1);
    expect(await run(['--add', 'sam@example'])).toBe(1);
    expect(store.committed).toEqual([]);
  });
});

describe('--remove', () => {
  beforeEach(async () => {
    await run(['--add', 'sam@example.com', '--apply']);
    await run(['--add', 'lee@example.com', '--apply']);
    store.committed.length = 0;
    lines = [];
  });

  it('a dry run removes nothing', async () => {
    expect(await run(['--remove', 'sam@example.com'])).toBe(0);
    expect(output()).toMatch(/Would remove sam@example\.com/);
    expect(store.committed).toEqual([]);
  });

  it('with --apply and the typed confirmation, removes only that address', async () => {
    expect(
      await run(['--remove', 'Sam@Example.com', '--apply'], {
        prompt: () => Promise.resolve('remove'),
      }),
    ).toBe(0);
    expect(store.docs.has(entryPath('sam@example.com'))).toBe(false);
    expect(store.docs.has(entryPath('lee@example.com'))).toBe(true);
  });

  it('without the confirmation, or outside a terminal, removes nothing', async () => {
    expect(
      await run(['--remove', 'sam@example.com', '--apply'], { prompt: () => Promise.resolve('y') }),
    ).toBe(1);
    expect(await run(['--remove', 'sam@example.com', '--apply'], { isTty: false })).toBe(1);
    expect(store.committed).toEqual([]);
  });

  it('an address not listed says so', async () => {
    expect(await run(['--remove', 'nobody@example.com', '--apply'])).toBe(0);
    expect(output()).toMatch(/not on the allowlist/);
  });
});

describe('--list', () => {
  it('lists every entry, oldest first, with a count', async () => {
    await run(['--add', 'lee@example.com', '--apply'], {
      now: () => new Date('2026-11-09T00:00:00Z'),
    });
    await run(['--add', 'sam@example.com', '--apply']);
    lines = [];
    expect(await run(['--list'])).toBe(0);
    expect(lines).toEqual([
      'beta access → emulator demo-pilotbin',
      '  sam@example.com  added 2026-11-08T15:00:00.000Z by emulator',
      '  lee@example.com  added 2026-11-09T00:00:00.000Z by emulator',
      '2 on the allowlist.',
    ]);
  });

  it('refuses --list with --apply', async () => {
    expect(await run(['--list', '--apply'])).toBe(1);
  });
});

describe('the target', () => {
  it('both projects by name', () => {
    expect(BETA_ACCESS_PROJECTS).toEqual(['pilotbin-dev', 'pilotbin-prod']);
  });

  it.each([
    [['--project', 'prod', '--list'], {}],
    [['--project', 'pilotbin-staging', '--add', 'a@b.co'], {}],
    [['--list'], {}],
    [['--project', 'pilotbin-prod', '--list'], EMULATOR],
    [['--project', 'demo-pilotbin', '--list', '--add', 'a@b.co'], EMULATOR],
  ])('refuses %j before connecting', async (argv, env) => {
    const connect = vi.fn();
    expect(await runBetaAccess(argv, io({ env, connect }))).toBe(1);
    expect(connect).not.toHaveBeenCalled();
  });

  it('runs against pilotbin-prod by name, recording the credentials’ owner', async () => {
    const connect = vi.fn();
    expect(
      await runBetaAccess(
        ['--project', 'pilotbin-prod', '--add', 'sam@example.com', '--apply'],
        io({ env: {}, connect }),
      ),
    ).toBe(0);
    expect(connect).toHaveBeenCalledWith({ mode: 'cloud', project: 'pilotbin-prod' });
    expect(output()).toContain('Running as owner@example.com');
    expect(store.docs.get(entryPath('sam@example.com'))?.['addedBy']).toBe('owner@example.com');
  });
});
