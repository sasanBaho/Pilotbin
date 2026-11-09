import { describe, expect, it } from 'vitest';

import { RATE_LIMIT_NAMES } from '../entitlement/rate-limits';
import { ERROR_CODES } from '../errors/codes';
import { neutralizeCell } from '../import/report';
import type { FieldWithId } from '../inventory/custom-values';
import type { CustomFieldDoc } from '../schemas/inventory';
import { exportDataInputSchema, exportDataResultSchema } from '../schemas/exports';
import { zonedDayKey } from '../time/zoned';
import { utcDateCell, zonedDateTimeCell } from './cells';
import { EXPORT_FILE_NAME_PATTERN, exportCompanyPart, exportFileName } from './file-name';
import { startsLikeFormula } from './formula';
import { historySheet, type ExportMovement } from './history-sheet';
import { itemsSheet, moneyFormatCode, type ExportItem } from './items-sheet';
import { EXPORT_HISTORY_MAX_ROWS, historyStartMs } from './limits';

const TORONTO = 'America/Toronto';
const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });

describe('startsLikeFormula (SECURITY §6.5, D-173)', () => {
  it.each([
    '=1+1',
    '+1 555',
    '-5 mm',
    '@SUM(A1)',
    '\tx',
    '\rx',
    '=HYPERLINK("x")',
    "=cmd|' /C calc'!A0",
  ])('%j is treated as a formula', (value) => {
    expect(startsLikeFormula(value)).toBe(true);
  });

  // Excel and Sheets read full-width signs and later characters as text.
  it.each(['Ink', ' =1', '＝1', '＋1', 'a=b', '', '5-1'])('%j is text', (value) => {
    expect(startsLikeFormula(value)).toBe(false);
  });

  it("the CSV report still gets a ' in front through the same check", () => {
    expect(neutralizeCell('=1')).toBe("'=1");
    expect(neutralizeCell('Ink')).toBe('Ink');
  });
});

describe('historyStartMs: the periods, in the company zone', () => {
  // 2026-11-09 15:00 in Toronto (UTC-5).
  const now = Date.UTC(2026, 10, 9, 20, 0);

  it.each([
    ['30d', '2026-10-10'],
    ['3m', '2026-08-09'],
    ['12m', '2025-11-09'],
  ] as const)('%s starts at the beginning of %s, local time', (period, day) => {
    const start = historyStartMs(period, now, TORONTO);
    expect(start).not.toBeNull();
    expect(zonedDayKey(start ?? 0, TORONTO)).toBe(day);
    expect(zonedDayKey((start ?? 0) - 1, TORONTO)).not.toBe(day);
  });

  it('all time has no start', () => {
    expect(historyStartMs('all', now, TORONTO)).toBeNull();
  });

  it('a month without the day keeps to its last day', () => {
    expect(
      zonedDayKey(historyStartMs('3m', Date.UTC(2026, 4, 31, 16), TORONTO) ?? 0, TORONTO),
    ).toBe('2026-02-28');
  });
});

describe('cells', () => {
  it('a custom date (UTC midnight) is its own day, with no zone applied', () => {
    expect(utcDateCell(Date.UTC(2026, 10, 9))).toEqual({ t: 'date', serial: 46_335 });
    expect(utcDateCell(Date.UTC(1970, 0, 1))).toEqual({ t: 'date', serial: 25_569 });
  });

  it('an instant shows as the company clock reads it', () => {
    // 2026-11-09 20:00 UTC is 15:00 in Toronto.
    const cell = zonedDateTimeCell(Date.UTC(2026, 10, 9, 20, 0), TORONTO);
    expect(cell).toEqual({ t: 'datetime', serial: 46_335 + 15 / 24 });
  });
});

const ids = {
  colour: 'colourAAAAAAAAAAAAA1',
  width: 'widthAAAAAAAAAAAAAA1',
  since: 'sinceAAAAAAAAAAAAAA1',
  sealed: 'sealedAAAAAAAAAAAAA1',
  old: 'oldAAAAAAAAAAAAAAAA1',
};

function field(overrides: Partial<CustomFieldDoc>): CustomFieldDoc {
  return {
    label: 'Field',
    type: 'text',
    required: false,
    order: 0,
    status: 'active',
    createdAt: ts(0),
    createdBy: 'aliceUid01',
    updatedAt: ts(0),
    version: 1,
    ...overrides,
  };
}

const FIELDS: FieldWithId[] = [
  { id: ids.width, field: field({ label: 'Width', type: 'number', order: 2 }) },
  {
    id: ids.colour,
    field: field({
      label: 'Colour',
      type: 'select',
      order: 1,
      options: [
        { id: 'opt1', label: 'Black', status: 'active' },
        { id: 'opt2', label: 'Gold', status: 'archived' },
      ],
    }),
  },
  { id: ids.since, field: field({ label: 'Since', type: 'date', order: 3 }) },
  { id: ids.sealed, field: field({ label: 'Sealed', type: 'boolean', order: 4 }) },
  { id: ids.old, field: field({ label: 'Old', order: 0, status: 'archived' }) },
];

function item(overrides: Partial<ExportItem>): ExportItem {
  return {
    id: 'itemAAAAAAAAAAAAAAA1',
    name: 'Black ink',
    quantity: 4,
    unit: 'each',
    precision: 0,
    minQuantity: null,
    categoryId: null,
    supplierId: null,
    locationId: null,
    custom: {},
    lowStock: false,
    status: 'active',
    ...overrides,
  };
}

const NO_NAMES = { categories: new Map(), suppliers: new Map(), locations: new Map() };

describe('itemsSheet', () => {
  it('heads the columns with the names Import matches, then the active fields in order', () => {
    const sheet = itemsSheet({
      items: [],
      fields: FIELDS,
      references: NO_NAMES,
      timeZone: TORONTO,
      includeArchived: false,
    });
    expect(sheet.name).toBe('Items');
    expect(sheet.columns.map((c) => c.header)).toEqual([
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
  });

  it('writes every value as Import reads it back', () => {
    const sheet = itemsSheet({
      items: [
        item({
          sku: 'BI-1',
          quantity: 2.5,
          precision: 1,
          minQuantity: 3,
          unitCostMinor: 1250,
          description: 'Two\nlines',
          orderLink: 'https://example.com/ink',
          categoryId: 'cat1',
          supplierId: 'sup1',
          locationId: 'loc1',
          custom: {
            [ids.colour]: 'opt2',
            [ids.width]: 30,
            [ids.since]: { dateMs: Date.UTC(2026, 0, 2) },
            [ids.sealed]: false,
            [ids.old]: 'hidden',
          },
          lowStock: true,
          lastMovementAtMs: Date.UTC(2026, 10, 9, 20, 0),
        }),
      ],
      fields: FIELDS,
      references: {
        categories: new Map([['cat1', 'Inks']]),
        suppliers: new Map([['sup1', 'Acme']]),
        locations: new Map([['loc1', 'Shelf A']]),
      },
      timeZone: TORONTO,
      includeArchived: false,
    });
    expect(sheet.rows).toEqual([
      [
        { t: 'text', v: 'Black ink' },
        { t: 'text', v: 'BI-1' },
        { t: 'number', v: 2.5 },
        { t: 'text', v: 'each' },
        { t: 'number', v: 1 },
        { t: 'number', v: 3 },
        { t: 'number', v: 12.5, money: true },
        { t: 'text', v: 'Two\nlines' },
        { t: 'text', v: 'https://example.com/ink' },
        { t: 'text', v: 'Inks' },
        { t: 'text', v: 'Acme' },
        { t: 'text', v: 'Shelf A' },
        // An archived option still names the item's value (D-072).
        { t: 'text', v: 'Gold' },
        { t: 'number', v: 30 },
        { t: 'date', serial: 46_024 },
        { t: 'text', v: 'No' },
        { t: 'text', v: 'Yes' },
        { t: 'datetime', serial: 46_335 + 15 / 24 },
      ],
    ]);
  });

  it('leaves blanks blank: no SKU, cost, minimum, references or values', () => {
    const [row] = itemsSheet({
      items: [
        item({ categoryId: 'gone', custom: { [ids.colour]: 'no-such-option', [ids.width]: 'x' } }),
      ],
      fields: FIELDS,
      references: NO_NAMES,
      timeZone: TORONTO,
      includeArchived: false,
    }).rows;
    expect(row?.slice(1, 2)).toEqual([null]);
    expect(row?.slice(5, 7)).toEqual([null, null]);
    expect(row?.slice(9, 16)).toEqual([null, null, null, null, null, null, null]);
  });

  it('archived items only when asked, with a Status column; sorted by name', () => {
    const items = [
      item({ id: 'b', name: 'beta' }),
      item({ id: 'a', name: 'Alpha', status: 'archived' }),
      item({ id: 'c', name: 'Item 10' }),
      item({ id: 'd', name: 'Item 9' }),
    ];
    const base = { fields: [], references: NO_NAMES, timeZone: TORONTO };
    const active = itemsSheet({ ...base, items, includeArchived: false });
    expect(active.rows.map((r) => r[0])).toEqual([
      { t: 'text', v: 'beta' },
      { t: 'text', v: 'Item 9' },
      { t: 'text', v: 'Item 10' },
    ]);
    expect(active.columns.map((c) => c.header)).not.toContain('Status');

    const all = itemsSheet({ ...base, items, includeArchived: true });
    const status = all.columns.findIndex((c) => c.header === 'Status');
    expect(all.rows.map((r) => [r[0], r[status]])).toEqual([
      [
        { t: 'text', v: 'Alpha' },
        { t: 'text', v: 'Archived' },
      ],
      [
        { t: 'text', v: 'beta' },
        { t: 'text', v: 'Active' },
      ],
      [
        { t: 'text', v: 'Item 9' },
        { t: 'text', v: 'Active' },
      ],
      [
        { t: 'text', v: 'Item 10' },
        { t: 'text', v: 'Active' },
      ],
    ]);
  });

  it("the cost format shows the company's currency", () => {
    expect(moneyFormatCode('USD')).toBe('"$"#,##0.00');
    expect(moneyFormatCode('CAD')).toBe('"CA$"#,##0.00');
    expect(moneyFormatCode('EUR')).toBe('"€"#,##0.00');
  });
});

describe('historySheet', () => {
  const movement = (overrides: Partial<ExportMovement>): ExportMovement => ({
    createdAtMs: Date.UTC(2026, 10, 9, 20, 0),
    itemId: 'itemA',
    itemName: 'Black ink',
    unit: 'each',
    delta: -2,
    previousQuantity: 6,
    newQuantity: 4,
    sourceType: 'manual',
    confirmed: false,
    performedByName: 'Sam Lee',
    ...overrides,
  });

  it('one row per change, oldest first, with its type, note and who', () => {
    const sheet = historySheet({
      movements: [
        movement({
          createdAtMs: Date.UTC(2026, 10, 9, 21),
          note: '=used on job 12',
          confirmed: true,
        }),
        movement({
          sourceType: 'initial',
          delta: 6,
          previousQuantity: 0,
          newQuantity: 6,
          itemId: 'gone',
        }),
      ],
      skuByItem: new Map([['itemA', 'BI-1']]),
      timeZone: TORONTO,
    });
    expect(sheet.name).toBe('Stock history');
    expect(sheet.columns.map((c) => c.header)).toEqual([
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
    expect(sheet.rows.map((r) => [r[2], r[3], r[7], r[8]])).toEqual([
      [null, { t: 'number', v: 6 }, { t: 'text', v: 'Starting stock' }, null],
      [
        { t: 'text', v: 'BI-1' },
        { t: 'number', v: -2 },
        { t: 'text', v: 'Confirmed' },
        // The text is kept; the writer marks it as text (quote prefix).
        { t: 'text', v: '=used on job 12' },
      ],
    ]);
  });

  it.each([
    ['manual', 'Update'],
    ['delivery', 'Delivery'],
    ['import', 'Import'],
    ['correction', 'Correction'],
  ] as const)('%s is "%s"', (sourceType, label) => {
    const [row] = historySheet({
      movements: [movement({ sourceType })],
      skuByItem: new Map(),
      timeZone: TORONTO,
    }).rows;
    expect(row?.[7]).toEqual({ t: 'text', v: label });
  });
});

describe('the file name (owner, D-173)', () => {
  it.each([
    ['Harbor Print Co.', 'Harbor-Print-Co'],
    ['../../etc/passwd', 'etc-passwd'],
    ['A/B\\C:D*E?F"G<H>I|J', 'A-B-C-D-E-F-G-H-I-J'],
    ['Tab\tand\nnewline\u0000', 'Tab-and-newline'],
    ['Zero​width‮flip', 'Zerowidthflip'],
    ['   ', 'Company'],
    ['...', 'Company'],
    ['Ｆｕｌｌ width', 'Full-width'],
    ['Café Señor 東京', 'Café-Señor-東京'],
  ])('%j → %s', (name, part) => {
    expect(exportCompanyPart(name)).toBe(part);
    expect(exportFileName(name, '2026-11-09')).toMatch(EXPORT_FILE_NAME_PATTERN);
  });

  it('keeps at most 60 characters, never ending in a dash', () => {
    const part = exportCompanyPart(`${'x'.repeat(59)} long tail`);
    expect(Array.from(part).length).toBeLessThanOrEqual(60);
    expect(part.endsWith('-')).toBe(false);
    expect(exportCompanyPart('😀'.repeat(80))).toBe('😀'.repeat(60));
  });

  it('the pattern refuses anything a path could use', () => {
    for (const bad of [
      'Pilotbin-a/b-2026-11-09.xlsx',
      'Pilotbin-a b-2026-11-09.xlsx',
      'Pilotbin--2026-11-09.xlsx',
      'Pilotbin-a-2026-11-09.csv',
      'x.xlsx',
    ]) {
      expect(bad).not.toMatch(EXPORT_FILE_NAME_PATTERN);
    }
  });
});

describe('the callable schemas', () => {
  const input = {
    companyId: '0123456789abcdef0123456789abcdef',
    requestId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    history: '12m',
    includeArchived: false,
  };

  it('takes a history choice and the archived box, nothing else', () => {
    expect(exportDataInputSchema.safeParse(input).success).toBe(true);
    expect(exportDataInputSchema.safeParse({ ...input, history: '2y' }).success).toBe(false);
    expect(exportDataInputSchema.safeParse({ ...input, format: 'csv' }).success).toBe(false);
    const missing: Record<string, unknown> = { ...input };
    delete missing['includeArchived'];
    expect(exportDataInputSchema.safeParse(missing).success).toBe(false);
  });

  it('answers a named file in base64, with its row counts', () => {
    const result = {
      fileName: 'Pilotbin-Harbor-2026-11-09.xlsx',
      contentBase64: 'UEsDBA==',
      itemRows: 3,
      historyRows: 0,
    };
    expect(exportDataResultSchema.safeParse(result).success).toBe(true);
    expect(
      exportDataResultSchema.safeParse({ ...result, contentBase64: 'not base64!' }).success,
    ).toBe(false);
    expect(
      exportDataResultSchema.safeParse({ ...result, historyRows: EXPORT_HISTORY_MAX_ROWS + 1 })
        .success,
    ).toBe(false);
  });

  it('its rate limit and error codes exist', () => {
    expect(RATE_LIMIT_NAMES).toContain('exportsPerHourPerUser');
    expect(ERROR_CODES).toEqual(
      expect.arrayContaining(['EXPORT_HISTORY_TOO_LARGE', 'EXPORT_TOO_LARGE', 'EXPORT_TIMEOUT']),
    );
  });
});
