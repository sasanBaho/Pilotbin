import { describe, expect, it } from 'vitest';

import {
  companyDocSchema,
  inviteDocSchema,
  platformConfigDocSchema,
  usageDocSchema,
} from './documents';
import {
  acceptInviteInputSchema,
  companySettingsChangesSchema,
  INVITE_TOKEN_PATTERN,
  inviteEmailSchema,
  inviteMemberInputSchema,
  removeMemberInputSchema,
  updateCompanySettingsInputSchema,
  updateMemberRoleInputSchema,
} from './members';
import { COMPANY_ID, validDocs } from './test-fixtures';

const TOKEN = 'A'.repeat(43);
const INVITE_ID = 'abcdefghij0123456789';

describe('inviteEmailSchema (D-063)', () => {
  it('trims and lower-cases, and nothing else', () => {
    expect(inviteEmailSchema.parse('  Pat.Smith+Shop@Gmail.COM ')).toBe('pat.smith+shop@gmail.com');
  });

  it.each(['', 'not-an-email', 'a@', `${'x'.repeat(250)}@example.com`])('rejects %j', (email) => {
    expect(inviteEmailSchema.safeParse(email).success).toBe(false);
  });
});

describe('inviteMember input', () => {
  it('accepts an email and a role, and nothing that names the caller or the company state', () => {
    expect(
      inviteMemberInputSchema.parse({ companyId: COMPANY_ID, email: 'A@B.co', role: 'manager' }),
    ).toEqual({ companyId: COMPANY_ID, email: 'a@b.co', role: 'manager' });
    for (const extra of [{ status: 'accepted' }, { tokenHash: 'x' }, { createdBy: 'mallory' }]) {
      expect(
        inviteMemberInputSchema.safeParse({
          companyId: COMPANY_ID,
          email: 'a@b.co',
          role: 'employee',
          ...extra,
        }).success,
      ).toBe(false);
    }
  });

  it.each(['owner', 'admin', 'Manager', ''])('rejects the role %j', (role) => {
    expect(
      inviteMemberInputSchema.safeParse({ companyId: COMPANY_ID, email: 'a@b.co', role }).success,
    ).toBe(false);
  });
});

describe('acceptInvite input', () => {
  it('takes the company, the invite ID and the token only (no role, no email)', () => {
    const valid = { companyId: COMPANY_ID, inviteId: INVITE_ID, token: TOKEN };
    expect(acceptInviteInputSchema.parse(valid)).toEqual(valid);
    for (const extra of [{ role: 'manager' }, { email: 'x@y.z' }, { uid: 'alice' }]) {
      expect(acceptInviteInputSchema.safeParse({ ...valid, ...extra }).success).toBe(false);
    }
  });

  it.each([
    ['a short token', { token: 'A'.repeat(42) }],
    ['a long token', { token: 'A'.repeat(44) }],
    ['padding', { token: `${'A'.repeat(42)}=` }],
    ['a path in the invite ID', { inviteId: '../../users/alice/x' }],
    ['a short invite ID', { inviteId: 'abc' }],
  ])('rejects %s', (_l, change) => {
    expect(
      acceptInviteInputSchema.safeParse({
        companyId: COMPANY_ID,
        inviteId: INVITE_ID,
        token: TOKEN,
        ...change,
      }).success,
    ).toBe(false);
  });

  it('the token pattern is exactly 43 base64url characters', () => {
    expect(INVITE_TOKEN_PATTERN.test('-_'.repeat(21) + 'a')).toBe(true);
    expect(INVITE_TOKEN_PATTERN.test('+/'.repeat(21) + 'a')).toBe(false);
  });
});

describe('member change inputs', () => {
  it('validate the target uid format', () => {
    expect(
      updateMemberRoleInputSchema.safeParse({ companyId: COMPANY_ID, uid: 'a/b', role: 'manager' })
        .success,
    ).toBe(false);
    expect(removeMemberInputSchema.safeParse({ companyId: COMPANY_ID, uid: '' }).success).toBe(
      false,
    );
  });
});

describe('the stored company shape after D-070 (no tolerant read)', () => {
  const company = validDocs['companies/{cid}'];
  it.each([
    [
      'follow-up in hours',
      {
        ...company,
        settings: {
          ...company.settings,
          followUp: { minHoursBeforeFirst: 24, minHoursBetween: 24, maxPerRequest: 5 },
        },
      },
    ],
    ['a phone', { ...company, phone: '+1 416 555 0100' }],
    [
      'an address',
      { ...company, address: { line1: '12 Main St', city: 'Toronto', country: 'CA' } },
    ],
  ])('refuses %s', (_label, doc) => {
    expect(companyDocSchema.safeParse(doc).success).toBe(false);
  });

  it('accepts the new shape', () => {
    expect(companyDocSchema.safeParse(company).success).toBe(true);
  });
});

describe('updateCompanySettings input (D-067)', () => {
  const input = (changes: unknown) => ({ companyId: COMPANY_ID, expectedVersion: 1, changes });

  it('what employees can do (D-135): all five switches, booleans, nothing else', () => {
    const all = {
      addItems: true,
      editItems: false,
      setStockLevels: true,
      addCustomFields: true,
      receiveDeliveries: true,
    };
    expect(updateCompanySettingsInputSchema.safeParse(input({ employees: all })).success).toBe(
      true,
    );
    const bad = [
      { editItems: true },
      { ...all, editItems: 'yes' },
      { ...all, archiveItems: true },
      { ...all, manageMembers: true },
    ];
    for (const employees of bad) {
      expect(updateCompanySettingsInputSchema.safeParse(input({ employees })).success).toBe(false);
    }
  });

  it('accepts allowNegativeStock and followUp in whole days (D-070)', () => {
    expect(
      updateCompanySettingsInputSchema.safeParse(
        input({
          allowNegativeStock: true,
          followUp: { minDaysBeforeFirst: 2, minDaysBetween: 1, maxPerRequest: 3 },
        }),
      ).success,
    ).toBe(true);
    for (const days of [1, 30]) {
      expect(
        companySettingsChangesSchema.safeParse({
          followUp: { minDaysBeforeFirst: days, minDaysBetween: days, maxPerRequest: 0 },
        }).success,
      ).toBe(true);
    }
  });

  it.each([
    ['nothing', {}],
    ['notificationDefaults (later)', { notificationDefaults: {} }],
    ['lowStock (later)', { lowStock: { digest: true } }],
    ['the profile fields (updateCompany)', { name: 'X Co' }],
    ['units (no longer edited here, D-070)', { units: [{ label: 'box', precision: 0 }] }],
    [
      'units alongside a real change (never silently dropped)',
      { allowNegativeStock: true, units: [{ label: 'box', precision: 0 }] },
    ],
    [
      'follow-up in hours (the old shape)',
      { followUp: { minHoursBeforeFirst: 24, minHoursBetween: 24, maxPerRequest: 5 } },
    ],
    ['0 days', { followUp: { minDaysBeforeFirst: 0, minDaysBetween: 1, maxPerRequest: 1 } }],
    ['31 days', { followUp: { minDaysBeforeFirst: 1, minDaysBetween: 31, maxPerRequest: 1 } }],
    [
      'a fraction of a day',
      { followUp: { minDaysBeforeFirst: 1.5, minDaysBetween: 1, maxPerRequest: 1 } },
    ],
    [
      '21 follow-ups',
      { followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 21 } },
    ],
    [
      'a followUp with an extra key',
      { followUp: { minDaysBeforeFirst: 1, minDaysBetween: 1, maxPerRequest: 1, x: 1 } },
    ],
  ])('rejects %s', (_l, changes) => {
    expect(companySettingsChangesSchema.safeParse(changes).success).toBe(false);
  });
});

describe('invite and usage documents (D-067)', () => {
  const invite = validDocs['companies/{cid}/invites/{inviteId}'];

  it('an invite stores a 64-hex token hash, never a token', () => {
    expect(inviteDocSchema.safeParse(invite).success).toBe(true);
    expect(inviteDocSchema.safeParse({ ...invite, tokenHash: TOKEN }).success).toBe(false);
    expect(inviteDocSchema.safeParse({ ...invite, token: TOKEN }).success).toBe(false);
  });

  it('usage counters are non-negative integers', () => {
    const usage = validDocs['companies/{cid}/meta/{docId}'];
    expect(usageDocSchema.safeParse(usage).success).toBe(true);
    expect(usageDocSchema.safeParse({ ...usage, activeMemberCount: -1 }).success).toBe(false);
    expect(usageDocSchema.safeParse({ ...usage, pendingInviteCount: 1.5 }).success).toBe(false);
  });

  it.each(['inviteExpiryDays', 'recentSignInMinutes', 'trialBannerDays'])(
    'platformConfig requires %s from this slice (fails closed without it)',
    (key) => {
      const config = Object.fromEntries(
        Object.entries(validDocs['platformConfig/{docId}']).filter(([name]) => name !== key),
      );
      expect(platformConfigDocSchema.safeParse(config).success).toBe(false);
    },
  );
});
