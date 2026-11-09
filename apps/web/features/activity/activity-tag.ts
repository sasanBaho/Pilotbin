import type { AuditEntryDoc } from '@pilotbin/shared';

/** The tones a tag can take: the status chips' colours (D-132). */
export type TagTone = 'report' | 'received' | 'confirm' | 'plain';

export const TAG_CLASS: Record<TagTone, string> = {
  report: 'bg-attention-tint text-attention-tint-fg',
  received: 'bg-success-bg text-success-fg',
  confirm: 'bg-low-bg text-low-fg',
  plain: 'bg-tint text-tint-fg',
};

/**
 * The tag beside an Activity entry (D-155): what kind of change it was, in a word, or "+25" for a
 * delivery with its quantity. It repeats the sentence, so it is decorative.
 */
export function activityTag(entry: AuditEntryDoc): { text: string; tone: TagTone } {
  const action = entry.action;
  if (action === 'purchase_request.reported' || action === 'purchase_request.follow_up') {
    return { text: 'Report', tone: 'report' };
  }
  if (action === 'purchase_request.received') {
    const quantity = entry.metadata['quantity'];
    return typeof quantity === 'number' && quantity > 0
      ? { text: `+${String(quantity)}`, tone: 'received' }
      : { text: 'Received', tone: 'received' };
  }
  if (action.startsWith('purchase_request.')) {
    return {
      text: action === 'purchase_request.withdrawn' ? 'Report' : 'Order',
      tone: 'plain',
    };
  }
  if (action.startsWith('confirm_request.')) return { text: 'Confirm', tone: 'confirm' };
  if (action.startsWith('item.')) return { text: 'Item', tone: 'plain' };
  if (action.startsWith('invite.') || action.startsWith('member.')) {
    return { text: 'Member', tone: 'plain' };
  }
  if (action.startsWith('company.')) return { text: 'Settings', tone: 'plain' };
  // D-159: the import's own entries; `item.imported` stays Item, its new names stay Catalog.
  if (action.startsWith('import.')) return { text: 'Import', tone: 'plain' };
  if (action.startsWith('export.')) return { text: 'Export', tone: 'plain' };
  if (action.startsWith('billing.') || action.startsWith('operator.')) {
    return { text: 'Account', tone: 'plain' };
  }
  return { text: 'Catalog', tone: 'plain' };
}
