import {
  getEntitlementInputSchema,
  getEntitlementResultSchema,
  inviteMemberInputSchema,
  inviteMemberResultSchema,
  leaveCompanyInputSchema,
  leaveCompanyResultSchema,
  memberChangeResultSchema,
  removeMemberInputSchema,
  revokeInviteInputSchema,
  revokeInviteResultSchema,
  updateMemberRoleInputSchema,
  type MemberRole,
} from '@pilotbin/shared';
import { httpsCallable } from 'firebase/functions';
import type { z } from 'zod';

import { getFunctionsClient } from '../../../lib/firebase/client';

/** Validates the input, calls the callable, validates the result (D-067). */
async function invoke<I extends z.ZodType, O extends z.ZodType>(
  name: string,
  input: I,
  output: O,
  data: z.input<I>,
): Promise<z.output<O>> {
  const payload = input.parse(data);
  const callable = httpsCallable<z.output<I>>(getFunctionsClient(), name);
  return output.parse((await callable(payload)).data);
}

/** The token in the result is shown once and never stored (D-068). */
export const inviteMember = (companyId: string, email: string, role: MemberRole) =>
  invoke('inviteMember', inviteMemberInputSchema, inviteMemberResultSchema, {
    companyId,
    email,
    role,
  });

export const revokeInvite = (companyId: string, inviteId: string) =>
  invoke('revokeInvite', revokeInviteInputSchema, revokeInviteResultSchema, {
    companyId,
    inviteId,
  });

export const updateMemberRole = (companyId: string, uid: string, role: MemberRole) =>
  invoke('updateMemberRole', updateMemberRoleInputSchema, memberChangeResultSchema, {
    companyId,
    uid,
    role,
  });

export const removeMember = (companyId: string, uid: string) =>
  invoke('removeMember', removeMemberInputSchema, memberChangeResultSchema, {
    companyId,
    uid,
  });

export const leaveCompany = (companyId: string) =>
  invoke('leaveCompany', leaveCompanyInputSchema, leaveCompanyResultSchema, { companyId });

export const getEntitlement = (companyId: string) =>
  invoke('getEntitlement', getEntitlementInputSchema, getEntitlementResultSchema, {
    companyId,
  });
