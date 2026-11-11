/**
 * A small PDF writer for label sheets (D-179 §5.1): pages of filled rectangles and text in the
 * two standard Helvetica fonts, nothing else. No dependency and no network; content streams are
 * compressed with the browser's own CompressionStream when it has one.
 *
 * Coordinates are PDF points (1/72 in) from the bottom-left corner, as PDF has them.
 */
export interface PdfPage {
  width: number;
  height: number;
  /** The page's content stream, in PDF operators (ASCII only; see pdfString). */
  content: string;
}

/** Compresses a content stream (zlib format, which is what PDF's FlateDecode reads). */
export type Deflate = (bytes: Uint8Array) => Promise<Uint8Array>;

/** The browser's CompressionStream('deflate') (zlib format), or null without one. */
export function browserDeflate(): Deflate | null {
  if (typeof CompressionStream === 'undefined') return null;
  return async (bytes) => {
    const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        // A copy on its own ArrayBuffer, the type CompressionStream takes.
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    });
    const reader = source.pipeThrough(new CompressionStream('deflate')).getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  };
}

/** A number in a content stream: at most two decimals, no exponent, no "-0". */
export function pdfNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

/**
 * A literal string `( … )` of WinAnsi codes. Backslash and parentheses are escaped, and every
 * code outside printable ASCII is written as an octal escape, so the stream stays ASCII.
 */
export function pdfString(codes: readonly number[]): string {
  let out = '(';
  for (const code of codes) {
    if (code === 0x5c || code === 0x28 || code === 0x29) out += `\\${String.fromCharCode(code)}`;
    else if (code >= 0x20 && code < 0x7f) out += String.fromCharCode(code);
    else out += `\\${(code & 0xff).toString(8).padStart(3, '0')}`;
  }
  return `${out})`;
}

const ascii = (text: string) => new TextEncoder().encode(text);

/**
 * The whole file. Objects: 1 catalog, 2 page tree, 3 Helvetica (F1), 4 Helvetica-Bold (F2),
 * 5 info, then for each page its page object and its content stream.
 */
export async function writePdf(
  pages: readonly PdfPage[],
  options: { title: string; deflate?: Deflate | null } = { title: 'Pilotbin labels' },
): Promise<Uint8Array> {
  const deflate = options.deflate === undefined ? browserDeflate() : options.deflate;
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (bytes: Uint8Array) => {
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, ...body: Array<Uint8Array | string>) => {
    offsets[id] = length;
    push(ascii(`${String(id)} 0 obj\n`));
    for (const part of body) push(typeof part === 'string' ? ascii(part) : part);
    push(ascii('\nendobj\n'));
  };

  // A binary comment on line 2 tells transfer tools the file is binary.
  push(new Uint8Array([...ascii('%PDF-1.4\n%'), 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  const firstPage = 6;
  const pageIds = pages.map((_, i) => firstPage + i * 2);
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(
    2,
    `<< /Type /Pages /Count ${String(pages.length)} /Kids [${pageIds.map((id) => `${String(id)} 0 R`).join(' ')}] >>`,
  );
  object(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  object(
    4,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  );
  object(5, `<< /Producer (Pilotbin) /Title ${pdfString([...ascii(options.title)])} >>`);

  for (const [i, page] of pages.entries()) {
    const pageId = pageIds[i] ?? 0;
    const contentId = pageId + 1;
    object(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfNumber(page.width)} ${pdfNumber(page.height)}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${String(contentId)} 0 R >>`,
    );
    const raw = ascii(page.content);
    const data = deflate === null ? raw : await deflate(raw);
    const filter = deflate === null ? '' : ' /Filter /FlateDecode';
    object(
      contentId,
      `<< /Length ${String(data.length)}${filter} >>\nstream\n`,
      data,
      '\nendstream',
    );
  }

  const count = firstPage + pages.length * 2;
  const xrefAt = length;
  let xref = `xref\n0 ${String(count)}\n0000000000 65535 f \n`;
  for (let id = 1; id < count; id += 1) {
    xref += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  push(
    ascii(
      `${xref}trailer\n<< /Size ${String(count)} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${String(xrefAt)}\n%%EOF\n`,
    ),
  );

  const out = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
