import type { AdjustStockResult, CorrectMovementResult, ItemDoc } from '@pilotbin/shared';
import { Timestamp } from 'firebase/firestore';

import type { HistoryItem } from './history-sources';

/**
 * A movement this page just made, for History, from the callable's result: what the server
 * wrote, with this device's clock standing in for the server time until the next visit.
 */
export function justMade(
  result: AdjustStockResult,
  mode: 'delta' | 'set',
  note: string | undefined,
  item: ItemDoc,
  itemId: string,
  uid: string,
  name: string,
  /** The request it answered (D-109), so History labels it at once. */
  answeredRequestId?: string,
): HistoryItem {
  const at = Date.now();
  return {
    key: `movement:${result.movementId}`,
    kind: 'movement',
    id: result.movementId,
    at,
    movement: {
      itemId,
      itemName: item.name,
      unit: item.unit,
      previousQuantity: result.previousQuantity,
      newQuantity: result.newQuantity,
      delta: result.delta,
      source: { type: 'manual' },
      mode,
      ...(answeredRequestId === undefined ? {} : { confirm: { requestId: answeredRequestId } }),
      performedBy: uid,
      performedByName: name.slice(0, 80),
      requestId: '',
      ...(note === undefined ? {} : { note }),
      createdAt: Timestamp.fromMillis(at),
    },
  };
}

/** A correction this page just made (D-091), for History: from the result, no read. */
export function madeCorrection(
  result: CorrectMovementResult,
  correctsMovementId: string,
  note: string,
  item: ItemDoc,
  itemId: string,
  uid: string,
  name: string,
): HistoryItem {
  const at = Date.now();
  return {
    key: `movement:${result.movementId}`,
    kind: 'movement',
    id: result.movementId,
    at,
    movement: {
      itemId,
      itemName: item.name,
      unit: item.unit,
      previousQuantity: result.previousQuantity,
      newQuantity: result.newQuantity,
      delta: result.delta,
      source: { type: 'correction', refId: correctsMovementId },
      correctsMovementId,
      performedBy: uid,
      performedByName: name.slice(0, 80),
      requestId: '',
      note,
      createdAt: Timestamp.fromMillis(at),
    },
  };
}
