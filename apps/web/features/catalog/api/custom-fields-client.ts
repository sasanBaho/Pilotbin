import {
  createCustomFieldInputSchema,
  createCustomFieldResultSchema,
  customFieldStatusResultSchema,
  customFieldTargetSchema,
  updateCustomFieldInputSchema,
  updateCustomFieldResultSchema,
  type CompanyId,
  type CreateCustomFieldInput,
  type UpdateCustomFieldInput,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

/** `requestId` is kept for retries of one submission, so a retry can't add a second field. */
export const createCustomField = (
  companyId: CompanyId,
  requestId: string,
  field: CreateCustomFieldInput['field'],
) =>
  invoke('createCustomField', createCustomFieldInputSchema, createCustomFieldResultSchema, {
    companyId,
    requestId,
    field,
  });

export const updateCustomField = (
  companyId: CompanyId,
  id: string,
  expectedVersion: number,
  changes: UpdateCustomFieldInput['changes'],
) =>
  invoke('updateCustomField', updateCustomFieldInputSchema, updateCustomFieldResultSchema, {
    companyId,
    id,
    expectedVersion,
    changes,
  });

export const archiveCustomField = (companyId: CompanyId, id: string) =>
  invoke('archiveCustomField', customFieldTargetSchema, customFieldStatusResultSchema, {
    companyId,
    id,
  });

export const restoreCustomField = (companyId: CompanyId, id: string) =>
  invoke('restoreCustomField', customFieldTargetSchema, customFieldStatusResultSchema, {
    companyId,
    id,
  });

/** Only a field no item has a value for, archived items included (D-210). */
export const deleteCustomField = (companyId: CompanyId, id: string) =>
  invoke('deleteCustomField', customFieldTargetSchema, customFieldStatusResultSchema, {
    companyId,
    id,
  });
