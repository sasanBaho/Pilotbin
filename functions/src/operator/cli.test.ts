import { DEFAULT_COMPANY_SETTINGS, fixedClock } from '@pilotbin/shared';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../core/fake-firestore.testkit';

/**
 * The operator command line end to end (D-069) against the in-memory Firestore: arguments,
 * guards, dry run, confirmation, and the transaction with its four writes. The real emulator run
 * is tests/integration/operator.test.ts; the bundle's no-network guards are tested there too.
 */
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

import { runOperator, type OperatorIo } from './cli';
import { endOfDayMs } from './plans';

const CID = '0123456789abcdef0123456789abcdef';
const NOW = new Date('2026-10-21T16:00:00Z');
const TZ = 'America/Toronto';
const SUB = `companies/${CID}/billing/subscription`;
const OPERATOR = 'owner@example.com';
const REASON = 'Beta extension for the Maple pilot';

function seed(sub: Record<string, unknown> = {}, company: Record<string, unknown> = {}) {
  store.docs.set(`companies/${CID}`, {
    name: 'Acme Signs',
    timezone: TZ,
    status: 'active',
    planId: 'trial',
    accessMode: 'read_only',
    accessModeUpdatedAt: Timestamp.fromDate(NOW),
    settings: { ...DEFAULT_COMPANY_SETTINGS, units: [{ label: 'each', precision: 0 }] },
    createdAt: Timestamp.fromDate(NOW),
    createdBy: 'aliceUid01',
    updatedAt: Timestamp.fromDate(NOW),
    version: 2,
    ...company,
  });
  store.docs.set(SUB, {
    status: 'trial_expired',
    trialStartedAt: Timestamp.fromMillis(NOW.getTime() - 40 * 86_400_000),
    trialEndsAt: Timestamp.fromMillis(NOW.getTime() - 10 * 86_400_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: Timestamp.fromDate(NOW),
    version: 5,
    ...sub,
  });
}

let printed: string[];
function io(overrides: Partial<OperatorIo> = {}): OperatorIo {
  return {
    env: {},
    isTty: true,
    print: (line) => printed.push(line),
    prompt: () => Promise.resolve(CID.slice(-6)),
    clock: fixedClock(NOW),
    connect: vi.fn(),
    identity: () => Promise.resolve(OPERATOR),
    ...overrides,
  };
}
const extend = (...extra: string[]) => [
  'extend-trial',
  '--project',
  'pilotbin-dev',
  '--company',
  CID,
  '--until',
  '2026-11-30',
  '--reason',
  REASON,
  ...extra,
];
const command = (name: string, ...extra: string[]) => [
  name,
  '--project',
  'pilotbin-dev',
  '--company',
  CID,
  '--reason',
  REASON,
  ...extra,
];
const output = () => printed.join('\n');

beforeEach(() => {
  store.docs.clear();
  store.committed.length = 0;
  store.autoId = 0;
  store.beforeCommit = undefined;
  printed = [];
});

describe('arguments and guards (before any network use)', () => {
  it.each([
    [[], /Usage/],
    [['delete-company'], /Usage/],
    [['extend-trial', '--project', 'pilotbin-dev', '--company', 'nope'], /company ID/],
    [command('suspend-company').slice(0, -2), /--reason is required/],
    [extend().filter((a) => a !== '--until' && a !== '2026-11-30'), /--until is required/],
    [[...command('suspend-company'), '--until', '2026-11-30'], /Usage/],
    [[...command('suspend-company'), '--project', 'pilotbin-dev'], /Usage/],
    [
      command('suspend-company').map((a) => (a === 'pilotbin-dev' ? 'pilotbin-prod' : a)),
      /only against pilotbin-dev/,
    ],
  ])('%j is refused', async (argv, message) => {
    const connect = vi.fn();
    const identity = vi.fn();
    expect(await runOperator(argv, io({ connect, identity }))).toBe(1);
    expect(output()).toMatch(message);
    expect(connect).not.toHaveBeenCalled();
    expect(identity).not.toHaveBeenCalled();
  });

  it('--apply without an interactive terminal is refused before connecting', async () => {
    const connect = vi.fn();
    expect(await runOperator(extend('--apply'), io({ isTty: false, connect }))).toBe(1);
    expect(output()).toMatch(/interactive terminal/);
    expect(connect).not.toHaveBeenCalled();
  });

  it('a key file is refused before connecting', async () => {
    const connect = vi.fn();
    expect(
      await runOperator(
        extend(),
        io({ env: { GOOGLE_APPLICATION_CREDENTIALS: 'k.json' }, connect }),
      ),
    ).toBe(1);
    expect(connect).not.toHaveBeenCalled();
  });

  it('accepts the `--` pnpm may pass through', async () => {
    seed();
    expect(await runOperator(['--', ...extend()], io())).toBe(0);
  });
});

describe('dry run (the default)', () => {
  it('shows who, the company, the current state and the change, and writes nothing', async () => {
    seed();
    const prompt = vi.fn();
    expect(await runOperator(extend(), io({ prompt }))).toBe(0);
    expect(store.committed).toEqual([]);
    expect(prompt).not.toHaveBeenCalled();
    expect(output()).toContain('[dry run: add --apply to change it]');
    expect(output()).toContain(`Running as ${OPERATOR}`);
    expect(output()).toContain('Company:   Acme Signs');
    expect(output()).toContain('Status:    trial_expired (subscription version 5)');
    expect(output()).toContain(
      'Change:    → trialing, trial ends Mon, 30 Nov 2026, 23:59 (America/Toronto)',
    );
    expect(output()).toContain('Dry run: nothing was changed.');
  });

  it('a refusal and a no-op are reported without writing', async () => {
    seed({ status: 'active' });
    expect(await runOperator(extend(), io())).toBe(1);
    expect(output()).toMatch(/only a trial can be extended/);
    printed = [];
    seed({
      status: 'trialing',
      trialEndsAt: Timestamp.fromMillis(endOfDayMs('2026-11-30', TZ) ?? 0),
    });
    expect(await runOperator(extend('--apply'), io())).toBe(0);
    expect(output()).toMatch(/already ends then/);
    expect(store.committed).toEqual([]);
  });

  it('a missing company is refused', async () => {
    expect(await runOperator(extend(), io())).toBe(1);
    expect(output()).toMatch(/No such company/);
  });
});

describe('--apply', () => {
  it('needs the last 6 characters of the company ID typed back', async () => {
    seed();
    for (const typed of ['', 'yes', CID.slice(0, 6), CID]) {
      printed = [];
      expect(
        await runOperator(extend('--apply'), io({ prompt: () => Promise.resolve(typed) })),
      ).toBe(1);
      expect(output()).toContain('Not confirmed. Nothing was changed.');
    }
    expect(store.committed).toEqual([]);
  });

  it('extend-trial writes the subscription, the hint, the company entry and operatorAuditLog', async () => {
    seed();
    expect(await runOperator(extend('--apply'), io())).toBe(0);
    const until = endOfDayMs('2026-11-30', TZ) ?? 0;
    const operatorWrite = store.committed.find((w) => w.path.startsWith('operatorAuditLog/'));
    const companyAudit = store.committed.find((w) =>
      w.path.startsWith(`companies/${CID}/auditLog/`),
    );
    expect(
      store.committed.map((w) => [w.op, w.path.split('/').slice(0, -1).join('/') || w.path]),
    ).toEqual([
      ['update', `companies/${CID}/billing`],
      ['update', 'companies'],
      ['create', `companies/${CID}/auditLog`],
      ['create', 'operatorAuditLog'],
    ]);
    expect(store.committed[0]?.data).toEqual({
      status: 'trialing',
      updatedAt: Timestamp.fromDate(NOW),
      version: 6,
      trialEndsAt: Timestamp.fromMillis(until),
      trialExtendedBy: operatorWrite?.path,
    });
    expect(store.committed[1]?.data).toEqual({
      accessMode: 'full',
      accessModeUpdatedAt: Timestamp.fromDate(NOW),
    });
    expect(companyAudit?.data).toMatchObject({
      action: 'operator.trial_extended',
      actorType: 'operator',
      actorName: 'Pilotbin',
      summary: 'Pilotbin extended the free trial',
      metadata: {
        statusFrom: 'trial_expired',
        trialEndsAtFrom: NOW.getTime() - 10 * 86_400_000,
        trialEndsAtTo: until,
      },
    });
    expect(operatorWrite?.data).toMatchObject({
      action: 'operator.trial_extended',
      companyId: CID,
      operatorEmail: OPERATOR,
      reason: REASON,
      before: { status: 'trial_expired' },
      after: { status: 'trialing', trialEndsAt: Timestamp.fromMillis(until) },
      requestId: companyAudit?.data?.['requestId'],
      companyAuditId: companyAudit?.path.split('/').pop(),
    });
  });

  it('for every command, the reason and the operator appear only in operatorAuditLog', async () => {
    seed();
    expect(await runOperator(extend('--apply'), io())).toBe(0);
    expect(await runOperator(command('suspend-company', '--apply'), io())).toBe(0);
    expect(await runOperator(command('unsuspend-company', '--apply'), io())).toBe(0);
    const actions = store.committed
      .filter((w) => w.path.startsWith('operatorAuditLog/'))
      .map((w) => w.data?.['action']);
    expect(actions).toEqual([
      'operator.trial_extended',
      'operator.suspended',
      'operator.unsuspended',
    ]);
    for (const write of store.committed) {
      if (write.path.startsWith('operatorAuditLog/')) continue;
      const text = JSON.stringify(write.data);
      expect(text).not.toContain(REASON);
      expect(text).not.toContain(OPERATOR);
    }
  });

  it('refuses if the subscription changed between showing and confirming', async () => {
    seed();
    const prompt = () => {
      store.docs.set(SUB, { ...store.docs.get(SUB), version: 6 });
      return Promise.resolve(CID.slice(-6));
    };
    expect(await runOperator(extend('--apply'), io({ prompt }))).toBe(1);
    expect(output()).toMatch(/changed since it was shown/);
    expect(store.committed).toEqual([]);
  });

  it('suspend remembers the status and blocks; unsuspend restores it and removes the fields', async () => {
    seed({ status: 'trialing', trialEndsAt: Timestamp.fromMillis(NOW.getTime() + 86_400_000) });
    expect(await runOperator(command('suspend-company', '--apply'), io())).toBe(0);
    expect(store.committed[0]?.data).toMatchObject({
      status: 'suspended',
      suspendedAt: Timestamp.fromDate(NOW),
      suspendedFromStatus: 'trialing',
      version: 6,
    });
    expect(store.committed[1]?.data).toMatchObject({ accessMode: 'blocked' });
    expect(store.committed[2]?.data).toMatchObject({
      action: 'operator.suspended',
      metadata: { statusFrom: 'trialing' },
    });

    store.committed.length = 0;
    expect(await runOperator(command('unsuspend-company', '--apply'), io())).toBe(0);
    expect(store.committed[0]?.data).toMatchObject({
      status: 'trialing',
      suspendedAt: FieldValue.delete(),
      suspendedFromStatus: FieldValue.delete(),
      version: 7,
    });
    expect(store.committed[1]?.data).toMatchObject({ accessMode: 'full' });
    expect(store.committed[2]?.data).toMatchObject({
      action: 'operator.unsuspended',
      summary: 'Pilotbin restored access to this company',
      metadata: { statusTo: 'trialing' },
    });
  });

  it('an unexpected failure prints no message text', async () => {
    seed();
    store.beforeCommit = () => {
      throw Object.assign(new Error(`write failed at companies/${CID} for ${OPERATOR}`), {
        code: 13,
      });
    };
    expect(await runOperator(extend('--apply'), io())).toBe(1);
    expect(printed.at(-1)).toBe(
      'Failed (13). If it failed inside the transaction, nothing was changed.',
    );
    expect(output()).not.toContain('write failed');
    expect(output()).not.toContain(`companies/${CID}`);
  });
});

describe('emulator mode', () => {
  it('never asks for credentials; records a fixed emulator operator', async () => {
    seed();
    const identity = vi.fn();
    expect(
      await runOperator(
        extend('--apply').map((a) => (a === 'pilotbin-dev' ? 'demo-pilotbin' : a)),
        io({ env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }, identity }),
      ),
    ).toBe(0);
    expect(identity).not.toHaveBeenCalled();
    expect(
      store.committed.find((w) => w.path.startsWith('operatorAuditLog/'))?.data?.['operatorEmail'],
    ).toBe('emulator-operator@example.com');
  });
});
