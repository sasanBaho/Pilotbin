import type { ReadBudget } from './budget';
import { unsafe } from './read-error';

/**
 * A cell keeps at most 2,001 characters: one more than any field takes (2,000), so the preview
 * says "too long" instead of a silent cut (D-133 §3, owner at slice 2).
 */
export const CELL_KEEP_CHARS = 2_001;
/** Excel's own most for a cell; more is not a file Excel wrote, and is refused. */
export const CELL_MAX_CHARS = 32_767;

/**
 * A cell's text as the import reads it: line breaks kept (`\r\n` and `\r` become `\n`), tabs kept,
 * every other control character removed, trimmed. Empty is null. Over 32,767 characters the file
 * is refused; otherwise at most 2,001 are kept.
 */
export function cleanCellText(raw: string, budget: ReadBudget): string | null {
  const text = raw
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .trim();
  if (text.length > CELL_MAX_CHARS) throw unsafe('cell_too_long');
  if (text === '') return null;
  const kept = text.length > CELL_KEEP_CHARS ? text.slice(0, CELL_KEEP_CHARS) : text;
  budget.keep(kept.length);
  return kept;
}
