import { describe, expect, it } from 'vitest';

import { ERROR_CODES } from '../errors/codes';
import { IMPORT_REFUSAL_CODES } from '../errors/import-codes';
import { RATE_LIMIT_NAMES } from '../entitlement/rate-limits';
import {
  cleanImportFileName,
  createImportJobInputSchema,
  IMPORT_CONTENT_TYPES,
  importConfigSchema,
  importJobDocSchema,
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
