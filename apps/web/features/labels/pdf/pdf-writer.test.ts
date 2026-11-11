import { deflateSync, inflateSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import { browserDeflate, pdfNumber, pdfString, writePdf } from './pdf-writer';

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

/** Checks the cross-reference table: every entry points at its own "N 0 obj". */
function checkXref(file: string) {
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(file)?.[1]);
  expect(file.slice(startxref, startxref + 4)).toBe('xref');
  const table = file.slice(startxref).split('\n');
  const count = Number(table[1]?.split(' ')[1]);
  for (let id = 1; id < count; id += 1) {
    const offset = Number(table[2 + id]?.slice(0, 10));
    expect(file.slice(offset, offset + `${String(id)} 0 obj`.length)).toBe(`${String(id)} 0 obj`);
  }
  expect(file).toContain(`/Size ${String(count)} /Root 1 0 R`);
  return count;
}

/** Character codes of an ASCII string. */
const codes = (text: string) => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));

describe('the PDF writer (D-179 §5.1)', () => {
  it('a valid structure: header, objects, cross-references that point at their objects', async () => {
    const file = latin1(
      await writePdf(
        [
          { width: 612, height: 792, content: '0 g 10 10 20 20 re f' },
          { width: 144, height: 72, content: 'BT /F2 9 Tf 1 2 Td (Ink) Tj ET' },
        ],
        { title: 'Pilotbin labels', deflate: null },
      ),
    );
    expect(file.startsWith('%PDF-1.4\n%âãÏÓ\n')).toBe(true);
    expect(checkXref(file)).toBe(10);
    expect(file).toContain('/Type /Pages /Count 2 /Kids [6 0 R 8 0 R]');
    expect(file).toContain('/MediaBox [0 0 144 72]');
    expect(file).toContain('/BaseFont /Helvetica /Encoding /WinAnsiEncoding');
    expect(file).toContain('/BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding');
    expect(file).toContain('<< /Length 20 >>\nstream\n0 g 10 10 20 20 re f\nendstream');
  });

  it('compressed streams say FlateDecode, and inflate back to the content', async () => {
    const content = '0 g 10 10 20 20 re f\n'.repeat(50);
    const file = latin1(
      await writePdf([{ width: 612, height: 792, content }], {
        title: 't',
        deflate: (bytes) => Promise.resolve(new Uint8Array(deflateSync(bytes))),
      }),
    );
    checkXref(file);
    const match = /<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/.exec(file);
    expect(match).not.toBeNull();
    const start = (match?.index ?? 0) + (match?.[0].length ?? 0);
    const data = Buffer.from(file.slice(start, start + Number(match?.[1])), 'latin1');
    expect(inflateSync(data).toString('latin1')).toBe(content);
  });

  it('no pages: still a valid file', async () => {
    checkXref(latin1(await writePdf([], { title: 't', deflate: null })));
  });
});

describe('content stream values', () => {
  it('numbers: two decimals at most, never -0 or an exponent', () => {
    expect(pdfNumber(1.23456)).toBe('1.23');
    expect(pdfNumber(-0.001)).toBe('0');
    expect(pdfNumber(612)).toBe('612');
    expect(pdfNumber(0.0000001)).toBe('0');
  });

  it('strings: escapes for \\ ( ), octal for everything outside printable ASCII', () => {
    expect(pdfString(codes('a(b)c\\'))).toBe('(a\\(b\\)c\\\\)');
    expect(pdfString([0xe9, 0x85])).toBe('(\\351\\205)');
  });
});

describe('the browser’s own compression', () => {
  it('CompressionStream("deflate") makes what FlateDecode reads (zlib format)', async () => {
    const deflate = browserDeflate();
    expect(deflate).not.toBeNull();
    const content = 'q 0 g 1 2 3 4 re f Q\n'.repeat(100);
    const packed = await deflate?.(new TextEncoder().encode(content));
    expect(inflateSync(Buffer.from(packed ?? new Uint8Array())).toString('latin1')).toBe(content);
  });
});
