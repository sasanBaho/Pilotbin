import type { ReadOnlyReason } from '@pilotbin/shared';

/**
 * Why a company is read-only, in words (D-120): every read-only notice names the cause the server
 * gave (`getEntitlement`'s `readOnlyReason`), so a deactivated company never says its trial ended,
 * and a company reactivated after its trial ended says the trial again.
 */
export const READ_ONLY_CAUSES: Record<ReadOnlyReason, string> = {
  deactivated: 'This company is deactivated',
  trial: 'Your trial has ended',
  billing: 'Your subscription has ended',
};

/** What is turned off, after the cause: "…, so stock changes are turned off. …". */
export const READ_ONLY_EFFECTS = {
  changes: 'changes are turned off.',
  catalog: 'changes are turned off. You can still view these lists.',
  settings: 'changes are turned off. You can still view the settings.',
  requests: 'requests are turned off.',
  editing: 'editing is turned off.',
  stock: 'stock changes are turned off. You can still view the item.',
  adding: 'adding items is turned off.',
  addingList: 'adding items is turned off. You can still view them.',
  archiving: 'archiving items is turned off.',
  /** Restock (D-126): reporting low stock, following up and withdrawing. */
  restock: 'restocking is turned off.',
  /** Import (D-133 §9, D-143): every step; Past imports and the report stay readable. */
  import: 'importing is turned off.',
} as const;
export type ReadOnlyEffect = keyof typeof READ_ONLY_EFFECTS;

/** "This company is deactivated, so stock changes are turned off. You can still view the item." */
export function readOnlyText(reason: ReadOnlyReason | null, effect: ReadOnlyEffect): string {
  return `${READ_ONLY_CAUSES[reason ?? 'trial']}, so ${READ_ONLY_EFFECTS[effect]}`;
}

/**
 * A refusal the server sent while the page thought it could write (ENTITLEMENT_READ_ONLY): the
 * cause isn't in it, so this says only what happened (D-120); the page's banner says why.
 */
export const READ_ONLY_REFUSAL = 'Changes are turned off for this company right now.';
