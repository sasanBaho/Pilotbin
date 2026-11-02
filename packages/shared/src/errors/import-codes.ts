/**
 * Import refusals (Phase 7, D-133 §13): what a step of an import refuses, with the plain words a
 * screen shows. They join the thrown `ErrorCode` list in slice 3, when the callables that throw them
 * exist (the functions and the web map every `ErrorCode`). Row problems are not here: they are
 * stored on rows, never thrown (`import/problems.ts`).
 *
 * The words never say "conflict" or "error" (§2): they say what happened.
 */
export const IMPORT_REFUSAL_CODES = [
  'IMPORT_FILE_TYPE',
  'IMPORT_FILE_PROTECTED',
  'IMPORT_FILE_UNSAFE',
  'IMPORT_FILE_UNREADABLE',
  'IMPORT_FILE_TOO_LARGE',
  'IMPORT_TOO_MANY_ROWS',
  'IMPORT_TOO_MANY_COLUMNS',
  'IMPORT_IN_PROGRESS',
  'IMPORT_NOT_READY',
  'IMPORT_EXPIRED',
  'IMPORT_MAPPING_INVALID',
  'TEMPLATE_LIMIT_REACHED',
] as const;
export type ImportRefusalCode = (typeof IMPORT_REFUSAL_CODES)[number];

/** The hard ceilings (§3, §17 Q1): a plan can only lower them. */
export const IMPORT_MAX_FILE_MB = 5;
export const IMPORT_MAX_ROWS = 5_000;
export const IMPORT_MAX_COLUMNS = 50;
export const IMPORT_MAX_TEMPLATES = 20;

const thousands = (n: number) => n.toLocaleString('en-US');

/** The message for a refusal; the size and row caps say the cap that applies. */
export function importRefusalMessage(
  code: ImportRefusalCode,
  caps: { fileMb?: number; rows?: number } = {},
): string {
  const fileMb = caps.fileMb ?? IMPORT_MAX_FILE_MB;
  const rows = caps.rows ?? IMPORT_MAX_ROWS;
  switch (code) {
    case 'IMPORT_FILE_TYPE':
      return 'Choose an .xlsx or .csv file. Older .xls files and files with macros can’t be imported; save it as .xlsx first.';
    case 'IMPORT_FILE_PROTECTED':
      return 'This file is password-protected. Remove the password and try again.';
    case 'IMPORT_FILE_UNSAFE':
      return 'This file can’t be read safely (it’s damaged or unusually built). Save a fresh copy and try again.';
    case 'IMPORT_FILE_UNREADABLE':
      return 'This file couldn’t be read. For CSV, save it as ‘CSV UTF-8’.';
    case 'IMPORT_FILE_TOO_LARGE':
      return `Files can be up to ${String(fileMb)} MB.`;
    case 'IMPORT_TOO_MANY_ROWS':
      return `This sheet has more than ${thousands(rows)} rows. Split it and import each part.`;
    case 'IMPORT_TOO_MANY_COLUMNS':
      return `This sheet has more than ${String(IMPORT_MAX_COLUMNS)} columns. Split it and import each part.`;
    case 'IMPORT_IN_PROGRESS':
      return 'Another import is in progress.';
    case 'IMPORT_NOT_READY':
      return 'This import has moved on; here’s where it is now.';
    case 'IMPORT_EXPIRED':
      return 'This preview is over a day old. Run it again to see the latest.';
    case 'IMPORT_MAPPING_INVALID':
      return 'Choose a column for Name and Unit to add new items.';
    case 'TEMPLATE_LIMIT_REACHED':
      return `You can save up to ${String(IMPORT_MAX_TEMPLATES)} mappings.`;
  }
}

/**
 * The caps that apply (§17 Q1): the plan's values, never above the hard ceilings. A missing or
 * odd plan value is the ceiling.
 */
export function importCaps(plan: { maxImportFileMb?: number; maxImportRows?: number }): {
  fileMb: number;
  rows: number;
} {
  const lower = (value: number | undefined, ceiling: number) =>
    typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.min(Math.floor(value), ceiling)
      : ceiling;
  return {
    fileMb: lower(plan.maxImportFileMb, IMPORT_MAX_FILE_MB),
    rows: lower(plan.maxImportRows, IMPORT_MAX_ROWS),
  };
}
