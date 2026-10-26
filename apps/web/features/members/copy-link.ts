/**
 * Copying the invite link wherever the browser allows it. The Clipboard API exists only in a
 * secure context, so it is missing over the dev server on a LAN address (http), and it can be
 * blocked; then the old copy command on the selected field, then the share sheet, and only then
 * the person is told how to copy the selected link by hand.
 */
export type CopyOutcome = 'copied' | 'shared' | 'manual';

export const COPY_MESSAGES = {
  copied: 'Link copied.',
  shared: 'Link shared.',
  manualPhone: 'Touch and hold the link, then tap Copy.',
  manualDesktop: 'Press Ctrl+C or ⌘C to copy the selected link.',
} as const;

/** Selects the whole field, in a way iOS Safari honours too (`select()` alone isn't enough there). */
export function selectField(field: HTMLInputElement): void {
  field.focus();
  field.select();
  field.setSelectionRange(0, field.value.length);
}

/**
 * Tries, in order: the Clipboard API; `execCommand('copy')` with the field selected; the share
 * sheet. Without the Clipboard API the copy command runs straight away, inside the tap, which is
 * what Safari needs. A cancelled share falls through to `manual`, like every other failure.
 */
export async function copyLink(link: string, field: HTMLInputElement | null): Promise<CopyOutcome> {
  // Typed as always there, but missing outside a secure context.
  const clipboard = navigator.clipboard as Clipboard | undefined;
  if (clipboard !== undefined) {
    try {
      await clipboard.writeText(link);
      return 'copied';
    } catch {
      // Blocked: try the others.
    }
  }
  if (field !== null && execCopy(field)) return 'copied';
  if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ url: link });
      return 'shared';
    } catch {
      // Cancelled or refused.
    }
  }
  return 'manual';
}

function execCopy(field: HTMLInputElement): boolean {
  selectField(field);
  try {
    // Deprecated, but the only copy that works outside a secure context.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    return document.execCommand('copy');
  } catch {
    return false;
  }
}

/** A touch screen is the phone wording ("touch and hold"); a mouse or trackpad, the keys. */
export function manualCopyMessage(): string {
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return coarse ? COPY_MESSAGES.manualPhone : COPY_MESSAGES.manualDesktop;
}
