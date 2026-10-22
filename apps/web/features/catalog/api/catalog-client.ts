import {
  createReferenceEntryInputSchema,
  createReferenceEntryResultSchema,
  referenceEntryTargetSchema,
  referenceStatusResultSchema,
  updateReferenceEntryInputSchema,
  updateReferenceEntryResultSchema,
  type CompanyId,
  type CreateReferenceEntryInput,
  type ReferenceKind,
  type UpdateReferenceEntryInput,
} from '@pilotbin/shared';

import { invoke } from '../../../lib/firebase/invoke';

/** `requestId` is kept for retries of one submission, so a retry can't add a second entry. */
export const createReferenceEntry = (
  companyId: CompanyId,
  requestId: string,
  entry: CreateReferenceEntryInput['entry'],
) =>
  invoke(
    'createReferenceEntry',
    createReferenceEntryInputSchema,
    createReferenceEntryResultSchema,
    { companyId, requestId, entry },
  );

export const updateReferenceEntry = (
  companyId: CompanyId,
  kind: ReferenceKind,
  id: string,
  expectedVersion: number,
  changes: UpdateReferenceEntryInput['changes'],
) =>
  invoke(
    'updateReferenceEntry',
    updateReferenceEntryInputSchema,
    updateReferenceEntryResultSchema,
    { companyId, kind, id, expectedVersion, changes },
  );

export const archiveReferenceEntry = (companyId: CompanyId, kind: ReferenceKind, id: string) =>
  invoke('archiveReferenceEntry', referenceEntryTargetSchema, referenceStatusResultSchema, {
    companyId,
    kind,
    id,
  });

export const restoreReferenceEntry = (companyId: CompanyId, kind: ReferenceKind, id: string) =>
  invoke('restoreReferenceEntry', referenceEntryTargetSchema, referenceStatusResultSchema, {
    companyId,
    kind,
    id,
  });
