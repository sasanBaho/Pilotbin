import {
  attachItemPhotoInputSchema,
  attachItemPhotoResultSchema,
  createUploadIntentInputSchema,
  createUploadIntentResultSchema,
  removeItemPhotoInputSchema,
  removeItemPhotoResultSchema,
  adjustStockInputSchema,
  adjustStockResultSchema,
  correctMovementInputSchema,
  correctMovementResultSchema,
  createItemInputSchema,
  createItemResultSchema,
  itemStatusResultSchema,
  itemTargetSchema,
  updateItemInputSchema,
  updateItemResultSchema,
  type AdjustStockInput,
  type CompanyId,
  type CreateItemInput,
  type UpdateItemInput,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

export const archiveItem = (companyId: CompanyId, id: string) =>
  invoke('archiveItem', itemTargetSchema, itemStatusResultSchema, { companyId, id });

export const restoreItem = (companyId: CompanyId, id: string) =>
  invoke('restoreItem', itemTargetSchema, itemStatusResultSchema, { companyId, id });

/** One requestId per submission (kept across retries), so a double tap can't add two items. */
export const createItem = (
  companyId: CompanyId,
  requestId: string,
  item: CreateItemInput['item'],
) =>
  invoke('createItem', createItemInputSchema, createItemResultSchema, {
    companyId,
    requestId,
    item,
  });

export const updateItem = (
  companyId: CompanyId,
  id: string,
  expectedVersion: number,
  changes: UpdateItemInput['changes'],
  confirmUnitChange: boolean,
) =>
  invoke('updateItem', updateItemInputSchema, updateItemResultSchema, {
    companyId,
    id,
    expectedVersion,
    changes,
    ...(confirmUnitChange ? { confirmUnitChange: true as const } : {}),
  });

/** One requestId per dialog (kept across "Save anyway" and retries): one movement at most. */
export const adjustStock = (
  companyId: CompanyId,
  itemId: string,
  requestId: string,
  change: Pick<AdjustStockInput, 'mode' | 'delta' | 'quantity' | 'expectedQuantity'>,
) =>
  invoke('adjustStock', adjustStockInputSchema, adjustStockResultSchema, {
    companyId,
    itemId,
    requestId,
    ...change,
  });

/** Managers only (D-091). One requestId per dialog; a retry returns the first correction. */
export const correctMovement = (
  companyId: CompanyId,
  movementId: string,
  requestId: string,
  intendedDelta: number,
  note: string,
) =>
  invoke('correctMovement', correctMovementInputSchema, correctMovementResultSchema, {
    companyId,
    movementId,
    requestId,
    intendedDelta,
    note: note.trim(),
  });

/** Every member (D-094). One requestId per upload: a retry returns the same intent. */
export const createUploadIntent = (companyId: CompanyId, itemId: string, requestId: string) =>
  invoke('createUploadIntent', createUploadIntentInputSchema, createUploadIntentResultSchema, {
    companyId,
    itemId,
    kind: 'item_photo',
    requestId,
  });

export const attachItemPhoto = (companyId: CompanyId, intentId: string, requestId: string) =>
  invoke('attachItemPhoto', attachItemPhotoInputSchema, attachItemPhotoResultSchema, {
    companyId,
    intentId,
    requestId,
  });

export const removeItemPhoto = (companyId: CompanyId, itemId: string, requestId: string) =>
  invoke('removeItemPhoto', removeItemPhotoInputSchema, removeItemPhotoResultSchema, {
    companyId,
    itemId,
    requestId,
  });
