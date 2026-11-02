import { z } from 'zod';

import { MEMBER_ROLES } from '../constants/members';
import { uidSchema } from './common';
import { READ_ONLY_REASONS } from '../entitlement/resolve';
import { currencySchema } from '../money/money';
import { EMPLOYEE_SWITCH_KEYS, type EmployeeSwitchKey } from '../permissions/switches';
import { followUpSettingsSchema, INVITE_ID_PATTERN, SUBSCRIPTION_STATUSES } from './documents';
import { companyIdSchema } from './ids';

/**
 * Members, invites and company settings (Phase 2 slice 3, D-067). Inputs carry only what the
 * caller chooses; identity, role and company membership always come from the server.
 */

const memberRoleSchema = z.enum(MEMBER_ROLES);

/** The invited address: trimmed and lower-cased, nothing else (D-063: no alias normalisation). */
export const inviteEmailSchema = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .pipe(z.email().max(254));

export const inviteIdSchema = z.string().regex(INVITE_ID_PATTERN);

/** 32 random bytes, base64url without padding (43 characters). */
export const INVITE_TOKEN_BYTES = 32;
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const inviteTokenSchema = z.string().regex(INVITE_TOKEN_PATTERN);

export const inviteMemberInputSchema = z.strictObject({
  companyId: companyIdSchema,
  email: inviteEmailSchema,
  role: memberRoleSchema,
});
export type InviteMemberInput = z.input<typeof inviteMemberInputSchema>;

/** The token is returned once, here; only its hash is stored. `expiresAt` is epoch ms. */
export const inviteMemberResultSchema = z.strictObject({
  inviteId: inviteIdSchema,
  token: inviteTokenSchema,
  expiresAt: z.number().int(),
});
export type InviteMemberResult = z.infer<typeof inviteMemberResultSchema>;

export const revokeInviteInputSchema = z.strictObject({
  companyId: companyIdSchema,
  inviteId: inviteIdSchema,
});
export type RevokeInviteInput = z.input<typeof revokeInviteInputSchema>;

/** `revoked: false` when the invite was not pending (already used, revoked or replaced). */
export const revokeInviteResultSchema = z.strictObject({ revoked: z.boolean() });
export type RevokeInviteResult = z.infer<typeof revokeInviteResultSchema>;

/** acceptInvite takes no role and no email: both come from the invite and the verified token. */
export const acceptInviteInputSchema = z.strictObject({
  companyId: companyIdSchema,
  inviteId: inviteIdSchema,
  token: inviteTokenSchema,
});
export type AcceptInviteInput = z.input<typeof acceptInviteInputSchema>;

/** `joined: false` when the caller was already an active member (the invite is still used up). */
export const acceptInviteResultSchema = z.strictObject({
  companyId: companyIdSchema,
  companyName: z.string(),
  role: memberRoleSchema,
  joined: z.boolean(),
});
export type AcceptInviteResult = z.infer<typeof acceptInviteResultSchema>;

export const updateMemberRoleInputSchema = z.strictObject({
  companyId: companyIdSchema,
  uid: uidSchema,
  role: memberRoleSchema,
});
export type UpdateMemberRoleInput = z.input<typeof updateMemberRoleInputSchema>;

export const removeMemberInputSchema = z.strictObject({
  companyId: companyIdSchema,
  uid: uidSchema,
});
export type RemoveMemberInput = z.input<typeof removeMemberInputSchema>;

/** `changed: false` for a no-op (same role; member already removed). */
export const memberChangeResultSchema = z.strictObject({ changed: z.boolean() });
export type MemberChangeResult = z.infer<typeof memberChangeResultSchema>;

export const leaveCompanyInputSchema = z.strictObject({ companyId: companyIdSchema });
export type LeaveCompanyInput = z.input<typeof leaveCompanyInputSchema>;

export const leaveCompanyResultSchema = z.strictObject({ left: z.literal(true) });
export type LeaveCompanyResult = z.infer<typeof leaveCompanyResultSchema>;

/**
 * The settings a manager edits here (D-067, amended by D-070): "allow negative stock",
 * follow-up timing in days, and what employees can do (D-135). Units are no longer edited here: the item form's "Other" adds to the
 * company's list on the server (D-049, D-070). The profile fields are updateCompany (D-058).
 */
/**
 * The employee switches as a manager saves them (D-135): the five action switches, always, so the
 * stored value never depends on the defaults again; and "See item costs" (D-136 A3), which the web
 * sends too. Optional only so that a save from a web app older than A3 is still taken: the server
 * then keeps the sixth as it is, and stores all six.
 */
export const employeeSwitchesInputSchema = z.strictObject({
  ...(Object.fromEntries(EMPLOYEE_SWITCH_KEYS.map((key) => [key, z.boolean()])) as Record<
    EmployeeSwitchKey,
    z.ZodBoolean
  >),
  seeItemCosts: z.boolean().optional(),
});

export const companySettingsChangesSchema = z
  .strictObject({
    allowNegativeStock: z.boolean().optional(),
    followUp: followUpSettingsSchema.optional(),
    /** What employees can do (D-135); managers only, like every setting here. */
    employees: employeeSwitchesInputSchema.optional(),
    /** The company's currency (D-136): relabels costs, never converts them. */
    currency: currencySchema.optional(),
  })
  .refine((changes) => Object.keys(changes).length > 0, { error: 'Nothing to change.' });

export const updateCompanySettingsInputSchema = z.strictObject({
  companyId: companyIdSchema,
  expectedVersion: z.number().int().min(1),
  changes: companySettingsChangesSchema,
});
export type UpdateCompanySettingsInput = z.input<typeof updateCompanySettingsInputSchema>;

export const getEntitlementInputSchema = z.strictObject({ companyId: companyIdSchema });
export type GetEntitlementInput = z.input<typeof getEntitlementInputSchema>;

/**
 * What every member sees (banner, access mode), plus plan limits and usage for managers only.
 * Times are epoch ms.
 */
export const getEntitlementResultSchema = z.strictObject({
  accessMode: z.enum(['full', 'read_only', 'blocked']),
  /** Why it is read-only (D-120), so each message names the cause; null when not read-only. */
  readOnlyReason: z.enum(READ_ONLY_REASONS).nullable(),
  subscriptionStatus: z.enum(SUBSCRIPTION_STATUSES),
  trialEndsAt: z.number().int(),
  showTrialBanner: z.boolean(),
  plan: z
    .strictObject({
      planId: z.string(),
      limits: z.record(z.string(), z.number().int().min(0)),
      usage: z.strictObject({
        activeMembers: z.number().int().min(0),
        pendingInvites: z.number().int().min(0),
      }),
    })
    .optional(),
});
export type GetEntitlementResult = z.infer<typeof getEntitlementResultSchema>;
