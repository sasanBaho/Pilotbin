import { describe, expect, it } from 'vitest';

import { deletedCompanyDocSchema } from './deletion';
import {
  companyDeletedOperatorEntrySchema,
  OPERATOR_ACTIONS,
  operatorAuditEntryDocSchema,
  userDeletedOperatorEntrySchema,
} from './jobs';
import { COMPANY_ID, REQUEST_ID, ts, validDocs } from './test-fixtures';

const DONE = validDocs['deletedCompanies/{companyId}'];
const withoutFinish = Object.fromEntries(
  Object.entries(DONE).filter(([key]) => key !== 'finishedAt'),
);
const PURGING = { ...withoutFinish, status: 'purging', phase: 'items' } as const;

describe('deletedCompanies/{companyId} (D-177)', () => {
  it('accepts a finished purge and one in progress', () => {
    expect(deletedCompanyDocSchema.safeParse(DONE).success).toBe(true);
    expect(deletedCompanyDocSchema.safeParse(PURGING).success).toBe(true);
  });

  it('finishedAt exactly when done', () => {
    expect(deletedCompanyDocSchema.safeParse(withoutFinish).success).toBe(false);
    expect(deletedCompanyDocSchema.safeParse({ ...PURGING, finishedAt: ts() }).success).toBe(false);
  });

  it('holds no name, member or uid: unknown keys, unknown phases and free-text reasons refused', () => {
    for (const extra of [{ name: 'Acme' }, { requestedByUid: 'u1' }, { email: 'a@b.co' }]) {
      expect(deletedCompanyDocSchema.safeParse({ ...DONE, ...extra }).success).toBe(false);
    }
    expect(deletedCompanyDocSchema.safeParse({ ...DONE, phase: 'notes' }).success).toBe(false);
    expect(deletedCompanyDocSchema.safeParse({ ...DONE, reasonCode: 'asked' }).success).toBe(false);
    expect(deletedCompanyDocSchema.safeParse({ ...DONE, counts: { notes: 1 } }).success).toBe(
      false,
    );
    expect(deletedCompanyDocSchema.safeParse({ ...DONE, counts: { items: -1 } }).success).toBe(
      false,
    );
  });
});

describe('operator audit entries for deletions (D-177)', () => {
  const company = {
    action: 'operator.company_deleted',
    companyId: COMPANY_ID,
    operatorEmail: 'owner@example.com',
    reasonCode: 'user_request',
    requestId: REQUEST_ID,
    counts: { members: 3, items: 12 },
    createdAt: ts(),
  } as const;
  const user = {
    action: 'operator.user_deleted',
    operatorEmail: 'owner@example.com',
    reasonCode: 'user_request',
    requestId: REQUEST_ID,
    companies: [COMPANY_ID],
    soleCompaniesDeleted: [],
    counts: { memberships: 1, siteEntries: 2, allowlist: 0 },
    createdAt: ts(),
  } as const;

  it('are operator actions, and parse as operator audit entries', () => {
    expect(OPERATOR_ACTIONS).toContain('operator.company_deleted');
    expect(OPERATOR_ACTIONS).toContain('operator.user_deleted');
    expect(operatorAuditEntryDocSchema.safeParse(company).success).toBe(true);
    expect(operatorAuditEntryDocSchema.safeParse(user).success).toBe(true);
  });

  it('a company entry takes a reason code, never a free-text reason or a name', () => {
    expect(companyDeletedOperatorEntrySchema.safeParse({ ...company, reason: 'x' }).success).toBe(
      false,
    );
    expect(
      companyDeletedOperatorEntrySchema.safeParse({ ...company, reasonCode: 'because' }).success,
    ).toBe(false);
    expect(
      companyDeletedOperatorEntrySchema.safeParse({ ...company, companyName: 'Acme' }).success,
    ).toBe(false);
  });

  it('a user entry holds no uid and no email of the person', () => {
    for (const extra of [{ uid: 'u1' }, { email: 'a@b.co' }, { companyId: COMPANY_ID }]) {
      expect(userDeletedOperatorEntrySchema.safeParse({ ...user, ...extra }).success).toBe(false);
    }
    expect(
      userDeletedOperatorEntrySchema.safeParse({ ...user, companies: ['not-a-company'] }).success,
    ).toBe(false);
  });
});

describe('the placeholders for a deleted user (D-177 slice 4)', () => {
  it('pass the member and invite schemas, so scrubbed documents still parse', async () => {
    const { memberDocSchema, inviteDocSchema } = await import('./documents');
    const { DELETED_MEMBER_EMAIL, DELETED_MEMBER_NAME } = await import('./deletion');
    const member = validDocs['companies/{cid}/members/{uid}'];
    expect(
      memberDocSchema.safeParse({
        ...member,
        email: DELETED_MEMBER_EMAIL,
        displayName: DELETED_MEMBER_NAME,
        status: 'removed',
        removedAt: ts(),
        removedBy: 'operator',
      }).success,
    ).toBe(true);
    const invite = validDocs['companies/{cid}/invites/{inviteId}'];
    expect(
      inviteDocSchema.safeParse({
        ...invite,
        email: DELETED_MEMBER_EMAIL,
        status: 'revoked',
        revokedBy: 'operator',
        revokedAt: ts(),
      }).success,
    ).toBe(true);
  });
});
