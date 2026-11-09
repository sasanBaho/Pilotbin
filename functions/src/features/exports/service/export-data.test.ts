import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** exportData (D-173) against the in-memory Firestore, with its reads faked. */
const store = vi.hoisted((): FakeStore => ({
  docs: new Map(),
  committed: [],
  attempts: 0,
  reads: [],
  autoId: 0,
}));
vi.mock('../../../core/admin', async () => {
  const kit = await import('../../../core/fake-firestore.testkit');
  return kit.fakeAdmin(store);
});

import {
  EXPORT_BUILD_BUDGET_MS,
  EXPORT_HISTORY_MAX_ROWS,
  companyDocSchema,
  type Clock,
  type CompanyDoc,
  type ItemDoc,
  type StockMovementDoc,
} from '@pilotbin/shared';
import { randomBytes } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';

import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { readImportSheet } from '../../imports/reader';
import type { ExportReads } from '../repo/export-reads';
import { exportData, type ExportDeps } from './export-data';

const CID = '0123456789abcdef0123456789abcdef';
const base = `companies/${CID}`;
const START = Date.UTC(2026, 10, 9, 20, 0);
const ts = (ms: number) => Timestamp.fromMillis(ms);
const alice = {
  companyId: CID,
  uid: 'alice',
  role: 'manager',
  capability: 'export_data',
  displayName: 'Alice Manager',
} as unknown as CompanyContext;

let nowMs = START;
const clock: Clock = { now: () => new Date(nowMs) };
let requests = 0;
const nextReq = () => `10000000-0000-4000-8000-${String((requests += 1)).padStart(12, '0')}`;

function seed({
  exportLimit = 10,
  trialEndsMs = START + 86_400_000,
}: { exportLimit?: number | null; trialEndsMs?: number } = {}) {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
  nowMs = START;
  store.docs.set(`${base}/members/alice`, {
    uid: 'alice',
    role: 'manager',
    status: 'active',
    displayName: 'Alice Manager',
  });
  store.docs.set(base, companyDoc());
  store.docs.set(`${base}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(START - 1000),
    trialEndsAt: ts(trialEndsMs),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
  const rateLimits: Record<string, number> = {
    writesPerMinutePerUser: 60,
    companyCreationsPerHourPerUser: 5,
    invitesPerDayPerCompany: 20,
  };
  if (exportLimit !== null) rateLimits['exportsPerHourPerUser'] = exportLimit;
  store.docs.set('platformConfig/global', {
    trialDays: 30,
    repeatTrialDays: 0,
    maxCompaniesPerUser: 5,
    rateLimits,
    inviteExpiryDays: 7,
    recentSignInMinutes: 5,
    trialBannerDays: 7,
    defaultUnits: [{ label: 'each', precision: 0 }],
    defaultTimezone: 'America/Toronto',
    updatedAt: ts(0),
    updatedBy: 'seed',
  });
}

function companyDoc(): CompanyDoc {
  return companyDocSchema.parse({
    name: 'Harbor Print Co.',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: [{ label: 'each', precision: 0 }],
      allowNegativeStock: false,
      followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 5 },
      lowStock: { digest: false },
      notificationDefaults: {},
      currency: 'CAD',
    },
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
}

function item(name: string, overrides: Partial<ItemDoc> = {}): ItemDoc {
  return {
    name,
    nameLower: name.toLowerCase(),
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'each',
    precision: 0,
    quantity: 3,
    minQuantity: null,
    lowStock: false,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts(0),
    createdBy: 'alice',
    createdByName: 'Alice',
    updatedAt: ts(0),
    updatedBy: 'alice',
    version: 1,
    ...overrides,
  };
}

function movement(i: number): StockMovementDoc & { id: string } {
  return {
    id: `mv${String(i)}`,
    itemId: 'i1',
    itemName: 'Black ink',
    unit: 'each',
    previousQuantity: 1,
    newQuantity: 2,
    delta: 1,
    source: { type: 'manual' },
    performedBy: 'alice',
    performedByName: 'Alice',
    requestId: '20000000-0000-4000-8000-000000000001',
    createdAt: ts(START - 1000 + i),
  };
}

let items: Array<{ id: string; data: ItemDoc }>;
let count: number;
let pages: Array<Array<StockMovementDoc & { id: string }>>;
let calls: { count: Array<[number | null, number]>; read: number; reads: number };
/** Runs during each read: lets a test move the clock or remove the member meanwhile. */
let duringReads: () => void;

const reads: ExportReads = {
  company: () => Promise.resolve(companyDoc()),
  items: (_context, checkTime) => {
    calls.reads += 1;
    duringReads();
    checkTime();
    return Promise.resolve(items);
  },
  costs: () => Promise.resolve(new Map([['i1', { unitCostMinor: 1250 } as never]])),
  fields: () => Promise.resolve([]),
  references: () =>
    Promise.resolve({ categories: new Map(), suppliers: new Map(), locations: new Map() }),
};

const deps = (): ExportDeps => ({
  clock,
  reads,
  countMovements: (_context, fromMs, beforeMs) => {
    calls.count.push([fromMs, beforeMs]);
    return Promise.resolve(count);
  },
  readMovements: async function* () {
    calls.read += 1;
    for (const page of pages) {
      await Promise.resolve();
      yield page;
    }
  },
});

const input = (history: 'none' | '30d' | '12m' | 'all' = 'none', includeArchived = false) => ({
  companyId: CID,
  requestId: nextReq(),
  history,
  includeArchived,
});

const audits = () =>
  store.committed.filter((w) => w.path.startsWith(`${base}/auditLog/`)).map((w) => w.data ?? {});
const counted = () => store.committed.filter((w) => w.path.startsWith('rateLimits/')).length;

async function refusal(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

beforeEach(() => {
  seed();
  items = [
    { id: 'i1', data: item('Black ink', { sku: 'BI-1' }) },
    { id: 'i2', data: item('Old foil', { status: 'archived' }) },
  ];
  count = 0;
  pages = [];
  calls = { count: [], read: 0, reads: 0 };
  duringReads = () => undefined;
});

describe('exportData (D-173)', () => {
  it('returns the workbook, named for the company, counted and audited', async () => {
    const result = await exportData(alice, input(), deps());
    expect(result.fileName).toBe('Pilotbin-Harbor-Print-Co-2026-11-09.xlsx');
    expect(result.itemRows).toBe(1);
    expect(result.historyRows).toBe(0);
    const bytes = Buffer.from(result.contentBase64, 'base64');
    const sheet = await readImportSheet(bytes, {
      kind: 'xlsx',
      caps: { fileBytes: 10 * 1024 * 1024, rows: 5000 },
    });
    expect(sheet.sheetName).toBe('Items');
    expect(sheet.rows[1]?.cells.slice(0, 7)).toEqual([
      'Black ink',
      'BI-1',
      3,
      'each',
      0,
      null,
      12.5,
    ]);
    expect(calls.count).toEqual([]);
    expect(calls.read).toBe(0);
    expect(counted()).toBe(1);
    expect(audits()).toEqual([
      expect.objectContaining({
        action: 'export.created',
        targetType: 'company',
        targetId: CID,
        summary: 'Exported 1 item to Excel',
        metadata: {
          history: 'none',
          includeArchived: false,
          itemRows: 1,
          historyRows: 0,
          bytes: bytes.length,
        },
      }),
    ]);
  });

  it('archived items only when asked', async () => {
    const result = await exportData(alice, input('none', true), deps());
    expect(result.itemRows).toBe(2);
  });

  it('with history: counts the period from its start to now, then a second sheet', async () => {
    count = 3;
    pages = [[movement(1), movement(2)], [movement(3)]];
    const result = await exportData(alice, input('30d'), deps());
    expect(result.historyRows).toBe(3);
    // 2026-10-10 00:00 in Toronto (UTC-4 then) to the moment the export began.
    expect(calls.count).toEqual([[Date.UTC(2026, 9, 10, 4), START]]);
    expect(audits()[0]?.['summary']).toBe('Exported 1 item and 3 stock changes to Excel');
    const history = await readImportSheet(Buffer.from(result.contentBase64, 'base64'), {
      kind: 'xlsx',
      caps: { fileBytes: 10 * 1024 * 1024, rows: 5000 },
      sheetName: 'Stock history',
    });
    expect(history.rows).toHaveLength(4);
    expect(history.rows[1]?.cells.slice(1, 4)).toEqual(['Black ink', 'BI-1', 1]);
  });

  it('all time has no start', async () => {
    await exportData(alice, input('all'), deps());
    expect(calls.count).toEqual([[null, START]]);
  });

  it(`over ${String(EXPORT_HISTORY_MAX_ROWS)} changes: refused with the count, before anything is counted or read`, async () => {
    count = EXPORT_HISTORY_MAX_ROWS + 1;
    const error = await refusal(exportData(alice, input('12m'), deps()));
    expect(error.code).toBe('EXPORT_HISTORY_TOO_LARGE');
    expect(error.details).toEqual({ historyRows: EXPORT_HISTORY_MAX_ROWS + 1 });
    expect(calls.reads).toBe(0);
    expect(counted()).toBe(0);
    expect(audits()).toEqual([]);
  });

  it('exactly the cap is fine', async () => {
    count = EXPORT_HISTORY_MAX_ROWS;
    await expect(exportData(alice, input('12m'), deps())).resolves.toBeDefined();
  });

  it('changes that slipped in after the count still can’t pass the cap', async () => {
    count = 2;
    pages = [Array.from({ length: EXPORT_HISTORY_MAX_ROWS + 1 }, (_, i) => movement(i))];
    const error = await refusal(exportData(alice, input('12m'), deps()));
    expect(error.code).toBe('EXPORT_HISTORY_TOO_LARGE');
    expect(audits()).toEqual([]);
  });

  it('fails closed without its rate limit, reading nothing', async () => {
    seed({ exportLimit: null });
    const error = await refusal(exportData(alice, input(), deps()));
    expect(error.code).toBe('INTERNAL');
    expect(calls.reads).toBe(0);
  });

  it('the eleventh export in an hour is refused', async () => {
    seed({ exportLimit: 1 });
    await exportData(alice, input(), deps());
    const error = await refusal(exportData(alice, input(), deps()));
    expect(error.code).toBe('RATE_LIMITED');
    expect(calls.reads).toBe(1);
  });

  it('over the 240 s budget: EXPORT_TIMEOUT, and nothing audited', async () => {
    duringReads = () => {
      nowMs = START + EXPORT_BUILD_BUDGET_MS + 1;
    };
    const error = await refusal(exportData(alice, input(), deps()));
    expect(error.code).toBe('EXPORT_TIMEOUT');
    expect(audits()).toEqual([]);
  });

  it('a file over 10 MB is refused', async () => {
    // Random base64 compresses to about 3/4: 7,500 descriptions of 2,000 characters are ~11 MB.
    items = Array.from({ length: 7_500 }, (_, i) => ({
      id: `i${String(i)}`,
      data: item(`Item ${String(i)}`, {
        description: randomBytes(1_500).toString('base64').slice(0, 2_000),
      }),
    }));
    const error = await refusal(exportData(alice, input(), deps()));
    expect(error.code).toBe('EXPORT_TOO_LARGE');
    expect(audits()).toEqual([]);
  }, 60_000);

  it('a manager removed while it was built gets no file', async () => {
    duringReads = () => {
      store.docs.set(`${base}/members/alice`, {
        uid: 'alice',
        role: 'manager',
        status: 'removed',
        displayName: 'Alice Manager',
      });
    };
    const error = await refusal(exportData(alice, input(), deps()));
    expect(error.code).toBe('PERMISSION_DENIED');
    expect(audits()).toEqual([]);
  });

  it('demoted meanwhile: no file either', async () => {
    duringReads = () => {
      store.docs.set(`${base}/members/alice`, {
        uid: 'alice',
        role: 'employee',
        status: 'active',
        displayName: 'Alice Manager',
      });
    };
    expect((await refusal(exportData(alice, input(), deps()))).code).toBe('PERMISSION_DENIED');
  });

  it('still works once the trial has ended (read-only, D-018)', async () => {
    seed({ trialEndsMs: START - 1 });
    await expect(exportData(alice, input(), deps())).resolves.toMatchObject({ itemRows: 1 });
  });
});
