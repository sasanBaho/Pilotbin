import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aborted, type FakeStore } from '../../../core/fake-firestore.testkit';

/**
 * The commit (D-133 §7–§9; slice 5, D-153) against the in-memory Firestore: commitImport, the
 * chunk task, pause and resume, cancel during a commit, the event, the audit and the lock. The
 * preview's row documents are built here directly, so each rule is tested on its own.
 */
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
  IMPORT_COMMIT_STALL_MS,
  IMPORT_PREVIEW_TTL_MS,
  ITEM_COST_HISTORY_MAX,
  itemCostHistoryId,
  nameKey,
  nameWords,
  type Clock,
  type ImportChunkTask,
  type ImportPreviewRow,
  type ImportRowsDoc,
  type ItemDoc,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import { writeAudit } from '../../../core/audit';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { guardId } from '../../../core/uniqueness';
import { inspectImportFile, readImportSheet } from '../reader';
import type { ImportFiles } from '../repo/import-files';
import type { ImportTasks } from '../repo/import-tasks';
import { cancelImport } from './import-jobs';
import { commitImport, resumeImport, runImportChunk, type CommitDeps } from './commit';

const CID = '0123456789abcdef0123456789abcdef';
const base = `companies/${CID}`;
const JOB = 'jobAAAAAAAAAAAAAAAA1';
const job = `${base}/importJobs/${JOB}`;
const INK = 'itemInkAAAAAAAAAAAA1';
const TONER = 'itemTonerAAAAAAAAAA1';
const ACME = 'supplierAAAAAAAAAAA1';
const START = Date.parse('2026-11-03T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const context = (uid: string, role: 'manager' | 'employee') =>
  ({
    companyId: CID,
    uid,
    role,
    capability: 'import_data',
    displayName: uid === 'carol' ? 'Carol Manager' : 'Alice Manager',
  }) as unknown as CompanyContext;
const alice = context('alice', 'manager');
const carol = context('carol', 'manager');
const bob = context('bob', 'employee');

let nowMs = START;
const clock: Clock = { now: () => new Date(nowMs) };
const files = new Map<string, Buffer>();
const fakeFiles: ImportFiles = {
  size: (path) => Promise.resolve(files.get(path)?.length ?? null),
  read: (path) => Promise.resolve(files.get(path) ?? null),
  save: (path, text) => {
    files.set(path, Buffer.from(text, 'utf8'));
    return Promise.resolve();
  },
  remove: (paths) => {
    for (const path of paths) files.delete(path);
    return Promise.resolve();
  },
};
const enqueued: ImportChunkTask[] = [];
const fakeTasks: ImportTasks = {
  enqueue: (task) => {
    // A deterministic task ID: the same task twice is one task (Cloud Tasks' ALREADY_EXISTS).
    if (!enqueued.some((t) => t.n === task.n && t.round === task.round)) enqueued.push(task);
    return Promise.resolve();
  },
};
const deps: CommitDeps = {
  clock,
  files: fakeFiles,
  inspect: inspectImportFile,
  writeAudit,
  tasks: fakeTasks,
  readSheet: readImportSheet,
};

let requests = 0;
const nextReq = () => `10000000-0000-4000-8000-${String((requests += 1)).padStart(12, '0')}`;
const input = () => ({ companyId: CID, jobId: JOB, requestId: nextReq() });

function item(name: string, fields: Partial<ItemDoc> = {}): ItemDoc {
  return {
    name,
    nameLower: nameKey(name),
    ...(fields.sku === undefined ? {} : { skuLower: nameKey(fields.sku) }),
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'box',
    precision: 0,
    quantity: 10,
    minQuantity: null,
    lowStock: false,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: ts(0),
    createdBy: 'alice',
    createdByName: 'Alice',
    updatedAt: ts(0),
    updatedBy: 'alice',
    version: 4,
    description: 'Kept as is',
    ...fields,
  };
}

/** A New row: its write is every value of the new item. */
function newRow(rowNo: number, name: string, write: Partial<ImportPreviewRow['write']> = {}) {
  return {
    rowNo,
    cells: [{ column: 0, value: name }],
    changes: [],
    write: { name, unit: 'box', precision: 0, refs: {}, custom: {}, ...write },
    problems: [],
  } as ImportPreviewRow;
}

/** An Updated row against `itemId` as the preview saw it. */
function updateRow(
  rowNo: number,
  itemId: string,
  base: { version: number; quantity: number },
  write: Partial<ImportPreviewRow['write']> = {},
) {
  return {
    rowNo,
    cells: [{ column: 0, value: itemId }],
    itemId,
    baseVersion: base.version,
    baseQuantity: base.quantity,
    changes: [],
    write: { refs: {}, custom: {}, ...write },
    problems: [],
  } as ImportPreviewRow;
}

interface Plan {
  create?: ImportPreviewRow[][];
  update?: ImportPreviewRow[][];
  quantityMode?: 'set' | 'add' | 'ignore';
  newReferences?: { category?: string[]; supplier?: string[]; location?: string[] };
  problem?: number;
}

/** A company, its people and config, and a job at preview_ready with these row documents. */
function seed(plan: Plan = {}, options: { maxItems?: number; itemCount?: number } = {}) {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
  store.billedReads = undefined;
  files.clear();
  enqueued.length = 0;
  nowMs = START;
  for (const [uid, role] of [
    ['alice', 'manager'],
    ['carol', 'manager'],
    ['bob', 'employee'],
  ] as const) {
    store.docs.set(`${base}/members/${uid}`, { uid, role, status: 'active', displayName: uid });
  }
  store.docs.set(base, {
    name: 'Maple Hardware',
    timezone: 'America/Toronto',
    status: 'active',
    planId: 'trial',
    accessMode: 'full',
    accessModeUpdatedAt: ts(0),
    settings: {
      units: [{ label: 'box', precision: 0 }],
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
  store.docs.set(`${base}/billing/subscription`, {
    status: 'trialing',
    trialStartedAt: ts(START - 1000),
    trialEndsAt: ts(START + 30 * 86_400_000),
    planId: 'trial',
    cancelAtPeriodEnd: false,
    provider: 'none',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(`${base}/meta/usage`, {
    activeMemberCount: 3,
    pendingInviteCount: 0,
    itemCount: options.itemCount ?? 2,
    storageBytes: 0,
  });
  store.docs.set('plans/trial', {
    name: 'Trial',
    active: true,
    sortOrder: 0,
    limits: {
      maxItems: options.maxItems ?? 500,
      maxMembers: 10,
      maxImportRows: 5000,
      maxImportFileMb: 5,
      maxStorageMb: 1024,
      maxCustomFields: 25,
    },
    features: {},
    updatedAt: ts(0),
    updatedBy: 'seed',
  });
  store.docs.set('platformConfig/global', {
    trialDays: 30,
    repeatTrialDays: 0,
    maxCompaniesPerUser: 5,
    rateLimits: {
      writesPerMinutePerUser: 60,
      companyCreationsPerHourPerUser: 5,
      invitesPerDayPerCompany: 20,
      commitImportPerHourPerUser: 5,
    },
    inviteExpiryDays: 7,
    recentSignInMinutes: 5,
    trialBannerDays: 7,
    defaultUnits: [{ label: 'box', precision: 0 }],
    defaultTimezone: 'America/Toronto',
    updatedAt: ts(0),
    updatedBy: 'test',
  });
  store.docs.set(
    `${base}/items/${INK}`,
    item('Black ink', { sku: 'INK-BK', quantity: 7, minQuantity: 5 }),
  );
  store.docs.set(`${base}/items/${TONER}`, item('Old toner', { sku: 'TON-1', status: 'archived' }));
  store.docs.set(`${base}/uniq/${guardId('sku', 'INK-BK')}`, {
    kind: 'sku',
    refId: INK,
    createdAt: ts(0),
  });
  store.docs.set(`${base}/uniq/${guardId('sku', 'TON-1')}`, {
    kind: 'sku',
    refId: TONER,
    createdAt: ts(0),
  });
  store.docs.set(`${base}/suppliers/${ACME}`, {
    name: 'Acme',
    nameLower: 'acme',
    status: 'active',
    createdAt: ts(0),
    createdBy: 'alice',
    updatedAt: ts(0),
    version: 1,
  });
  store.docs.set(`${base}/uniq/${guardId('supplier', 'Acme')}`, {
    kind: 'supplier',
    refId: ACME,
    createdAt: ts(0),
  });

  const create = plan.create ?? [];
  const update = plan.update ?? [];
  const rows = (docs: ImportPreviewRow[][]) => docs.reduce((n, d) => n + d.length, 0);
  store.docs.set(job, {
    status: 'preview_ready',
    file: { name: 'stock.xlsx', sizeBytes: 1000, kind: 'xlsx', format: 'xlsx' },
    config: {
      sheetName: 'Inks',
      headerRow: 1,
      mapping: { name: 0 },
      matchKey: 'sku',
      existing: 'update',
      createNew: true,
      quantityMode: plan.quantityMode ?? 'set',
      decimalSeparator: '.',
      unknownRefs: 'create',
    },
    summary: {
      new: rows(create),
      updated: rows(update),
      unchanged: 0,
      problem: plan.problem ?? 0,
      quantityChanges: 0,
      newReferences: {
        category: plan.newReferences?.category ?? [],
        supplier: plan.newReferences?.supplier ?? [],
        location: plan.newReferences?.location ?? [],
      },
      docs: { new: create.length, updated: update.length, unchanged: 0, problem: 0 },
      rowsRead: rows(create) + rows(update) + (plan.problem ?? 0),
      columns: ['Name'],
      emptyFormulaCells: 0,
      planRoom: 498,
      reportRows: 0,
      reportTruncated: false,
    },
    previewRequestId: '20000000-0000-4000-8000-000000000001',
    createdBy: 'alice',
    createdByName: 'Alice Manager',
    createdAt: ts(START - 60_000),
    updatedAt: ts(START - 60_000),
    expiresAt: ts(START + 86_400_000),
    previewAt: ts(START - 60_000),
  });
  store.docs.set(`${base}/meta/importLock`, { jobId: JOB, until: ts(START + 86_400_000) });
  const put = (prefix: string, outcome: 'new' | 'updated', docs: ImportPreviewRow[][]) => {
    docs.forEach((docRows, i) => {
      store.docs.set(`${job}/rows/${prefix}_${String(i + 1).padStart(4, '0')}`, {
        kind: 'rows',
        outcome,
        rows: docRows,
      } satisfies ImportRowsDoc);
    });
  };
  put('create', 'new', create);
  put('update', 'updated', update);
}

const doc = (path: string) => store.docs.get(path);
const jobDoc = () => doc(job) as Record<string, unknown>;
const itemDoc = (id: string) => doc(`${base}/items/${id}`) as ItemDoc | undefined;
const paths = (prefix: string) => [...store.docs.keys()].filter((p) => p.startsWith(prefix));
const audits = (action: string) =>
  paths(`${base}/auditLog/`)
    .map((p) => doc(p) as { action: string; targetId?: string; metadata: Record<string, unknown> })
    .filter((a) => a.action === action);
const rowsOf = (id: string) => (doc(`${job}/rows/${id}`) as ImportRowsDoc).rows;
const newItemIds = () =>
  paths(`${base}/items/`)
    .map((p) => p.split('/').pop() ?? '')
    .filter((id) => id !== INK && id !== TONER);

async function expectCode(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(AppError);
  expect((error as AppError).code).toBe(code);
}

/** Runs every enqueued task in order, as Cloud Tasks would, until the chain ends. */
async function drain() {
  for (let i = 0; i < 100 && enqueued.length > 0; i += 1) {
    const task = enqueued.shift();
    if (task !== undefined) await runImportChunk(task, deps);
  }
}

async function commitAndDrain() {
  await commitImport(alice, input(), deps);
  await drain();
}

beforeEach(() => {
  seed();
});

describe('commitImport (§7)', () => {
  it('takes the job to committing, writes import.started, and enqueues the first task', async () => {
    seed({
      create: [[newRow(2, 'Cyan ink')]],
      update: [[updateRow(3, INK, { version: 4, quantity: 7 })]],
    });
    const state = await commitImport(alice, input(), deps);
    expect(state.status).toBe('committing');
    expect(jobDoc()).toMatchObject({
      status: 'committing',
      committedBy: 'alice',
      committedByName: 'Alice Manager',
      commitRound: 0,
      progress: { nextDoc: 0, docsTotal: 2, references: 0, applied: 0, conflicts: 0, failed: 0 },
    });
    expect(enqueued).toEqual([{ companyId: CID, jobId: JOB, n: 0, round: 0 }]);
    expect(audits('import.started')).toHaveLength(1);
    expect(audits('import.started')[0]?.metadata).toMatchObject({
      jobId: JOB,
      create: 1,
      update: 1,
      quantityMode: 'set',
    });
    // Nothing is written to items by the call itself.
    expect(itemDoc(INK)?.quantity).toBe(7);
  });

  it('a second call while committing returns the state: no second task or audit entry', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')]] });
    await commitImport(alice, input(), deps);
    const again = await commitImport(alice, input(), deps);
    expect(again.status).toBe('committing');
    expect(enqueued).toHaveLength(1);
    expect(audits('import.started')).toHaveLength(1);
  });

  it('refused: not previewed, preview older than a day, nothing to import, over the plan', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')]] });
    store.docs.set(job, { ...jobDoc(), status: 'needs_mapping' });
    await expectCode(commitImport(alice, input(), deps), 'IMPORT_NOT_READY');

    seed({ create: [[newRow(2, 'Cyan ink')]] });
    nowMs = START - 60_000 + IMPORT_PREVIEW_TTL_MS + 1;
    await expectCode(commitImport(alice, input(), deps), 'IMPORT_EXPIRED');

    seed({});
    await expectCode(commitImport(alice, input(), deps), 'IMPORT_NOT_READY');

    seed({ create: [[newRow(2, 'Cyan ink'), newRow(3, 'Magenta ink')]] }, { maxItems: 3 });
    await expectCode(commitImport(alice, input(), deps), 'PLAN_LIMIT_EXCEEDED');
    expect(jobDoc()['status']).toBe('preview_ready');
    expect(enqueued).toEqual([]);
  });

  it('managers only; the rate limit fails closed when it is missing', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')]] });
    await expectCode(commitImport(bob, input(), deps), 'PERMISSION_DENIED');
    const config = doc('platformConfig/global') as { rateLimits: Record<string, number> };
    const rest = Object.fromEntries(
      Object.entries(config.rateLimits).filter(([key]) => key !== 'commitImportPerHourPerUser'),
    );
    store.docs.set('platformConfig/global', { ...config, rateLimits: rest });
    await expectCode(commitImport(alice, input(), deps), 'INTERNAL');
    expect(jobDoc()['status']).toBe('preview_ready');
  });
});

describe('new items (§7)', () => {
  it('created as createItem makes them, with the import movement instead of init_, counted once', async () => {
    seed({
      create: [[newRow(2, 'Cyan ink', { sku: 'INK-CY', quantity: { mode: 'set', to: 4 } })]],
    });
    await commitAndDrain();
    const [id] = newItemIds();
    expect(id).toMatch(/^[A-Za-z0-9]{20}$/);
    expect(itemDoc(id ?? '')).toMatchObject({
      name: 'Cyan ink',
      nameWords: nameWords('Cyan ink'),
      sku: 'INK-CY',
      quantity: 4,
      status: 'active',
      version: 1,
      createdBy: 'alice',
      procurement: { state: 'none' },
    });
    expect(doc(`${base}/stockMovements/init_${id ?? ''}`)).toBeUndefined();
    expect(doc(`${base}/stockMovements/imp_${JOB}_2`)).toMatchObject({
      itemId: id,
      previousQuantity: 0,
      newQuantity: 4,
      delta: 4,
      source: { type: 'import', refId: JOB },
      mode: 'set',
      performedBy: 'alice',
      // Imports count in neither Used nor Received (D-101).
      usage: { used: 0, received: 0, countedLower: 0, countedHigher: 0 },
    });
    expect(doc(`${base}/uniq/${guardId('sku', 'INK-CY')}`)).toMatchObject({ refId: id });
    expect((doc(`${base}/meta/usage`) as { itemCount: number }).itemCount).toBe(3);
    expect(audits('item.imported')).toEqual([expect.objectContaining({ targetId: id })]);
    expect(audits('item.imported')[0]?.metadata).toMatchObject({ jobId: JOB, created: true });
    expect(rowsOf('create_0001')[0]?.result).toEqual({ status: 'applied' });
  });

  it('the item, its starting stock and its audit entries share one time (the owner’s staging test)', async () => {
    seed({
      create: [[newRow(2, 'Cyan ink', { quantity: { mode: 'set', to: 4 }, unitCostMinor: 1250 })]],
    });
    await commitAndDrain();
    const [id] = newItemIds();
    const at = (value: unknown) => (value as { toMillis: () => number }).toMillis();
    const created = at(itemDoc(id ?? '')?.createdAt);
    expect(
      at((doc(`${base}/stockMovements/imp_${JOB}_2`) as { createdAt: unknown }).createdAt),
    ).toBe(created);
    // Not the commit's server time: History showed "added" a minute after the starting stock.
    const entryAt = (action: string) =>
      at(
        (
          paths(`${base}/auditLog/`)
            .map((p) => doc(p) as { action: string; createdAt: unknown })
            .find((e) => e.action === action) ?? { createdAt: null }
        ).createdAt,
      );
    expect(entryAt('item.imported')).toBe(created);
    expect(entryAt('item.cost_changed')).toBe(created);
  });

  it('a new item at quantity 0 still gets its import movement; its ID never depends on who commits', async () => {
    seed({ create: [[newRow(2, 'Empty tray')]] });
    await commitAndDrain();
    const [first] = newItemIds();
    expect(doc(`${base}/stockMovements/imp_${JOB}_2`)).toMatchObject({ newQuantity: 0, delta: 0 });
    seed({ create: [[newRow(2, 'Empty tray')]] });
    await commitImport(carol, input(), deps);
    await drain();
    expect(newItemIds()).toEqual([first]);
  });

  it('new references come first, then rows point at them; one exists already by another name', async () => {
    seed({
      newReferences: { supplier: ['Bolt Supply'], category: ['Paper'] },
      create: [
        [
          newRow(2, 'A4 paper', {
            refs: { supplier: { create: 'Bolt Supply' }, category: { create: 'Paper' } },
          }),
          newRow(3, 'A3 paper', {
            refs: { supplier: { id: ACME }, category: { create: 'Paper' } },
          }),
        ],
      ],
    });
    await commitAndDrain();
    const supplierId = (
      doc(`${base}/uniq/${guardId('supplier', 'Bolt Supply')}`) as { refId: string }
    ).refId;
    const categoryId = (doc(`${base}/uniq/${guardId('category', 'Paper')}`) as { refId: string })
      .refId;
    expect(doc(`${base}/suppliers/${supplierId}`)).toMatchObject({
      name: 'Bolt Supply',
      status: 'active',
    });
    const made = newItemIds().map((id) => itemDoc(id));
    expect(made.map((i) => [i?.name, i?.supplierId, i?.categoryId]).sort()).toEqual([
      ['A3 paper', ACME, categoryId],
      ['A4 paper', supplierId, categoryId],
    ]);
    // One "Paper" for both rows.
    expect(paths(`${base}/categories/`)).toHaveLength(1);
  });

  it('a SKU taken meanwhile, or no room left in the plan: that row is not imported, the rest are', async () => {
    seed(
      {
        create: [
          [
            newRow(2, 'Cyan ink', { sku: 'INK-CY' }),
            newRow(3, 'Magenta ink'),
            newRow(4, 'Yellow ink'),
          ],
        ],
      },
      { maxItems: 5, itemCount: 2 },
    );
    await commitImport(alice, input(), deps);
    // Meanwhile someone adds an item with INK-CY, and the plan fills up to one free place.
    store.docs.set(`${base}/uniq/${guardId('sku', 'INK-CY')}`, {
      kind: 'sku',
      refId: 'itemOtherAAAAAAAAAA1',
      createdAt: ts(0),
    });
    store.docs.set(`${base}/items/itemOtherAAAAAAAAAA1`, item('Other cyan', { sku: 'INK-CY' }));
    store.docs.set(`${base}/meta/usage`, { ...doc(`${base}/meta/usage`), itemCount: 4 });
    await drain();
    expect(rowsOf('create_0001').map((r) => r.result)).toEqual([
      { status: 'failed', problems: [{ code: 'ROW_SKU_TAKEN', column: 'SKU', value: 'INK-CY' }] },
      // At 0 it is out of stock (D-121), so the summary event lists it.
      {
        status: 'applied',
        left: { itemName: 'Magenta ink', quantity: 0, minQuantity: null },
      },
      { status: 'failed', problems: [{ code: 'ROW_PLAN_LIMIT' }] },
    ]);
    expect(
      newItemIds()
        .map((id) => itemDoc(id)?.name)
        .filter((name) => name !== 'Other cyan'),
    ).toEqual(['Magenta ink']);
    expect(jobDoc()).toMatchObject({
      status: 'completed_with_errors',
      progress: { applied: 1, failed: 2, conflicts: 0 },
    });
  });
});

describe('updates (§7): the conflict check, the quantity mode, blank cells', () => {
  it('set: the stock changed after the preview → Changed meanwhile, nothing overwritten', async () => {
    seed({
      update: [
        [updateRow(3, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'set', to: 20 } })],
      ],
    });
    await commitImport(alice, input(), deps);
    store.docs.set(`${base}/items/${INK}`, { ...itemDoc(INK), quantity: 6 });
    await drain();
    expect(itemDoc(INK)?.quantity).toBe(6);
    expect(rowsOf('update_0001')[0]?.result).toEqual({
      status: 'conflict',
      problems: [{ code: 'ROW_STOCK_CHANGED' }],
    });
    expect(doc(`${base}/stockMovements/imp_${JOB}_3`)).toBeUndefined();
  });

  it('any edit since the preview (a new version) → Changed meanwhile', async () => {
    seed({ update: [[updateRow(3, INK, { version: 4, quantity: 7 }, { description: 'New' })]] });
    await commitImport(alice, input(), deps);
    store.docs.set(`${base}/items/${INK}`, { ...itemDoc(INK), version: 5 });
    await drain();
    expect(itemDoc(INK)?.description).toBe('Kept as is');
    expect(rowsOf('update_0001')[0]?.result).toEqual({
      status: 'conflict',
      problems: [{ code: 'ROW_CHANGED' }],
    });
  });

  it('an item archived since the preview is never updated', async () => {
    seed({ update: [[updateRow(3, INK, { version: 4, quantity: 7 }, { description: 'New' })]] });
    await commitImport(alice, input(), deps);
    store.docs.set(`${base}/items/${INK}`, { ...itemDoc(INK), status: 'archived' });
    await drain();
    expect(itemDoc(INK)).toMatchObject({ description: 'Kept as is', version: 4 });
    expect(rowsOf('update_0001')[0]?.result).toEqual({
      status: 'conflict',
      problems: [{ code: 'ROW_ITEM_ARCHIVED' }],
    });
  });

  it('set replaces the stock, as a stock write: version unchanged, updatedAt moved, one movement', async () => {
    seed({
      update: [
        [updateRow(3, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'set', to: 3 } })],
      ],
    });
    await commitAndDrain();
    expect(itemDoc(INK)).toMatchObject({
      quantity: 3,
      lowStock: true,
      version: 4,
      updatedBy: 'alice',
    });
    expect(doc(`${base}/stockMovements/imp_${JOB}_3`)).toMatchObject({
      previousQuantity: 7,
      newQuantity: 3,
      delta: -4,
      mode: 'set',
      usage: { used: 0, received: 0 },
    });
  });

  it('add adds to the current stock, which is not compared', async () => {
    seed({
      quantityMode: 'add',
      update: [
        [updateRow(3, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'add', add: 5 } })],
      ],
    });
    await commitImport(alice, input(), deps);
    store.docs.set(`${base}/items/${INK}`, { ...itemDoc(INK), quantity: 6 });
    await drain();
    expect(itemDoc(INK)?.quantity).toBe(11);
    expect(doc(`${base}/stockMovements/imp_${JOB}_3`)).toMatchObject({ delta: 5, mode: 'delta' });
  });

  it('ignore (no quantity in the write): no stock change and no movement, whatever the mode says', async () => {
    seed({
      quantityMode: 'ignore',
      update: [[updateRow(3, INK, { version: 4, quantity: 7 }, { description: 'Refill' })]],
    });
    await commitAndDrain();
    expect(itemDoc(INK)).toMatchObject({ quantity: 7, description: 'Refill', version: 5 });
    expect(paths(`${base}/stockMovements/`)).toEqual([]);
  });

  it('a quantity in a write whose job said ignore is never applied (no default mode)', async () => {
    seed({
      quantityMode: 'ignore',
      update: [
        [updateRow(3, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'set', to: 1 } })],
      ],
    });
    await commitImport(alice, input(), deps);
    await expect(drain()).rejects.toThrow();
    expect(itemDoc(INK)?.quantity).toBe(7);
  });

  // A new item's write is always its starting stock (`set`, 0 when quantities aren't read), in
  // every mode: the preview writes it so (classify.ts), and the confirm sheet says "New items
  // start with the file's quantity" (D-159). The owner's staging file failed here under `add`.
  it('add: new items start at the file quantity, two units in one document, then an update adds', async () => {
    seed({
      quantityMode: 'add',
      create: [
        [
          newRow(2, 'Gloves', {
            sku: 'GLV-1',
            quantity: { mode: 'set', to: 40 },
            unitCostMinor: 1250,
          }),
          newRow(3, 'Primer', {
            unit: 'kg',
            precision: 3,
            quantity: { mode: 'set', to: 6 },
            unitCostMinor: 899,
          }),
        ],
      ],
      update: [
        [updateRow(4, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'add', add: 5 } })],
      ],
    });
    await commitAndDrain();
    expect(jobDoc()).toMatchObject({
      status: 'completed',
      progress: { applied: 3, conflicts: 0, failed: 0 },
    });
    const made = newItemIds().map((id) => itemDoc(id));
    expect(made).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'Gloves', unit: 'box', quantity: 40 }),
        expect.objectContaining({ name: 'Primer', unit: 'kg', precision: 3, quantity: 6 }),
      ]),
    );
    expect(doc(`${base}/stockMovements/imp_${JOB}_2`)).toMatchObject({
      previousQuantity: 0,
      newQuantity: 40,
      mode: 'set',
    });
    expect(doc(`${base}/stockMovements/imp_${JOB}_3`)).toMatchObject({ newQuantity: 6 });
    expect(itemDoc(INK)?.quantity).toBe(12);
  });

  it('ignore: new items start at 0, with their import movement', async () => {
    seed({
      quantityMode: 'ignore',
      create: [[newRow(2, 'Gloves', { quantity: { mode: 'set', to: 0 } })]],
    });
    await commitAndDrain();
    expect(jobDoc()).toMatchObject({ status: 'completed', progress: { applied: 1 } });
    expect(newItemIds().map((id) => itemDoc(id)?.quantity)).toEqual([0]);
    expect(doc(`${base}/stockMovements/imp_${JOB}_2`)).toMatchObject({ newQuantity: 0, delta: 0 });
  });

  it.each([
    ['add', { mode: 'add', add: 4 }],
    ['ignore', { mode: 'set', to: 4 }],
    ['set', { mode: 'add', add: 4 }],
  ] as const)(
    'a new row the preview could not have made (%s job, %o) is still a server fault',
    async (quantityMode, quantity) => {
      seed({ quantityMode, create: [[newRow(2, 'Gloves', { quantity })]] });
      await commitImport(alice, input(), deps);
      await expect(drain()).rejects.toMatchObject({
        code: 'INTERNAL',
        reason: 'quantity_mode_mismatch',
      });
      expect(newItemIds()).toEqual([]);
    },
  );

  it('blank cells keep what is there: only the fields in the write change; custom values merge', async () => {
    store.docs.set(`${base}/items/${INK}`, {
      ...itemDoc(INK),
      orderLink: 'https://shop.example.com/ink',
      custom: { fieldWidthAAAAAAAAAA: 5, fieldColourAAAAAAAAA: 'black' },
    });
    const kept = itemDoc(INK);
    seed({
      update: [
        [
          updateRow(
            3,
            INK,
            { version: 4, quantity: 7 },
            { name: 'Black ink XL', custom: { fieldWidthAAAAAAAAAA: 6 } },
          ),
        ],
      ],
    });
    store.docs.set(`${base}/items/${INK}`, kept ?? {});
    await commitAndDrain();
    expect(itemDoc(INK)).toMatchObject({
      name: 'Black ink XL',
      nameLower: 'black ink xl',
      // An import's rename writes the new name's search keys too (D-214).
      nameWords: nameWords('Black ink XL'),
      sku: 'INK-BK',
      description: 'Kept as is',
      orderLink: 'https://shop.example.com/ink',
      custom: { fieldWidthAAAAAAAAAA: 6, fieldColourAAAAAAAAA: 'black' },
      version: 5,
    });
    expect(audits('item.imported')[0]?.metadata).toMatchObject({ fields: 'name,custom' });
  });

  it('never touches procurement, the confirm request fields or the photo', async () => {
    const before = {
      ...itemDoc(INK),
      procurement: { state: 'reported', requestId: 'reqAAAAAAAAAAAAAAAA1', reportedAt: ts(0) },
      pendingConfirm: true,
      confirmRequestId: 'confAAAAAAAAAAAAAAA1',
    };
    seed({
      update: [
        [updateRow(3, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'set', to: 9 } })],
      ],
    });
    store.docs.set(`${base}/items/${INK}`, before);
    await commitAndDrain();
    expect(itemDoc(INK)).toMatchObject({
      quantity: 9,
      procurement: before.procurement,
      pendingConfirm: true,
      confirmRequestId: 'confAAAAAAAAAAAAAAA1',
    });
  });

  it('stock below zero where the company refuses it: not imported', async () => {
    seed({
      quantityMode: 'add',
      update: [
        [updateRow(3, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'add', add: -9 } })],
      ],
    });
    await commitAndDrain();
    expect(itemDoc(INK)?.quantity).toBe(7);
    expect(rowsOf('update_0001')[0]?.result).toEqual({
      status: 'failed',
      problems: [{ code: 'ROW_NEGATIVE', reason: 'stock' }],
    });
  });
});

describe('unit costs (D-136)', () => {
  it('written through the cost path: the cost, a history entry, item.cost_changed (never the amount)', async () => {
    seed({ update: [[updateRow(3, INK, { version: 4, quantity: 7 }, { unitCostMinor: 1250 })]] });
    await commitAndDrain();
    expect(doc(`${base}/itemCosts/${INK}`)).toMatchObject({ unitCostMinor: 1250, version: 1 });
    expect(doc(`${base}/itemCosts/${INK}/costHistory/${itemCostHistoryId(1)}`)).toMatchObject({
      unitCostMinor: 1250,
      currency: 'CAD',
    });
    // With the import's job, so Activity can say "by import" (the owner's staging test).
    expect(audits('item.cost_changed')).toEqual([
      expect.objectContaining({ metadata: { name: 'Black ink', cost: 'added', jobId: JOB } }),
    ]);
  });

  it('a full history: the other changes apply, the cost stays, and the report says why', async () => {
    store.docs.set(`${base}/itemCosts/${INK}`, {
      unitCostMinor: 900,
      updatedAt: ts(0),
      updatedBy: 'alice',
      version: 500,
    });
    const full = [...store.docs.entries()];
    seed({
      update: [
        [
          updateRow(
            3,
            INK,
            { version: 4, quantity: 7 },
            { unitCostMinor: 1250, description: 'New' },
          ),
        ],
      ],
    });
    for (const [path, data] of full.filter(([p]) => p.includes('itemCosts')))
      store.docs.set(path, data);
    for (let i = 1; i <= ITEM_COST_HISTORY_MAX; i += 1) {
      store.docs.set(`${base}/itemCosts/${INK}/costHistory/${itemCostHistoryId(i)}`, {
        unitCostMinor: 900,
        currency: 'CAD',
        at: ts(0),
        by: 'alice',
      });
    }
    await commitAndDrain();
    expect(itemDoc(INK)?.description).toBe('New');
    expect(doc(`${base}/itemCosts/${INK}`)).toMatchObject({ unitCostMinor: 900 });
    expect(rowsOf('update_0001')[0]?.result).toEqual({
      status: 'applied',
      problems: [{ code: 'ROW_COST_HISTORY_FULL' }],
    });
    expect(audits('item.cost_changed')).toEqual([]);
  });
});

describe('idempotency: a retried or repeated task writes nothing twice', () => {
  it('the same task run again finds its documents committed and changes nothing', async () => {
    seed({
      create: [[newRow(2, 'Cyan ink', { quantity: { mode: 'set', to: 4 } })]],
      update: [
        [updateRow(3, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'set', to: 9 } })],
      ],
    });
    await commitImport(alice, input(), deps);
    const [first] = enqueued;
    await drain();
    const snapshot = new Map(store.docs);
    const writes = store.committed.length;
    await runImportChunk(first ?? { companyId: CID, jobId: JOB, n: 0, round: 0 }, deps);
    expect(store.docs).toEqual(snapshot);
    expect(store.committed.length).toBe(writes);
    expect(audits('item.imported')).toHaveLength(2);
  });

  it('a task that died after its first document: the rerun skips it and does the rest', async () => {
    seed({
      create: [[newRow(2, 'Cyan ink')], [newRow(52, 'Magenta ink')]],
    });
    await commitImport(alice, input(), deps);
    const task = enqueued.shift();
    let calls = 0;
    store.beforeCommit = () => {
      calls += 1;
      // The second document's transaction is cut off, as when the function stops mid-task (the
      // first transaction is the new-references step, which has nothing to do here).
      if (calls === 3) throw new Error('function stopped');
    };
    await expect(
      runImportChunk(task ?? { companyId: CID, jobId: JOB, n: 0, round: 0 }, deps),
    ).rejects.toThrow();
    store.beforeCommit = undefined;
    expect(newItemIds()).toHaveLength(1);
    await runImportChunk(task ?? { companyId: CID, jobId: JOB, n: 0, round: 0 }, deps);
    await drain();
    expect(
      newItemIds()
        .map((id) => itemDoc(id)?.name)
        .sort(),
    ).toEqual(['Cyan ink', 'Magenta ink']);
    expect(audits('item.imported')).toHaveLength(2);
    expect((doc(`${base}/meta/usage`) as { itemCount: number }).itemCount).toBe(4);
  });
});

describe('the second guards', () => {
  it('a document already marked committed is skipped even when the progress lags behind it', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')]] });
    await commitImport(alice, input(), deps);
    const path = `${job}/rows/create_0001`;
    store.docs.set(path, { ...(doc(path) as object), committed: true });
    await drain();
    expect(newItemIds()).toEqual([]);
    expect(jobDoc()).toMatchObject({ status: 'completed', progress: { nextDoc: 1 } });
  });
});

describe('the end of a commit (§7, §8, §9)', () => {
  it('completed: the lock freed, import.completed audited and one event, never per-item low stock', async () => {
    seed({
      create: [[newRow(2, 'Cyan ink', { minQuantity: 5, quantity: { mode: 'set', to: 0 } })]],
      update: [
        [updateRow(3, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'set', to: 2 } })],
      ],
    });
    await commitAndDrain();
    expect(jobDoc()).toMatchObject({ status: 'completed', progress: { applied: 2 } });
    expect(doc(`${base}/meta/importLock`)).toBeUndefined();
    expect(audits('import.completed')).toHaveLength(1);
    const events = paths(`${base}/events/`).map((p) => doc(p) as Record<string, unknown>);
    expect(events.map((e) => e['type'])).toEqual(['import.completed']);
    expect(events[0]).toMatchObject({
      payload: { jobId: JOB, created: 1, updated: 1, lowCount: 1, outCount: 1 },
    });
    expect(
      (events[0]?.['items'] as Array<{ itemName: string }>).map((i) => i.itemName).sort(),
    ).toEqual(['Black ink', 'Cyan ink']);
    // The same on the job, for the result screen (D-159 §9); nothing left out here.
    expect(jobDoc()['result']).toMatchObject({
      created: 1,
      updated: 1,
      changedMeanwhile: 0,
      notImported: 0,
      lowCount: 1,
      outCount: 1,
      notApplied: [],
    });
    expect(
      (jobDoc()['result'] as { items: Array<{ itemName: string }> }).items
        .map((i) => i.itemName)
        .sort(),
    ).toEqual(['Black ink', 'Cyan ink']);
  });

  it('finishing again (a retried last task) writes no second event or audit entry', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')]] });
    await commitImport(alice, input(), deps);
    const [task] = enqueued;
    await drain();
    await runImportChunk(task ?? { companyId: CID, jobId: JOB, n: 0, round: 0 }, deps);
    expect(paths(`${base}/events/`)).toHaveLength(1);
    expect(audits('import.completed')).toHaveLength(1);
  });

  it('the result lists the first 20 rows not applied, in file order, with a label and why', async () => {
    const ids = Array.from({ length: 21 }, (_, i) => `itemDup${String(i).padStart(13, 'A')}`);
    seed(
      {
        create: [[newRow(2, 'Cyan ink', { sku: 'INK-CY' })]],
        update: [
          ids.map((id, i) =>
            updateRow(
              10 + i,
              id,
              { version: 4, quantity: 7 },
              { quantity: { mode: 'set', to: 9 } },
            ),
          ),
        ],
        problem: 3,
      },
      { itemCount: 23 },
    );
    // Every item moved on since the preview (its stock), and INK-CY was taken meanwhile.
    for (const [i, id] of ids.entries()) {
      store.docs.set(`${base}/items/${id}`, item(`Item ${String(i)}`, { quantity: 1 }));
    }
    store.docs.set(`${base}/uniq/${guardId('sku', 'INK-CY')}`, {
      kind: 'sku',
      refId: INK,
      createdAt: ts(0),
    });
    await commitAndDrain();
    const result = jobDoc()['result'] as {
      changedMeanwhile: number;
      notImported: number;
      notApplied: Array<{ rowNo: number; label?: string; status: string; problem?: object }>;
    };
    expect(result.changedMeanwhile).toBe(21);
    // Not imported at the commit (1) and the preview's problem rows (3), as import.completed says.
    expect(result.notImported).toBe(4);
    expect(result.notApplied).toHaveLength(20);
    expect(result.notApplied[0]).toEqual({
      rowNo: 2,
      label: 'Cyan ink',
      status: 'failed',
      problem: { code: 'ROW_SKU_TAKEN', column: 'SKU', value: 'INK-CY' },
    });
    expect(result.notApplied[1]).toEqual({
      rowNo: 10,
      label: ids[0],
      status: 'conflict',
      problem: { code: 'ROW_STOCK_CHANGED' },
    });
    expect(result.notApplied.at(-1)?.rowNo).toBe(28);
  });

  it('with preview problems or commit-time ones it ends completed_with_errors', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')]], problem: 3 });
    await commitAndDrain();
    expect(jobDoc()['status']).toBe('completed_with_errors');
  });
});

describe('pause and resume (§7, §17 Q13)', () => {
  it('a company turning read-only pauses the commit; what was written stays', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')], [newRow(52, 'Magenta ink')]] });
    await commitImport(alice, input(), deps);
    const task = enqueued.shift();
    let calls = 0;
    store.beforeCommit = () => {
      calls += 1;
      // After the first document: the trial ends, and the second document's transaction, which
      // read the billing document, runs again (as Firestore retries it). (Transaction 1 is the
      // new-references step.)
      if (calls === 3) {
        store.docs.set(`${base}/billing/subscription`, {
          ...doc(`${base}/billing/subscription`),
          status: 'trial_expired',
          trialEndsAt: ts(START - 1000),
        });
        throw aborted();
      }
    };
    await runImportChunk(task ?? { companyId: CID, jobId: JOB, n: 0, round: 0 }, deps);
    store.beforeCommit = undefined;
    expect(jobDoc()).toMatchObject({
      status: 'paused',
      progress: { nextDoc: 1, pausedReason: 'read_only' },
    });
    expect(newItemIds()).toHaveLength(1);
    expect(audits('import.paused')).toHaveLength(1);
    expect(doc(`${base}/meta/importLock`)).toMatchObject({ jobId: JOB });
    expect(enqueued).toEqual([]);
  });

  it('the committer demoted: paused; another manager resumes from the last finished document', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')], [newRow(52, 'Magenta ink')]] });
    await commitImport(alice, input(), deps);
    store.docs.set(`${base}/members/alice`, { ...doc(`${base}/members/alice`), role: 'employee' });
    await drain();
    expect(jobDoc()).toMatchObject({ status: 'paused', progress: { pausedReason: 'committer' } });
    expect(newItemIds()).toEqual([]);

    const state = await resumeImport(carol, input(), deps);
    expect(state.status).toBe('committing');
    expect(jobDoc()).toMatchObject({ committedBy: 'carol', resumedBy: 'carol', commitRound: 1 });
    // A resume is audited (D-159 §9): it changes who the commit runs as.
    const resumed = audits('import.resumed');
    expect(resumed).toHaveLength(1);
    expect(resumed[0]).toMatchObject({
      actorUid: 'carol',
      targetId: JOB,
      metadata: { jobId: JOB, reason: 'committer', applied: 0, conflicts: 0, failed: 0 },
    });
    expect(enqueued).toEqual([{ companyId: CID, jobId: JOB, n: 0, round: 1 }]);
    await drain();
    expect(jobDoc()['status']).toBe('completed');
    expect(newItemIds().map((id) => itemDoc(id)?.createdBy)).toEqual(['carol', 'carol']);
  });

  it('an edit made during the pause becomes Changed meanwhile when it resumes', async () => {
    seed({
      update: [
        [updateRow(3, INK, { version: 4, quantity: 7 }, { quantity: { mode: 'set', to: 9 } })],
      ],
    });
    await commitImport(alice, input(), deps);
    store.docs.set(job, {
      ...jobDoc(),
      status: 'paused',
      progress: { ...(jobDoc()['progress'] as object), pausedReason: 'retries' },
    });
    enqueued.length = 0;
    store.docs.set(`${base}/items/${INK}`, { ...itemDoc(INK), quantity: 1, lowStock: true });
    await resumeImport(carol, input(), deps);
    await drain();
    expect(itemDoc(INK)?.quantity).toBe(1);
    expect(rowsOf('update_0001')[0]?.result?.status).toBe('conflict');
  });

  it('a stale chain stops: only the latest round writes', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')]] });
    await commitImport(alice, input(), deps);
    const old = enqueued.shift();
    nowMs += IMPORT_COMMIT_STALL_MS + 1;
    await resumeImport(carol, input(), deps);
    await runImportChunk(old ?? { companyId: CID, jobId: JOB, n: 0, round: 0 }, deps);
    expect(newItemIds()).toEqual([]);
    await drain();
    expect(newItemIds().map((id) => itemDoc(id)?.createdBy)).toEqual(['carol']);
  });

  it('resume: refused while a commit is moving, allowed after 15 minutes without progress', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')]] });
    await commitImport(alice, input(), deps);
    await expectCode(resumeImport(carol, input(), deps), 'IMPORT_NOT_READY');
    nowMs += IMPORT_COMMIT_STALL_MS + 1;
    expect((await resumeImport(carol, input(), deps)).status).toBe('committing');
    await expectCode(resumeImport(bob, input(), deps), 'PERMISSION_DENIED');
    // A stalled commit's resume says so; a refused one writes nothing.
    expect(audits('import.resumed').map((e) => e.metadata['reason'])).toEqual(['stalled']);
  });
});

describe('cancelling a running commit (§7, owner, D-153)', () => {
  it('stops the next documents, keeps what is written, frees the lock and says how far it got', async () => {
    seed({ create: [[newRow(2, 'Cyan ink')], [newRow(52, 'Magenta ink')]] });
    await commitImport(alice, input(), deps);
    const task = enqueued.shift();
    let calls = 0;
    store.beforeCommit = () => {
      calls += 1;
      // Cancelled while the second document's transaction runs: it reads the job, so it runs again.
      // (Transaction 1 is the new-references step.)
      if (calls === 3) {
        store.docs.set(job, { ...jobDoc(), status: 'cancelled' });
        throw aborted();
      }
    };
    await runImportChunk(task ?? { companyId: CID, jobId: JOB, n: 0, round: 0 }, deps);
    store.beforeCommit = undefined;
    expect(newItemIds()).toHaveLength(1);

    seed({ create: [[newRow(2, 'Cyan ink')], [newRow(52, 'Magenta ink')]] });
    await commitImport(alice, input(), deps);
    await runImportChunk({ companyId: CID, jobId: JOB, n: 0, round: 0 }, { ...deps, chunkDocs: 1 });
    const state = await cancelImport(alice, input(), deps);
    expect(state).toMatchObject({ status: 'cancelled', progress: { nextDoc: 1, applied: 1 } });
    expect(doc(`${base}/meta/importLock`)).toBeUndefined();
    expect(audits('import.cancelled')[0]?.metadata).toMatchObject({ applied: 1 });
    await drain();
    expect(newItemIds()).toHaveLength(1);
    expect(jobDoc()['status']).toBe('cancelled');
  });
});

describe('cost of a commit', () => {
  it('5,000 rows (100 documents): reads and writes per row, measured', async () => {
    const create = Array.from({ length: 50 }, (_, d) =>
      Array.from({ length: 50 }, (_, r) =>
        newRow(2 + d * 50 + r, `New ${String(d * 50 + r)}`, {
          sku: `N-${String(d * 50 + r)}`,
          quantity: { mode: 'set', to: 3 },
        }),
      ),
    );
    const ids = Array.from({ length: 2500 }, (_, i) => `item${String(i).padStart(16, '0')}`);
    const update = Array.from({ length: 50 }, (_, d) =>
      Array.from({ length: 50 }, (_, r) =>
        updateRow(
          5000 + d * 50 + r,
          ids[d * 50 + r] ?? '',
          { version: 1, quantity: 4 },
          {
            description: 'Updated',
            quantity: { mode: 'set', to: 6 },
          },
        ),
      ),
    );
    seed({ create, update }, { maxItems: 10_000, itemCount: 2 });
    for (const id of ids) {
      store.docs.set(`${base}/items/${id}`, item(id, { quantity: 4, version: 1 }));
    }
    store.billedReads = 0;
    const writesBefore = store.committed.length;
    await commitAndDrain();
    expect(jobDoc()).toMatchObject({ status: 'completed', progress: { applied: 5000 } });
    const reads = store.billedReads;
    const writes = store.committed.length - writesBefore;
    // Recorded in the slice's report and DATABASE_SCHEMA §7 (D-153).
    console.log(`commit cost, 5,000 rows: ${String(reads)} reads, ${String(writes)} writes`);
    expect(reads / 5000).toBeLessThan(3);
    expect(writes / 5000).toBeLessThan(4);
  });
});
