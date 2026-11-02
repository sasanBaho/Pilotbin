import { describe, expect, it } from 'vitest';

import { createReadBudget } from './budget';
import {
  columnLetters,
  compoundFile,
  overlappingZip,
  randomBytes,
  seeded,
  sheetXml,
  xlsxFile,
  zipFile,
  type ZipEntrySpec,
} from './fixtures.testkit';
import { importReadCaps, inspectImportFile, readImportSheet, type ImportFileFormat } from './index';
import { createXmlParser } from './xml';

/**
 * The hostile fixtures (D-133 §3, §11, §15; TEST_STRATEGY §7): each is built here at test time,
 * and each must be refused with its own code and reason, inside the time budget; the big ones
 * also inside a memory bound.
 */
const caps = importReadCaps({});
const MB = 1024 * 1024;
/** Each hostile file must be refused well inside the 60 s reading budget. */
const WITHIN_MS = 15_000;
/** Heap growth allowed while refusing a big file (the function has 1 GiB). */
const HEAP_MB = 300;

const sheet = (xml: string, extra: Partial<Parameters<typeof xlsxFile>[0]> = {}) =>
  xlsxFile({ sheets: [{ name: 'S', xml }], ...extra });
const valid = () =>
  sheet(
    sheetXml([
      ['Name', 'Qty'],
      ['Ink', 4],
    ]),
  );

async function refusal(
  bytes: Buffer,
  { kind = 'xlsx', whole = true }: { kind?: ImportFileFormat; whole?: boolean } = {},
) {
  const started = performance.now();
  const heap = process.memoryUsage().heapUsed;
  let peak = heap;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().heapUsed);
  }, 5);
  try {
    if (whole) await readImportSheet(bytes, { kind, caps });
    else await inspectImportFile(bytes, { kind, caps });
    return { code: 'read', reason: 'read', ms: performance.now() - started, heapMb: 0 };
  } catch (error) {
    const e = error as { code?: string; reason?: string };
    return {
      code: e.code ?? String(error),
      reason: e.reason ?? '',
      ms: performance.now() - started,
      heapMb: (Math.max(peak, process.memoryUsage().heapUsed) - heap) / MB,
    };
  } finally {
    clearInterval(timer);
  }
}

async function expectRefused(
  bytes: Buffer,
  code: string,
  reason: string,
  options: { kind?: ImportFileFormat; whole?: boolean } = {},
) {
  const result = await refusal(bytes, options);
  expect([result.code, result.reason]).toEqual([code, reason]);
  expect(result.ms).toBeLessThan(WITHIN_MS);
  return result;
}

const UNSAFE = 'IMPORT_FILE_UNSAFE';

describe('the ZIP container, checked before inflating (§3)', () => {
  it('a zip bomb (one part 1,000× its compressed size) is refused by the ratio check', async () => {
    const bomb = sheet('', {
      replace: { 'xl/worksheets/sheet1.xml': Buffer.alloc(60 * MB, 0x20) },
    });
    expect(bomb.length).toBeLessThan(MB);
    const result = await expectRefused(bomb, UNSAFE, 'zip_ratio');
    expect(result.heapMb).toBeLessThan(HEAP_MB);
  });

  it('parts under 1 MB may compress more than 100×: a valid file with one stays readable', async () => {
    const roomy = sheet(sheetXml([['Name'], ['Ink']]), {
      replace: { 'xl/notes.xml': Buffer.alloc(900 * 1024, 0x20) },
    });
    expect((await readImportSheet(roomy, { kind: 'xlsx', caps })).rows).toHaveLength(2);
  });

  it('more than 100 MB declared in all is refused, each entry within the ratio', async () => {
    const parts: ZipEntrySpec[] = [0, 1, 2].map((i) => ({
      name: `xl/media/big${String(i)}.bin`,
      data: randomBytes(MB, i + 1),
      declaredUncompressed: 40 * MB,
    }));
    await expectRefused(sheet(sheetXml([['a']]), { extra: parts }), UNSAFE, 'zip_total');
  });

  it('a central directory that lies small: inflation stops at the declared size', async () => {
    const entries: ZipEntrySpec[] = [
      {
        name: '[Content_Types].xml',
        data: '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      },
      // Declares 1,000 bytes (under the ratio exemption), inflates to 2 MB.
      { name: '_rels/.rels', data: Buffer.alloc(2 * MB, 0x20), declaredUncompressed: 1000 },
    ];
    const result = await expectRefused(zipFile(entries), UNSAFE, 'zip_inflated_past_declared');
    expect(result.heapMb).toBeLessThan(HEAP_MB);
  });

  it('overlapping entries are refused', async () => {
    await expectRefused(overlappingZip(), UNSAFE, 'zip_overlap');
  });

  it('more than 200 entries are refused', async () => {
    const many = Array.from({ length: 201 }, (_, i) => ({
      name: `x/${String(i)}.xml`,
      data: '<x/>',
    }));
    await expectRefused(zipFile(many), UNSAFE, 'zip_entries');
  });

  it.each(['../evil.xml', '/abs.xml', 'xl\\..\\x.xml', 'C:/x.xml', 'xl/./x.xml', 'xl//x.xml'])(
    'a path-traversal name %j is refused',
    async (name) => {
      await expectRefused(
        sheet(sheetXml([['a']]), { extra: [{ name, data: '<x/>' }] }),
        UNSAFE,
        'zip_name',
      );
    },
  );

  it('two entries with one name (ignoring case) are refused', async () => {
    await expectRefused(
      sheet(sheetXml([['a']]), {
        extra: [
          { name: 'xl/a.xml', data: '1' },
          { name: 'XL/A.xml', data: '2' },
        ],
      }),
      UNSAFE,
      'zip_name',
    );
  });

  it('a local header that disagrees with the central directory is refused', async () => {
    await expectRefused(
      sheet(sheetXml([['a']]), { extra: [{ name: 'xl/a.xml', localName: 'xl/b.xml', data: '1' }] }),
      UNSAFE,
      'zip_local_header',
    );
  });

  it('an encrypted entry is password protection', async () => {
    await expectRefused(
      sheet(sheetXml([['a']]), { extra: [{ name: 'xl/a.xml', data: '1', flags: 1 }] }),
      'IMPORT_FILE_PROTECTED',
      'zip_encrypted',
    );
  });

  it('a compression method other than stored or deflate is refused', async () => {
    await expectRefused(
      sheet(sheetXml([['a']]), { extra: [{ name: 'xl/a.xml', data: '1', method: 12 }] }),
      UNSAFE,
      'zip_method',
    );
  });

  it('a lying ZIP64 size (0xFFFFFFFF, no ZIP64 record) is taken at its word, and refused as over the total', async () => {
    await expectRefused(
      sheet(sheetXml([['a']]), {
        extra: [{ name: 'xl/a.xml', data: '1', declaredUncompressed: 0xffffffff }],
      }),
      UNSAFE,
      'zip_total',
    );
  });

  it('a part declared over 50 MB is refused before it is read', async () => {
    await expectRefused(xlsxPartDeclared(60 * MB), UNSAFE, 'part_too_large');
  });
});

/** A valid package whose sheet part declares `size` bytes (within 100× of its real 700 KB). */
function xlsxPartDeclared(size: number): Buffer {
  const parts: ZipEntrySpec[] = [
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      data: '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: randomBytes(700 * 1024, 3),
      declaredUncompressed: size,
    },
  ];
  return zipFile(parts);
}

describe('what an xlsx may contain (§3)', () => {
  it('macros: vbaProject.bin, or a macro-enabled content type', async () => {
    await expectRefused(
      sheet(sheetXml([['a']]), {
        extra: [{ name: 'xl/vbaProject.bin', data: randomBytes(64, 2) }],
      }),
      'IMPORT_FILE_TYPE',
      'macros',
    );
    const xlsm = sheet(sheetXml([['a']]), {
      replace: {
        '[Content_Types].xml':
          '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.ms-excel.sheet.macroEnabled.main+xml"/></Types>',
      },
    });
    await expectRefused(xlsm, 'IMPORT_FILE_TYPE', 'macros');
  });

  it('external links: an externalLinks part (DDE lives there too), or an external workbook relationship', async () => {
    await expectRefused(
      sheet(sheetXml([['a']]), {
        extra: [
          {
            name: 'xl/externalLinks/externalLink1.xml',
            data: '<externalLink><ddeLink ddeService="cmd" ddeTopic="/c calc"/></externalLink>',
          },
        ],
      }),
      UNSAFE,
      'external_links',
    );
    const external = sheet(sheetXml([['a']]), {
      replace: {
        'xl/_rels/workbook.xml.rels':
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" Target="https://evil.example/t.dotm" TargetMode="External"/></Relationships>',
      },
    });
    await expectRefused(external, UNSAFE, 'external_links');
  });

  it('a sheet’s own hyperlinks (external targets in its relationships) are never read: the file is fine', async () => {
    const linked = sheet(sheetXml([['Name'], ['Ink']]), {
      extra: [
        {
          name: 'xl/worksheets/_rels/sheet1.xml.rels',
          data: '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://shop.example/ink" TargetMode="External"/></Relationships>',
        },
      ],
    });
    expect((await readImportSheet(linked, { kind: 'xlsx', caps })).rows).toHaveLength(2);
  });

  it('a part that points outside the package is refused', async () => {
    await expectRefused(
      sheet(sheetXml([['a']]), {
        replace: {
          '_rels/.rels':
            '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="../../workbook.xml"/></Relationships>',
        },
      }),
      UNSAFE,
      'xlsx_path',
    );
  });

  it('an empty ZIP, or one with no workbook, is unreadable', async () => {
    await expectRefused(zipFile([]), 'IMPORT_FILE_UNREADABLE', 'no_workbook');
    await expectRefused(
      zipFile([{ name: 'readme.txt', data: 'hi' }]),
      'IMPORT_FILE_UNREADABLE',
      'no_workbook',
    );
  });
});

describe('XML parts (§3; owner at slice 2)', () => {
  const withWorkbook = (text: string | Buffer) =>
    sheet(sheetXml([['a']]), { replace: { 'xl/workbook.xml': text } });
  const WORKBOOK =
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets/></workbook>';

  it.each([
    [
      'XXE (an external entity)',
      `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>${WORKBOOK}`,
    ],
    ['a DOCTYPE in lower case', `<?xml version="1.0"?><!doctype x>${WORKBOOK}`],
    [
      'a DOCTYPE in mixed case after a BOM and a comment',
      `\uFEFF<?xml version="1.0"?><!-- hi --><!DocType x>${WORKBOOK}`,
    ],
    ['an ENTITY on its own', `<?xml version="1.0"?><!ENTITY x "y">${WORKBOOK}`],
    // Only the case-insensitive scan names this one: the parser alone would call it invalid XML.
    ['an entity in lower case on its own', `<?xml version="1.0"?><!entity x "y">${WORKBOOK}`],
  ])('%s is refused', async (_label, xml) => {
    await expectRefused(withWorkbook(xml), UNSAFE, 'xml_doctype');
  });

  it('billion laughs in the shared strings is refused', async () => {
    const laughs = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>&lol3;</t></si></sst>`;
    await expectRefused(
      sheet(sheetXml([[{ t: 's', v: '0' }]]), { sharedStrings: laughs }),
      UNSAFE,
      'xml_doctype',
    );
  });

  // The byte scan runs first, so these reach sax's own refusal only by going around it.
  it.each([
    ['a DOCTYPE', '<?xml version="1.0"?><!DOCTYPE x><a/>'],
    ['a DOCTYPE with an internal subset', '<!DOCTYPE x [<!ENTITY y "z">]><a>&y;</a>'],
  ])('the parser itself refuses %s, without the byte scan', (_label, xml) => {
    const parser = createXmlParser({});
    expect(() => parser.write(xml).close()).toThrow(
      expect.objectContaining({ code: UNSAFE, reason: 'xml_doctype' }),
    );
  });

  it('a DOCTYPE split across inflated chunks is still found', async () => {
    const xml = `<?xml version="1.0"?><!--${'x'.repeat(16 * 1024 - 2)}--><!DOCTYPE x>${WORKBOOK}`;
    await expectRefused(withWorkbook(xml), UNSAFE, 'xml_doctype');
  });

  it.each([
    [
      'UTF-16 with a BOM',
      Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(`<?xml version="1.0"?>${WORKBOOK}`, 'utf16le'),
      ]),
    ],
    ['UTF-16 without a BOM', Buffer.from(`<?xml version="1.0"?>${WORKBOOK}`, 'utf16le')],
    [
      'a DOCTYPE in UTF-16',
      Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(`<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]>${WORKBOOK}`, 'utf16le'),
      ]),
    ],
    [
      'UTF-16 big-endian',
      Buffer.concat([
        Buffer.from([0xfe, 0xff]),
        Buffer.from(`<?xml version="1.0"?>${WORKBOOK}`, 'utf16le').swap16(),
      ]),
    ],
    ['UTF-32', Buffer.concat([Buffer.from([0, 0, 0xfe, 0xff]), Buffer.alloc(16)])],
    [
      'a declaration naming another encoding',
      Buffer.from(`<?xml version="1.0" encoding="ISO-8859-1"?>${WORKBOOK}`),
    ],
    [
      'bytes that aren’t UTF-8',
      Buffer.concat([
        Buffer.from(`<?xml version="1.0"?>${WORKBOOK.slice(0, 20)}`),
        Buffer.from([0xc3, 0x28]),
      ]),
    ],
  ])('%s is refused', async (_label, bytes) => {
    await expectRefused(withWorkbook(bytes), UNSAFE, 'xml_encoding');
  });

  it('nesting 10,000 deep is refused', async () => {
    await expectRefused(
      withWorkbook(`${'<a>'.repeat(10_000)}${'</a>'.repeat(10_000)}`),
      UNSAFE,
      'xml_depth',
    );
  });

  it('a NUL character reference is not XML', async () => {
    await expectRefused(
      sheet(
        sheetXml([[{ inline: 'x', raw: '<c r="{ref}" t="inlineStr"><is><t>a&#0;b</t></is></c>' }]]),
      ),
      UNSAFE,
      'xml_invalid',
    );
  });
});

describe('cells and shared strings (§3)', () => {
  it.each([
    ['out of range', '5'],
    ['negative', '-1'],
    ['not a whole number', '0.5'],
  ])('a shared-string index %s is refused', async (_label, v) => {
    await expectRefused(
      sheet(sheetXml([[{ t: 's', v }]]), { sharedStrings: ['only'] }),
      UNSAFE,
      'shared_string_index',
    );
  });

  it('a cell longer than Excel allows is refused: a 1,000,000-character shared string, a 40,000-character inline one', async () => {
    const next = seeded(4);
    const long = Array.from({ length: 1_000_000 }, () =>
      String.fromCharCode(97 + Math.floor(next() * 26)),
    ).join('');
    const shared = await expectRefused(
      sheet(sheetXml([[{ t: 's', v: '0' }]]), { sharedStrings: [long] }),
      UNSAFE,
      'cell_too_long',
    );
    expect(shared.heapMb).toBeLessThan(HEAP_MB);
    await expectRefused(sheet(sheetXml([['y'.repeat(40_000)]])), UNSAFE, 'cell_too_long');
  });

  it('rows out of order, or a cell outside its row, are refused', async () => {
    await expectRefused(
      sheet(
        sheetXml(
          new Map([
            [3, ['a']],
            [2, ['b']],
          ]),
        ),
      ),
      UNSAFE,
      'xlsx_row',
    );
    await expectRefused(
      sheet(sheetXml([[{ raw: '<c r="A9"><v>1</v></c>' }]])),
      UNSAFE,
      'xlsx_cell_ref',
    );
  });

  it('a 1,000,000-row sheet stops at the row cap, inside the budget', async () => {
    const next = seeded(9);
    const rows: string[] = [];
    for (let r = 1; r <= 1_000_000; r += 1) {
      // No `r` references (rows and cells then follow in order): the file stays under 5 MB.
      rows.push(`<row><c><v>${String(Math.floor(next() * 10))}</v></c></row>`);
    }
    const xml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join('')}</sheetData></worksheet>`;
    const file = sheet(xml);
    expect(file.length).toBeLessThan(caps.fileBytes);
    const result = await expectRefused(file, 'IMPORT_TOO_MANY_ROWS', 'rows');
    expect(result.heapMb).toBeLessThan(HEAP_MB);
  }, 60_000);

  it('a 100,000-column row stops at column 51', async () => {
    const next = seeded(5);
    const cells = Array.from(
      { length: 100_000 },
      (_, c) => `<c r="${columnLetters(c)}1"><v>${String(Math.floor(next() * 1e6))}</v></c>`,
    );
    const xml = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${cells.join('')}</row></sheetData></worksheet>`;
    await expectRefused(sheet(xml), 'IMPORT_TOO_MANY_COLUMNS', 'columns');
  }, 30_000);

  it('50 columns are fine, 51 are not; formatted empty cells past 50 don’t count', async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `v${String(i)}`);
    expect((await readImportSheet(sheet(sheetXml([fifty])), { kind: 'xlsx', caps })).columns).toBe(
      50,
    );
    const styled = sheetXml([[...fifty, { raw: '<c r="{ref}" s="0"/>' }]]);
    expect((await readImportSheet(sheet(styled), { kind: 'xlsx', caps })).columns).toBe(50);
    await expectRefused(sheet(sheetXml([[...fifty, 'v50']])), 'IMPORT_TOO_MANY_COLUMNS', 'columns');
  });
});

describe('what a file is, by its bytes (§3)', () => {
  it('an old .xls (OLE) is the wrong type; a password-protected xlsx (OLE with EncryptionInfo) is protected', async () => {
    await expectRefused(
      compoundFile(['Workbook', 'SummaryInformation']),
      'IMPORT_FILE_TYPE',
      'xls',
    );
    await expectRefused(
      compoundFile(['EncryptionInfo', 'EncryptedPackage']),
      'IMPORT_FILE_PROTECTED',
      'password',
    );
  });

  it('an executable renamed .xlsx is the wrong type; renamed .csv it is unreadable', async () => {
    const elf = Buffer.concat([
      Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]),
      randomBytes(4096, 11),
    ]);
    const mz = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(58), randomBytes(4096, 12)]);
    await expectRefused(elf, 'IMPORT_FILE_TYPE', 'not_xlsx');
    await expectRefused(mz, 'IMPORT_FILE_TYPE', 'not_xlsx');
    await expectRefused(elf, 'IMPORT_FILE_UNREADABLE', 'csv_nul', { kind: 'csv' });
  });

  it('an empty file is unreadable', async () => {
    await expectRefused(Buffer.alloc(0), 'IMPORT_FILE_UNREADABLE', 'empty');
  });
});

describe('CSV (§3)', () => {
  const asCsv = (text: string | Buffer) =>
    typeof text === 'string' ? Buffer.from(text, 'utf8') : text;

  it('a record over 64 KB is refused, a line or a quoted value spanning lines', async () => {
    await expectRefused(asCsv(`Name\n${'a'.repeat(70_000)}\n`), UNSAFE, 'csv_line', {
      kind: 'csv',
    });
    await expectRefused(asCsv(`Name\n"${'b\n'.repeat(35_000)}"\nInk\n`), UNSAFE, 'csv_line', {
      kind: 'csv',
    });
  });

  it('a value longer than Excel allows is refused, inside the line cap', async () => {
    await expectRefused(asCsv(`Name\n${'c'.repeat(40_000)}\n`), UNSAFE, 'cell_too_long', {
      kind: 'csv',
    });
  });

  it('binary data is unreadable: NULs, bytes that aren’t UTF-8, UTF-16', async () => {
    await expectRefused(randomBytes(64 * 1024, 21), 'IMPORT_FILE_UNREADABLE', 'csv_nul', {
      kind: 'csv',
    });
    await expectRefused(
      Buffer.from([0x4e, 0x61, 0xc3, 0x28, 0x0a]),
      'IMPORT_FILE_UNREADABLE',
      'csv_encoding',
      { kind: 'csv' },
    );
    await expectRefused(
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Name\nInk\n', 'utf16le')]),
      'IMPORT_FILE_UNREADABLE',
      'csv_encoding',
      { kind: 'csv' },
    );
  });

  it('the row cap: 5,000 plus the 20 header rows with values are read; one more is refused', async () => {
    const lines = (n: number) =>
      asCsv(`${Array.from({ length: n }, (_, i) => `item ${String(i)},1`).join('\n')}\n`);
    expect((await readImportSheet(lines(5020), { kind: 'csv', caps })).rows).toHaveLength(5020);
    await expectRefused(lines(5021), 'IMPORT_TOO_MANY_ROWS', 'rows', { kind: 'csv' });
  });

  it('50 columns are fine, 51 are not', async () => {
    const row = (n: number) =>
      asCsv(`${Array.from({ length: n }, (_, i) => `c${String(i)}`).join(',')}\n`);
    expect((await readImportSheet(row(50), { kind: 'csv', caps })).columns).toBe(50);
    await expectRefused(row(51), 'IMPORT_TOO_MANY_COLUMNS', 'columns', { kind: 'csv' });
  });
});

describe('the size cap and the budgets (§3)', () => {
  /** A CSV of exactly `bytes` bytes: ordinary rows of 2,000-character values, the last one shorter. */
  const padded = (bytes: number) => {
    const lines = ['Name,Qty'];
    let size = 'Name,Qty\n'.length;
    while (size < bytes) {
      const room = bytes - size - ',1\n'.length;
      const value = 'p'.repeat(Math.max(1, Math.min(2000, room)));
      lines.push(`${value},1`);
      size += value.length + ',1\n'.length;
    }
    const text = `${lines.join('\n')}\n`;
    expect(Buffer.byteLength(text)).toBe(bytes);
    return Buffer.from(text);
  };

  it('5 MB − 1 and exactly 5 MB are read; 5 MB + 1 is too large (xlsx and CSV)', async () => {
    for (const size of [5 * MB - 1, 5 * MB]) {
      const result = await readImportSheet(padded(size), { kind: 'csv', caps });
      expect(result.rows.length).toBeGreaterThan(0);
    }
    await expectRefused(padded(5 * MB + 1), 'IMPORT_FILE_TOO_LARGE', 'file_size', { kind: 'csv' });
    await expectRefused(
      Buffer.concat([valid(), Buffer.alloc(5 * MB)]),
      'IMPORT_FILE_TOO_LARGE',
      'file_size',
    );
  });

  it('a plan can only lower the caps', () => {
    expect(importReadCaps({ maxImportFileMb: 10, maxImportRows: 20_000 })).toEqual({
      fileBytes: 5 * MB,
      rows: 5000,
    });
    expect(importReadCaps({ maxImportFileMb: 2, maxImportRows: 100 })).toEqual({
      fileBytes: 2 * MB,
      rows: 100,
    });
  });

  it('over the reading time, or keeping too much, the file is refused', async () => {
    let t = 0;
    const slow = createReadBudget({ timeMs: 10, now: () => (t += 20) });
    await expect(
      readImportSheet(valid(), { kind: 'xlsx', caps, budget: slow }),
    ).rejects.toMatchObject({ code: UNSAFE, reason: 'time_budget' });
    const small = createReadBudget({ maxChars: 3 });
    await expect(
      readImportSheet(valid(), { kind: 'xlsx', caps, budget: small }),
    ).rejects.toMatchObject({ code: UNSAFE, reason: 'memory_budget' });
  });

  it('the overview reads only 20 rows, so a long sheet is fine there', async () => {
    const rows = Array.from({ length: 6000 }, (_, i) => [`r${String(i)}`]);
    const overview = await inspectImportFile(sheet(sheetXml(rows)), { kind: 'xlsx', caps });
    expect(overview.sheets[0]?.preview).toHaveLength(20);
  });
});
