import {
  companyDocSchema,
  updateCompanyInputSchema,
  updateCompanyResultSchema,
  updateCompanySettingsInputSchema,
  type CompanyDoc,
  type CompanyId,
  type UpdateCompanyInput,
  type UpdateCompanySettingsInput,
} from '@pilotbin/shared';
import { doc, getDocFromServer } from 'firebase/firestore';

import { getDb } from '../../../lib/firebase/client';
import { invoke } from '../../../lib/firebase/invoke';

/** Company profile: name, time zone, phone, address (D-058). */
export const updateCompany = (
  companyId: CompanyId,
  expectedVersion: number,
  changes: UpdateCompanyInput['changes'],
) =>
  invoke('updateCompany', updateCompanyInputSchema, updateCompanyResultSchema, {
    companyId,
    expectedVersion,
    changes,
  });

/** Units, "allow negative stock" and follow-up timing (D-067). */
export const updateCompanySettings = (
  companyId: CompanyId,
  expectedVersion: number,
  changes: UpdateCompanySettingsInput['changes'],
) =>
  invoke('updateCompanySettings', updateCompanySettingsInputSchema, updateCompanyResultSchema, {
    companyId,
    expectedVersion,
    changes,
  });

/**
 * The company as the server has it now, bypassing the local cache: after STALE_VERSION the page
 * compares the section's fields with these (D-068 decision 8). Throws if it can't be read.
 */
export async function readCompanyFromServer(companyId: CompanyId): Promise<CompanyDoc> {
  const snapshot = await getDocFromServer(doc(getDb(), 'companies', companyId));
  return companyDocSchema.parse(snapshot.data());
}
