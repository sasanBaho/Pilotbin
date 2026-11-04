import { describe, expect, it } from 'vitest';

import { ERROR_CODES } from '../errors/codes';
import { IMPORT_REFUSAL_CODES } from '../errors/import-codes';
import { RATE_LIMIT_NAMES } from '../entitlement/rate-limits';
import { boundedProblemReport } from '../import/report';
import { rowProblemText } from '../import/problems';
import { eventDocSchema } from './jobs';
import {
  cleanImportFileName,
  commitImportInputSchema,
  createImportJobInputSchema,
  importChunkTaskSchema,
  importCommitDocIds,
  importJobStateSchema,
  resumeImportInputSchema,
  IMPORT_CONTENT_TYPES,
  importConfigSchema,
  importJobDocSchema,
  importJobResultSchema,
  importJobRowsDocSchema,
  importRowDocId,
  importTemplateDocSchema,
  importSheetDocId,
  importSheetPreviewDocSchema,
  importSourcePath,
  importUploadIntentDocSchema,
  isImportEnded,
  isImportOpen,
} from './imports';
import { uploadIntentDocSchema } from './photos';
import { COMPANY_ID, REQUEST_ID, ts, UID, validDocs } from './test-fixtures';

const JOB = 'jobAAAAAAAAAAAAAAAA1';
const intent = {
  kind: 'import_source',
  jobId: JOB,
  createdBy: UID,
  createdAt: ts(),
  expiresAt: ts(Date.UTC(2026, 9, 18, 0, 10)),
  maxBytes: 5 * 1024 * 1024,
  contentType: IMPORT_CONTENT_TYPES.xlsx,
  used: false,
};

describe('import documents (D-133 §10, D-143)', () => {
  it('an upload intent is a photo or an import file, by its kind', () => {
    expect(uploadIntentDocSchema.safeParse(intent).success).toBe(true);
    expect(
      uploadIntentDocSchema.safeParse(validDocs['companies/{cid}/uploadIntents/{intentId}'])
        .success,
    ).toBe(true);
    // An import intent with a photo's fields, or a photo's kind with an import's, is neither.
    expect(uploadIntentDocSchema.safeParse({ ...intent, itemId: JOB }).success).toBe(false);
    expect(uploadIntentDocSchema.safeParse({ ...intent, kind: 'item_photo' }).success).toBe(false);
  });

  it('an import intent: the hard 5 MB ceiling and the two content types only', () => {
    expect(
      importUploadIntentDocSchema.safeParse({ ...intent, maxBytes: 5 * 1024 * 1024 + 1 }).success,
    ).toBe(false);
    expect(
      importUploadIntentDocSchema.safeParse({ ...intent, contentType: 'application/zip' }).success,
    ).toBe(false);
  });

  it('the job has `paused`, and its config requires a quantity mode (§17 Q2)', () => {
    const job = validDocs['companies/{cid}/importJobs/{jobId}'];
    expect(importJobDocSchema.safeParse({ ...job, status: 'paused' }).success).toBe(true);
    const config = {
      sheetName: 'Inks',
      headerRow: 1,
      mapping: { name: 0, unit: 3 },
      matchKey: 'sku',
      existing: 'update',
      createNew: true,
      quantityMode: 'set',
      decimalSeparator: '.',
      unknownRefs: 'create',
    };
    expect(importConfigSchema.safeParse(config).success).toBe(true);
    const noMode: Partial<typeof config> = { ...config };
    delete noMode.quantityMode;
    expect(importConfigSchema.safeParse(noMode).success).toBe(false);
  });

  it('a preview cell is trimmed text, a number, a yes/no, a date or blank', () => {
    const doc = validDocs['companies/{cid}/importJobs/{jobId}/rows/{docId}'];
    const withCell = (cell: unknown) => ({ ...doc, rows: [{ rowNo: 1, cells: [cell] }] });
    expect(importSheetPreviewDocSchema.safeParse(withCell('x'.repeat(150))).success).toBe(true);
    expect(importSheetPreviewDocSchema.safeParse(withCell('x'.repeat(151))).success).toBe(false);
    expect(importSheetPreviewDocSchema.safeParse(withCell(null)).success).toBe(true);
    expect(importSheetPreviewDocSchema.safeParse(withCell(['nested'])).success).toBe(false);
  });

  it('open and ended statuses never overlap; committing and paused are neither', () => {
    expect(isImportOpen('uploaded') && !isImportEnded('uploaded')).toBe(true);
    expect(isImportEnded('cancelled') && !isImportOpen('cancelled')).toBe(true);
    for (const status of ['committing', 'paused'] as const) {
      expect([isImportOpen(status), isImportEnded(status)]).toEqual([false, false]);
    }
  });
});

describe('import names and paths', () => {
  it('the file name is cleaned for display (§4): NFKC, no control characters, 120 at most', () => {
    expect(cleanImportFileName('  stock\u0000‮ list.xlsx ')).toBe('stock list.xlsx');
    expect(cleanImportFileName('Ｓtock.csv')).toBe('Stock.csv');
    expect(cleanImportFileName('\u0007')).toBe('Untitled');
    expect(cleanImportFileName('a'.repeat(500))).toHaveLength(120);
  });

  it('paths come from IDs only; previews are sheet_0001…', () => {
    expect(importSourcePath(COMPANY_ID, JOB)).toBe(`importFiles/${COMPANY_ID}/${JOB}/source`);
    expect([importSheetDocId(0), importSheetDocId(9)]).toEqual(['sheet_0001', 'sheet_0010']);
  });

  it('createImportJob refuses unknown keys and a missing kind', () => {
    const input = {
      companyId: COMPANY_ID,
      requestId: REQUEST_ID,
      fileName: 'stock.xlsx',
      sizeBytes: 1024,
      kind: 'xlsx',
    };
    expect(createImportJobInputSchema.safeParse(input).success).toBe(true);
    expect(createImportJobInputSchema.safeParse({ ...input, jobId: JOB }).success).toBe(false);
    const noKind: Partial<typeof input> = { ...input };
    delete noKind.kind;
    expect(createImportJobInputSchema.safeParse(noKind).success).toBe(false);
  });
});

describe('slice 3 wiring', () => {
  it('every import refusal is a thrown code now (D-140 → D-143)', () => {
    for (const code of IMPORT_REFUSAL_CODES) expect(ERROR_CODES).toContain(code);
  });

  it('the four import rate limits exist (§10)', () => {
    expect(RATE_LIMIT_NAMES).toEqual(
      expect.arrayContaining([
        'createImportJobPerHourPerUser',
        'runPreviewPerHourPerUser',
        'commitImportPerHourPerUser',
        'downloadImportReportPerHourPerUser',
      ]),
    );
  });
});

describe('the preview’s documents (D-144)', () => {
  const row = {
    rowNo: 3,
    cells: [{ column: 0, value: 'Black ink' }],
    itemId: 'itemAAAAAAAAAAAAAAA1',
    baseVersion: 4,
    baseQuantity: 7,
    changes: [
      { field: 'quantity', mode: 'set', from: 7, to: 9 },
      { field: 'supplier', from: null, to: 'Acme' },
    ],
    write: { refs: { supplier: { create: 'Acme' } }, custom: {}, quantity: { mode: 'set', to: 9 } },
    problems: [],
  };

  it('a row document: 1–50 rows of one outcome, each with its base version and quantity', () => {
    const doc = { kind: 'rows', outcome: 'updated', rows: [row] };
    expect(importJobRowsDocSchema.safeParse(doc).success).toBe(true);
    expect(importJobRowsDocSchema.safeParse({ ...doc, rows: Array(51).fill(row) }).success).toBe(
      false,
    );
    expect(importJobRowsDocSchema.safeParse({ ...doc, rows: [] }).success).toBe(false);
    expect(importJobRowsDocSchema.safeParse({ ...doc, outcome: 'conflict' }).success).toBe(false);
  });

  it('row documents are grouped by outcome prefix', () => {
    expect([
      importRowDocId('new', 0),
      importRowDocId('updated', 1),
      importRowDocId('problem', 9),
    ]).toEqual(['create_0001', 'update_0002', 'problem_0010']);
  });

  it('a template: a slice 1 header signature, a name of at most 60', () => {
    const template = validDocs['companies/{cid}/importTemplates/{templateId}'];
    expect(
      importTemplateDocSchema.safeParse({ ...template, headerSignature: 'h1-0123456789abcdef' })
        .success,
    ).toBe(true);
    expect(
      importTemplateDocSchema.safeParse({ ...template, headerSignature: 'anything' }).success,
    ).toBe(false);
    expect(importTemplateDocSchema.safeParse({ ...template, quantityMode: 'set' }).success).toBe(
      false,
    );
  });
});

describe('the commit (slice 5, D-153)', () => {
  const row = {
    rowNo: 3,
    cells: [{ column: 0, value: 'Black ink' }],
    itemId: 'itemAAAAAAAAAAAAAAA1',
    baseVersion: 4,
    baseQuantity: 7,
    changes: [],
    problems: [],
  };
  const doc = (result: unknown) => ({
    kind: 'rows',
    outcome: 'updated',
    rows: [{ ...row, result }],
    committed: true,
  });

  it('a row keeps what the commit did with it: applied, changed meanwhile or not imported', () => {
    for (const result of [
      { status: 'applied' },
      { status: 'applied', problems: [{ code: 'ROW_COST_HISTORY_FULL', column: 'Cost' }] },
      { status: 'conflict', problems: [{ code: 'ROW_STOCK_CHANGED' }] },
      { status: 'failed', problems: [{ code: 'ROW_SKU_TAKEN', column: 'SKU', value: 'INK-1' }] },
    ]) {
      expect(importJobRowsDocSchema.safeParse(doc(result)).success).toBe(true);
    }
    expect(importJobRowsDocSchema.safeParse(doc({ status: 'skipped' })).success).toBe(false);
    expect(importJobRowsDocSchema.safeParse(doc({ status: 'applied', why: 'x' })).success).toBe(
      false,
    );
  });

  it('a full cost history says the cost was left as it was, in the owner’s words', () => {
    expect(rowProblemText({ code: 'ROW_COST_HISTORY_FULL' })).toBe(
      'Cost not changed: this item’s cost history is full.',
    );
  });

  it('commits every New document, then every Updated one; never Unchanged or Problem', () => {
    expect(importCommitDocIds({ new: 2, updated: 1 })).toEqual([
      'create_0001',
      'create_0002',
      'update_0001',
    ]);
    expect(importCommitDocIds({ new: 0, updated: 0 })).toEqual([]);
  });

  it('commit and resume take the company, the job and a request ID, nothing else', () => {
    const input = { companyId: COMPANY_ID, jobId: 'jobAAAAAAAAAAAAAAAA1', requestId: REQUEST_ID };
    for (const schema of [commitImportInputSchema, resumeImportInputSchema]) {
      expect(schema.safeParse(input).success).toBe(true);
      expect(schema.safeParse({ ...input, quantityMode: 'set' }).success).toBe(false);
      expect(schema.safeParse({ ...input, committedBy: UID }).success).toBe(false);
    }
  });

  it('a chunk task: the IDs and its place in the chain, nothing about who commits', () => {
    const task = { companyId: COMPANY_ID, jobId: 'jobAAAAAAAAAAAAAAAA1', n: 3, round: 0 };
    expect(importChunkTaskSchema.safeParse(task).success).toBe(true);
    expect(importChunkTaskSchema.safeParse({ ...task, uid: UID }).success).toBe(false);
    expect(importChunkTaskSchema.safeParse({ ...task, jobId: '../x' }).success).toBe(false);
    expect(importChunkTaskSchema.safeParse({ ...task, n: -1 }).success).toBe(false);
  });

  it('the job keeps its progress, the committer’s name and the pause and resume', () => {
    const job = validDocs['companies/{cid}/importJobs/{jobId}'];
    const committing = {
      ...job,
      status: 'committing',
      committedBy: UID,
      committedByName: 'Alice Manager',
      committedAt: ts(),
      progressAt: ts(),
      progress: {
        nextDoc: 1,
        docsTotal: 4,
        references: 3,
        applied: 50,
        skipped: 0,
        conflicts: 1,
        failed: 0,
      },
    };
    expect(importJobDocSchema.safeParse(committing).success).toBe(true);
    expect(
      importJobDocSchema.safeParse({
        ...committing,
        status: 'paused',
        pausedAt: ts(),
        progress: { ...committing.progress, pausedReason: 'read_only' },
      }).success,
    ).toBe(true);
    expect(
      importJobStateSchema.safeParse({
        jobId: 'jobAAAAAAAAAAAAAAAA1',
        status: 'committing',
        progress: committing.progress,
      }).success,
    ).toBe(true);
  });

  it('the end writes the result on the job: counts, 20 items left low or out, 20 rows not applied (D-159 §9)', () => {
    const job = validDocs['companies/{cid}/importJobs/{jobId}'];
    const item = { itemId: 'itemAAAAAAAAAAAAAAA1', itemName: 'Ink', quantity: 0, minQuantity: 2 };
    const row = {
      rowNo: 12,
      label: 'Masking tape',
      status: 'conflict' as const,
      problem: { code: 'ROW_CHANGED' as const },
    };
    const result = {
      created: 45,
      updated: 118,
      changedMeanwhile: 2,
      notImported: 14,
      lowCount: 4,
      outCount: 1,
      items: [item],
      notApplied: [row],
    };
    const done = { ...job, status: 'completed_with_errors', result };
    expect(importJobDocSchema.safeParse(done).success).toBe(true);
    expect(importJobResultSchema.safeParse({ ...result, reportRows: 16 }).success).toBe(true);
    expect(
      importJobResultSchema.safeParse({ ...result, items: Array(21).fill(item) }).success,
    ).toBe(false);
    expect(
      importJobResultSchema.safeParse({ ...result, notApplied: Array(21).fill(row) }).success,
    ).toBe(false);
    // Applied rows are never listed; unknown keys are refused.
    expect(
      importJobResultSchema.safeParse({ ...result, notApplied: [{ ...row, status: 'applied' }] })
        .success,
    ).toBe(false);
    expect(importJobResultSchema.safeParse({ ...result, extra: 1 }).success).toBe(false);
  });

  it('one import.completed event, with at most 20 low or out items; no other event lists items', () => {
    const item = { itemId: 'itemAAAAAAAAAAAAAAA1', itemName: 'Ink', quantity: 0, minQuantity: 2 };
    const event = {
      type: 'import.completed',
      dedupeKey: 'import_completed_0123456789abcdef',
      payload: { jobId: 'jobAAAAAAAAAAAAAAAA1', created: 4, updated: 9, lowCount: 1, outCount: 1 },
      items: [item],
      createdAt: ts(),
      processing: 'pending',
    };
    expect(eventDocSchema.safeParse(event).success).toBe(true);
    expect(eventDocSchema.safeParse({ ...event, items: Array(21).fill(item) }).success).toBe(false);
    expect(eventDocSchema.safeParse({ ...event, type: 'item.low_stock' }).success).toBe(false);
  });
});

describe('the problem report, bounded (D-144)', () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({
    rowNo: i + 2,
    cells: ['=cmd|x', 'y'.repeat(200)],
    problems: [{ code: 'ROW_NAME_MISSING' as const }],
  }));

  it('whole when it fits; neutralized either way', () => {
    const report = boundedProblemReport({ headers: ['Name', 'Note'], rows, maxBytes: 1_000_000 });
    expect(report).toMatchObject({ rows: 50, truncated: false });
    expect(report.csv).toContain("'=cmd|x");
  });

  it('stops before the limit, and its last line says how many rows were left out', () => {
    const report = boundedProblemReport({ headers: ['Name', 'Note'], rows, maxBytes: 3000 });
    expect(new TextEncoder().encode(report.csv).length).toBeLessThanOrEqual(3000);
    expect(report.truncated).toBe(true);
    expect(report.csv.trimEnd().split('\r\n').at(-1)).toContain(
      `${String(50 - report.rows)} more rows with problems aren’t listed`,
    );
  });
});
