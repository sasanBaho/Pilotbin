import { describe, expect, it } from 'vitest';

import { sheetXml, stylesXml, xlsxFile, type CellSpec } from './fixtures.testkit';
import { importReadCaps, inspectImportFile, readImportSheet } from './index';
import { isDateFormat, serialToDate } from './xlsx';

const caps = importReadCaps({});
const read = (bytes: Buffer, sheetName?: string) =>
  readImportSheet(bytes, { kind: 'xlsx', caps, ...(sheetName === undefined ? {} : { sheetName }) });
const csv = (text: string | Buffer) =>
  readImportSheet(typeof text === 'string' ? Buffer.from(text, 'utf8') : text, {
    kind: 'csv',
    caps,
  });

/** A stock list with a title, blank rows, and its headers in row 4. */
function stockList(): Buffer {
  const rows = new Map<number, CellSpec[]>([
    [1, ['Stock list, November']],
    [4, ['Name', 'SKU', 'Qty', 'Unit', 'Arrived', 'Checked', 'Cost']],
    [
      5,
      [
        'Cyan ink',
        { t: 's', v: '0' },
        4,
        'box',
        { s: 1, v: '45961' },
        true,
        { t: 'str', f: 'B5&"x"', v: '12.50' },
      ],
    ],
    [
      7,
      [
        'Black ink',
        'INK-BK',
        { f: 'SUM(C5:C6)' },
        'box',
        { s: 2, v: '45961.75' },
        false,
        { t: 'e', v: '#N/A' },
      ],
    ],
  ]);
  return xlsxFile({
    sheets: [
      {
        name: 'Stock',
        xml: sheetXml(rows, {
          dimension: 'A1:G7',
          extra: '<mergeCells count="1"><mergeCell ref="A1:G1"/></mergeCells>',
        }),
      },
      { name: 'Notes', xml: sheetXml([['Just a note']]) },
    ],
    sharedStrings: ['INK-CY'],
    styles: stylesXml([0, 14, 164], { 164: 'yyyy-mm-dd hh:mm' }),
  });
}

describe('the xlsx reader (D-133 §3)', () => {
  it('reads a sheet: shared and inline strings, numbers, booleans, dates by format, cached formula values', async () => {
    const sheet = await read(stockList());
    expect(sheet).toMatchObject({
      format: 'xlsx',
      sheetName: 'Stock',
      columns: 7,
      emptyFormulaCells: 1,
    });
    expect(sheet.rows).toEqual([
      { rowNo: 1, cells: ['Stock list, November'] },
      { rowNo: 4, cells: ['Name', 'SKU', 'Qty', 'Unit', 'Arrived', 'Checked', 'Cost'] },
      { rowNo: 5, cells: ['Cyan ink', 'INK-CY', 4, 'box', { date: '2025-10-31' }, true, '12.50'] },
      // A formula with no stored value is empty (and counted); an error cell is its text.
      {
        rowNo: 7,
        cells: ['Black ink', 'INK-BK', null, 'box', { date: '2025-10-31' }, false, '#N/A'],
      },
    ]);
  });

  it('formulas are never evaluated: the cached value, even for =HYPERLINK and =cmd|', async () => {
    const xml = sheetXml([
      [{ t: 'str', f: 'HYPERLINK("https://evil.example","click")', v: 'click' }],
      [{ f: "cmd|' /C calc'!A0", v: '0' }],
      [{ t: 'str', f: 'NOW()' }],
    ]);
    const sheet = await read(xlsxFile({ sheets: [{ name: 'S', xml }] }));
    expect(sheet.rows.map((row) => row.cells)).toEqual([['click'], [0]]);
    expect(sheet.emptyFormulaCells).toBe(1);
  });

  it('every Excel error value is its text, never empty', async () => {
    const errors = ['#N/A', '#REF!', '#DIV/0!', '#VALUE!', '#NAME?', '#NULL!', '#NUM!'];
    const xml = sheetXml([errors.map((v) => ({ t: 'e', f: 'X()', v }))]);
    const sheet = await read(xlsxFile({ sheets: [{ name: 'S', xml }] }));
    expect(sheet.rows[0]?.cells).toEqual(errors);
    expect(sheet.emptyFormulaCells).toBe(0);
  });

  it('text: rich runs joined without phonetic runs, _xHHHH_ decoded, control characters gone, line breaks kept', async () => {
    const sst = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><r><t>Matte</t></r><r><t xml:space="preserve"> vinyl</t></r><rPh><t>ignored</t></rPh></si><si><t>Line one_x000D_\r\nLine two\u0007</t></si></sst>`;
    const xml = sheetXml([
      [
        { t: 's', v: '0' },
        { t: 's', v: '1' },
        { inline: 'tab\there', t: 'inlineStr' },
      ],
    ]);
    const sheet = await read(xlsxFile({ sheets: [{ name: 'S', xml }], sharedStrings: sst }));
    expect(sheet.rows[0]?.cells).toEqual(['Matte vinyl', 'Line one\n\nLine two', 'tab\there']);
  });

  it('a cell longer than any field keeps 2,001 characters, so the preview can say "too long"', async () => {
    const sheet = await read(
      xlsxFile({ sheets: [{ name: 'S', xml: sheetXml([['x'.repeat(10_000)]]) }] }),
    );
    expect((sheet.rows[0]?.cells[0] as string).length).toBe(2001);
  });

  it('merged cells: the value stays in the top-left cell only, as Excel stores it', async () => {
    const sheet = await read(stockList());
    expect(sheet.rows[0]?.cells).toEqual(['Stock list, November']);
  });

  it('the 1904 date system', async () => {
    const xml = sheetXml([
      [
        { s: 1, v: '0' },
        { s: 1, v: '44499' },
      ],
    ]);
    const sheet = await read(
      xlsxFile({ sheets: [{ name: 'S', xml }], styles: stylesXml([0, 14]), date1904: true }),
    );
    expect(sheet.rows[0]?.cells).toEqual([{ date: '1904-01-01' }, { date: '2025-10-31' }]);
  });

  it('a named sheet, the first by default; a name the file lacks is unreadable', async () => {
    expect((await read(stockList(), 'Notes')).rows).toEqual([{ rowNo: 1, cells: ['Just a note'] }]);
    await expect(read(stockList(), 'Nope')).rejects.toMatchObject({
      code: 'IMPORT_FILE_UNREADABLE',
      reason: 'sheet_missing',
    });
  });

  it('the overview: each sheet with its declared size (unknown when absent), the first 20 rows and the header row', async () => {
    const overview = await inspectImportFile(stockList(), { kind: 'xlsx', caps });
    expect(overview.format).toBe('xlsx');
    expect(overview.sheets.map((s) => [s.name, s.rows, s.columns, s.headerRow])).toEqual([
      ['Stock', 7, 7, 3],
      ['Notes', null, null, 0],
    ]);
    expect(overview.sheets[0]?.preview?.[3]).toEqual([
      'Name',
      'SKU',
      'Qty',
      'Unit',
      'Arrived',
      'Checked',
      'Cost',
    ]);
    expect(overview.sheets[0]?.preview?.[1]).toEqual([]);
    expect(overview.sheets[0]?.emptyFormulaCells).toBe(1);
  });

  it('the overview reads only the first 20 rows, previews 10 sheets, and lists chart sheets not at all', async () => {
    const long = sheetXml(Array.from({ length: 200 }, (_, i) => [`row ${String(i + 1)}`]));
    const sheets = Array.from({ length: 11 }, (_, i) => ({ name: `S${String(i + 1)}`, xml: long }));
    const overview = await inspectImportFile(xlsxFile({ sheets, chartSheets: ['Chart'] }), {
      kind: 'xlsx',
      caps,
    });
    expect(overview.sheets).toHaveLength(11);
    expect(overview.sheets[0]?.preview).toHaveLength(20);
    expect(overview.sheets[10]?.preview).toBeNull();
  });
});

describe('number formats and dates', () => {
  it('built-in and custom date formats; a time alone is not a date', () => {
    expect(isDateFormat(14, undefined)).toBe(true);
    expect(isDateFormat(0, undefined)).toBe(false);
    expect(isDateFormat(164, 'yyyy-mm-dd')).toBe(true);
    expect(isDateFormat(165, 'd mmm')).toBe(true);
    expect(isDateFormat(166, 'h:mm')).toBe(false);
    expect(isDateFormat(167, '"day" 0.00')).toBe(false);
    expect(isDateFormat(168, '[$-409]#,##0')).toBe(false);
  });

  it('Excel serials, with its fake 1900-02-29 refused and the range kept to 1900–9999', () => {
    expect(serialToDate(1, false)).toEqual({ date: '1900-01-01' });
    expect(serialToDate(59, false)).toEqual({ date: '1900-02-28' });
    expect(serialToDate(60, false)).toBeNull();
    expect(serialToDate(61, false)).toEqual({ date: '1900-03-01' });
    expect(serialToDate(45961.99, false)).toEqual({ date: '2025-10-31' });
    expect(serialToDate(0, false)).toBeNull();
    expect(serialToDate(3_000_000, false)).toBeNull();
  });
});

describe('the CSV reader (D-133 §3)', () => {
  it('UTF-8 with or without a BOM; comma, semicolon or tab; quoted line breaks; CRLF', async () => {
    const plain = await csv('Name,Qty\r\n"Ink, cyan",4\r\n"Two\r\nlines",2\r\n');
    expect(plain.rows).toEqual([
      { rowNo: 1, cells: ['Name', 'Qty'] },
      { rowNo: 2, cells: ['Ink, cyan', '4'] },
      { rowNo: 3, cells: ['Two\nlines', '2'] },
    ]);
    const bom = await csv(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Name;Qty\nInk;1,5\n')]),
    );
    expect(bom.rows.map((r) => r.cells)).toEqual([
      ['Name', 'Qty'],
      ['Ink', '1,5'],
    ]);
    const tabs = await csv('Name\tQty\nInk\t2\n');
    expect(tabs.rows[1]?.cells).toEqual(['Ink', '2']);
  });

  it('blank lines keep the numbering; values stay text (the decimal style is the import’s)', async () => {
    const sheet = await csv('Name,Qty\n\nInk,"1.500"\n');
    expect(sheet.rows).toEqual([
      { rowNo: 1, cells: ['Name', 'Qty'] },
      { rowNo: 3, cells: ['Ink', '1.500'] },
    ]);
  });

  it('control characters are removed; a formula-looking value is just text', async () => {
    const sheet = await csv('Name\n"=cmd|\' /C calc\'!A0"\nbell\u0007here\n');
    expect(sheet.rows.map((r) => r.cells[0])).toEqual(['Name', "=cmd|' /C calc'!A0", 'bellhere']);
  });

  it('the overview counts a CSV’s rows and columns, with its header row', async () => {
    const overview = await inspectImportFile(Buffer.from('Note\n\nName,Qty\nInk,4\n'), {
      kind: 'csv',
      caps,
    });
    expect(overview.sheets).toEqual([
      {
        name: 'CSV',
        rows: 4,
        columns: 2,
        preview: [['Note'], [], ['Name', 'Qty'], ['Ink', '4']],
        headerRow: 2,
        emptyFormulaCells: 0,
      },
    ]);
  });
});
