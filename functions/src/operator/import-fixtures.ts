import { crc32, deflateRawSync } from 'node:zlib';

/**
 * The files cloud-check-imports uploads (D-143), built at run time so nothing binary is committed
 * and the check is bundled without the reader's test kit. import-fixtures.test.ts reads both
 * with the real reader: the workbook lists its sheet, the bomb is refused as unsafe.
 */

interface Entry {
  name: string;
  data: Buffer;
}

/** A plain ZIP: deflated entries, a central directory, no extras, no lies. */
function zip(entries: readonly Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const xml = (text: string) => Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>${text}`);

/** The sheet the check expects startParse to list. */
export const CHECK_SHEET_NAME = 'Inks';

/** A small valid workbook: one sheet, a header row and two items. */
/**
 * The commit check's file (D-153): an update of CC-A, an update of CC-B (which the check changes
 * after the preview, so it becomes Changed meanwhile), and a new item.
 */
export const COMMIT_CHECK_ROWS: readonly (readonly string[])[] = [
  ['Name', 'SKU', 'Qty', 'Unit'],
  ['Cloud ink A', 'CC-A', '9', 'box'],
  ['Cloud ink B', 'CC-B', '7', 'box'],
  ['Cloud new', 'CC-NEW', '4', 'box'],
];

/**
 * The add check's file (D-166, the owner's staging import): two new items in different units
 * (`box`, whole; `kg`, three decimals), an update of CC-BASE (3 + 5 = 8), and a row in a unit the
 * company doesn't have (a Problem, never imported). New items start at the file's quantity.
 * The check's company takes the project's `defaultUnits`, so these files use only units that both
 * the current list and the one before D-070 have (`box`, `kg`; that one had `L`, not `litre`), and
 * `pcs`, which neither has.
 */
export const ADD_CHECK_ROWS: readonly (readonly string[])[] = [
  ['Name', 'SKU', 'Qty', 'Unit'],
  ['Cloud gloves', 'CC-ADD-1', '40', 'box'],
  ['Cloud primer', 'CC-ADD-2', '6.5', 'kg'],
  ['Cloud base', 'CC-BASE', '5', 'box'],
  ['Cloud rags', 'CC-ADD-3', '3', 'pcs'],
];

/** The ignore check's file (D-166): two new items in different units; both start at 0. */
export const IGNORE_CHECK_ROWS: readonly (readonly string[])[] = [
  ['Name', 'SKU', 'Qty', 'Unit'],
  ['Cloud tape', 'CC-IGN-1', '40', 'box'],
  ['Cloud solvent', 'CC-IGN-2', '6.5', 'kg'],
];

export function checkWorkbook(
  sheetRows: readonly (readonly string[])[] = [
    ['Name', 'SKU', 'Qty', 'Unit'],
    ['Black ink', 'INK-BK', '12', 'box'],
    ['Cyan ink', 'INK-CY', '4', 'box'],
  ],
): Buffer {
  const cell = (ref: string, text: string) =>
    `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
  const rows = sheetRows
    .map(
      (cells, r) =>
        `<row r="${String(r + 1)}">${cells
          .map((text, c) => cell(`${'ABCD'[c] ?? 'A'}${String(r + 1)}`, text))
          .join('')}</row>`,
    )
    .join('');
  return zip([
    {
      name: '[Content_Types].xml',
      data: xml(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
      ),
    },
    {
      name: '_rels/.rels',
      data: xml(
        `<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
    },
    {
      name: 'xl/workbook.xml',
      data: xml(
        `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="${CHECK_SHEET_NAME}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: xml(
        `<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: xml(
        `<worksheet xmlns="${MAIN}"><dimension ref="A1:D${String(sheetRows.length)}"/><sheetData>${rows}</sheetData></worksheet>`,
      ),
    },
  ]);
}

/** A zip bomb: 20 MB of one byte in a few kilobytes, far past the 100× ratio (§3). */
export function checkZipBomb(): Buffer {
  return zip([{ name: 'xl/workbook.xml', data: Buffer.alloc(20 * 1024 * 1024, 0x41) }]);
}
