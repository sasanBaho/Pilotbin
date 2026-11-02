import type { Readable } from 'node:stream';

import yauzl, { type Entry, type ZipFile } from 'yauzl';

import type { ReadBudget } from './budget';
import { ImportReadError, unsafe } from './read-error';

/** D-133 §3: the container's caps, all checked from the central directory before inflating. */
export const ZIP_MAX_ENTRIES = 200;
export const ZIP_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
export const ZIP_MAX_RATIO = 100;
/** Entries this small may be more compressible than 100× (owner at slice 2); the total still applies. */
export const ZIP_RATIO_EXEMPT_BYTES = 1024 * 1024;

const LOCAL_HEADER = 0x04034b50;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const ZIP64_MARKER = 0xffffffff;

export interface ZipPackage {
  /** Every entry's name, as checked. */
  readonly names: readonly string[];
  /** The entry with this name, ignoring case (OOXML part names are case-insensitive). */
  has(name: string): boolean;
  /**
   * The entry's inflated bytes, chunk by chunk, counted: past `maxBytes`, or past the size its
   * central directory declared, the file is refused.
   */
  read(name: string, maxBytes: number): AsyncGenerator<Buffer>;
  close(): void;
}

/** "a/b/../c": no `..`, no absolute path, no backslash or drive, no NUL, no empty segment. */
function nameProblem(name: string): boolean {
  if (name === '' || name.includes('\\') || name.includes('\0')) return true;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return true;
  return name
    .split('/')
    .some(
      (part, i, parts) => part === '..' || part === '.' || (part === '' && i < parts.length - 1),
    );
}

/**
 * Opens an xlsx's ZIP container (D-133 §3) and checks it before inflating anything:
 * - at most 200 entries; only stored or deflated, never encrypted;
 * - each entry's name safe; no two entries with one name;
 * - at most 100 MB declared in all; each entry at most 100× its compressed size (under 1 MB
 *   exempt);
 * - each local header matching its central-directory entry, and no two entries' bytes overlapping
 *   (the "overlapping files" bomb).
 * Anything else yauzl refuses (a lying ZIP64 record, a damaged directory) is unsafe too.
 */
export async function openZip(bytes: Buffer, budget: ReadBudget): Promise<ZipPackage> {
  let zip: ZipFile;
  try {
    zip = await yauzl.fromBufferPromise(bytes, {
      lazyEntries: true,
      decodeStrings: false,
      validateEntrySizes: true,
      strictFileNames: true,
      autoClose: false,
    });
  } catch {
    throw unsafe('zip_structure');
  }
  try {
    if (zip.entryCount > ZIP_MAX_ENTRIES) throw unsafe('zip_entries');
    const entries = new Map<string, Entry>();
    const names: string[] = [];
    const ranges: Array<{ start: number; end: number }> = [];
    let total = 0;
    try {
      for await (const entry of zip.eachEntry()) {
        budget.check();
        const name = entryName(entry);
        if (nameProblem(name)) throw unsafe('zip_name');
        const key = name.toLowerCase();
        if (entries.has(key)) throw unsafe('zip_name');
        if ((entry.generalPurposeBitFlag & FLAG_ENCRYPTED) !== 0) {
          throw new ImportReadError('IMPORT_FILE_PROTECTED', 'zip_encrypted');
        }
        if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8)
          throw unsafe('zip_method');
        total += entry.uncompressedSize;
        if (total > ZIP_MAX_TOTAL_BYTES) throw unsafe('zip_total');
        if (
          entry.uncompressedSize > ZIP_RATIO_EXEMPT_BYTES &&
          entry.uncompressedSize > ZIP_MAX_RATIO * entry.compressedSize
        ) {
          throw unsafe('zip_ratio');
        }
        ranges.push(localRange(bytes, entry));
        entries.set(key, entry);
        names.push(name);
      }
    } catch (error) {
      if (error instanceof ImportReadError) throw error;
      throw unsafe('zip_structure');
    }
    assertNoOverlap(ranges);
    return {
      names,
      has: (name) => entries.has(name.toLowerCase()),
      read: (name, maxBytes) => readEntry(zip, entries.get(name.toLowerCase()), maxBytes, budget),
      close: () => {
        zip.close();
      },
    };
  } catch (error) {
    zip.close();
    throw error;
  }
}

/** The entry's name, decoded as its flags say (UTF-8 or CP437), never rewritten. */
function entryName(entry: Entry): string {
  const raw = entry.fileName as unknown as Buffer;
  try {
    return yauzl.getFileNameLowLevel(entry.generalPurposeBitFlag, raw, entry.extraFields, true);
  } catch {
    throw unsafe('zip_name');
  }
}

/**
 * The bytes an entry's data takes, from its local header, which must agree with the central
 * directory: the same name, method and flags, and the same sizes where the local header states
 * them.
 */
function localRange(bytes: Buffer, entry: Entry): { start: number; end: number } {
  const at = entry.relativeOffsetOfLocalHeader;
  if (at + 30 > bytes.length || bytes.readUInt32LE(at) !== LOCAL_HEADER)
    throw unsafe('zip_local_header');
  const flags = bytes.readUInt16LE(at + 6);
  const method = bytes.readUInt16LE(at + 8);
  const compressed = bytes.readUInt32LE(at + 18);
  const uncompressed = bytes.readUInt32LE(at + 22);
  const nameLength = bytes.readUInt16LE(at + 26);
  const extraLength = bytes.readUInt16LE(at + 28);
  const name = bytes.subarray(at + 30, at + 30 + nameLength);
  const central = entry.fileName as unknown as Buffer;
  const sizesStated = (flags & FLAG_DATA_DESCRIPTOR) === 0 && compressed !== ZIP64_MARKER;
  if (
    flags !== entry.generalPurposeBitFlag ||
    method !== entry.compressionMethod ||
    !name.equals(central) ||
    (sizesStated &&
      (compressed !== entry.compressedSize || uncompressed !== entry.uncompressedSize))
  ) {
    throw unsafe('zip_local_header');
  }
  const start = at;
  const end = at + 30 + nameLength + extraLength + entry.compressedSize;
  if (end > bytes.length) throw unsafe('zip_local_header');
  return { start, end };
}

function assertNoOverlap(ranges: Array<{ start: number; end: number }>): void {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i += 1) {
    const before = sorted[i - 1];
    const next = sorted[i];
    if (before !== undefined && next !== undefined && next.start < before.end)
      throw unsafe('zip_overlap');
  }
}

async function* readEntry(
  zip: ZipFile,
  entry: Entry | undefined,
  maxBytes: number,
  budget: ReadBudget,
): AsyncGenerator<Buffer> {
  if (entry === undefined) throw unsafe('zip_missing_part');
  if (entry.uncompressedSize > maxBytes) throw unsafe('part_too_large');
  let stream: Readable;
  try {
    stream = await zip.openReadStreamPromise(entry);
  } catch {
    throw unsafe('zip_structure');
  }
  let count = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      budget.check();
      count += chunk.length;
      if (count > entry.uncompressedSize) throw unsafe('zip_inflated_past_declared');
      if (count > maxBytes) throw unsafe('part_too_large');
      yield chunk;
    }
  } catch (error) {
    if (error instanceof ImportReadError) throw error;
    // yauzl's own size check (it stops before passing the extra bytes on), or bad deflate data.
    const message = error instanceof Error ? error.message : '';
    throw unsafe(/too many bytes/i.test(message) ? 'zip_inflated_past_declared' : 'zip_inflate');
  } finally {
    stream.destroy();
  }
}
