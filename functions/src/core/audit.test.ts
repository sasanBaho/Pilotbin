import { randomUUID } from 'node:crypto';

import { FieldValue, type DocumentReference, type Transaction } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';

import { writeAudit, type AuditInput } from './audit';
import type { CompanyContext } from './company-context';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const context = {
  companyId: A,
  uid: 'alice',
  role: 'manager',
  capability: 'manage_members',
  displayName: 'Alice Manager',
} as CompanyContext;

function fakeTx() {
  const create = vi.fn<(ref: DocumentReference, data: Record<string, unknown>) => void>();
  return { tx: { create } as unknown as Transaction, create };
}

const entry = (overrides: Partial<AuditInput> = {}): AuditInput => ({
  action: 'member.role_changed',
  summary: 'Changed a role',
  targetType: 'member',
  targetId: 'bob',
  metadata: { from: 'employee', to: 'manager' },
  requestId: randomUUID(),
  ...overrides,
});

describe('writeAudit', () => {
  it("creates one entry under the context's company with the actor from the context", () => {
    const { tx, create } = fakeTx();
    const input = entry();
    const ref = writeAudit(tx, context, input);
    expect(ref.path).toMatch(new RegExp(`^companies/${A}/auditLog/[A-Za-z0-9]{20}$`));
    expect(create).toHaveBeenCalledTimes(1);
    const [createdRef, data] = create.mock.calls[0] ?? [];
    expect(createdRef?.path).toBe(ref.path);
    expect(data).toEqual({
      ...input,
      actorType: 'user',
      actorUid: 'alice',
      actorName: 'Alice Manager',
      createdAt: FieldValue.serverTimestamp(),
    });
  });

  it('cannot be told a different actor: actor fields in the entry are rejected', () => {
    const { tx, create } = fakeTx();
    for (const forged of [{ actorUid: 'mallory' }, { actorType: 'operator' }, { actorName: 'X' }]) {
      expect(() => writeAudit(tx, context, { ...entry(), ...forged })).toThrow(
        'Invalid audit entry',
      );
    }
    expect(create).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<AuditInput>]>([
    ['a malformed action', { action: 'Changed Role' }],
    ['an empty summary', { summary: '' }],
    ['a non-UUID requestId', { requestId: 'abc' }],
    ['nested metadata', { metadata: { nested: { a: 1 } } as unknown as AuditInput['metadata'] }],
  ])('rejects %s and writes nothing', (_label, overrides) => {
    const { tx, create } = fakeTx();
    expect(() => writeAudit(tx, context, entry(overrides))).toThrow('Invalid audit entry');
    expect(create).not.toHaveBeenCalled();
  });

  it('omits actorName when the member has no display name and truncates long ones', () => {
    const { tx, create } = fakeTx();
    writeAudit(tx, { ...context, displayName: null }, entry());
    writeAudit(tx, { ...context, displayName: 'x'.repeat(200) }, entry());
    expect(create.mock.calls[0]?.[1]).not.toHaveProperty('actorName');
    expect(create.mock.calls[1]?.[1]['actorName']).toBe('x'.repeat(80));
  });
});
