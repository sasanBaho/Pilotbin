import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** The preview (D-133 §6; D-144) against the in-memory Firestore, files and lookups. */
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
  IMPORT_PREVIEW_STALE_MS,
  IMPORT_REPORT_MAX_BYTES,
  importProblemsPath,
  importSourcePath,
  nameKey,
  runPreviewInputSchema,
  type Clock,
  type ImportConfig,
  type ImportPreviewRow,
  type ImportRowsDoc,
  type ItemDoc,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import { writeAudit } from '../../../core/audit';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { inspectImportFile, readImportSheet } from '../reader';
import { sheetXml, xlsxFile, type CellSpec } from '../reader/fixtures.testkit';
import type { ImportFiles } from '../repo/import-files';
import type { PreviewReads } from '../repo/preview-reads';
import type { RowDocStore } from '../repo/row-docs';
import { cancelImport, createImportJob, startParse } from './import-jobs';
import { downloadImportReport, runPreview, type PreviewDeps } from './preview';

const CID = '0123456789abcdef0123456789abcdef';
const base = `companies/${CID}`;
const START = Date.parse('2026-11-02T12:00:00Z');
const ts = (ms: number) => Timestamp.fromMillis(ms);
const context = (uid: string, role: 'manager' | 'employee') =>
  ({
    companyId: CID,
    uid,
    role,
    capability: 'import_data',
    displayName: uid === 'bob' ? 'Bob Employee' : 'Alice Manager',
  }) as unknown as CompanyContext;
const alice = context('alice', 'manager');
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

/** Items by ID, as the lookups see them; `reads` counts documents read, as Firestore bills. */
const items = new Map<string, ItemDoc>();
const costs = new Map<string, number>();
const references = {
  category: [] as Array<{ id: string; name: string; status: 'active' | 'archived' }>,
  supplier: [{ id: 'supplierAAAAAAAAAAA1', name: 'Acme', status: 'active' as const }],
  location: [] as Array<{ id: string; name: string; status: 'active' | 'archived' }>,
};
const reads = { queries: 0, docs: 0 };
const IN_MAX = 30;
const fakeReads: PreviewReads = {
  company: () => {
    reads.docs += 1;
    return Promise.resolve({
      units: [
        { label: 'each', precision: 0 },
        { label: 'box', precision: 0 },
      ],
      allowNegativeStock: false,
    });
  },
  fields: () => {
    reads.queries += 1;
    reads.docs += 1; // an empty result is billed as one read
    return Promise.resolve([]);
  },
  items: (_context, field, keys) => {
    const unique = [...new Set(keys)];
    const found = [...items.entries()]
      .filter(([, item]) => unique.includes(item[field] ?? ''))
      .map(([id, item]) => ({ id, item }));
    const queries = Math.ceil(unique.length / IN_MAX);
    reads.queries += queries;
    reads.docs += Math.max(queries, found.length);
    return Promise.resolve(found);
  },
  costs: (_context, ids) => {
    reads.docs += ids.length;
    return Promise.resolve(
      new Map(ids.flatMap((id) => (costs.has(id) ? [[id, costs.get(id) ?? 0]] : []))),
    );
  },
  references: (_context, kind, keys) => {
    const unique = [...new Set(keys)];
    const found = references[kind].filter((ref) => unique.includes(nameKey(ref.name)));
    const queries = Math.ceil(unique.length / IN_MAX);
    reads.queries += queries;
    reads.docs += Math.max(queries, found.length);
    return Promise.resolve(found);
  },
  referenceCount: (_context, kind) => {
    reads.docs += 1;
    return Promise.resolve(references[kind].length);
  },
};
const rowWrites = { set: 0, deleted: 0 };
const fakeRowDocs: RowDocStore = {
  replace: (_context, jobId, docs) => {
    const prefix = `${base}/importJobs/${jobId}/rows/`;
    const keep = new Set(docs.map((d) => d.id));
    for (const path of [...store.docs.keys()]) {
      const id = path.slice(prefix.length);
      if (path.startsWith(prefix) && !id.startsWith('sheet_') && !keep.has(id)) {
        store.docs.delete(path);
        rowWrites.deleted += 1;
      }
    }
    for (const doc of docs) {
      store.docs.set(`${prefix}${doc.id}`, doc.data);
      rowWrites.set += 1;
    }
    return Promise.resolve();
  },
};
const deps = (): PreviewDeps => ({
  clock,
  files: fakeFiles,
  inspect: inspectImportFile,
  writeAudit,
  reads: fakeReads,
  rowDocs: fakeRowDocs,
  readSheet: readImportSheet,
});
let requests = 0;
const nextReq = () => `10000000-0000-4000-8000-${String((requests += 1)).padStart(12, '0')}`;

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

function seed({
  previewLimit = 30,
  maxItems = 500,
  itemCount = 2,
}: { previewLimit?: number | null; maxItems?: number; itemCount?: number } = {}) {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
  files.clear();
  items.clear();
  costs.clear();
  reads.queries = 0;
  reads.docs = 0;
  rowWrites.set = 0;
  rowWrites.deleted = 0;
  nowMs = START;
  for (const [uid, role] of [
    ['alice', 'manager'],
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
    activeMemberCount: 2,
    pendingInviteCount: 0,
    itemCount,
    storageBytes: 0,
  });
  store.docs.set('plans/trial', {
    name: 'Trial',
    active: true,
    sortOrder: 0,
    limits: {
      maxItems,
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
  const rateLimits: Record<string, number> = {
    writesPerMinutePerUser: 60,
    companyCreationsPerHourPerUser: 5,
    invitesPerDayPerCompany: 20,
    createImportJobPerHourPerUser: 100,
    downloadImportReportPerHourPerUser: 30,
  };
  if (previewLimit !== null) rateLimits['runPreviewPerHourPerUser'] = previewLimit;
  store.docs.set('platformConfig/global', {
    trialDays: 30,
    repeatTrialDays: 0,
    maxCompaniesPerUser: 5,
    rateLimits,
    inviteExpiryDays: 7,
    recentSignInMinutes: 5,
    trialBannerDays: 7,
    defaultUnits: [{ label: 'box', precision: 0 }],
    defaultTimezone: 'America/Toronto',
    updatedAt: ts(0),
    updatedBy: 'test',
  });
  items.set('itemInkAAAAAAAAAAAA1', item('Black ink', { sku: 'INK-BK', quantity: 7 }));
  items.set('itemTonerAAAAAAAAAA1', item('Old toner', { sku: 'TON-1', status: 'archived' }));
  costs.set('itemInkAAAAAAAAAAAA1', 1250);
}

const HEADERS: CellSpec[] = ['Name', 'SKU', 'Qty', 'Unit', 'Cost', 'Supplier', 'Description'];
const MAPPING = { name: 0, sku: 1, quantity: 2, unit: 3, unitCost: 4, supplier: 5, description: 6 };

/** A job at the Columns step (needs_mapping), with these data rows under the headers. */
async function jobWith(rows: CellSpec[][], headers: CellSpec[] = HEADERS): Promise<string> {
  const bytes = xlsxFile({ sheets: [{ name: 'Inks', xml: sheetXml([headers, ...rows]) }] });
  const made = await createImportJob(
    alice,
    {
      companyId: CID,
      requestId: nextReq(),
      fileName: 'stock.xlsx',
      sizeBytes: bytes.length,
      kind: 'xlsx',
    } as never,
    deps(),
  );
  files.set(importSourcePath(CID, made.jobId), bytes);
  await startParse(alice, { companyId: CID, jobId: made.jobId, requestId: nextReq() }, deps());
  return made.jobId;
}

const CONFIG: ImportConfig = {
  sheetName: 'Inks',
  headerRow: 1,
  mapping: MAPPING,
  matchKey: 'sku',
  existing: 'update',
  createNew: true,
  quantityMode: 'set',
  decimalSeparator: '.',
  unknownRefs: 'create',
};
const preview = (
  jobId: string,
  config: Partial<ImportConfig> = {},
  requestId = nextReq(),
  who = alice,
) =>
  runPreview(who, { companyId: CID, jobId, requestId, config: { ...CONFIG, ...config } }, deps());

const job = (id: string) => store.docs.get(`${base}/importJobs/${id}`) as Record<string, unknown>;
const rowDoc = (jobId: string, id: string) =>
  store.docs.get(`${base}/importJobs/${jobId}/rows/${id}`) as ImportRowsDoc | undefined;
const rowsOf = (jobId: string, prefix: string): ImportPreviewRow[] =>
  [...store.docs.entries()]
    .filter(([path]) => path.startsWith(`${base}/importJobs/${jobId}/rows/${prefix}_`))
    .flatMap(([, data]) => (data as ImportRowsDoc).rows);
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  throw new Error('expected a refusal');
};

beforeEach(() => {
  seed();
});

describe('runPreview (§6)', () => {
  it('classifies every row and stores row documents, the summary and the config; no item is written', async () => {
    const jobId = await jobWith([
      ['Cyan ink', 'INK-CY', 4, 'box', '3.10', 'Northwind', 'New colour'],
      ['Black ink', 'INK-BK', 9, 'box', '12.75', 'Acme', null],
      ['Old toner', 'TON-1', 1, 'box', null, null, null],
    ]);
    const before = JSON.stringify([...items.entries()]);
    const result = await preview(jobId);
    expect(result).toMatchObject({
      jobId,
      status: 'preview_ready',
      summary: {
        new: 1,
        updated: 1,
        unchanged: 0,
        problem: 1,
        newReferences: { supplier: ['Northwind'], category: [], location: [] },
        docs: { new: 1, updated: 1, unchanged: 0, problem: 1 },
        rowsRead: 3,
        planRoom: 498,
        reportRows: 1,
        reportTruncated: false,
      },
    });
    expect(job(jobId)).toMatchObject({ status: 'preview_ready', config: CONFIG });
    expect(JSON.stringify([...items.entries()])).toBe(before);
    // Nothing of the company's but the job, its rows, the lock and the rate counter is written.
    const written = store.committed.map((c) => c.path).filter((p) => !p.startsWith('rateLimits/'));
    expect(
      written.every(
        (p) =>
          p.startsWith(`${base}/importJobs/`) ||
          p === `${base}/meta/importLock` ||
          p.startsWith(`${base}/uploadIntents/`),
      ),
    ).toBe(true);
  });

  it('an Updated row keeps baseVersion and baseQuantity, and only what changed; a blank cell keeps what is there', async () => {
    const jobId = await jobWith([['Black ink', 'INK-BK', 9, 'box', '12.75', 'Acme', null]]);
    await preview(jobId);
    const [row] = rowsOf(jobId, 'update');
    expect(row).toMatchObject({
      rowNo: 2,
      itemId: 'itemInkAAAAAAAAAAAA1',
      baseVersion: 4,
      baseQuantity: 7,
      write: {
        quantity: { mode: 'set', to: 9 },
        unitCostMinor: 1275,
        refs: { supplier: { id: 'supplierAAAAAAAAAAA1' } },
      },
    });
    // The description cell is blank: "Kept as is" stays, and no change is listed for it.
    expect(row?.changes.map((c) => c.field)).toEqual(['unitCost', 'supplier', 'quantity']);
    expect(row?.write?.description).toBeUndefined();
  });

  it('quantity modes: add adds to the current quantity; ignore never reads the column', async () => {
    const jobId = await jobWith([['Black ink', 'INK-BK', 3, 'box', null, null, null]]);
    await preview(jobId, { quantityMode: 'add' });
    expect(rowsOf(jobId, 'update')[0]?.changes).toEqual([
      { field: 'quantity', mode: 'add', from: 7, add: 3, to: 10 },
    ]);
    await preview(jobId, { quantityMode: 'ignore' });
    expect(rowsOf(jobId, 'unchanged')).toHaveLength(1);
    expect(rowsOf(jobId, 'update')).toHaveLength(0);
  });

  it('there is no default quantity mode: a config without one is refused by the input', () => {
    const noMode: Partial<ImportConfig> = { ...CONFIG };
    delete noMode.quantityMode;
    expect(
      runPreviewInputSchema.safeParse({
        companyId: CID,
        jobId: 'jobAAAAAAAAAAAAAAAA1',
        requestId: nextReq(),
        config: noMode,
      }).success,
    ).toBe(false);
  });

  it('a duplicate in the file makes every copy a Problem; the first never wins', async () => {
    const jobId = await jobWith([
      ['Magenta ink', 'INK-MG', 1, 'box', null, null, null],
      ['Magenta ink', 'ink-mg', 2, 'box', null, null, null],
      ['Magenta ink', 'INK-MG', 3, 'box', null, null, null],
    ]);
    const result = await preview(jobId);
    expect(result.summary).toMatchObject({ new: 0, problem: 3 });
    const problems = rowsOf(jobId, 'problem').map((r) => [
      r.rowNo,
      r.problems[0]?.code,
      r.problems[0]?.rows,
      r.problems[0]?.reason,
      r.problems[0]?.value,
    ]);
    // Stored with the key and each row's value as written, for "Same SKU (…) as …" (D-159).
    expect(problems).toEqual([
      [2, 'ROW_DUPLICATE_IN_FILE', [3, 4], 'sku', 'INK-MG'],
      [3, 'ROW_DUPLICATE_IN_FILE', [2, 4], 'sku', 'ink-mg'],
      [4, 'ROW_DUPLICATE_IN_FILE', [2, 3], 'sku', 'INK-MG'],
    ]);
  });

  it('an archived match, and a unit change on an existing item, are Problems', async () => {
    const jobId = await jobWith([
      ['Old toner', 'TON-1', 1, 'box', null, null, null],
      ['Black ink', 'INK-BK', 7, 'each', null, null, null],
    ]);
    await preview(jobId);
    expect(rowsOf(jobId, 'problem').map((r) => r.problems.map((p) => p.code))).toEqual([
      ['ROW_ITEM_ARCHIVED'],
      ['ROW_UNIT_CHANGE'],
    ]);
  });

  it('the problem report: stored, neutralized, and downloaded with an audit entry', async () => {
    const jobId = await jobWith([['=HYPERLINK("x")', null, 'many', 'box', null, null, null]]);
    await preview(jobId);
    const csv = files.get(importProblemsPath(CID, jobId))?.toString('utf8') ?? '';
    expect(csv).toContain(`'=HYPERLINK`);
    const download = await downloadImportReport(
      alice,
      { companyId: CID, jobId, requestId: nextReq() },
      deps(),
    );
    expect(download).toEqual({ fileName: 'import-problems-2026-11-02.csv', csv });
    const audits = [...store.docs.entries()]
      .filter(([p]) => p.startsWith(`${base}/auditLog/`))
      .map(([, d]) => d['action']);
    expect(audits).toEqual(['import.report_downloaded']);
  });

  it('no problems: no report, and the download finds none', async () => {
    const jobId = await jobWith([['Cyan ink', 'INK-CY', 4, 'box', null, null, null]]);
    await preview(jobId);
    expect(files.has(importProblemsPath(CID, jobId))).toBe(false);
    expect(
      await failure(
        downloadImportReport(alice, { companyId: CID, jobId, requestId: nextReq() }, deps()),
      ),
    ).toBe('ENTRY_NOT_FOUND');
  });

  it('a clean preview whose commit left a final report: the report downloads (D-159 §9)', async () => {
    const jobId = await jobWith([['Cyan ink', 'INK-CY', 4, 'box', null, null, null]]);
    await preview(jobId);
    // The commit's last task wrote the final report (a row Changed meanwhile); the preview had no
    // problems, which used to refuse the download (ENTRY_NOT_FOUND).
    const csv = '\uFEFFRow,Name,Problem\r\n2,Cyan ink,Changed meanwhile.\r\n';
    files.set(importProblemsPath(CID, jobId), Buffer.from(csv, 'utf8'));
    const jobPath = `${base}/importJobs/${jobId}`;
    store.docs.set(jobPath, { ...store.docs.get(jobPath), status: 'completed_with_errors' });
    const download = await downloadImportReport(
      alice,
      { companyId: CID, jobId, requestId: nextReq() },
      deps(),
    );
    expect(download.csv).toBe(csv);
  });

  it('after a commit, the audit counts the final report’s rows (result.reportRows)', async () => {
    const jobId = await jobWith([['Cyan ink', 'INK-CY', 4, 'box', null, null, null]]);
    await preview(jobId);
    files.set(importProblemsPath(CID, jobId), Buffer.from('\uFEFFRow,Problem\r\n2,x\r\n3,y\r\n'));
    const jobPath = `${base}/importJobs/${jobId}`;
    store.docs.set(jobPath, {
      ...store.docs.get(jobPath),
      status: 'completed_with_errors',
      result: {
        created: 0,
        updated: 0,
        changedMeanwhile: 2,
        notImported: 0,
        lowCount: 0,
        outCount: 0,
        items: [],
        notApplied: [],
        reportRows: 2,
      },
    });
    await downloadImportReport(alice, { companyId: CID, jobId, requestId: nextReq() }, deps());
    const entry = [...store.docs.entries()].find(
      ([p, d]) => p.startsWith(`${base}/auditLog/`) && d['action'] === 'import.report_downloaded',
    );
    expect(entry?.[1]['metadata']).toEqual({ jobId, rows: 2 });
  });

  it('the report stops at 2 MB and says how many rows it left out', async () => {
    const long = 'x'.repeat(2000);
    const rows: CellSpec[][] = Array.from({ length: 1500 }, (_, i) => [
      `Row ${String(i)}`,
      null,
      'bad',
      'box',
      null,
      null,
      long,
    ]);
    const jobId = await jobWith(rows);
    const result = await preview(jobId);
    const csv = files.get(importProblemsPath(CID, jobId))?.toString('utf8') ?? '';
    expect(Buffer.byteLength(csv)).toBeLessThanOrEqual(IMPORT_REPORT_MAX_BYTES);
    expect(result.summary?.reportTruncated).toBe(true);
    expect(csv).toMatch(/\d+ more rows with problems aren’t listed/);
    // Long rows close their documents early: every document stays under 700 KB.
    for (const [path, data] of store.docs) {
      if (path.includes('/rows/problem_'))
        expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThan(700_000);
    }
  });

  it('50 rows a document', async () => {
    const rows: CellSpec[][] = Array.from({ length: 120 }, (_, i) => [
      `Item ${String(i)}`,
      `SKU-${String(i)}`,
      1,
      'box',
      null,
      null,
      null,
    ]);
    const jobId = await jobWith(rows);
    const result = await preview(jobId);
    expect(result.summary?.docs.new).toBe(3);
    expect(rowDoc(jobId, 'create_0001')?.rows).toHaveLength(50);
    expect(rowDoc(jobId, 'create_0003')?.rows).toHaveLength(20);
  });

  it('a rerun replaces the row documents; a retry of the same request returns it and counts once', async () => {
    const rows: CellSpec[][] = Array.from({ length: 60 }, (_, i) => [
      `Item ${String(i)}`,
      `SKU-${String(i)}`,
      1,
      'box',
      null,
      null,
      null,
    ]);
    const jobId = await jobWith(rows);
    await preview(jobId);
    expect(rowDoc(jobId, 'create_0002')).toBeDefined();
    const requestId = nextReq();
    const second = await preview(jobId, { createNew: false }, requestId);
    expect(rowDoc(jobId, 'create_0002')).toBeUndefined();
    expect(rowDoc(jobId, 'problem_0002')).toBeDefined();
    expect(rowDoc(jobId, 'sheet_0001')).toBeDefined();
    const readsBefore = reads.docs;
    expect(await preview(jobId, { createNew: false }, requestId)).toEqual(second);
    expect(reads.docs).toBe(readsBefore);
    const counter = [...store.docs.entries()].find(([p]) =>
      p.startsWith('rateLimits/runPreview'),
    )?.[1];
    expect(counter?.['count']).toBe(2);
  });

  it('the plan: New rows beyond the room are counted, and the summary says how much room there is', async () => {
    seed({ maxItems: 3, itemCount: 2 });
    const rows: CellSpec[][] = [
      ['A', 'A-1', 1, 'box', null, null, null],
      ['B', 'B-1', 1, 'box', null, null, null],
    ];
    const jobId = await jobWith(rows);
    expect((await preview(jobId)).summary).toMatchObject({ new: 2, planRoom: 1 });
  });

  it('asks about the decimal separator when a number reads either way', async () => {
    const jobId = await jobWith([['Cyan ink', 'INK-CY', '1,500', 'box', null, null, null]]);
    expect((await preview(jobId)).summary?.decimalAsk).toBe('1,500');
  });

  it('refusals: the mapping, the sheet, the job’s step, the rate limit, an employee', async () => {
    const jobId = await jobWith([['Cyan ink', 'INK-CY', 4, 'box', null, null, null]]);
    // Adding new items needs Name and Unit.
    expect(await failure(preview(jobId, { mapping: { sku: 1, quantity: 2 } }))).toBe(
      'IMPORT_MAPPING_INVALID',
    );
    // A column the sheet doesn't have: refused after reading, and the job is back at Columns.
    expect(await failure(preview(jobId, { mapping: { ...MAPPING, minQuantity: 30 } }))).toBe(
      'IMPORT_MAPPING_INVALID',
    );
    expect(job(jobId)['status']).toBe('needs_mapping');
    expect(await failure(preview(jobId, { sheetName: 'Other' }))).toBe('INVALID_INPUT');
    expect(await failure(preview(jobId, {}, nextReq(), bob))).toBe('PERMISSION_DENIED');
    expect(await failure(preview(jobId, { templateId: 'tplZZZZZZZZZZZZZZZZ9' }))).toBe(
      'ENTRY_NOT_FOUND',
    );
    await cancelImport(alice, { companyId: CID, jobId, requestId: nextReq() }, deps());
    expect(await failure(preview(jobId))).toBe('IMPORT_NOT_READY');
    seed({ previewLimit: null });
    const other = await jobWith([['Cyan ink', 'INK-CY', 4, 'box', null, null, null]]);
    expect(await failure(preview(other))).toBe('INTERNAL');
  });

  it('too many data rows for the plan: IMPORT_TOO_MANY_ROWS, back at Columns', async () => {
    store.docs.set('plans/trial', {
      ...(store.docs.get('plans/trial') as object),
      limits: {
        maxItems: 500,
        maxMembers: 10,
        maxImportRows: 2,
        maxImportFileMb: 5,
        maxStorageMb: 1024,
        maxCustomFields: 25,
      },
    });
    const rows: CellSpec[][] = Array.from({ length: 3 }, (_, i) => [
      `Item ${String(i)}`,
      null,
      1,
      'box',
      null,
      null,
      null,
    ]);
    const jobId = await jobWith(rows);
    expect(await failure(preview(jobId))).toBe('IMPORT_TOO_MANY_ROWS');
    expect(job(jobId)['status']).toBe('needs_mapping');
  });

  it('cancelled during the preview: the cancel stands and no summary is stored', async () => {
    const jobId = await jobWith([['Cyan ink', 'INK-CY', 4, 'box', null, null, null]]);
    const d = deps();
    const result = await runPreview(
      alice,
      { companyId: CID, jobId, requestId: nextReq(), config: CONFIG },
      {
        ...d,
        readSheet: async (bytes, input) => {
          await cancelImport(alice, { companyId: CID, jobId, requestId: nextReq() }, d);
          return readImportSheet(bytes, input);
        },
      },
    );
    expect(result).toEqual({ jobId, status: 'cancelled' });
    expect(job(jobId)['summary']).toBeUndefined();
  });

  it('a preview that stopped midway runs again after 150 seconds, not before', async () => {
    const jobId = await jobWith([['Cyan ink', 'INK-CY', 4, 'box', null, null, null]]);
    const d = deps();
    await expect(
      runPreview(
        alice,
        { companyId: CID, jobId, requestId: nextReq(), config: CONFIG },
        {
          ...d,
          readSheet: () => Promise.reject(new Error('function stopped')),
        },
      ),
    ).rejects.toThrow('function stopped');
    // Any failure takes the job back to Columns; a function that stops dead leaves it validating.
    expect(job(jobId)['status']).toBe('needs_mapping');
    store.docs.set(`${base}/importJobs/${jobId}`, {
      ...job(jobId),
      status: 'validating',
      previewStartedAt: ts(nowMs),
    });
    expect(await failure(preview(jobId))).toBe('IMPORT_NOT_READY');
    nowMs += IMPORT_PREVIEW_STALE_MS + 1;
    expect((await preview(jobId)).status).toBe('preview_ready');
  });
});

describe('the read and write cost of a 5,000-row preview (§12, D-144)', () => {
  const withSku = (i: number): CellSpec[] => [
    `Item ${String(i)}`,
    `SKU-${String(i)}`,
    1,
    'box',
    null,
    'Acme',
    null,
  ];
  const noSku = (i: number): CellSpec[] => [`Item ${String(i)}`, null, 1, 'box', null, null, null];
  it.each([
    // 167 SKU queries, 1 supplier query and its count, the fields and the company.
    ['every row new, each with a SKU and a supplier', withSku, { queries: 169, docs: 171 }],
    // 167 name queries, the fields and the company.
    ['no SKUs: every row matched by name', noSku, { queries: 168, docs: 169 }],
  ] as const)(
    '%s',
    async (_label, row, expected) => {
      const rows = Array.from({ length: 5000 }, (_, i) => row(i));
      const jobId = await jobWith(rows);
      reads.queries = 0;
      reads.docs = 0;
      rowWrites.set = 0;
      const result = await preview(jobId);
      expect(result.summary?.rowsRead).toBe(5000);
      expect(rowWrites.set).toBe(100);
      // Recorded in D-144: the lookups' billed reads for this file (nothing matched).
      expect({ queries: reads.queries, docs: reads.docs }).toEqual(expected);
    },
    60_000,
  );

  it('every row matches an existing item, Unit cost mapped: the items and their costs are read', async () => {
    for (let i = 0; i < 5000; i += 1) {
      items.set(
        `item${String(i).padStart(16, '0')}`,
        item(`Item ${String(i)}`, { sku: `SKU-${String(i)}` }),
      );
    }
    const rows = Array.from({ length: 5000 }, (_, i): CellSpec[] => [
      `Item ${String(i)}`,
      `SKU-${String(i)}`,
      11,
      'box',
      '1.00',
      null,
      null,
    ]);
    const jobId = await jobWith(rows);
    reads.queries = 0;
    reads.docs = 0;
    rowWrites.set = 0;
    const result = await preview(jobId);
    expect(result.summary).toMatchObject({ updated: 5000, docs: { updated: 100 } });
    // 167 SKU queries returning 5,000 items, 5,000 cost documents, the fields and the company.
    expect({ queries: reads.queries, docs: reads.docs }).toEqual({ queries: 168, docs: 10_002 });
  }, 60_000);
});
