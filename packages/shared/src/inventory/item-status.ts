/**
 * An item's stock status as the item screens show it (D-079): always a text label with a dot,
 * never colour alone. Archived wins; then out of stock (0 or below); then low stock (the stored
 * flag, FR-LOW-01); otherwise in stock.
 */
export type ItemStatus = 'archived' | 'out' | 'low' | 'ok';

export const ITEM_STATUS_LABELS: Record<ItemStatus, string> = {
  archived: 'Archived',
  out: 'Out of stock',
  low: 'Low stock',
  ok: 'In stock',
};

export function itemStatus(item: {
  status: 'active' | 'archived';
  quantity: number;
  lowStock: boolean;
}): ItemStatus {
  if (item.status === 'archived') return 'archived';
  if (item.quantity <= 0) return 'out';
  return item.lowStock ? 'low' : 'ok';
}

/** A quantity with at most the item's decimals, no trailing zeros, in the given locale. */
export function formatQuantity(quantity: number, precision: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: precision }).format(quantity);
}
