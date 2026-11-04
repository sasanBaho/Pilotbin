import { IMPORT_MAX_FILE_MB, IMPORT_MAX_ROWS, type ImportPreviewSummary } from '@pilotbin/shared';

const n = (value: number) => value.toLocaleString('en-US');

/** The mark a value the decimal question asks about uses: "," in "1,500", "." in "1.500". */
export const markOf = (value: string): ',' | '.' => (value.includes(',') ? ',' : '.');
const plural = (count: number, one: string, many: string) =>
  `${n(count)} ${count === 1 ? one : many}`;

/** What the import screens say (D-159), in plain words; the refusals are in `import-messages`. */
export const IMPORT_TEXT = {
  title: 'Import',
  intro: 'Bring items in from a spreadsheet',
  link: 'Import',
  start: 'Import items',
  pastImports: 'Past imports',
  empty: 'No imports yet. Bring your items in from an .xlsx or .csv file.',
  showMore: 'Show more',
  loadFailed: 'Past imports couldn’t be loaded. Check your connection and try again.',
  tryAgain: 'Try again',
  missing: 'This import doesn’t exist, or you can’t see it.',
  jobFailed: 'This import couldn’t be loaded. Check your connection and try again.',
  stepOf: (step: number, title: string) => `Step ${String(step)} of 5 · ${title}`,
  headings: {
    file: 'Choose a file',
    sheet: 'Choose the sheet',
    columns: 'Match the columns',
    options: 'Choose how to import',
    preview: 'Preview',
  },
  back: 'Back',
  next: 'Next',
  cancel: {
    action: 'Cancel import',
    title: 'Cancel this import?',
    body: 'Nothing has been imported yet.',
    keep: 'Keep it',
    confirm: 'Cancel import',
  },
  file: {
    hint: `An .xlsx or .csv file, up to ${String(IMPORT_MAX_FILE_MB)} MB and ${n(IMPORT_MAX_ROWS)} rows.`,
    choose: 'Choose a file',
    drop: 'or drop it here',
    uploading: (percent: number) => `Uploading… ${String(percent)}%`,
    reading: 'Reading the file…',
    uploadFailed: 'The file couldn’t be sent. Check your connection and try again.',
    lostUpload: 'The upload didn’t finish. Choose the file again.',
    another: 'Choose another file',
    inProgress: 'Another import is in progress.',
    openIt: 'Open it',
  },
  sheet: {
    picker: 'Sheet',
    rows: (rows: number | null) => (rows === null ? '' : ` (about ${n(rows)} rows)`),
    headerRow: 'My headings are in row',
    headings: 'Headings',
    firstRows: 'The first rows of this sheet',
    noPreview: 'No preview for this sheet; the headings are taken from the row you choose.',
    formulas: (count: number) =>
      `${plural(count, 'formula cell', 'formula cells')} had no saved value and ${count === 1 ? 'is' : 'are'} read as blank. Open the file in Excel, save it, and import again if that’s wrong.`,
  },
  columns: {
    dontImport: 'Don’t import',
    suggested: 'Suggested',
    samples: 'From the file:',
    usedFor: (target: string) => `used for ${target}`,
    canOnlyUpdate: 'Without Name and Unit, this import can only update items you already have.',
    usingSaved: (name: string) => `Using your saved mapping ‘${name}’.`,
    saved: 'Saved mappings',
    noneSaved: 'Choose a saved mapping',
    save: 'Save this mapping',
    saveTitle: 'Save this mapping',
    name: 'Name',
    nameHint: 'For the next file with these columns.',
    saveAction: 'Save mapping',
    savedNotice: (name: string) => `Saved ‘${name}’.`,
    delete: (name: string) => `Delete ‘${name}’`,
    deleteConfirm: (name: string) => `Delete the saved mapping ‘${name}’?`,
    deletedNotice: 'Mapping deleted.',
    close: 'Close',
    requiredForNew: 'Needed for new items',
  },
  options: {
    matchBy: 'Match items by',
    matchSku: 'SKU',
    matchName: 'Name',
    existing: 'Items you already have',
    existingUpdate: 'Update them',
    existingSkip: 'Skip them',
    existingFail: 'Treat them as problems',
    createNew: 'Add new items',
    createNewOff: 'Choose columns for Name and Unit to add new items.',
    quantities: 'Quantities',
    modes: {
      set: ['Replace the quantity', 'The file’s number becomes the stock.'],
      add: [
        'Add to the quantity',
        'The file’s number is added to whatever is in stock when you import.',
      ],
      ignore: ['Don’t change quantities', 'Quantity columns are ignored.'],
    },
    decimalQuestion: (value: string) =>
      `In this file, does the “${markOf(value)}” in ${value} mark decimals or thousands?`,
    decimalMark: (value: string) => {
      const whole = Number(value.split(markOf(value))[0]?.replace(/[^\d-]/g, '') ?? '0');
      return `Decimals: ${value} is between ${n(whole)} and ${n(whole + 1)}`;
    },
    thousandsMark: (value: string) =>
      `Thousands: ${value} is ${String(Number(value.replace(/[^\d-]/g, '')))}`,
    unknownRefs: 'Categories, suppliers and locations not in Pilotbin yet',
    refsCreate: 'Add them',
    refsBlank: 'Leave the field empty',
    refsError: 'Treat them as problems',
    run: 'Run preview',
    checking: 'Checking every row…',
  },
  preview: {
    tabs: 'Rows by outcome',
    outcomes: { new: 'New', updated: 'Updated', unchanged: 'No change', problem: 'Problems' },
    count: (count: number, label: string) => `${n(count)} ${label.toLowerCase()}`,
    newRefs: (count: number, kind: string, names: string[]) =>
      `${plural(count, `new ${kind}`, `new ${kind === 'category' ? 'categories' : `${kind}s`}`)} will be added: ${names.join(', ')}${count > names.length ? ` and ${n(count - names.length)} more` : ''}`,
    skipped: 'Skipped: already exists',
    noRows: 'No rows here.',
    pageFailed: 'These rows couldn’t be loaded. Try again.',
    showNext: 'Show next 50',
    download: 'Download problem report',
    downloaded: 'The problem report is downloading.',
    truncated: 'The report holds the first rows only; it stopped at 2 MB.',
    changeOptions: 'Change options',
    backToPreview: 'Back to the preview',
    nothingToImport: 'Nothing to import: every row is unchanged or has a problem.',
    overPlan: (room: number, adds: number) =>
      `Your plan has room for ${plural(room, 'more item', 'more items')}; this file adds ${n(adds)}.`,
    expired: 'This preview is over a day old. Run it again to see the latest.',
    runAgain: 'Run it again',
    nextSlice: 'Importing from this screen comes with the next update.',
  },
  ended: {
    cancelled: 'This import was cancelled.',
    expired: 'This import expired: nothing happened for a day.',
    importing: 'This import is running. Its progress shows here with the next update.',
    finished: 'This import has finished. Its result shows here with the next update.',
    startNew: 'Start a new import',
  },
} as const;

/** The preview's count chips, in the tabs' order. */
export const OUTCOME_ORDER = ['new', 'updated', 'unchanged', 'problem'] as const;

/** Whether this preview can't be imported, and why (D-159 §5.5); null when it can. */
export function importBlocker(summary: ImportPreviewSummary, previewAtMs: number, nowMs: number) {
  if (summary.new + summary.updated === 0) return IMPORT_TEXT.preview.nothingToImport;
  if (summary.new > summary.planRoom) {
    return IMPORT_TEXT.preview.overPlan(summary.planRoom, summary.new);
  }
  if (nowMs - previewAtMs >= 24 * 60 * 60 * 1000) return IMPORT_TEXT.preview.expired;
  return null;
}
