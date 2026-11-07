import { readFileSync } from 'node:fs';

import {
  classifyImportRows,
  columnNames,
  normalizeImportRow,
  type ImportCell,
  type ImportOptions,
  type ItemDoc,
  type Unit,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import {
  ImportReadError,
  importReadCaps,
  inspectImportFile,
  readImportSheet,
} from '../features/imports/reader';
import {
  ADD_CHECK_ROWS,
  CHECK_SHEET_NAME,
  checkWorkbook,
  checkZipBomb,
  IGNORE_CHECK_ROWS,
} from './import-fixtures';

/** cloud-check-imports' files, read by the real reader (D-143). */
const caps = importReadCaps({});

describe('the import check files', () => {
  it('the workbook lists its one sheet, with the header row detected', async () => {
    const overview = await inspectImportFile(checkWorkbook(), { kind: 'xlsx', caps });
    expect(overview.sheets.map((s) => [s.name, s.rows, s.columns, s.headerRow])).toEqual([
      [CHECK_SHEET_NAME, 3, 4, 0],
    ]);
    expect(overview.sheets[0]?.preview?.[1]).toEqual(['Black ink', 'INK-BK', '12', 'box']);
  });

  it('the bomb is small enough to upload and refused as unsafe by its ratio', async () => {
    const bomb = checkZipBomb();
    expect(bomb.length).toBeLessThan(100 * 1024);
    const refused = await inspectImportFile(bomb, { kind: 'xlsx', caps }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ImportReadError);
    expect(refused).toMatchObject({ code: 'IMPORT_FILE_UNSAFE', reason: 'zip_ratio' });
  });
});

/**
 * What the add and ignore checks expect from the preview (D-166), with the real reader and the
 * classifier, and the units a new company gets from the seed (the check's company is new).
 */
describe('the add and ignore check files, previewed', () => {
  const seed = JSON.parse(
    readFileSync(new URL('../../../scripts/seed/config.json', import.meta.url), 'utf8'),
  ) as { 'platformConfig/global': { defaultUnits: Unit[] } };
  // The check's company takes the project's list: the seed's, or, on a project seeded before
  // D-070 and not reset since, the old long list. Its units that matter here: `L`, not `litre`.
  const current = seed['platformConfig/global'].defaultUnits;
  const beforeD070: Unit[] = [
    { label: 'each', precision: 0 },
    { label: 'piece', precision: 0 },
    { label: 'box', precision: 0 },
    { label: 'L', precision: 2 },
    { label: 'kg', precision: 3 },
  ];
  const at = Timestamp.fromMillis(0);
  // CC-BASE, as the add check makes it before its import.
  const base = {
    name: 'Cloud base',
    nameLower: 'cloud base',
    sku: 'CC-BASE',
    skuLower: 'cc-base',
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    unit: 'box',
    precision: 0,
    quantity: 3,
    minQuantity: null,
    lowStock: false,
    status: 'active',
    procurement: { state: 'none' },
    createdAt: at,
    createdBy: 'manager',
    createdByName: 'Cloud Check manager',
    updatedAt: at,
    updatedBy: 'manager',
    version: 1,
  } as ItemDoc;

  async function previewOf(
    rows: readonly (readonly string[])[],
    quantityMode: ImportOptions['quantityMode'],
    units: Unit[],
  ) {
    const sheet = await readImportSheet(checkWorkbook(rows), {
      kind: 'xlsx',
      caps: importReadCaps({}),
      sheetName: CHECK_SHEET_NAME,
    });
    const headers: ImportCell[] = [...(sheet.rows[0]?.cells ?? [])];
    const columns = columnNames(headers);
    const mapping = { name: 0, sku: 1, quantity: 2, unit: 3 };
    const options: ImportOptions = {
      matchKey: 'sku',
      existing: 'update',
      createNew: true,
      quantityMode,
      decimalSeparator: '.',
      unknownRefs: 'create',
    };
    const normalized = sheet.rows
      .filter((row) => row.rowNo > 1)
      .map((row) =>
        normalizeImportRow(row.rowNo, row.cells, { mapping, columns, options, units, fields: [] }),
      );
    return classifyImportRows(normalized, {
      options,
      mapping,
      columns,
      units,
      fields: [],
      allowNegativeStock: false,
      existing: [{ id: 'base', item: base, unitCostMinor: null }],
      references: { category: [], supplier: [], location: [] },
      referenceCounts: { category: 0, supplier: 0, location: 0 },
    });
  }

  const lists = [
    ['the current default units', current],
    ['the default units before D-070', beforeD070],
  ] as const;

  it.each(lists)(
    'add, with %s: two New rows starting at the file quantity, CC-BASE + 5, the pcs row a Problem',
    async (_, units) => {
      const { rows, summary } = await previewOf(ADD_CHECK_ROWS, 'add', units);
      expect(summary).toMatchObject({ new: 2, updated: 1, problem: 1 });
      expect(
        rows.map((row) => [row.rowNo, row.outcome, row.write?.unit, row.write?.quantity]),
      ).toEqual([
        [2, 'new', 'box', { mode: 'set', to: 40 }],
        [3, 'new', 'kg', { mode: 'set', to: 6.5 }],
        [4, 'updated', undefined, { mode: 'add', add: 5 }],
        [5, 'problem', undefined, undefined],
      ]);
    },
  );

  it.each(lists)('ignore, with %s: two New rows starting at 0', async (_, units) => {
    const { rows, summary } = await previewOf(IGNORE_CHECK_ROWS, 'ignore', units);
    expect(summary).toMatchObject({ new: 2, updated: 0, problem: 0 });
    expect(rows.map((row) => [row.outcome, row.write?.quantity])).toEqual([
      ['new', { mode: 'set', to: 0 }],
      ['new', { mode: 'set', to: 0 }],
    ]);
  });
});
