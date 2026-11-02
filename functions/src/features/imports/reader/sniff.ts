/**
 * What a file is, by its bytes (D-133 §3): the extension and content type are only hints.
 * - a ZIP (`PK\3\4`, or `PK\5\6` for an empty one) is read as xlsx;
 * - an OLE compound file (`D0 CF 11 E0 A1 B1 1A E1`) is an old `.xls`, or an xlsx with a password
 *   (Office encrypts into a compound file holding `EncryptionInfo` and `EncryptedPackage`);
 * - anything else is CSV text, or not a file we read.
 */
export type FileBytesKind = 'zip' | 'ole' | 'ole_encrypted' | 'other';

const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
/** Directory names are UTF-16LE in a compound file. */
const ENCRYPTED_STREAMS = ['EncryptionInfo', 'EncryptedPackage'].map((name) =>
  Buffer.from(name, 'utf16le'),
);

export function sniffBytes(bytes: Buffer): FileBytesKind {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const [a, b] = [bytes[2], bytes[3]];
    if ((a === 3 && b === 4) || (a === 5 && b === 6)) return 'zip';
  }
  if (bytes.subarray(0, 8).equals(OLE_MAGIC)) {
    return ENCRYPTED_STREAMS.some((name) => bytes.includes(name)) ? 'ole_encrypted' : 'ole';
  }
  return 'other';
}
