import { DEFAULT_COMPANY_SETTINGS, fixedClock } from '@pilotbin/shared';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../core/fake-firestore.testkit';

/**
 * The D-070 settings migration against the in-memory Firestore: dry run by default, the guards,
 * the typed confirmation, one transaction per company that changes only a company still in the
 * old shape, running it twice, the audit pair, and output limited to counts and field names.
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
import { migrateCompany, migrationSummary, MIGRATION_REASON } from './migrate-settings';

const NOW = new Date('2026-10-22T15:00:00Z');
const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const C = 'cccccccccccccccccccccccccccccccc';
const PHONE = '+1 416 555 0100';
const ADDRESS = { line1: '12 Main St', city: 'Brampton', postalCode: 'M5V 2T6', country: 'CA' };
const OPERATOR = 'owner@example.com';

function company(extra: Record<string, unknown> = {}, followUp?: Record<string, unknown>) {
  return {
    name: 'Acme Signs',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: Timestamp.fromDate(NOW),
    settings: {
      ...DEFAULT_COMPANY_SETTINGS,
      units: [{ label: 'each', precision: 0 }],
      ...(followUp === undefined ? {} : { followUp }),
    },
    createdAt: Timestamp.fromDate(NOW),
    createdBy: 'aliceUid01',
    updatedAt: Timestamp.fromDate(NOW),
    version: 4,
    ...extra,
  };
}
const OLD_FOLLOW_UP = { minHoursBeforeFirst: 36, minHoursBetween: 24, maxPerRequest: 5 };

let printed: string[];
function io(overrides: Partial<OperatorIo> = {}): OperatorIo {
  return {
    env: {},
    isTty: true,
    print: (line) => printed.push(line),
    prompt: () => Promise.resolve('2'),
    clock: fixedClock(NOW),
    connect: vi.fn(),
    identity: () => Promise.resolve(OPERATOR),
    ...overrides,
  };
}
const migrate = (...extra: string[]) => [
  'migrate-company-settings',
  '--project',
  'pilotbin-dev',
  ...extra,
];
const output = () => printed.join('\n');
const writesTo = (prefix: string) => store.committed.filter((w) => w.path.startsWith(prefix));

beforeEach(() => {
  store.docs.clear();
  store.committed.length = 0;
  store.autoId = 0;
  store.beforeCommit = undefined;
  printed = [];
  // A: old follow-up and phone and address. B: phone only. C: already the new shape.
  store.docs.set(`companies/${A}`, company({ phone: PHONE, address: ADDRESS }, OLD_FOLLOW_UP));
  store.docs.set(`companies/${B}`, company({ phone: PHONE }));
  store.docs.set(`companies/${C}`, company());
});

describe('guards (before any network use)', () => {
  it.each([
    [
      migrate().map((a) => (a === 'pilotbin-dev' ? 'pilotbin-prod' : a)),
      /only against pilotbin-dev/,
    ],
    [['migrate-company-settings'], /--project is required/],
    [[...migrate(), '--company', A], /Usage: pnpm operator migrate-company-settings/],
    [[...migrate(), '--apply', '--apply'], /Usage/],
  ])('%j is refused', async (argv, message) => {
    const connect = vi.fn();
    expect(await runOperator(argv, io({ connect }))).toBe(1);
    expect(output()).toMatch(message);
    expect(connect).not.toHaveBeenCalled();
  });

  it('a key file is refused', async () => {
    expect(
      await runOperator(migrate(), io({ env: { GOOGLE_APPLICATION_CREDENTIALS: 'k.json' } })),
    ).toBe(1);
    expect(store.committed).toEqual([]);
  });

  it('--apply without an interactive terminal is refused before connecting', async () => {
    const connect = vi.fn();
    expect(await runOperator(migrate('--apply'), io({ isTty: false, connect }))).toBe(1);
    expect(output()).toMatch(/interactive terminal/);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('dry run (the default)', () => {
  it('counts what would change by field and writes nothing', async () => {
    const prompt = vi.fn();
    expect(await runOperator(migrate(), io({ prompt }))).toBe(0);
    expect(printed).toEqual([
      'migrate-company-settings → project pilotbin-dev [dry run: add --apply to change it]',
      'Companies to migrate: 2',
      '  followUp: 1, phone: 2, address: 1',
      'Dry run: nothing was changed.',
    ]);
    expect(prompt).not.toHaveBeenCalled();
    expect(store.committed).toEqual([]);
  });

  it('prints no IDs, names, phone numbers, addresses or the operator', async () => {
    await runOperator(migrate('--apply'), io());
    for (const secret of [
      A,
      B,
      C,
      'Acme Signs',
      PHONE,
      '12 Main St',
      'Brampton',
      'M5V',
      OPERATOR,
    ]) {
      expect(output()).not.toContain(secret);
    }
  });

  it('a malformed old-shape company is counted and left alone', async () => {
    store.docs.set(`companies/${A}`, { ...company({ phone: PHONE }), name: '' });
    await runOperator(migrate('--apply'), io({ prompt: () => Promise.resolve('1') }));
    expect(output()).toContain('Left alone (not valid even after conversion): 1');
    expect(writesTo(`companies/${A}`)).toEqual([]);
  });
});

describe('--apply', () => {
  it('needs the number of companies typed back', async () => {
    for (const typed of ['', 'yes', '3', ' 1 ', A.slice(-6)]) {
      printed = [];
      expect(
        await runOperator(migrate('--apply'), io({ prompt: () => Promise.resolve(typed) })),
      ).toBe(1);
      expect(output()).toContain('Not confirmed. Nothing was changed.');
    }
    expect(store.committed).toEqual([]);
  });

  it('converts, deletes, bumps the version, and audits each company; leaves the new-shape one alone', async () => {
    expect(await runOperator(migrate('--apply'), io())).toBe(0);
    expect(printed.at(-1)).toBe('Done: migrated 2, already migrated 0, left alone 0, failed 0.');

    expect(writesTo(`companies/${A}`)[0]).toEqual({
      op: 'update',
      path: `companies/${A}`,
      data: {
        version: 5,
        updatedAt: Timestamp.fromDate(NOW),
        'settings.followUp': { minDaysBeforeFirst: 2, minDaysBetween: 1, maxPerRequest: 5 },
        phone: FieldValue.delete(),
        address: FieldValue.delete(),
      },
    });
    expect(writesTo(`companies/${B}`)[0]?.data).toEqual({
      version: 5,
      updatedAt: Timestamp.fromDate(NOW),
      phone: FieldValue.delete(),
    });
    expect(writesTo(`companies/${C}`)).toEqual([]);

    const [companyEntry] = writesTo(`companies/${A}/auditLog/`);
    expect(companyEntry?.data).toMatchObject({
      action: 'operator.settings_migrated',
      actorType: 'operator',
      actorName: 'Pilotbin',
      summary:
        'Pilotbin moved follow-up timing to days, removed the phone number and removed the address',
      metadata: { changedFields: 'followUp,phone,address' },
    });
    const operatorEntries = writesTo('operatorAuditLog/');
    expect(operatorEntries).toHaveLength(2);
    expect(operatorEntries[0]?.data).toMatchObject({
      action: 'operator.settings_migrated',
      companyId: A,
      operatorEmail: OPERATOR,
      reason: MIGRATION_REASON,
      changedFields: 'followUp,phone,address',
      requestId: companyEntry?.data?.['requestId'],
      companyAuditId: companyEntry?.path.split('/').pop(),
    });
    // Field names only: no values anywhere in the audit trail.
    const trail = JSON.stringify([
      ...writesTo('operatorAuditLog/'),
      ...writesTo(`companies/${A}/auditLog/`),
    ]);
    for (const value of [PHONE, '12 Main St', 'Brampton', '"36"', 'minHours']) {
      expect(trail).not.toContain(value);
    }
  });

  it('running it again changes nothing', async () => {
    await runOperator(migrate('--apply'), io());
    const after = store.committed.length;
    printed = [];
    expect(await runOperator(migrate('--apply'), io())).toBe(0);
    expect(output()).toContain('Nothing to migrate.');
    expect(store.committed).toHaveLength(after);
  });

  it('a company migrated between the scan and its transaction is not touched again', async () => {
    let first = true;
    const prompt = () => {
      if (first) {
        first = false;
        store.docs.set(`companies/${B}`, company()); // someone else already migrated B
      }
      return Promise.resolve('2');
    };
    expect(await runOperator(migrate('--apply'), io({ prompt }))).toBe(0);
    expect(printed.at(-1)).toBe('Done: migrated 1, already migrated 1, left alone 0, failed 0.');
    expect(writesTo(`companies/${B}`)).toEqual([]);
  });

  it('one failing company is counted; the rest still run; exit 1', async () => {
    let calls = 0;
    store.beforeCommit = () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error(`boom ${PHONE}`), { code: 13 });
    };
    expect(await runOperator(migrate('--apply'), io())).toBe(1);
    expect(printed.at(-1)).toBe('Done: migrated 1, already migrated 0, left alone 0, failed 1.');
    expect(output()).not.toContain(PHONE);
  });
});

describe('migrateCompany and the summary', () => {
  it('a company without old fields is "already"', async () => {
    expect(await migrateCompany(C, { operatorEmail: OPERATOR, clock: fixedClock(NOW) })).toEqual({
      kind: 'already',
    });
    expect(store.committed).toEqual([]);
  });

  it('a company that became malformed after the scan is left alone, unwritten', async () => {
    store.docs.set(`companies/${A}`, { ...company({ phone: PHONE }), version: 0 });
    expect(await migrateCompany(A, { operatorEmail: OPERATOR, clock: fixedClock(NOW) })).toEqual({
      kind: 'malformed',
    });
    expect(store.committed).toEqual([]);
  });

  it('the summary names only what changed', () => {
    expect(migrationSummary(['phone'])).toBe('Pilotbin removed the phone number');
    expect(migrationSummary(['followUp', 'address'])).toBe(
      'Pilotbin moved follow-up timing to days and removed the address',
    );
  });
});
