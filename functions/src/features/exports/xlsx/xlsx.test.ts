import {
  EXPORT_FILE_MAX_BYTES,
  EXPORT_HISTORY_MAX_ROWS,
  historySheet,
  type ExportCell,
  type ExportMovement,
  type ExportSheet,
} from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import { createReadBudget, inspectImportFile, readImportSheet } from '../../imports/reader';
import { openZip } from '../../imports/reader/zip';
import { cellText, columnName, writeXlsx, XLSX_CELL_MAX_CHARS } from './xlsx';

const MONEY = '"CA$"#,##0.00';
const CAPS = { fileBytes: EXPORT_FILE_MAX_BYTES, rows: 5_000 };

const t = (v: string): ExportCell => ({ t: 'text', v });
const sheet = (rows: ExportCell[][], name = 'Items'): ExportSheet => ({
  name,
  columns: [
    { header: 'Name', width: 20 },
    { header: 'Qty', width: 8 },
    { header: 'When', width: 12 },
  ],
  rows,
});

/** One part of the archive, as text. */
async function part(bytes: Buffer, name: string): Promise<string> {
  const zip = await openZip(bytes, createReadBudget());
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of zip.read(name, 100 * 1024 * 1024)) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    zip.close();
  }
}

/** The sheet as our own import reads it: the round-trip's first half (D-173). */
async function readBack(bytes: Buffer, sheetName?: string) {
  const read = await readImportSheet(bytes, {
    kind: 'xlsx',
    caps: CAPS,
    ...(sheetName === undefined ? {} : { sheetName }),
  });
  return read.rows.map((r) => r.cells);
}

describe('columnName', () => {
  it.each([
    [0, 'A'],
    [25, 'Z'],
    [26, 'AA'],
    [51, 'AZ'],
    [52, 'BA'],
    [701, 'ZZ'],
    [702, 'AAA'],
  ])('%d → %s', (index, name) => {
    expect(columnName(index)).toBe(name);
  });
});

describe('cellText', () => {
  it('keeps line breaks as \\n and drops what XML cannot hold', () => {
    expect(cellText('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
    expect(cellText('bell\u0007 nul\u0000 tab\t ok')).toBe('bell nul tab\t ok');
    expect(cellText('lone \uD800 half \uDC00 pair 😀')).toBe('lone  half  pair 😀');
    expect(cellText('￾￿')).toBe('');
  });

  it("stops at Excel's 32,767 characters without splitting a pair", () => {
    expect(cellText('x'.repeat(40_000))).toHaveLength(XLSX_CELL_MAX_CHARS);
    const split = cellText(`${'x'.repeat(XLSX_CELL_MAX_CHARS - 1)}😀`);
    expect(split).toHaveLength(XLSX_CELL_MAX_CHARS - 1);
  });
});

describe('writeXlsx, read back by our own import reader', () => {
  it('a valid workbook: the sheets, the header and every kind of cell', async () => {
    const bytes = writeXlsx(
      [
        sheet([
          [t('Black ink'), { t: 'number', v: 2.5 }, { t: 'date', serial: 46_335 }],
          [t('Gold & <foil> "x"'), { t: 'number', v: -0 }, { t: 'datetime', serial: 46_335.625 }],
          [t('Two\nlines'), { t: 'number', v: 12.5, money: true }, null],
          [null, null, null],
        ]),
        sheet([[t('second')]], 'Stock history'),
      ],
      MONEY,
    );
    const overview = await inspectImportFile(bytes, { kind: 'xlsx', caps: CAPS });
    expect(overview.format).toBe('xlsx');
    expect(overview.sheets.map((s) => [s.name, s.headerRow])).toEqual([
      ['Items', 0],
      ['Stock history', 0],
    ]);
    expect(await readBack(bytes)).toEqual([
      ['Name', 'Qty', 'When'],
      ['Black ink', 2.5, { date: '2026-11-09' }],
      ['Gold & <foil> "x"', 0, { date: '2026-11-09' }],
      ['Two\nlines', 12.5],
    ]);
    expect(await readBack(bytes, 'Stock history')).toEqual([['Name', 'Qty', 'When'], ['second']]);
  });

  it('never writes a formula; text that starts like one keeps its value and gets the quote prefix', async () => {
    const hostile = ['=1+1', '+1 555', '-5 mm', '@SUM(A1)', '\tTab', "=cmd|' /C calc'!A0"];
    const bytes = writeXlsx([sheet(hostile.map((v) => [t(v)]))], MONEY);
    const xml = await part(bytes, 'xl/worksheets/sheet1.xml');
    expect(xml).not.toMatch(/<f[\s>]/);
    // Every hostile cell is an inline string with style 5 (quote prefix).
    for (const [i] of hostile.entries()) {
      expect(xml).toContain(`<c r="A${String(i + 2)}" s="5" t="inlineStr">`);
    }
    const styles = await part(bytes, 'xl/styles.xml');
    const xfs = styles.slice(styles.indexOf('<cellXfs')).match(/<xf [^>]*>/g) ?? [];
    expect(xfs[5]).toContain('quotePrefix="1"');
    expect(xfs[0]).not.toContain('quotePrefix');
    // The value itself is unchanged: no apostrophe, so it goes back through Import as it was
    // (Import trims cells, so the leading tab goes there, as for any file).
    expect((await readBack(bytes)).slice(1).map((r) => r[0])).toEqual(hostile.map((v) => v.trim()));
  });

  it('a header that starts like a formula is bold and quoted too', async () => {
    const bytes = writeXlsx(
      [{ name: 'Items', columns: [{ header: '=Size', width: 10 }], rows: [] }],
      MONEY,
    );
    expect(await part(bytes, 'xl/worksheets/sheet1.xml')).toContain(
      '<c r="A1" s="8" t="inlineStr">',
    );
  });

  it('plain text has no style; lines wrap; dates, times and money have their formats', async () => {
    const bytes = writeXlsx(
      [
        sheet([
          [t('plain'), { t: 'number', v: 1 }, { t: 'date', serial: 1 }],
          [t('a\nb'), { t: 'number', v: 1, money: true }, { t: 'datetime', serial: 1.5 }],
          [t('=a\nb')],
        ]),
      ],
      MONEY,
    );
    const xml = await part(bytes, 'xl/worksheets/sheet1.xml');
    expect(xml).toContain('<c r="A2" t="inlineStr">');
    expect(xml).toContain('<c r="B2"><v>1</v></c>');
    expect(xml).toContain('<c r="C2" s="2"><v>1</v></c>');
    expect(xml).toContain('<c r="A3" s="6" t="inlineStr">');
    expect(xml).toContain('<c r="B3" s="4"><v>1</v></c>');
    expect(xml).toContain('<c r="C3" s="3"><v>1.5</v></c>');
    expect(xml).toContain('<c r="A4" s="7" t="inlineStr">');
    expect(xml).toContain(
      '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
    );
    expect(xml).toContain('<autoFilter ref="A1:C4"/>');
    const styles = await part(bytes, 'xl/styles.xml');
    expect(styles).toContain('<numFmt numFmtId="164" formatCode="&quot;CA$&quot;#,##0.00"/>');
    const workbook = await part(bytes, 'xl/workbook.xml');
    expect(workbook).toContain(
      `<definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'Items'!$A$1:$C$4</definedName>`,
    );
  });

  it('holds no macros, external links, shared strings or other parts', async () => {
    const bytes = writeXlsx([sheet([])], MONEY);
    const zip = await openZip(bytes, createReadBudget());
    try {
      expect([...zip.names].sort()).toEqual([
        '[Content_Types].xml',
        '_rels/.rels',
        'xl/_rels/workbook.xml.rels',
        'xl/styles.xml',
        'xl/workbook.xml',
        'xl/worksheets/sheet1.xml',
      ]);
    } finally {
      zip.close();
    }
  });

  it('the same content gives the same bytes', () => {
    const rows = [[t('a'), { t: 'number', v: 1 } as ExportCell]];
    expect(writeXlsx([sheet(rows)], MONEY).equals(writeXlsx([sheet(rows)], MONEY))).toBe(true);
  });

  it('refuses a sheet name Excel would refuse, and an empty workbook', () => {
    expect(() => writeXlsx([sheet([], 'a/b')], MONEY)).toThrow();
    expect(() => writeXlsx([sheet([], 'x'.repeat(32))], MONEY)).toThrow();
    expect(() => writeXlsx([], MONEY)).toThrow();
  });
});

describe('the largest history a file holds (D-173)', () => {
  it(`${String(EXPORT_HISTORY_MAX_ROWS)} changes fit in 10 MB and open in our reader`, async () => {
    const movements: ExportMovement[] = Array.from({ length: EXPORT_HISTORY_MAX_ROWS }, (_, i) => ({
      createdAtMs: Date.UTC(2026, 0, 1) + i * 397_000,
      itemId: `item${String(i % 900)}`,
      itemName: `Item number ${String(i % 900)} with a longer name`,
      unit: 'each',
      delta: (i % 7) - 3,
      previousQuantity: 100 + (i % 13),
      newQuantity: 97 + (i % 17),
      sourceType: 'manual',
      confirmed: i % 11 === 0,
      note: i % 5 === 0 ? `Used on job ${String(i)} for the front counter` : undefined,
      performedByName: `Person ${String(i % 25)}`,
    }));
    const started = Date.now();
    const history = historySheet({
      movements,
      skuByItem: new Map(
        Array.from({ length: 900 }, (_, i) => [`item${String(i)}`, `SKU-${String(i)}`]),
      ),
      timeZone: 'America/Toronto',
    });
    const bytes = writeXlsx([sheet([]), history], MONEY);
    const took = Date.now() - started;
    expect(bytes.length).toBeLessThan(EXPORT_FILE_MAX_BYTES);
    // Our import's ZIP checks pass (entries, sizes, ratio), so the file is well formed.
    const zip = await openZip(bytes, createReadBudget());
    zip.close();
    // Recorded for the report: the build is a few seconds at most.
    console.info(`70,000-row history: ${String(bytes.length)} bytes in ${String(took)} ms`);
    expect(took).toBeLessThan(30_000);
  }, 60_000);
});
