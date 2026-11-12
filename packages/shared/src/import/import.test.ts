import { describe, expect, it } from 'vitest';

import type { ImportCell } from './cells';
import { classifyImportRows, type ImportClassifyContext } from './classify';
import { columnNames, suggestMapping } from './headers';
import {
  EXISTING,
  FIELD_IDS,
  FIELDS,
  ITEM_IDS,
  REF_IDS,
  REFERENCE_COUNTS,
  REFERENCES,
  UNITS,
} from './import-fixtures';
import { rowProblemText } from './problems';
import { buildProblemReport, csvField, neutralizeCell } from './report';
import { normalizeImportRow } from './row';
import {
  importMappingSchema,
  importOptionsSchema,
  IMPORT_OPTION_DEFAULTS,
  mappingCanCreate,
  type ImportOptions,
} from './targets';

/** One sheet's columns: every target, and each custom field by label. */
const HEADERS = [
  'Name',
  'SKU',
  'Qty',
  'Unit',
  'Decimals',
  'Min',
  'Cost',
  'Description',
  'Order link',
  'Category',
  'Supplier',
  'Location',
  'Colour',
  'Finish',
  'Expiry',
  'Hazmat',
  'Width',
];
const COLUMNS = columnNames(HEADERS);
const MAPPING = suggestMapping({ headers: HEADERS, fields: FIELDS }).mapping;

type Row = Partial<Record<(typeof HEADERS)[number], ImportCell>>;
const cellsOf = (row: Row): ImportCell[] => HEADERS.map((header) => row[header] ?? null);

const OPTIONS: ImportOptions = {
  ...IMPORT_OPTION_DEFAULTS,
  quantityMode: 'set',
  decimalSeparator: '.',
};

function run(
  rows: Row[],
  options: Partial<ImportOptions> = {},
  extra: Partial<ImportClassifyContext> = {},
) {
  const opts = { ...OPTIONS, ...options };
  const normalized = rows.map((row, i) =>
    normalizeImportRow(i + 2, cellsOf(row), {
      mapping: MAPPING,
      columns: COLUMNS,
      options: opts,
      units: UNITS,
      fields: FIELDS,
    }),
  );
  return classifyImportRows(normalized, {
    options: opts,
    mapping: MAPPING,
    columns: COLUMNS,
    units: UNITS,
    fields: FIELDS,
    allowNegativeStock: false,
    existing: EXISTING,
    references: REFERENCES,
    referenceCounts: REFERENCE_COUNTS,
    ...extra,
  });
}
const one = (
  row: Row,
  options: Partial<ImportOptions> = {},
  extra: Partial<ImportClassifyContext> = {},
) => {
  const result = run([row], options, extra).rows[0];
  if (result === undefined) throw new Error('no row');
  return result;
};
const codes = (
  row: Row,
  options: Partial<ImportOptions> = {},
  extra: Partial<ImportClassifyContext> = {},
) => one(row, options, extra).problems.map((p) => p.code);
const NEW = { Name: 'Cyan ink', Unit: 'box', Hazmat: 'no' } satisfies Row;

describe('options and mapping', () => {
  it('the quantity mode has no default: a config without it is refused (§17 Q2)', () => {
    const rest = Object.fromEntries(
      Object.entries(OPTIONS).filter(([key]) => key !== 'quantityMode'),
    );
    expect(importOptionsSchema.safeParse(rest).success).toBe(false);
    expect(importOptionsSchema.safeParse(OPTIONS).success).toBe(true);
    expect(IMPORT_OPTION_DEFAULTS).not.toHaveProperty('quantityMode');
  });

  it('a column is used once; targets are known; Name and Unit allow creating', () => {
    expect(importMappingSchema.safeParse({ name: 0, sku: 0 }).success).toBe(false);
    expect(importMappingSchema.safeParse({ colour: 1 }).success).toBe(false);
    expect(importMappingSchema.safeParse(MAPPING).success).toBe(true);
    expect(mappingCanCreate(MAPPING)).toBe(true);
    expect(mappingCanCreate({ name: 0 })).toBe(false);
  });
});

describe('normalization (§5.1)', () => {
  const normalize = (row: Row, options: Partial<ImportOptions> = {}) =>
    normalizeImportRow(2, cellsOf(row), {
      mapping: MAPPING,
      columns: COLUMNS,
      options: { ...OPTIONS, ...options },
      units: UNITS,
      fields: FIELDS,
    });

  it('names and SKUs: NFKC, whitespace collapsed; units by label ignoring case', () => {
    const { values, problems } = normalize({
      Name: '  Ｃｙａｎ   ink\t700 ml ',
      SKU: ' INK-CY ',
      Unit: 'BOX',
      Decimals: '0',
    });
    expect(problems).toEqual([]);
    expect(values).toMatchObject({
      name: 'Cyan ink 700 ml',
      sku: 'INK-CY',
      unit: 'box',
      decimals: 0,
    });
  });

  it('a blank cell leaves its key out: an import never clears a field (§5.4)', () => {
    const { values } = normalize({ Name: 'Glue', Description: '   ', Cost: '', Supplier: null });
    expect(Object.keys(values).sort()).toEqual(['custom', 'name']);
  });

  it('description keeps its lines; the order link follows the item form (D-097)', () => {
    const { values, problems } = normalize({
      Description: 'Line one\r\nLine  two',
      'Order link': 'shop.example.com/ink',
    });
    expect(problems).toEqual([]);
    expect(values.description).toBe('Line one\nLine two');
    expect(values.orderLink).toBe('https://shop.example.com/ink');
    expect(normalize({ 'Order link': 'javascript:alert(1)' }).problems).toEqual([
      {
        code: 'ROW_LINK_INVALID',
        column: 'Order link',
        value: 'javascript:alert(1)',
        reason: 'notHttps',
      },
    ]);
  });

  it('custom values by type: a choice by label, a date, yes/no, a number', () => {
    const { values, problems } = normalize({
      Colour: 'red',
      Expiry: '2027-01-31',
      Hazmat: 'Y',
      Width: '54.5',
      Finish: 'Matte',
    });
    expect(problems).toEqual([]);
    expect(values.custom).toEqual({
      [FIELD_IDS.colour]: { value: 'optRedAA', text: 'red' },
      [FIELD_IDS.expiry]: { value: { date: Date.UTC(2027, 0, 31) }, text: '2027-01-31' },
      [FIELD_IDS.hazmat]: { value: true, text: 'Y' },
      [FIELD_IDS.width]: { value: 54.5, text: '54.5' },
      [FIELD_IDS.finish]: { value: 'Matte', text: 'Matte' },
    });
    expect(
      normalize({ Colour: 'Green', Hazmat: 'maybe', Expiry: '31/01/2027' }).problems.map(
        (p) => p.reason,
      ),
    ).toEqual(['select', 'date', 'yesNo']);
    expect(normalize({ Finish: 'x'.repeat(501) }).problems).toEqual([
      { code: 'ROW_TOO_LONG', column: 'Finish', limit: 500 },
    ]);
  });

  it('cells that can’t be read are problems naming their column', () => {
    const { problems } = normalize({
      Qty: '12a',
      Unit: 'pallet',
      Decimals: '4',
      Min: '-1',
      Cost: '12.505',
      Name: 'x'.repeat(121),
    });
    expect(problems.map((p) => [p.code, p.column])).toEqual([
      ['ROW_TOO_LONG', 'Name'],
      ['ROW_NUMBER_INVALID', 'Qty'],
      ['ROW_UNIT_UNKNOWN', 'Unit'],
      ['ROW_NUMBER_INVALID', 'Decimals'],
      ['ROW_NEGATIVE', 'Min'],
      ['ROW_COST_INVALID', 'Cost'],
    ]);
  });

  it('unit cost through the money helper: 1.15 is 115, never 114.99… (D-136)', () => {
    expect(normalize({ Cost: '1.15' }).values.unitCostMinor).toBe(115);
    expect(normalize({ Cost: '1.234,56' }, { decimalSeparator: ',' }).values.unitCostMinor).toBe(
      123_456,
    );
    expect(normalize({ Cost: 0.29 }).values.unitCostMinor).toBe(29);
  });

  it('"Don’t change quantities": the column is never read', () => {
    const { values, problems } = normalize({ Qty: 'not a number' }, { quantityMode: 'ignore' });
    expect(values.quantity).toBeUndefined();
    expect(problems).toEqual([]);
  });
});

describe('classification (§6)', () => {
  it('New: every value, with its diff and what it would write', () => {
    const row = one({
      ...NEW,
      SKU: 'INK-CY',
      Qty: '4',
      Min: '1',
      Cost: '9.99',
      Category: 'ink',
      Supplier: 'Grand & Toy',
      Colour: 'Red',
    });
    expect(row.outcome).toBe('new');
    expect(row.write).toEqual({
      name: 'Cyan ink',
      sku: 'INK-CY',
      unit: 'box',
      precision: 0,
      minQuantity: 1,
      unitCostMinor: 999,
      refs: { category: { id: REF_IDS.ink }, supplier: { create: 'Grand & Toy' } },
      custom: { [FIELD_IDS.colour]: 'optRedAA', [FIELD_IDS.hazmat]: false },
      quantity: { mode: 'set', to: 4 },
    });
    expect(row.changes).toContainEqual({ field: 'supplier', from: null, to: 'Grand & Toy' });
    expect(row.changes).toContainEqual({ field: 'category', from: null, to: 'Ink' });
  });

  it('a new item needs a name, a unit it knows, and its required fields', () => {
    expect(codes({ Unit: 'box', Hazmat: 'no' })).toEqual(['ROW_NAME_MISSING']);
    expect(codes({ Name: 'Glue', Hazmat: 'no' })).toEqual(['ROW_UNIT_MISSING']);
    expect(codes({ Name: 'Glue', Unit: 'pallet', Hazmat: 'no' })).toEqual(['ROW_UNIT_UNKNOWN']);
    expect(codes({ Name: 'Glue', Unit: 'box' })).toEqual(['ROW_REQUIRED_FIELD']);
    expect(one({ Name: 'Glue', Unit: 'box' }).problems[0]?.column).toBe('Hazmat');
    // The row's message names the field.
    const [problem] = one({ Name: 'Glue', Unit: 'box' }).problems;
    expect(problem === undefined ? '' : rowProblemText(problem)).toBe(
      'Hazmat is required for new items.',
    );
    // An existing item that never had a Hazmat value can still be updated (the edit rule), and
    // one that has it keeps it: a blank cell clears nothing.
    expect(one({ Name: 'Cable roll', Qty: '3' })).toMatchObject({
      outcome: 'updated',
      problems: [],
    });
    const kept = one({ SKU: 'ink-bk', Qty: '9' });
    expect(kept.problems).toEqual([]);
    expect(kept.write?.custom).toEqual({});
    // A blank quantity starts at 0; a new item never starts below 0.
    expect(one({ ...NEW }).write?.quantity).toEqual({ mode: 'set', to: 0 });
    expect(codes({ ...NEW, Qty: '-1' })).toEqual(['ROW_NEGATIVE']);
    expect(codes({ ...NEW, Qty: '1.5' })).toEqual(['ROW_TOO_PRECISE']);
    expect(one({ ...NEW, Unit: 'kg', Qty: '1.5' }).outcome).toBe('new');
  });

  it('Updated by SKU: only what differs, from what the item has', () => {
    const row = one({
      SKU: 'ink-bk',
      Name: 'Black ink, 700 ml',
      Qty: '9',
      Cost: '13.00',
      Min: '2',
    });
    expect(row).toMatchObject({
      outcome: 'updated',
      itemId: ITEM_IDS.ink,
      baseVersion: 3,
      baseQuantity: 7,
    });
    expect(row.changes).toEqual([
      { field: 'name', from: 'Black ink 700 ml', to: 'Black ink, 700 ml' },
      { field: 'unitCost', from: 1250, to: 1300 },
      { field: 'quantity', mode: 'set', from: 7, to: 9 },
    ]);
    expect(row.write).toEqual({
      name: 'Black ink, 700 ml',
      unitCostMinor: 1300,
      refs: {},
      custom: {},
      quantity: { mode: 'set', to: 9 },
    });
  });

  it('blank cells keep what’s there: an update with only blanks is No change', () => {
    const row = one({ SKU: 'INK-BK', Name: '', Cost: '', Description: '', Supplier: '' });
    expect(row.outcome).toBe('unchanged');
    expect(row.write).toBeUndefined();
  });

  it('the same values are No change; existing items skipped or treated as problems', () => {
    expect(one({ SKU: 'INK-BK', Qty: '7', Cost: '12.50', Category: 'Ink' }).outcome).toBe(
      'unchanged',
    );
    expect(one({ SKU: 'INK-BK', Qty: '9' }, { existing: 'skip' })).toMatchObject({
      outcome: 'unchanged',
      skipped: true,
      changes: [],
    });
    expect(codes({ SKU: 'INK-BK' }, { existing: 'fail' })).toEqual(['ROW_EXISTS']);
    expect(codes({ ...NEW }, { createNew: false })).toEqual(['ROW_NO_MATCH']);
  });

  it('matching by name: without a SKU, or by name when chosen; two items with the name is a Problem', () => {
    expect(one({ Name: 'cable  ROLL', Qty: '13.25' })).toMatchObject({
      outcome: 'updated',
      itemId: ITEM_IDS.cable,
    });
    expect(one({ Name: 'Gloves', Qty: '1' }).problems).toEqual([
      { code: 'ROW_AMBIGUOUS_NAME', value: 'Gloves', count: 2 },
    ]);
    // A SKU no item has: a new item when matching by SKU, the named item when matching by name.
    expect(one({ Name: 'Cable roll', SKU: 'CBL-1', Unit: 'm', Hazmat: 'no' }).outcome).toBe('new');
    expect(one({ Name: 'Cable roll', SKU: 'CBL-1' }, { matchKey: 'name' })).toMatchObject({
      outcome: 'updated',
      itemId: ITEM_IDS.cable,
      changes: [{ field: 'sku', from: null, to: 'CBL-1' }],
    });
  });

  it('an archived match is a Problem, by SKU or by name: never updated', () => {
    expect(codes({ SKU: 'TON-1', Qty: '3' })).toEqual(['ROW_ITEM_ARCHIVED']);
    expect(codes({ Name: 'Old toner', Qty: '3' })).toEqual(['ROW_ITEM_ARCHIVED']);
    expect(one({ SKU: 'TON-1', Qty: '3' }).write).toBeUndefined();
  });

  it('a row’s SKU matches first: an archived item’s SKU is that item; another item’s SKU is that item', () => {
    expect(codes({ Name: 'Cable roll', SKU: 'TAPE-OLD' }, { matchKey: 'name' })).toEqual([
      'ROW_ITEM_ARCHIVED',
    ]);
    expect(one({ Name: 'Cable roll', SKU: 'INK-BK' }, { matchKey: 'name' })).toMatchObject({
      itemId: ITEM_IDS.ink,
      changes: [{ field: 'name', from: 'Black ink 700 ml', to: 'Cable roll' }],
    });
    // The same SKU in another case is no change.
    expect(one({ SKU: 'ink-bk' }).outcome).toBe('unchanged');
  });

  it('units and decimals never change on an existing item; the same unit in another case is fine', () => {
    expect(codes({ SKU: 'INK-BK', Unit: 'each' })).toEqual(['ROW_UNIT_CHANGE']);
    expect(codes({ SKU: 'INK-BK', Decimals: '2' })).toEqual(['ROW_UNIT_CHANGE']);
    expect(one({ SKU: 'INK-BK', Unit: 'BOX', Decimals: '0' }).outcome).toBe('unchanged');
  });

  it('duplicates in the file: every copy is a Problem, naming the others', () => {
    const { rows } = run([
      { ...NEW, SKU: 'DUP-1' },
      { ...NEW, Name: 'Other', SKU: 'dup-1' },
      { ...NEW, Name: 'Twin' },
      { ...NEW, Name: 'twin ' },
      { ...NEW, Name: 'Twin', SKU: 'TW-2' },
    ]);
    expect(rows.map((row) => row.outcome)).toEqual([
      'problem',
      'problem',
      'problem',
      'problem',
      'new',
    ]);
    // Each copy names the key and its own value as written (D-159).
    expect(rows[0]?.problems).toEqual([
      { code: 'ROW_DUPLICATE_IN_FILE', rows: [3], reason: 'sku', value: 'DUP-1' },
    ]);
    expect(rows[1]?.problems).toEqual([
      { code: 'ROW_DUPLICATE_IN_FILE', rows: [2], reason: 'sku', value: 'dup-1' },
    ]);
    expect(rows[2]?.problems).toEqual([
      { code: 'ROW_DUPLICATE_IN_FILE', rows: [5], reason: 'name', value: 'Twin' },
    ]);
  });
});

describe('quantity modes (§6, §17 Q2, Q15)', () => {
  it('set replaces; below 0 only with "allow negative stock"', () => {
    expect(one({ SKU: 'INK-BK', Qty: '20' }).changes).toEqual([
      { field: 'quantity', mode: 'set', from: 7, to: 20 },
    ]);
    expect(codes({ SKU: 'INK-BK', Qty: '-2' })).toEqual(['ROW_NEGATIVE']);
    expect(one({ SKU: 'INK-BK', Qty: '-2' }, {}, { allowNegativeStock: true }).outcome).toBe(
      'updated',
    );
  });

  it('add adds 0 or more, exactly; 0 is no change; a negative is a Problem', () => {
    expect(one({ Name: 'Cable roll', Qty: '0.1' }, { quantityMode: 'add' })).toMatchObject({
      changes: [{ field: 'quantity', mode: 'add', from: 12.5, add: 0.1, to: 12.6 }],
      write: { quantity: { mode: 'add', add: 0.1 } },
    });
    expect(one({ SKU: 'INK-BK', Qty: '0' }, { quantityMode: 'add' }).outcome).toBe('unchanged');
    expect(codes({ SKU: 'INK-BK', Qty: '-1' }, { quantityMode: 'add' })).toEqual(['ROW_NEGATIVE']);
  });

  it('ignore never reads quantities', () => {
    expect(one({ SKU: 'INK-BK', Qty: '20' }, { quantityMode: 'ignore' }).outcome).toBe('unchanged');
  });

  // The commit relies on this (commit.ts, quantityOf): a new item's write is its starting stock,
  // `set`, whatever the job's mode; 0 when quantities aren't read.
  it.each([
    ['set', 40],
    ['add', 40],
    ['ignore', 0],
  ] as const)('a new item under %s: its write sets the starting stock to %d', (mode, to) => {
    expect(one({ ...NEW, Qty: '40' }, { quantityMode: mode })).toMatchObject({
      outcome: 'new',
      write: { quantity: { mode: 'set', to } },
    });
  });

  it('too many decimals for the item is a Problem; nothing is rounded', () => {
    const row = one({ Name: 'Cable roll', Qty: '12.505' });
    expect(row.problems).toEqual([
      { code: 'ROW_TOO_PRECISE', column: 'Qty', value: '12.505', limit: 2 },
    ]);
    expect(row.write).toBeUndefined();
    expect(codes({ SKU: 'INK-BK', Min: '2.5' })).toEqual(['ROW_TOO_PRECISE']);
  });
});

describe('references and custom values', () => {
  it('known names by their ID; archived ones are Problems; unknown ones as chosen', () => {
    expect(one({ SKU: 'INK-BK', Supplier: 'ACME' }).changes).toEqual([
      { field: 'supplier', from: null, to: 'Acme' },
    ]);
    expect(codes({ SKU: 'INK-BK', Category: 'paper' })).toEqual(['ROW_REF_ARCHIVED']);
    expect(one({ SKU: 'INK-BK', Supplier: 'Grand & Toy' }).write?.refs).toEqual({
      supplier: { create: 'Grand & Toy' },
    });
    expect(one({ SKU: 'INK-BK', Supplier: 'Grand & Toy' }, { unknownRefs: 'blank' }).outcome).toBe(
      'unchanged',
    );
    expect(codes({ SKU: 'INK-BK', Supplier: 'Grand & Toy' }, { unknownRefs: 'error' })).toEqual([
      'ROW_REF_UNKNOWN',
    ]);
  });

  it('new names are listed once each, and only within the 500 cap, archived included (D-073)', () => {
    const { rows, summary } = run(
      [
        { ...NEW, Name: 'A', Supplier: 'Grand & Toy' },
        { ...NEW, Name: 'B', Supplier: 'grand & toy' },
        { ...NEW, Name: 'C', Supplier: 'Staples' },
      ],
      {},
      { referenceCounts: { ...REFERENCE_COUNTS, supplier: 499 } },
    );
    expect(rows.map((row) => row.outcome)).toEqual(['new', 'new', 'problem']);
    expect(rows[2]?.problems.map((p) => p.code)).toEqual(['ROW_REF_LIMIT']);
    expect(summary.newReferences.supplier).toEqual(['Grand & Toy']);
  });

  it('an archived choice stays where the item has it, and can’t be given anew', () => {
    expect(one({ SKU: 'INK-BK', Colour: 'Blue' }).outcome).toBe('unchanged');
    expect(codes({ ...NEW, Colour: 'Blue' })).toEqual(['ROW_CUSTOM_INVALID']);
    expect(one({ SKU: 'INK-BK', Colour: 'red', Hazmat: 'yes' }).changes).toEqual([
      { field: `custom:${FIELD_IDS.colour}`, from: 'Blue', to: 'Red' },
      { field: `custom:${FIELD_IDS.hazmat}`, from: false, to: true },
    ]);
  });
});

describe('the summary', () => {
  it('counts each outcome, and the existing items whose stock changes', () => {
    const { summary } = run([
      { ...NEW },
      { SKU: 'INK-BK', Qty: '9' },
      { SKU: 'INK-BK2', Name: 'Gloves' },
      { Name: 'Cable roll' },
    ]);
    // The owner's staging test: a new item's starting quantity is not a change to stock the
    // company has; the confirm sheet says it apart ("New items start with the file's quantity").
    expect(summary).toMatchObject({
      new: 1,
      updated: 1,
      unchanged: 1,
      problem: 1,
      quantityChanges: 1,
    });
  });
});

describe('the problem report (§6, SECURITY §6.5)', () => {
  it('formula-looking cells are neutralized, the headers and the problem words too', () => {
    for (const text of ['=HYPERLINK("x")', '+1', '-2', '@SUM(A1)', '\tx', '\rx']) {
      expect(neutralizeCell(text)).toBe(`'${text}`);
    }
    expect(neutralizeCell('Glue')).toBe('Glue');
    expect(csvField('=cmd|"/c calc"!A1')).toBe(`"'=cmd|""/c calc""!A1"`);
    expect(csvField('a,b')).toBe('"a,b"');
  });

  it('one line per row with problems: its number, its cells, the problems in words', () => {
    const report = buildProblemReport({
      headers: ['Name', '=Qty'],
      rows: [
        {
          rowNo: 4,
          cells: ['=1+1', 3],
          problems: [{ code: 'ROW_DUPLICATE_IN_FILE', rows: [9], reason: 'sku', value: 'A-9' }],
        },
        { rowNo: 5, cells: ['Fine', 1], problems: [] },
        {
          rowNo: 9,
          cells: ['-2', null],
          problems: [{ code: 'ROW_NAME_MISSING' }, { code: 'ROW_UNIT_MISSING' }],
        },
      ],
    });
    expect(report.startsWith('﻿')).toBe(true);
    expect(report.slice(1).split('\r\n')).toEqual([
      "Row,Name,'=Qty,Problem",
      "4,'=1+1,3,Same SKU (A-9) as row 9. Neither row will be imported.",
      "9,'-2,,Name is empty; a new item needs one. Unit is empty; a new item needs one.",
      '',
    ]);
  });
});
