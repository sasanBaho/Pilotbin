import sax from 'sax';

import type { ReadBudget } from './budget';
import { ImportReadError, unsafe } from './read-error';

/** XML nesting deeper than this is not a spreadsheet (D-133 §3: a billion-element tree is refused). */
export const XML_MAX_DEPTH = 64;
/** Text is handed to the parser in slices this big, with the budget checked between them. */
const SLICE = 64 * 1024;

export interface XmlHandlers {
  /** An element opens; `name` without its namespace prefix; attributes by their full name. */
  open?: (name: string, attributes: Readonly<Record<string, string>>) => void;
  close?: (name: string) => void;
  text?: (text: string) => void;
}

/** Thrown by a handler to stop reading the part: the rest is never inflated. */
export class StopXml extends Error {}

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

/**
 * Reads one XML part of an xlsx (D-133 §3, owner at slice 2), as it inflates:
 * - **UTF-8 only:** a UTF-16 or UTF-32 byte-order mark, UTF-16 without one, an XML declaration
 *   naming another encoding, or bytes that aren't UTF-8 → unsafe;
 * - **no DOCTYPE or ENTITY,** looked for in any case before the parser sees the text (and the
 *   parser refuses a DOCTYPE again);
 * - **strict XML with only the five XML entities** (sax `strictEntities`): nothing declared in a
 *   DTD is ever expanded;
 * - nesting at most 64 deep; the reading budget checked as it goes.
 */
export async function parseXmlPart(
  chunks: AsyncIterable<Buffer>,
  handlers: XmlHandlers,
  budget: ReadBudget,
): Promise<void> {
  const parser = createXmlParser(handlers);
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  let first = true;
  let tail = '';
  try {
    for await (const chunk of chunks) {
      if (first) {
        assertUtf8Start(chunk);
        first = false;
      }
      let text: string;
      try {
        text = decoder.decode(chunk, { stream: true });
      } catch {
        throw unsafe('xml_encoding');
      }
      if (tail === '' && text.length > 0) assertDeclaration(text);
      // Across chunk boundaries too: the end of the last chunk is scanned again with this one.
      if (/<!\s*(doctype|entity)/i.test(tail + text)) throw unsafe('xml_doctype');
      tail = text.slice(-16);
      for (let at = 0; at < text.length; at += SLICE) {
        budget.check();
        parser.write(text.slice(at, at + SLICE));
      }
    }
    try {
      decoder.decode();
    } catch {
      throw unsafe('xml_encoding');
    }
    parser.close();
  } catch (error) {
    if (error instanceof StopXml) return;
    if (error instanceof ImportReadError) throw error;
    throw unsafe('xml_invalid');
  }
}

/**
 * The strict sax parser behind `parseXmlPart`, with the refusals the parser itself makes: a
 * DOCTYPE (the second line of defence after the byte scan), invalid XML, and nesting past 64.
 * Exported so a test can reach it without the scan.
 */
export function createXmlParser(handlers: XmlHandlers): ReturnType<typeof sax.parser> {
  const parser = sax.parser(true, {
    strictEntities: true,
    trim: false,
    normalize: false,
    position: false,
  });
  let depth = 0;
  parser.ondoctype = () => {
    throw unsafe('xml_doctype');
  };
  parser.onerror = () => {
    throw unsafe('xml_invalid');
  };
  parser.onopentag = (tag) => {
    depth += 1;
    if (depth > XML_MAX_DEPTH) throw unsafe('xml_depth');
    handlers.open?.(localName(tag.name), tag.attributes);
  };
  parser.onclosetag = (name) => {
    depth -= 1;
    handlers.close?.(localName(name));
  };
  parser.ontext = (text) => handlers.text?.(text);
  parser.oncdata = (text) => handlers.text?.(text);
  return parser;
}

/** A UTF-8 BOM is fine; any other BOM, or UTF-16 without one ("<\0" or "\0<"), is not. */
function assertUtf8Start(chunk: Buffer): void {
  const [a, b, c, d] = [chunk[0], chunk[1], chunk[2], chunk[3]];
  const bom16 = (a === 0xfe && b === 0xff) || (a === 0xff && b === 0xfe);
  const bom32 = a === 0 && b === 0 && c === 0xfe && d === 0xff;
  const bare16 = (a === 0x3c && b === 0) || (a === 0 && b === 0x3c);
  if (bom16 || bom32 || bare16) throw unsafe('xml_encoding');
}

/** `<?xml version="1.0" encoding="…"?>` may only name UTF-8. */
function assertDeclaration(text: string): void {
  const declared = /^\uFEFF?\s*<\?xml[^>]*?\bencoding\s*=\s*["']([^"']*)["']/i.exec(text);
  if (declared !== null && !/^utf-?8$/i.test(declared[1] ?? '')) throw unsafe('xml_encoding');
}
