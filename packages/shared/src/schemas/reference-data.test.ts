import { describe, expect, it } from 'vitest';

import {
  createReferenceEntryInputSchema,
  referenceEntryTargetSchema,
  updateReferenceEntryInputSchema,
} from './reference-data';

const companyId = '0123456789abcdef0123456789abcdef';
const requestId = '00000000-0000-4000-8000-000000000001';
const id = 'entryAAAAAAAAAAAAAA1';
const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('createReferenceEntry input', () => {
  const create = (entry: Record<string, unknown>) =>
    ok(createReferenceEntryInputSchema, { companyId, requestId, entry });

  it('each kind takes only its own fields', () => {
    expect(create({ kind: 'category', name: 'Paint' })).toBe(true);
    expect(create({ kind: 'category', name: 'Paint', notes: 'x' })).toBe(false);
    expect(create({ kind: 'location', name: 'Van', notes: 'Left side\nTop shelf' })).toBe(true);
    expect(create({ kind: 'location', name: 'Van', email: 'a@b.co' })).toBe(false);
    expect(
      create({
        kind: 'supplier',
        name: 'Acme',
        contactName: 'Pat',
        email: 'pat@example.com',
        phone: '+1 416 555 0100 ext 12',
        notes: 'Net 30',
      }),
    ).toBe(true);
    expect(create({ kind: 'warehouse', name: 'X' })).toBe(false);
  });

  it('names are normalized, required and bounded; the email is lower-cased', () => {
    const parsed = createReferenceEntryInputSchema.parse({
      companyId,
      requestId,
      entry: { kind: 'supplier', name: '  Acme   Paints ', email: ' Pat@Example.COM ' },
    });
    expect(parsed.entry).toEqual({
      kind: 'supplier',
      name: 'Acme Paints',
      email: 'pat@example.com',
    });
    expect(create({ kind: 'category', name: '   ' })).toBe(false);
    expect(create({ kind: 'category', name: 'x'.repeat(81) })).toBe(false);
    expect(create({ kind: 'supplier', name: 'Acme', phone: 'call me' })).toBe(false);
  });

  it('server-owned fields and a missing requestId are refused', () => {
    for (const extra of [{ status: 'archived' }, { createdBy: 'x' }, { nameLower: 'paint' }]) {
      expect(create({ kind: 'category', name: 'Paint', ...extra })).toBe(false);
    }
    expect(
      ok(createReferenceEntryInputSchema, { companyId, entry: { kind: 'category', name: 'P' } }),
    ).toBe(false);
    expect(
      ok(createReferenceEntryInputSchema, {
        companyId,
        requestId: 'not-a-uuid',
        entry: { kind: 'category', name: 'P' },
      }),
    ).toBe(false);
  });
});

describe('updateReferenceEntry input', () => {
  const update = (kind: string, changes: Record<string, unknown>) =>
    ok(updateReferenceEntryInputSchema, { companyId, kind, id, expectedVersion: 1, changes });

  it('a kind accepts only its own fields; null clears an optional field', () => {
    expect(update('category', { name: 'Paints' })).toBe(true);
    expect(update('category', { notes: 'x' })).toBe(false);
    expect(update('location', { notes: null })).toBe(true);
    expect(update('location', { phone: null })).toBe(false);
    expect(update('supplier', { email: null, phone: '416 555 0100' })).toBe(true);
  });

  it('the name cannot be cleared; an empty change is refused', () => {
    expect(update('supplier', { name: null })).toBe(false);
    expect(update('supplier', {})).toBe(false);
  });

  it('IDs are Firestore auto IDs, never paths', () => {
    for (const bad of ['../suppliers/x', 'short', `${id}/x`]) {
      expect(
        ok(updateReferenceEntryInputSchema, {
          companyId,
          kind: 'supplier',
          id: bad,
          expectedVersion: 1,
          changes: { name: 'X' },
        }),
      ).toBe(false);
    }
  });
});

describe('archive and restore input', () => {
  it('a kind and an ID; nothing else', () => {
    expect(ok(referenceEntryTargetSchema, { companyId, kind: 'location', id })).toBe(true);
    expect(
      ok(referenceEntryTargetSchema, { companyId, kind: 'location', id, status: 'archived' }),
    ).toBe(false);
  });
});
