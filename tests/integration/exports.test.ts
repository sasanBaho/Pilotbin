import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  auditEntryDocSchema,
  customFieldDocSchema,
  EXPORT_HISTORY_MAX_ROWS,
  exportDataResultSchema,
  suggestMapping,
  type ExportDataResult,
  type FieldWithId,
} from '@pilotbin/shared';
import { collection, doc, getDocs, Timestamp, updateDoc, writeBatch } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { readImportSheet } from '../../functions/src/features/imports/reader';
import {
  asAdmin,
  COMPANY_A,
  COMPANY_B,
  createActors,
  seedSubscription,
  seedTenants,
  type Actors,
} from '../support/actors';
import { clearAuth, type TestUser } from '../support/auth-emulator';
import { call, type CallResult } from '../support/callables';
import { seedConfig, TEST_RATE_LIMITS } from '../support/config';
import { assertProjectIsDemo, emulators, PROJECT_ID, readRepoFile } from '../support/emulators';
import { clearAllStorage } from '../support/storage';

/**
 * exportData over the wire (D-173): the real callable, with the standard battery (TEST_STRATEGY
 * §5), every access mode it must still work in, the cap on stock history, the audit entry, and the
 * round trip: the exported Items sheet goes back through Import and every row is Unchanged.
 */
let env: RulesTestEnvironment;
let actors: Actors;

const A = `companies/${COMPANY_A}`;
const BUCKET = `${PROJECT_ID}.appspot.com`;
const STORAGE = `http://${emulators.storage.host}:${String(emulators.storage.port)}`;
const CAPS = { fileBytes: 10 * 1024 * 1024, rows: 5_000 };
const codeOf = (res: CallResult) => res.body.error?.message;

beforeAll(async () => {
  assertProjectIsDemo();
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { ...emulators.firestore, rules: readRepoFile('firebase/firestore.rules') },
    storage: { ...emulators.storage, rules: readRepoFile('firebase/storage.rules') },
  });
  await clearAuth();
  actors = await createActors();
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await clearAllStorage(env);
  await seedConfig(env);
  await seedTenants(env, actors);
  await seedSubscription(env, COMPANY_A);
  await seedSubscription(env, COMPANY_B);
});

const exportInput = (overrides: Record<string, unknown> = {}, cid = COMPANY_A) => ({
  companyId: cid,
  requestId: crypto.randomUUID(),
  history: 'none',
  includeArchived: false,
  ...overrides,
});
const asAlice = (name: string, data: Record<string, unknown>) =>
  call(
    name,
    { companyId: COMPANY_A, requestId: crypto.randomUUID(), ...data },
    actors.alice.idToken,
  );

async function exported(user: TestUser = actors.alice, overrides = {}): Promise<ExportDataResult> {
  const res = await call('exportData', exportInput(overrides), user.idToken);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return exportDataResultSchema.parse(res.body.result);
}
const bytesOf = (result: ExportDataResult) => Buffer.from(result.contentBase64, 'base64');

async function audits() {
  let entries: unknown[] = [];
  await asAdmin(env, async (db) => {
    entries = (await getDocs(collection(db, `${A}/auditLog`))).docs.map((d) => d.data());
  });
  return entries
    .map((e) => auditEntryDocSchema.parse(e))
    .filter((e) => e.action === 'export.created');
}

async function counters(): Promise<number> {
  let n = 0;
  await asAdmin(env, async (db) => {
    n = (await getDocs(collection(db, 'rateLimits'))).docs.filter((d) =>
      d.id.startsWith('exportsPerHourPerUser'),
    ).length;
  });
  return n;
}

const idOf = (res: CallResult) => {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.result as { id: string }).id;
};

/** A small catalogue made through the real callables: references, fields, costs, stock. */
async function catalogue() {
  const category = idOf(
    await asAlice('createReferenceEntry', { entry: { kind: 'category', name: 'Inks' } }),
  );
  const supplier = idOf(
    await asAlice('createReferenceEntry', { entry: { kind: 'supplier', name: 'Acme' } }),
  );
  const location = idOf(
    await asAlice('createReferenceEntry', { entry: { kind: 'location', name: 'Shelf A' } }),
  );
  const colour = idOf(
    await asAlice('createCustomField', {
      field: {
        label: 'Colour',
        type: 'select',
        required: false,
        options: [
          { id: 'blackAAA', label: 'Black', status: 'active' },
          { id: 'goldAAAA', label: 'Gold', status: 'active' },
        ],
      },
    }),
  );
  const width = idOf(
    await asAlice('createCustomField', {
      field: { label: 'Width', type: 'number', required: false },
    }),
  );
  const since = idOf(
    await asAlice('createCustomField', {
      field: { label: 'Since', type: 'date', required: false },
    }),
  );
  const sealed = idOf(
    await asAlice('createCustomField', {
      field: { label: 'Sealed', type: 'boolean', required: false },
    }),
  );
  const item = (overrides: Record<string, unknown>) =>
    asAlice('createItem', {
      item: {
        categoryId: null,
        supplierId: null,
        locationId: null,
        unit: { label: 'each' },
        precision: 0,
        quantity: 0,
        minQuantity: null,
        custom: {},
        ...overrides,
      },
    });
  const ink = idOf(
    await item({
      name: 'Black ink',
      sku: 'INK-BK',
      description: 'Two\nlines, & a "quote"',
      orderLink: 'https://example.com/ink',
      categoryId: category,
      supplierId: supplier,
      locationId: location,
      quantity: 12,
      minQuantity: 4,
      unitCost: 1250,
      custom: {
        [colour]: 'blackAAA',
        [width]: 30,
        [since]: { date: Date.UTC(2026, 0, 2) },
        [sealed]: true,
      },
    }),
  );
  // Text that starts like a formula, a decimal unit, no SKU (matched by name).
  const foil = idOf(
    await item({
      name: '=Gold foil',
      unit: { label: 'kg' },
      precision: 3,
      quantity: 2.5,
      custom: { [colour]: 'goldAAAA' },
    }),
  );
  const old = idOf(await item({ name: 'Old toner', sku: 'TN-OLD', quantity: 1 }));
  const archived = await call(
    'archiveItem',
    { companyId: COMPANY_A, id: old },
    actors.alice.idToken,
  );
  expect(archived.status, JSON.stringify(archived.body)).toBe(200);
  return { ink, foil, old };
}

describe('exportData (D-173)', () => {
  it('a manager gets the workbook: the items, their costs, references and fields', async () => {
    await catalogue();
    const result = await exported();
    expect(result.fileName).toMatch(/^Pilotbin-.+-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(result.itemRows).toBe(2);
    const sheet = await readImportSheet(bytesOf(result), { kind: 'xlsx', caps: CAPS });
    expect(sheet.sheetName).toBe('Items');
    const [header, foil, ink] = sheet.rows.map((r) => r.cells);
    expect(header).toEqual([
      'Name',
      'SKU',
      'Quantity',
      'Unit',
      'Decimals',
      'Min quantity',
      'Unit cost',
      'Description',
      'Order link',
      'Category',
      'Supplier',
      'Location',
      'Colour',
      'Width',
      'Since',
      'Sealed',
      'Low stock',
      'Last stock change',
    ]);
    expect(ink?.slice(0, 17)).toEqual([
      'Black ink',
      'INK-BK',
      12,
      'each',
      0,
      4,
      12.5,
      'Two\nlines, & a "quote"',
      'https://example.com/ink',
      'Inks',
      'Acme',
      'Shelf A',
      'Black',
      30,
      { date: '2026-01-02' },
      'Yes',
      'No',
    ]);
    // The formula-like name comes back as it is: text, not a formula, no apostrophe added.
    expect(foil?.slice(0, 5)).toEqual(['=Gold foil', null, 2.5, 'kg', 3]);
  });

  it("only the caller's company: B's items never reach A's file (S-1)", async () => {
    const made = await call(
      'createItem',
      {
        companyId: COMPANY_B,
        requestId: crypto.randomUUID(),
        item: {
          name: 'B only',
          categoryId: null,
          supplierId: null,
          locationId: null,
          unit: { label: 'each' },
          precision: 0,
          quantity: 1,
          minQuantity: null,
          custom: {},
        },
      },
      actors.carol.idToken,
    );
    expect(made.status).toBe(200);
    const names = async (result: ExportDataResult) =>
      (await readImportSheet(bytesOf(result), { kind: 'xlsx', caps: CAPS })).rows
        .slice(1)
        .map((r) => r.cells[0]);
    expect(await names(await exported(actors.alice, { history: 'all' }))).toEqual([]);
    const carol = await call(
      'exportData',
      exportInput({ history: 'all' }, COMPANY_B),
      actors.carol.idToken,
    );
    expect(await names(exportDataResultSchema.parse(carol.body.result))).toEqual(['B only']);
  });

  it('archived items only when asked', async () => {
    await catalogue();
    const result = await exported(actors.alice, { includeArchived: true });
    expect(result.itemRows).toBe(3);
    const sheet = await readImportSheet(bytesOf(result), { kind: 'xlsx', caps: CAPS });
    expect(sheet.rows[0]?.cells).toContain('Status');
  });

  it('with history: a second sheet of every change in the period, notes included', async () => {
    const { ink } = await catalogue();
    const adjust = await asAlice('adjustStock', {
      itemId: ink,
      mode: 'delta',
      delta: -2,
      note: 'Used on job 12',
    });
    expect(adjust.status, JSON.stringify(adjust.body)).toBe(200);
    const result = await exported(actors.alice, { history: '30d' });
    // Three starting quantities and the adjustment.
    expect(result.historyRows).toBe(4);
    const history = await readImportSheet(bytesOf(result), {
      kind: 'xlsx',
      caps: CAPS,
      sheetName: 'Stock history',
    });
    expect(history.rows[0]?.cells).toEqual([
      'Date and time',
      'Item',
      'SKU',
      'Change',
      'Before',
      'After',
      'Unit',
      'Type',
      'Note',
      'By',
    ]);
    const used = history.rows.map((r) => r.cells).find((cells) => cells[8] === 'Used on job 12');
    expect(used?.slice(1, 8)).toEqual(['Black ink', 'INK-BK', -2, 12, 10, 'each', 'Update']);
    expect(used?.[9]).toBe('Alice Manager');
  });

  it('audits the export with its counts, never any values', async () => {
    await catalogue();
    const result = await exported(actors.alice, { history: '12m' });
    const [entry] = await audits();
    expect(entry).toMatchObject({
      actorUid: actors.alice.uid,
      targetType: 'company',
      targetId: COMPANY_A,
      summary: 'Exported 2 items and 3 stock changes to Excel',
      metadata: {
        history: '12m',
        includeArchived: false,
        itemRows: 2,
        historyRows: 3,
        bytes: bytesOf(result).length,
      },
    });
  });

  it('a period over 70,000 changes is refused with the count; nothing counted or audited', async () => {
    // 70,001 movements written straight into Firestore (rules off), in batches.
    await asAdmin(env, async (db) => {
      const at = Timestamp.fromMillis(Date.now() - 60_000);
      for (let start = 0; start <= EXPORT_HISTORY_MAX_ROWS; start += 500) {
        const batch = writeBatch(db);
        for (let i = start; i < Math.min(start + 500, EXPORT_HISTORY_MAX_ROWS + 1); i += 1) {
          batch.set(doc(db, `${A}/stockMovements/m${String(i)}`), { createdAt: at, n: i });
        }
        await batch.commit();
      }
    });
    const res = await call('exportData', exportInput({ history: '30d' }), actors.alice.idToken);
    expect(codeOf(res)).toBe('EXPORT_HISTORY_TOO_LARGE');
    expect(res.body.error?.details).toEqual({ historyRows: EXPORT_HISTORY_MAX_ROWS + 1 });
    expect(await counters()).toBe(0);
    expect(await audits()).toEqual([]);
  }, 300_000);

  it('the round trip: the Items sheet goes back through Import with every row Unchanged', async () => {
    await catalogue();
    const book = bytesOf(await exported());
    const job = await call(
      'createImportJob',
      {
        companyId: COMPANY_A,
        requestId: crypto.randomUUID(),
        fileName: 'export.xlsx',
        sizeBytes: book.length,
        kind: 'xlsx',
      },
      actors.alice.idToken,
    );
    expect(job.status, JSON.stringify(job.body)).toBe(200);
    const made = job.body.result as {
      jobId: string;
      upload: { path: string; contentType: string };
    };
    const upload = await fetch(
      `${STORAGE}/v0/b/${BUCKET}/o?name=${encodeURIComponent(made.upload.path)}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${actors.alice.idToken}`,
          'Content-Type': made.upload.contentType,
        },
        body: book,
      },
    );
    expect(upload.status).toBe(200);
    const parsed = await asAlice('startParse', { jobId: made.jobId });
    expect(parsed.body.result).toMatchObject({ status: 'needs_mapping' });

    // The mapping Import's Columns step suggests for this file, with no change.
    let fields: FieldWithId[] = [];
    await asAdmin(env, async (db) => {
      fields = (await getDocs(collection(db, `${A}/customFields`))).docs.map((d) => ({
        id: d.id,
        field: customFieldDocSchema.parse(d.data()),
      }));
    });
    const sheet = await readImportSheet(book, { kind: 'xlsx', caps: CAPS });
    const { mapping } = suggestMapping({ headers: sheet.rows[0]?.cells ?? [], fields });
    expect(Object.keys(mapping).sort()).toEqual(
      [
        'name',
        'sku',
        'quantity',
        'unit',
        'decimals',
        'minQuantity',
        'unitCost',
        'description',
        'orderLink',
        'category',
        'supplier',
        'location',
        ...fields.map((f) => `custom:${f.id}`),
      ].sort(),
    );
    const preview = await asAlice('runPreview', {
      jobId: made.jobId,
      config: {
        sheetName: 'Items',
        headerRow: 1,
        mapping,
        matchKey: 'sku',
        existing: 'update',
        createNew: false,
        quantityMode: 'set',
        decimalSeparator: '.',
        unknownRefs: 'error',
      },
    });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect((preview.body.result as { summary: object }).summary).toMatchObject({
      new: 0,
      updated: 0,
      unchanged: 2,
      problem: 0,
      quantityChanges: 0,
    });
  });
});

describe('exportData works whatever the access mode (class export, D-018, U-006)', () => {
  it.each([
    [
      'read-only (trial ended)',
      { status: 'trial_expired', trialEndsAt: Timestamp.fromMillis(Date.now() - 1000) },
    ],
    ['blocked (suspended)', { status: 'suspended' }],
  ])('%s: still exports', async (_label, subscription) => {
    await seedSubscription(env, COMPANY_A, subscription);
    expect((await exported()).itemRows).toBe(0);
  });

  it('deactivated: still exports', async () => {
    await asAdmin(env, (db) => updateDoc(doc(db, A), { status: 'deactivated' }));
    expect((await exported()).itemRows).toBe(0);
  });
});

/** The standard battery (TEST_STRATEGY §5). */
describe('exportData: the battery', () => {
  it('unauthenticated', async () => {
    expect(codeOf(await call('exportData', exportInput()))).toBe('UNAUTHENTICATED');
  });

  it('not a member (Dave), a removed member (Eve), a manager of B (Carol): denied', async () => {
    for (const user of [actors.dave, actors.eve, actors.carol]) {
      expect(codeOf(await call('exportData', exportInput(), user.idToken))).toBe(
        'PERMISSION_DENIED',
      );
    }
  });

  it('an employee (Bob): denied, whatever the switches; nothing counted or audited', async () => {
    await asAdmin(env, (db) => updateDoc(doc(db, A), { 'settings.employees.seeItemCosts': true }));
    expect(codeOf(await call('exportData', exportInput(), actors.bob.idToken))).toBe(
      'PERMISSION_DENIED',
    );
    expect(await counters()).toBe(0);
    expect(await audits()).toEqual([]);
  });

  it('forged claims (Mallory) give nothing', async () => {
    expect(codeOf(await call('exportData', exportInput(), actors.mallory.idToken))).toBe(
      'PERMISSION_DENIED',
    );
  });

  it('invalid input: an unknown key, a missing one, a period that does not exist', async () => {
    const id = actors.alice.idToken;
    expect(codeOf(await call('exportData', { ...exportInput(), format: 'csv' }, id))).toBe(
      'INVALID_INPUT',
    );
    const missing: Record<string, unknown> = exportInput();
    delete missing['includeArchived'];
    expect(codeOf(await call('exportData', missing, id))).toBe('INVALID_INPUT');
    expect(codeOf(await call('exportData', exportInput({ history: '2y' }), id))).toBe(
      'INVALID_INPUT',
    );
  });

  it('rate limited: the second export in the hour when the limit is 1', async () => {
    await seedConfig(env, {
      config: { rateLimits: { ...TEST_RATE_LIMITS, exportsPerHourPerUser: 1 } },
    });
    await exported();
    const second = await call('exportData', exportInput(), actors.alice.idToken);
    expect(codeOf(second)).toBe('RATE_LIMITED');
    const details = second.body.error?.details as { retryAfterSeconds?: unknown } | undefined;
    expect(typeof details?.retryAfterSeconds).toBe('number');
  });

  it('fails closed without its rate limit', async () => {
    const rest: Record<string, number> = { ...TEST_RATE_LIMITS };
    delete rest['exportsPerHourPerUser'];
    await seedConfig(env, { config: { rateLimits: rest } });
    expect(codeOf(await call('exportData', exportInput(), actors.alice.idToken))).toBe('INTERNAL');
    expect(await audits()).toEqual([]);
  });
});
