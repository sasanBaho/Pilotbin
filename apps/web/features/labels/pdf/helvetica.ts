/**
 * The two standard PDF fonts the labels use, Helvetica and Helvetica-Bold (D-179 §5.1): PDF
 * readers carry them, so nothing is embedded. They cover WinAnsi (Latin-1 plus a few marks):
 * English, French and most Western European names. Any other character prints as "?".
 *
 * Widths are Adobe's AFM metrics, in thousandths of the font size, for printable ASCII.
 * An accented letter has its base letter's width in these fonts; anything else outside ASCII
 * counts as the widest glyph, so a measured line can only come out shorter than measured.
 */
export type FontName = 'regular' | 'bold';

const ASCII_START = 32;
// prettier-ignore
const REGULAR = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
// prettier-ignore
const BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
const WIDEST = 1015;
const ELLIPSIS_WIDTH = 1000;

/** WinAnsi's codes 128–159 that aren't Latin-1 (the rest of 160–255 is Latin-1 itself). */
const WIN_ANSI_EXTRA: Record<string, number> = {
  '€': 0x80,
  '‚': 0x82,
  ƒ: 0x83,
  '„': 0x84,
  '…': 0x85,
  '†': 0x86,
  '‡': 0x87,
  ˆ: 0x88,
  '‰': 0x89,
  Š: 0x8a,
  '‹': 0x8b,
  Œ: 0x8c,
  Ž: 0x8e,
  '‘': 0x91,
  '’': 0x92,
  '“': 0x93,
  '”': 0x94,
  '•': 0x95,
  '–': 0x96,
  '—': 0x97,
  '˜': 0x98,
  '™': 0x99,
  š: 0x9a,
  '›': 0x9b,
  œ: 0x9c,
  ž: 0x9e,
  Ÿ: 0x9f,
};
const QUESTION = 0x3f;
export const ELLIPSIS_CODE = 0x85;

/**
 * The WinAnsi code of each character of `text`. Spaces of every kind become a space; other
 * whitespace and control characters, and anything WinAnsi can't show, become "?".
 */
export function toWinAnsi(text: string): number[] {
  const codes: number[] = [];
  for (const char of text.normalize('NFC')) {
    const point = char.codePointAt(0) ?? QUESTION;
    if (/\s/u.test(char)) codes.push(0x20);
    else if (point >= 0x20 && point < 0x7f) codes.push(point);
    else if (point >= 0xa1 && point <= 0xff && point !== 0xad) codes.push(point);
    else codes.push(WIN_ANSI_EXTRA[char] ?? QUESTION);
  }
  return codes;
}

/** Latin-1 letters with their base letter's width (an accent doesn't change it in Helvetica). */
const BASE_LETTER: Record<number, string> = {};
for (const [base, letters] of Object.entries({
  A: 'ÀÁÂÃÄÅ',
  C: 'Ç',
  E: 'ÈÉÊË',
  I: 'ÌÍÎÏ',
  N: 'Ñ',
  O: 'ÒÓÔÕÖ',
  U: 'ÙÚÛÜ',
  Y: 'Ý',
  a: 'àáâãäå',
  c: 'ç',
  e: 'èéêë',
  i: 'ìíîï',
  n: 'ñ',
  o: 'òóôõö',
  u: 'ùúûü',
  y: 'ýÿ',
  S: 'Š',
  s: 'š',
  Z: 'Ž',
  z: 'ž',
})) {
  for (const letter of letters) BASE_LETTER[toWinAnsi(letter)[0] ?? 0] = base;
}

/** The width of one WinAnsi code at size 1000. */
export function codeWidth(code: number, font: FontName): number {
  const table = font === 'bold' ? BOLD : REGULAR;
  if (code >= ASCII_START && code < ASCII_START + table.length) {
    return table[code - ASCII_START] ?? WIDEST;
  }
  if (code === ELLIPSIS_CODE) return ELLIPSIS_WIDTH;
  const base = BASE_LETTER[code];
  if (base !== undefined) return table[base.charCodeAt(0) - ASCII_START] ?? WIDEST;
  return WIDEST;
}

/** The width of these codes at `size` points, in points. */
export function textWidth(codes: readonly number[], font: FontName, size: number): number {
  let total = 0;
  for (const code of codes) total += codeWidth(code, font);
  return (total * size) / 1000;
}
