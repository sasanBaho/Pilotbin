import { startsLikeFormula, type ExportCell, type ExportSheet } from '@pilotbin/shared';

import { writeZip } from './zip';

/** Excel's own limit for one cell's text. */
export const XLSX_CELL_MAX_CHARS = 32_767;

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** The cell styles `styles.xml` defines, by their index in `cellXfs`. */
const STYLE = {
  plain: 0,
  header: 1,
  date: 2,
  datetime: 3,
  money: 4,
  /** Text a spreadsheet might take for a formula: Excel's "quote prefix", the text unchanged. */
  quoted: 5,
  wrapped: 6,
  quotedWrapped: 7,
  headerQuoted: 8,
} as const;

/** Characters XML 1.0 can't hold, and halves of a surrogate pair without the other half. */
const XML_INVALID =
  // eslint-disable-next-line no-control-regex -- removing what XML can't hold is the point
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * Text as a cell holds it: line breaks as `\n`, characters XML can't carry removed, at most
 * Excel's 32,767 characters (never splitting a pair).
 */
export function cellText(value: string): string {
  const cleaned = value.replace(/\r\n?/g, '\n').replace(XML_INVALID, '');
  if (cleaned.length <= XLSX_CELL_MAX_CHARS) return cleaned;
  const cut = cleaned.slice(0, XLSX_CELL_MAX_CHARS);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** 0 → A, 25 → Z, 26 → AA. */
export function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

function numberText(value: number): string {
  return Object.is(value, -0) ? '0' : String(value);
}

/** The text's style: quote-prefixed when it starts like a formula, wrapped when it has lines. */
function textStyle(raw: string, shown: string): number {
  const quoted = startsLikeFormula(raw);
  const wrapped = shown.includes('\n');
  if (quoted) return wrapped ? STYLE.quotedWrapped : STYLE.quoted;
  return wrapped ? STYLE.wrapped : STYLE.plain;
}

/**
 * One cell. Text is always an inline string and never a formula (`<f>` is never written), so no
 * value can run in Excel; text that starts like one also gets the quote prefix (FR-LIFE-05,
 * D-173), so editing the cell keeps it text.
 */
function cellXml(ref: string, cell: ExportCell, header: boolean): string {
  if (cell === null) return '';
  switch (cell.t) {
    case 'text': {
      const shown = cellText(cell.v);
      if (shown === '') return '';
      const style = header
        ? startsLikeFormula(cell.v)
          ? STYLE.headerQuoted
          : STYLE.header
        : textStyle(cell.v, shown);
      const s = style === STYLE.plain ? '' : ` s="${String(style)}"`;
      return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(shown)}</t></is></c>`;
    }
    case 'number':
      if (!Number.isFinite(cell.v)) return '';
      return `<c r="${ref}"${cell.money === true ? ` s="${String(STYLE.money)}"` : ''}><v>${numberText(cell.v)}</v></c>`;
    case 'date':
      return `<c r="${ref}" s="${String(STYLE.date)}"><v>${numberText(cell.serial)}</v></c>`;
    case 'datetime':
      return `<c r="${ref}" s="${String(STYLE.datetime)}"><v>${numberText(cell.serial)}</v></c>`;
  }
}

function rowXml(rowNo: number, cells: readonly ExportCell[], header: boolean): string {
  const body = cells.map((cell, i) => cellXml(`${columnName(i)}${String(rowNo)}`, cell, header));
  return `<row r="${String(rowNo)}">${body.join('')}</row>`;
}

/** The range a sheet uses: its header and every row, at least A1. */
function rangeOf(sheet: ExportSheet): { last: string; ref: string } {
  const last = columnName(Math.max(sheet.columns.length, 1) - 1);
  const rows = sheet.rows.length + 1;
  return { last, ref: `A1:${last}${String(rows)}` };
}

/**
 * A worksheet: the frozen, bold header row with an autofilter, the column widths, then the rows.
 * Built as one string: 70,000 history rows are about 50 MB of XML, well within the function's
 * memory (D-173).
 */
function sheetXml(sheet: ExportSheet): string {
  const { ref } = rangeOf(sheet);
  const header = sheet.columns.map((c): ExportCell => ({ t: 'text', v: c.header }));
  const cols = sheet.columns
    .map(
      (c, i) =>
        `<col min="${String(i + 1)}" max="${String(i + 1)}" width="${String(c.width)}" customWidth="1"/>`,
    )
    .join('');
  const parts = [
    XML_HEAD,
    `<worksheet xmlns="${MAIN}" xmlns:r="${REL}">`,
    `<dimension ref="${ref}"/>`,
    '<sheetViews><sheetView workbookViewId="0">',
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>',
    '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/>',
    '</sheetView></sheetViews>',
    '<sheetFormatPr defaultRowHeight="15"/>',
    cols === '' ? '' : `<cols>${cols}</cols>`,
    '<sheetData>',
    rowXml(1, header, true),
  ];
  sheet.rows.forEach((cells, i) => parts.push(rowXml(i + 2, cells, false)));
  parts.push('</sheetData>', `<autoFilter ref="${ref}"/>`, '</worksheet>');
  return parts.join('');
}

/** A sheet name as a formula reference: quoted, with any quote doubled. */
const sheetRef = (name: string) => `'${name.replaceAll("'", "''")}'`;

function workbookXml(sheets: readonly ExportSheet[]): string {
  const entries = sheets
    .map(
      (s, i) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${String(i + 1)}" r:id="rId${String(i + 1)}"/>`,
    )
    .join('');
  // Excel keeps an autofilter's range as this hidden name.
  const names = sheets
    .map((s, i) => {
      const { last } = rangeOf(s);
      const range = `${sheetRef(s.name)}!$A$1:$${last}$${String(s.rows.length + 1)}`;
      return `<definedName name="_xlnm._FilterDatabase" localSheetId="${String(i)}" hidden="1">${escapeXml(range)}</definedName>`;
    })
    .join('');
  return `${XML_HEAD}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${entries}</sheets><definedNames>${names}</definedNames></workbook>`;
}

function workbookRelsXml(sheets: readonly ExportSheet[]): string {
  const rels = sheets.map(
    (_, i) =>
      `<Relationship Id="rId${String(i + 1)}" Type="${REL}/worksheet" Target="worksheets/sheet${String(i + 1)}.xml"/>`,
  );
  rels.push(
    `<Relationship Id="rId${String(sheets.length + 1)}" Type="${REL}/styles" Target="styles.xml"/>`,
  );
  return `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${rels.join('')}</Relationships>`;
}

function contentTypesXml(sheets: readonly ExportSheet[]): string {
  const sheetTypes = sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${String(i + 1)}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');
  return (
    `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    sheetTypes +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>'
  );
}

const ROOT_RELS = `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

/** The number formats, fonts and the cell styles of STYLE, in that order. */
function stylesXml(moneyFormat: string): string {
  const xf = ({ format = 0, bold = false, wrap = false, quoted = false } = {}) =>
    `<xf numFmtId="${String(format)}" fontId="${bold ? '1' : '0'}" fillId="0" borderId="0" xfId="0"` +
    (format === 0 ? '' : ' applyNumberFormat="1"') +
    (bold ? ' applyFont="1"' : '') +
    (quoted ? ' quotePrefix="1"' : '') +
    (wrap ? ' applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>' : '/>');
  const cellXfs = [
    xf(),
    xf({ bold: true }),
    xf({ format: 166 }),
    xf({ format: 165 }),
    xf({ format: 164 }),
    xf({ quoted: true }),
    xf({ wrap: true }),
    xf({ quoted: true, wrap: true }),
    xf({ quoted: true, bold: true }),
  ];
  const font = (bold: boolean) =>
    `<font>${bold ? '<b/>' : ''}<sz val="11"/><name val="Calibri"/><family val="2"/></font>`;
  return (
    `${XML_HEAD}<styleSheet xmlns="${MAIN}">` +
    '<numFmts count="3">' +
    `<numFmt numFmtId="164" formatCode="${escapeXml(moneyFormat)}"/>` +
    '<numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm"/>' +
    '<numFmt numFmtId="166" formatCode="yyyy-mm-dd"/>' +
    '</numFmts>' +
    `<fonts count="2">${font(false)}${font(true)}</fonts>` +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${String(cellXfs.length)}">${cellXfs.join('')}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>'
  );
}

/** Excel refuses sheet names over 31 characters or with any of `[ ] : * ? / \`. */
function assertSheetName(name: string): void {
  if (name.length === 0 || name.length > 31 || /[[\]:*?/\\]/.test(name)) {
    throw new Error(`Invalid sheet name: ${name}`);
  }
}

/**
 * An .xlsx workbook (D-173), written by us with no library: the package parts, one worksheet per
 * sheet with inline strings, and styles for the header, dates, money and quoted text. No shared
 * strings, formulas, drawings, macros or external links. `moneyFormat` is the Unit cost format.
 */
export function writeXlsx(sheets: readonly ExportSheet[], moneyFormat: string): Buffer {
  if (sheets.length === 0) throw new Error('A workbook needs a sheet');
  sheets.forEach((s) => {
    assertSheetName(s.name);
  });
  return writeZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml(sheets), 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(ROOT_RELS, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml(sheets), 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelsXml(sheets), 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml(moneyFormat), 'utf8') },
    ...sheets.map((s, i) => ({
      name: `xl/worksheets/sheet${String(i + 1)}.xml`,
      data: Buffer.from(sheetXml(s), 'utf8'),
    })),
  ]);
}
