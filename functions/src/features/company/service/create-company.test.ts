import { randomUUID } from 'node:crypto';

import { COMPANY_ID_PATTERN } from '@pilotbin/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => ({ runTransaction: vi.fn() }));
vi.mock('../../../core/admin', () => ({ db: () => admin }));

import type { AuthContext } from '../../../core/callable';
import { AppError } from '../../../core/errors';
import { deriveCompanyId } from './company-id';
import { createCompany } from './create-company';

const verified: AuthContext = {
  uid: 'ada',
  email: 'ada@example.com',
  emailVerified: true,
  name: 'Ada',
};
const input = { name: 'Acme Signs', timezone: 'America/Toronto', requestId: randomUUID() };

beforeEach(() => {
  admin.runTransaction.mockReset();
});

describe('deriveCompanyId (D-034)', () => {
  it('is 32 lowercase hex and deterministic', () => {
    const id = deriveCompanyId('ada', input.requestId);
    expect(id).toMatch(COMPANY_ID_PATTERN);
    expect(deriveCompanyId('ada', input.requestId)).toBe(id);
  });

  it('depends on both the uid and the requestId', () => {
    const id = deriveCompanyId('ada', input.requestId);
    expect(deriveCompanyId('bob', input.requestId)).not.toBe(id);
    expect(deriveCompanyId('ada', randomUUID())).not.toBe(id);
  });

  it('is not the raw requestId', () => {
    expect(deriveCompanyId('ada', input.requestId)).not.toContain(input.requestId.slice(0, 8));
  });
});

describe('createCompany early checks', () => {
  async function code(promise: Promise<unknown>) {
    try {
      await promise;
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
    throw new Error('expected a rejection');
  }

  it('rejects an unverified email before opening a transaction', async () => {
    expect(await code(createCompany({ ...verified, emailVerified: false }, input))).toBe(
      'EMAIL_NOT_VERIFIED',
    );
    expect(admin.runTransaction).not.toHaveBeenCalled();
  });

  it('rejects an account without an email before opening a transaction', async () => {
    expect(await code(createCompany({ ...verified, email: null }, input))).toBe('EMAIL_REQUIRED');
    expect(admin.runTransaction).not.toHaveBeenCalled();
  });
});
