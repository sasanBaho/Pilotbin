import {
  createItemInputSchema,
  createItemResultSchema,
  itemStatusResultSchema,
  itemTargetSchema,
  updateItemInputSchema,
  updateItemResultSchema,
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
