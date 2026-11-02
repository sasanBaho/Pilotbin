/**
 * Import file fixtures (test-only, D-133 §15, TEST_STRATEGY §7): every file is built here, in
 * memory, at test time. No binary is committed and none comes from outside. ZIPs are written
 * byte by byte with `node:zlib`, so a test can build a deliberately broken one.
 */
import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipEntrySpec {
  name: string;
  data: Buffer | string;
  /** 8 (deflate, the default), 0 (stored), or any other number, written as is. */
  method?: number;
  /** Extra general-purpose flags (bit 0: encrypted); bit 11 (UTF-8 names) is always set. */
  flags?: number;
  /** What the headers claim, instead of the truth. */
  declaredUncompressed?: number;
  /** A different name in the local header than in the central directory. */
  localName?: string;
  /** The central directory points at this other entry's local header (overlapping entries). */
  sameDataAs?: string;
}

/** A ZIP file from its entries, with any lies the specs ask for. */
export function zipFile(entries: readonly ZipEntrySpec[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  const offsets = new Map<string, number>();
  let offset = 0;
  for (const entry of entries) {
    const data = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data;
    const method = entry.method ?? 8;
    const body = method === 0 ? data : deflateRawSync(data);
    const flags = 0x0800 | (entry.flags ?? 0);
    const crc = crc32(data);
    const usize = entry.declaredUncompressed ?? data.length;
    const name = Buffer.from(entry.name, 'utf8');
    const localName = Buffer.from(entry.localName ?? entry.name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(usize, 22);
    local.writeUInt16LE(localName.length, 26);
    local.writeUInt16LE(0, 28);
    const at = entry.sameDataAs === undefined ? offset : (offsets.get(entry.sameDataAs) ?? 0);
    if (entry.sameDataAs === undefined) {
      offsets.set(entry.name, offset);
      locals.push(local, localName, body);
      offset += local.length + localName.length + body.length;
    }
    const sameAs = entries.find((e) => e.name === entry.sameDataAs);
    const shared =
      sameAs === undefined ? null : Buffer.from(sameAs.localName ?? sameAs.name, 'utf8');
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(usize, 24);
    const centralName = shared ?? name;
    central.writeUInt16LE(centralName.length, 28);
    central.writeUInt32LE(at, 42);
    centrals.push(central, centralName);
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

/** A seeded random generator (mulberry32): the same bytes every run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomBytes(length: number, seed = 1): Buffer {
  const next = seeded(seed);
  const bytes = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(next() * 256);
  return bytes;
}

const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** "A", "B", … "AA". */
export function columnLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** A cell for `sheetXml`: text (inline), a number, a boolean, or raw attributes and children. */
export type CellSpec =
  | string
  | number
  | boolean
  | null
  | { t?: string; s?: number; v?: string; f?: string; inline?: string; raw?: string };

function cellXml(ref: string, cell: CellSpec): string {
  if (cell === null) return '';
  if (typeof cell === 'string')
    return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`;
  if (typeof cell === 'number') return `<c r="${ref}"><v>${String(cell)}</v></c>`;
  if (typeof cell === 'boolean') return `<c r="${ref}" t="b"><v>${cell ? '1' : '0'}</v></c>`;
  if (cell.raw !== undefined) return cell.raw.replaceAll('{ref}', ref);
  const attrs = `${cell.t === undefined ? '' : ` t="${cell.t}"`}${cell.s === undefined ? '' : ` s="${String(cell.s)}"`}`;
  const formula = cell.f === undefined ? '' : `<f>${escapeXml(cell.f)}</f>`;
  const value = cell.v === undefined ? '' : `<v>${escapeXml(cell.v)}</v>`;
  const inline = cell.inline === undefined ? '' : `<is><t>${escapeXml(cell.inline)}</t></is>`;
  return `<c r="${ref}"${attrs}>${formula}${value}${inline}</c>`;
}

/** A worksheet part; rows keyed by their sheet row number (1-based) when given as a map. */
export function sheetXml(
  rows: ReadonlyArray<readonly CellSpec[]> | ReadonlyMap<number, readonly CellSpec[]>,
  { dimension, extra = '' }: { dimension?: string; extra?: string } = {},
): string {
  const entries: Array<readonly [number, readonly CellSpec[]]> =
    'entries' in rows && !Array.isArray(rows)
      ? [...(rows as ReadonlyMap<number, readonly CellSpec[]>).entries()]
      : (rows as ReadonlyArray<readonly CellSpec[]>).map((cells, i) => [i + 1, cells] as const);
  const body = entries
    .map(([n, cells]) => {
      const inner = cells
        .map((cell, c) => cellXml(`${columnLetters(c)}${String(n)}`, cell))
        .join('');
      return `<row r="${String(n)}">${inner}</row>`;
    })
    .join('');
  const dim = dimension === undefined ? '' : `<dimension ref="${dimension}"/>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${dim}<sheetData>${body}</sheetData>${extra}</worksheet>`;
}

export interface XlsxSpec {
  sheets: ReadonlyArray<{ name: string; xml: string }>;
  /** Raw `sharedStrings.xml`, or the strings to put in it. */
  sharedStrings?: string | readonly string[];
  /** Raw `styles.xml`. */
  styles?: string;
  date1904?: boolean;
  /** Replace a part's text (by part name) after it is built. */
  replace?: Record<string, string | Buffer>;
  /** More entries, after the package's own. */
  extra?: readonly ZipEntrySpec[];
  /** Chart sheets: listed in the workbook, but not worksheets. */
  chartSheets?: readonly string[];
}

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** A valid xlsx package from its sheets (and optional strings and styles). */
export function xlsxFile(spec: XlsxSpec): Buffer {
  const parts = new Map<string, string | Buffer>();
  const overrides = spec.sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${String(i + 1)}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');
  parts.set(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${overrides}</Types>`,
  );
  parts.set(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  const sheetEntries = spec.sheets
    .map(
      (s, i) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${String(i + 1)}" r:id="rId${String(i + 1)}"/>`,
    )
    .join('');
  const charts = (spec.chartSheets ?? [])
    .map(
      (name, i) =>
        `<sheet name="${escapeXml(name)}" sheetId="${String(100 + i)}" r:id="rIdChart${String(i)}"/>`,
    )
    .join('');
  parts.set(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="${MAIN}" xmlns:r="${REL}">${spec.date1904 === true ? '<workbookPr date1904="1"/>' : ''}<sheets>${sheetEntries}${charts}</sheets></workbook>`,
  );
  let rels = spec.sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${String(i + 1)}" Type="${REL}/worksheet" Target="worksheets/sheet${String(i + 1)}.xml"/>`,
    )
    .join('');
  rels += (spec.chartSheets ?? [])
    .map(
      (_, i) =>
        `<Relationship Id="rIdChart${String(i)}" Type="${REL}/chartsheet" Target="chartsheets/sheet${String(i + 1)}.xml"/>`,
    )
    .join('');
  if (spec.sharedStrings !== undefined) {
    rels += `<Relationship Id="rIdS" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/>`;
    parts.set(
      'xl/sharedStrings.xml',
      typeof spec.sharedStrings === 'string'
        ? spec.sharedStrings
        : `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="${MAIN}" count="${String(spec.sharedStrings.length)}">${spec.sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('')}</sst>`,
    );
  }
  if (spec.styles !== undefined) {
    rels += `<Relationship Id="rIdT" Type="${REL}/styles" Target="styles.xml"/>`;
    parts.set('xl/styles.xml', spec.styles);
  }
  parts.set(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${PKG_REL}">${rels}</Relationships>`,
  );
  spec.sheets.forEach((sheet, i) =>
    parts.set(`xl/worksheets/sheet${String(i + 1)}.xml`, sheet.xml),
  );
  (spec.chartSheets ?? []).forEach((_, i) =>
    parts.set(
      `xl/chartsheets/sheet${String(i + 1)}.xml`,
      `<?xml version="1.0"?><chartsheet xmlns="${MAIN}"/>`,
    ),
  );
  for (const [name, data] of Object.entries(spec.replace ?? {})) parts.set(name, data);
  return zipFile([
    ...[...parts.entries()].map(([name, data]) => ({ name, data })),
    ...(spec.extra ?? []),
  ]);
}

/** A styles part with these cell formats (`cellXfs` in order), and custom number formats. */
export function stylesXml(
  numFmtIds: readonly number[],
  custom: Record<number, string> = {},
): string {
  const fmts = Object.entries(custom)
    .map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${escapeXml(code)}"/>`)
    .join('');
  const xfs = numFmtIds.map((id) => `<xf numFmtId="${String(id)}" fontId="0"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="${MAIN}">${fmts === '' ? '' : `<numFmts count="${String(Object.keys(custom).length)}">${fmts}</numFmts>`}<cellStyleXfs count="1"><xf numFmtId="0"/></cellStyleXfs><cellXfs count="${String(numFmtIds.length)}">${xfs}</cellXfs></styleSheet>`;
}

/** A minimal OLE compound file: the signature, and the directory names given (UTF-16LE). */
export function compoundFile(streamNames: readonly string[]): Buffer {
  const header = Buffer.alloc(512);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  const directory = Buffer.alloc(512);
  streamNames.forEach((name, i) => {
    Buffer.from(name, 'utf16le').copy(directory, i * 128);
  });
  return Buffer.concat([header, directory, randomBytes(1024, 7)]);
}

/**
 * Overlapping entries (the "overlapping files" bomb): entry B's whole local record sits inside
 * entry A's stored data, and both central entries are honest about their own headers. Only an
 * overlap check finds it.
 */
export function overlappingZip(): Buffer {
  const header = (name: Buffer, method: number, body: Buffer, size: number, crc: number) => {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    return Buffer.concat([local, name]);
  };
  const central = (
    name: Buffer,
    method: number,
    body: Buffer,
    size: number,
    crc: number,
    at: number,
  ) => {
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x0800, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt16LE(0x21, 14);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(at, 42);
    return Buffer.concat([c, name]);
  };
  const bName = Buffer.from('xl/inner.xml');
  const bData = Buffer.from('<x/>');
  const bBody = deflateRawSync(bData);
  const bRecord = Buffer.concat([header(bName, 8, bBody, bData.length, crc32(bData)), bBody]);
  const aName = Buffer.from('xl/outer.bin');
  const aHeader = header(aName, 0, bRecord, bRecord.length, crc32(bRecord));
  const directory = Buffer.concat([
    central(aName, 0, bRecord, bRecord.length, crc32(bRecord), 0),
    central(bName, 8, bBody, bData.length, crc32(bData), aHeader.length),
  ]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(2, 8);
  end.writeUInt16LE(2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(aHeader.length + bRecord.length, 16);
  return Buffer.concat([aHeader, bRecord, directory, end]);
}
