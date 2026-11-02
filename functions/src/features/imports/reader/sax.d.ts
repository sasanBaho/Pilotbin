/**
 * The part of sax 1.6.1 the import's XML reader uses (D-142): a strict parser with only the five
 * XML entities. Declared here because `@types/sax` describes an older version.
 */
declare module 'sax' {
  interface SaxTag {
    name: string;
    attributes: Record<string, string>;
    isSelfClosing: boolean;
  }
  interface SaxOptions {
    strictEntities?: boolean;
    trim?: boolean;
    normalize?: boolean;
    position?: boolean;
    xmlns?: false;
  }
  interface SaxParser {
    onopentag: (tag: SaxTag) => void;
    onclosetag: (name: string) => void;
    ontext: (text: string) => void;
    oncdata: (text: string) => void;
    ondoctype: (doctype: string) => void;
    onerror: (error: Error) => void;
    write(chunk: string): SaxParser;
    close(): SaxParser;
  }
  const sax: { parser(strict: boolean, options?: SaxOptions): SaxParser };
  export default sax;
}
