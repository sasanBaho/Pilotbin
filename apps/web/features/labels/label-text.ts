import { ELLIPSIS_CODE, textWidth, toWinAnsi, type FontName } from './pdf/helvetica';

/**
 * Breaks `text` into at most `maxLines` lines no wider than `maxWidth` points (D-179 §5): at
 * spaces where it can, inside a word when one word is too long; the last line ends with "…"
 * when the text doesn't fit. Returns WinAnsi codes per line (characters outside it are "?").
 */
export function fitLines(
  text: string,
  font: FontName,
  size: number,
  maxWidth: number,
  maxLines: number,
): number[][] {
  const words = toWinAnsi(text.trim().replace(/\s+/gu, ' '))
    .reduce<number[][]>(
      (all, code) => {
        if (code === 0x20) all.push([]);
        else all[all.length - 1]?.push(code);
        return all;
      },
      [[]],
    )
    .filter((word) => word.length > 0);
  const fits = (codes: readonly number[]) => textWidth(codes, font, size) <= maxWidth;

  const lines: number[][] = [];
  let line: number[] = [];
  let truncated = false;
  for (const word of words) {
    const joined = line.length === 0 ? word : [...line, 0x20, ...word];
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line.length > 0) lines.push(line);
    // The word on a line of its own, split where it must be.
    let rest = word;
    while (!fits(rest)) {
      let cut = rest.length - 1;
      while (cut > 1 && !fits(rest.slice(0, cut))) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    line = rest;
    if (lines.length >= maxLines) break;
  }
  if (line.length > 0) lines.push(line);
  if (lines.length > maxLines) {
    truncated = true;
    lines.length = maxLines;
  }
  if (truncated) {
    const last = lines[maxLines - 1] ?? [];
    let cut = last.length;
    while (cut > 0 && !fits([...last.slice(0, cut), ELLIPSIS_CODE])) cut -= 1;
    // No trailing space before the ellipsis.
    while (cut > 0 && last[cut - 1] === 0x20) cut -= 1;
    lines[maxLines - 1] = [...last.slice(0, cut), ELLIPSIS_CODE];
  }
  return lines;
}
