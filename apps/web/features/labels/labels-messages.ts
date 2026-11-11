/** The labels page's words (D-179 §5), in one place for the page and its tests. */
export const LABELS_MESSAGES = {
  title: 'Print labels',
  intro:
    'Each label has a QR code, the item’s name and its SKU. Anyone on the team can scan it with their phone’s camera to open the item.',
  managersOnly: 'Only managers print labels.',
  back: 'All items',
  loading: (n: number) => (n === 0 ? 'Loading items…' : `Loading items… ${String(n)}`),
  loadFailed: "We couldn't load the items. Check your connection and try again.",
  tryAgain: 'Try again',
  noItems: 'There are no active items to label yet.',
  capped: (n: number) =>
    `Only the first ${n.toLocaleString('en-CA')} items, by name, can be listed here.`,
  whichItems: 'Which items',
  all: (n: number) => `All active items (${n.toLocaleString('en-CA')})`,
  chosen: 'Choose items',
  search: 'Search by name or SKU',
  category: 'Category',
  anyCategory: 'Any category',
  selectShown: 'Select all shown',
  clear: 'Clear',
  chosenCount: (n: number) => `${n.toLocaleString('en-CA')} chosen`,
  shownCap: (shown: number, total: number) =>
    `Showing ${shown.toLocaleString('en-CA')} of ${total.toLocaleString('en-CA')}. Search or pick a category to narrow the list.`,
  noneMatch: 'No items match.',
  format: 'Label format',
  sheet: 'Sheet: Avery 5160 or compatible (30 per page, 2⅝ × 1 in)',
  single: 'Single labels, 2 × 1 in (one per page, for label printers)',
  startAt: 'Start at label',
  startAtHint: 'To finish a part-used sheet: 1 is the top left, then across each row (1–30).',
  startAtError: 'Enter a whole number from 1 to 30.',
  noneChosen: 'Choose at least one item.',
  make: 'Make PDF',
  making: (done: number, total: number) =>
    `Making labels… ${done.toLocaleString('en-CA')} of ${total.toLocaleString('en-CA')}`,
  saved: (fileName: string) => `Saved ${fileName}.`,
  failed: "We couldn't make the PDF. Try again.",
  printTip:
    'Print at Actual size (100%), not “Fit to page”, or the labels won’t line up with the sheet.',
  latinOnly: 'Characters a label can’t print (outside Western European letters) show as “?”.',
} as const;
