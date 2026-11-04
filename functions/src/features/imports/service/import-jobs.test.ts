import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FakeStore } from '../../../core/fake-firestore.testkit';

/** Import jobs, upload and parse (D-133 §4, §11; D-143) against the in-memory Firestore. */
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
  IMPORT_CONTENT_TYPES,
  IMPORT_JOB_IDLE_MS,
  IMPORT_PARSE_STALE_MS,
  IMPORT_UPLOAD_TTL_MS,
  importProblemsPath,
  importSourcePath,
  type Clock,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';

import { writeAudit } from '../../../core/audit';
import type { CompanyContext } from '../../../core/company-context';
import { AppError } from '../../../core/errors';
import { inspectImportFile } from '../reader';
import { randomBytes, sheetXml, xlsxFile, zipFile } from '../reader/fixtures.testkit';
import type { ImportFiles } from '../repo/import-files';
import {
  cancelImport,
  createImportJob,
  importJobIdFor,
  startParse,
  type ImportJobDeps,
} from './import-jobs';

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
let reads = 0;
const fakeFiles: ImportFiles = {
  size: (path) => Promise.resolve(files.get(path)?.length ?? null),
  read: (path) => {
    reads += 1;
    return Promise.resolve(files.get(path) ?? null);
  },
  save: (path, text) => {
    files.set(path, Buffer.from(text, 'utf8'));
    return Promise.resolve();
  },
  remove: (paths) => {
    for (const path of paths) files.delete(path);
    return Promise.resolve();
  },
};
let inspect: ImportJobDeps['inspect'] = inspectImportFile;
const deps = (): ImportJobDeps => ({
  clock,
  files: fakeFiles,
  inspect: (...args) => inspect(...args),
  writeAudit,
});
let requests = 0;
const nextReq = () => `10000000-0000-4000-8000-${String((requests += 1)).padStart(12, '0')}`;

function seed({
  importLimit = 10,
  fileMb = 10,
}: { importLimit?: number | null; fileMb?: number } = {}) {
  store.docs.clear();
  store.committed.length = 0;
  store.beforeCommit = undefined;
  files.clear();
  reads = 0;
  nowMs = START;
  inspect = inspectImportFile;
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
      units: [{ label: 'each', precision: 0 }],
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
  store.docs.set('plans/trial', {
    name: 'Trial',
    active: true,
    sortOrder: 0,
    limits: {
      maxItems: 500,
      maxMembers: 10,
      maxImportRows: 5000,
      maxImportFileMb: fileMb,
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
  };
  if (importLimit !== null) rateLimits['createImportJobPerHourPerUser'] = importLimit;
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
    updatedBy: 'test',
  });
}

const doc = (path: string) => store.docs.get(path) as Record<string, unknown> | undefined;
const job = (id: string) => doc(`${base}/importJobs/${id}`);
const intent = (id: string) => doc(`${base}/uploadIntents/${id}`);
const lock = () => doc(`${base}/meta/importLock`);
const audit = () =>
  [...store.docs.entries()].filter(([p]) => p.startsWith(`${base}/auditLog/`)).map(([, d]) => d);
const counters = () =>
  [...store.docs.entries()]
    .filter(([p]) => p.startsWith('rateLimits/createImportJobPerHourPerUser'))
    .map(([, d]) => d['count']);
const failure = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return { code: error.code, details: error.details };
    throw error;
  }
  throw new Error('expected a refusal');
};

const XLSX = xlsxFile({
  sheets: [
    {
      name: 'Inks',
      xml: sheetXml(
        [
          ['Name', 'SKU', 'Qty', 'Unit'],
          ['Black ink', 'INK-BK', 12, 'box'],
          ['A long note', 'x'.repeat(400), 1, 'box'],
        ],
        { dimension: 'A1:D3' },
      ),
    },
    { name: 'Notes', xml: sheetXml([['Just notes']]) },
  ],
});

async function newJob(kind: 'xlsx' | 'csv' = 'xlsx', requestId = nextReq(), sizeBytes = 1000) {
  return createImportJob(
    alice,
    { companyId: CID, requestId, fileName: 'stock.xlsx', sizeBytes, kind },
    deps(),
  );
}
const upload = (jobId: string, bytes: Buffer = XLSX) =>
  files.set(importSourcePath(CID, jobId), bytes);
const step = (jobId: string) => ({ companyId: CID, jobId, requestId: nextReq() }) as never;

beforeEach(() => {
  seed();
});

describe('createImportJob (§4 step 1)', () => {
  it('makes the job, its intent and the lock in one transaction', async () => {
    const result = await newJob();
    const { jobId } = result;
    expect(result).toEqual({
      jobId,
      status: 'uploaded',
      upload: {
        path: `importFiles/${CID}/${jobId}/source`,
        // The plan says 10 MB; the hard ceiling is 5 (§17 Q1).
        maxBytes: 5 * 1024 * 1024,
        contentType: IMPORT_CONTENT_TYPES.xlsx,
        expiresAt: START + IMPORT_UPLOAD_TTL_MS,
      },
    });
    expect(job(jobId)).toMatchObject({
      status: 'uploaded',
      file: { name: 'stock.xlsx', sizeBytes: 1000, kind: 'xlsx' },
      createdBy: 'alice',
      createdByName: 'Alice Manager',
    });
    expect((job(jobId)?.['expiresAt'] as Timestamp).toMillis()).toBe(START + IMPORT_JOB_IDLE_MS);
    expect(intent(jobId)).toMatchObject({
      kind: 'import_source',
      jobId,
      createdBy: 'alice',
      used: false,
    });
    expect(lock()).toMatchObject({ jobId });
    expect(counters()).toEqual([1]);
  });

  it('a CSV job fixes text/csv; the file name is cleaned for display', async () => {
    const result = await createImportJob(
      alice,
      {
        companyId: CID,
        requestId: nextReq(),
        fileName: ' a\u0000b‮.csv ',
        sizeBytes: 5,
        kind: 'csv',
      } as never,
      deps(),
    );
    expect(result.upload.contentType).toBe('text/csv');
    expect(job(result.jobId)?.['file']).toMatchObject({ name: 'a b .csv'.replace('  ', ' ') });
  });

  it('the job ID comes from (company, user, requestId): a retry returns the same job and counts once', async () => {
    const requestId = nextReq();
    const first = await newJob('xlsx', requestId);
    expect(first.jobId).toBe(importJobIdFor(alice, requestId));
    const again = await newJob('xlsx', requestId);
    expect(again).toEqual(first);
    expect([...store.docs.keys()].filter((p) => p.includes('/importJobs/'))).toHaveLength(1);
    expect(counters()).toEqual([1]);
  });

  it('one active import per company: a second job is IMPORT_IN_PROGRESS, naming the open one', async () => {
    const { jobId } = await newJob();
    expect(await failure(newJob())).toEqual({ code: 'IMPORT_IN_PROGRESS', details: { jobId } });
    expect([...store.docs.keys()].filter((p) => p.includes('/importJobs/'))).toHaveLength(1);
  });

  it('a job idle for 24 hours expires, and a new one takes the lock', async () => {
    const { jobId: old } = await newJob();
    nowMs = START + IMPORT_JOB_IDLE_MS + 1;
    const { jobId } = await newJob();
    expect(job(old)?.['status']).toBe('expired');
    expect(lock()).toMatchObject({ jobId });
  });

  it('the lock of an ended job is free', async () => {
    const { jobId: old } = await newJob();
    await cancelImport(alice, step(old), deps());
    const { jobId } = await newJob();
    expect(lock()).toMatchObject({ jobId });
    expect(job(old)?.['status']).toBe('cancelled');
  });

  it('a committing or paused job holds the lock past its 24 hours', async () => {
    const { jobId: old } = await newJob();
    for (const status of ['committing', 'paused']) {
      store.docs.set(`${base}/importJobs/${old}`, { ...job(old), status });
      nowMs = START + 2 * IMPORT_JOB_IDLE_MS;
      expect(await failure(newJob())).toMatchObject({ code: 'IMPORT_IN_PROGRESS' });
    }
  });

  it('a declared size over the cap is IMPORT_FILE_TOO_LARGE, and nothing is written', async () => {
    seed({ fileMb: 2 });
    expect(await failure(newJob('xlsx', nextReq(), 2 * 1024 * 1024 + 1))).toMatchObject({
      code: 'IMPORT_FILE_TOO_LARGE',
    });
    expect(lock()).toBeUndefined();
  });

  it('fails closed without its rate limit configured', async () => {
    seed({ importLimit: null });
    expect(await failure(newJob())).toMatchObject({ code: 'INTERNAL' });
  });

  it('counts against createImportJobPerHourPerUser', async () => {
    seed({ importLimit: 1 });
    const { jobId } = await newJob();
    await cancelImport(alice, step(jobId), deps());
    expect(await failure(newJob())).toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('an employee is refused, re-checked in the transaction', async () => {
    expect(
      await failure(
        createImportJob(
          bob,
          {
            companyId: CID,
            requestId: nextReq(),
            fileName: 'x',
            sizeBytes: 1,
            kind: 'csv',
          } as never,
          deps(),
        ),
      ),
    ).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(lock()).toBeUndefined();
  });
});

describe('startParse (§4 step 3)', () => {
  it('before the upload: refused, and the intent stays usable', async () => {
    const { jobId } = await newJob();
    expect(await failure(startParse(alice, step(jobId), deps()))).toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(intent(jobId)?.['used']).toBe(false);
    expect(job(jobId)?.['status']).toBe('uploaded');
  });

  it('reads the file: the sheets, their first rows, the header row; the intent is used up', async () => {
    const { jobId } = await newJob();
    upload(jobId);
    expect(await startParse(alice, step(jobId), deps())).toEqual({
      jobId,
      status: 'needs_mapping',
    });
    expect(intent(jobId)?.['used']).toBe(true);
    expect(job(jobId)).toMatchObject({
      status: 'needs_mapping',
      file: { format: 'xlsx' },
      sheets: [
        { name: 'Inks', rows: 3, columns: 4, headerRow: 1, emptyFormulaCells: 0, previewed: true },
        { name: 'Notes', rows: null, columns: null, headerRow: 1, previewed: true },
      ],
    });
    const preview = doc(`${base}/importJobs/${jobId}/rows/sheet_0001`);
    expect(preview).toMatchObject({ kind: 'sheet', sheetIndex: 0, sheetName: 'Inks' });
    const rows = preview?.['rows'] as Array<{ rowNo: number; cells: unknown[] }>;
    expect(rows.map((r) => r.rowNo)).toEqual([1, 2, 3]);
    expect(rows[1]?.cells).toEqual(['Black ink', 'INK-BK', 12, 'box']);
    // Display only: long text is trimmed to 150 characters.
    expect(rows[2]?.cells[1]).toBe('x'.repeat(150));
    expect(doc(`${base}/importJobs/${jobId}/rows/sheet_0002`)).toMatchObject({
      sheetName: 'Notes',
    });
  });

  it('called again, it returns the state and reads nothing', async () => {
    const { jobId } = await newJob();
    upload(jobId);
    await startParse(alice, step(jobId), deps());
    const before = reads;
    expect(await startParse(alice, step(jobId), deps())).toEqual({
      jobId,
      status: 'needs_mapping',
    });
    expect(reads).toBe(before);
  });

  it.each([
    ['an executable named .xlsx', randomBytes(2000), 'IMPORT_FILE_TYPE'],
    [
      'a zip bomb',
      zipFile([{ name: 'xl/workbook.xml', data: Buffer.alloc(20 * 1024 * 1024, 0x41) }]),
      'IMPORT_FILE_UNSAFE',
    ],
  ])(
    'a refused file (%s): failed with its code, the lock freed, the file deleted',
    async (_l, bytes, code) => {
      const { jobId } = await newJob();
      upload(jobId, bytes);
      expect(await startParse(alice, step(jobId), deps())).toEqual({
        jobId,
        status: 'failed',
        errorCode: code,
      });
      expect(job(jobId)).toMatchObject({ status: 'failed', errorCode: code });
      expect(lock()).toBeUndefined();
      expect(files.has(importSourcePath(CID, jobId))).toBe(false);
    },
  );

  it('no upload before the intent expired: failed (UPLOAD_EXPIRED), the lock freed', async () => {
    const { jobId } = await newJob();
    nowMs = START + IMPORT_UPLOAD_TTL_MS + 1;
    expect(await startParse(alice, step(jobId), deps())).toEqual({
      jobId,
      status: 'failed',
      errorCode: 'UPLOAD_EXPIRED',
    });
    expect(lock()).toBeUndefined();
  });

  it('a job idle for 24 hours is expired, not parsed', async () => {
    const { jobId } = await newJob();
    upload(jobId);
    nowMs = START + IMPORT_JOB_IDLE_MS;
    expect(await startParse(alice, step(jobId), deps())).toEqual({ jobId, status: 'expired' });
    expect(lock()).toBeUndefined();
    expect(reads).toBe(0);
  });

  it('cancelled while reading: the cancel stands, and nothing from the read is stored', async () => {
    const { jobId } = await newJob();
    upload(jobId);
    inspect = async (bytes, input) => {
      await cancelImport(alice, step(jobId), deps());
      return inspectImportFile(bytes, input);
    };
    expect(await startParse(alice, step(jobId), deps())).toEqual({ jobId, status: 'cancelled' });
    expect(job(jobId)?.['status']).toBe('cancelled');
    expect(job(jobId)?.['sheets']).toBeUndefined();
    expect(doc(`${base}/importJobs/${jobId}/rows/sheet_0001`)).toBeUndefined();
  });

  it('a parse that stopped midway runs again after 150 seconds, not before', async () => {
    const { jobId } = await newJob();
    upload(jobId);
    inspect = () => Promise.reject(new Error('function stopped'));
    await expect(startParse(alice, step(jobId), deps())).rejects.toThrow('function stopped');
    expect(job(jobId)?.['status']).toBe('parsing');
    inspect = inspectImportFile;
    expect(await startParse(alice, step(jobId), deps())).toEqual({ jobId, status: 'parsing' });
    nowMs += IMPORT_PARSE_STALE_MS + 1;
    expect(await startParse(alice, step(jobId), deps())).toEqual({
      jobId,
      status: 'needs_mapping',
    });
  });

  it("another company's job ID, or a made-up one, is not found", async () => {
    expect(await failure(startParse(alice, step('jobZZZZZZZZZZZZZZZZ9'), deps()))).toMatchObject({
      code: 'ENTRY_NOT_FOUND',
    });
  });

  it('an employee is refused', async () => {
    const { jobId } = await newJob();
    upload(jobId);
    expect(await failure(startParse(bob, step(jobId), deps()))).toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(intent(jobId)?.['used']).toBe(false);
  });
});

describe('cancelImport (§7)', () => {
  it('ends an open job: the intent used up, the lock freed, audited, the files deleted', async () => {
    const { jobId } = await newJob();
    upload(jobId);
    files.set(importProblemsPath(CID, jobId), Buffer.from('report'));
    expect(await cancelImport(alice, step(jobId), deps())).toEqual({ jobId, status: 'cancelled' });
    expect(job(jobId)).toMatchObject({ status: 'cancelled', cancelledBy: 'alice' });
    expect(intent(jobId)?.['used']).toBe(true);
    expect(lock()).toBeUndefined();
    expect(files.size).toBe(0);
    expect(audit()).toEqual([
      expect.objectContaining({
        action: 'import.cancelled',
        targetType: 'import',
        targetId: jobId,
        metadata: { jobId, fileKind: 'xlsx' },
      }),
    ]);
  });

  it('again: the same state, no second audit entry', async () => {
    const { jobId } = await newJob();
    await cancelImport(alice, step(jobId), deps());
    expect(await cancelImport(alice, step(jobId), deps())).toEqual({ jobId, status: 'cancelled' });
    expect(audit()).toHaveLength(1);
  });

  it('an ended job is IMPORT_NOT_READY (a running commit can be cancelled since D-153)', async () => {
    const { jobId } = await newJob();
    for (const status of ['failed', 'completed', 'completed_with_errors', 'expired']) {
      store.docs.set(`${base}/importJobs/${jobId}`, { ...job(jobId), status });
      expect(await failure(cancelImport(alice, step(jobId), deps()))).toMatchObject({
        code: 'IMPORT_NOT_READY',
      });
    }
  });

  it("never frees another job's lock", async () => {
    const { jobId } = await newJob();
    store.docs.set(`${base}/meta/importLock`, {
      jobId: 'jobOTHERAAAAAAAAAAA1',
      until: ts(START + 1000),
    });
    await cancelImport(alice, step(jobId), deps());
    expect(lock()).toMatchObject({ jobId: 'jobOTHERAAAAAAAAAAA1' });
  });

  it('an employee is refused', async () => {
    const { jobId } = await newJob();
    expect(await failure(cancelImport(bob, step(jobId), deps()))).toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(job(jobId)?.['status']).toBe('uploaded');
  });
});
