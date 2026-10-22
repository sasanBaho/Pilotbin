import { Timestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';

import { splitEntries } from './use-reference-entries';

const doc = (id: string, data: Record<string, unknown>) => ({
  id,
  data: {
    nameLower: String(data['name']).toLowerCase(),
    status: 'active',
    createdAt: Timestamp.fromMillis(0),
    createdBy: 'aliceUid01',
    updatedAt: Timestamp.fromMillis(0),
    version: 1,
    ...data,
  },
});

describe('splitEntries', () => {
  it('splits active from archived, sorts by name ignoring case, and skips malformed documents', () => {
    const { active, archived } = splitEntries('location', [
      doc('a'.repeat(20), { name: 'van' }),
      doc('b'.repeat(20), { name: 'Back shelf', notes: 'Left' }),
      doc('c'.repeat(20), { name: 'Attic', status: 'archived' }),
      doc('d'.repeat(20), { name: 'Bad', nameLower: 'wrong' }),
      { id: 'e'.repeat(20), data: { name: 'No fields' } },
    ]);
    expect(active.map((e) => e.name)).toEqual(['Back shelf', 'van']);
    expect(active[0]).toEqual({
      id: 'b'.repeat(20),
      name: 'Back shelf',
      status: 'active',
      version: 1,
      notes: 'Left',
    });
    expect(archived.map((e) => e.name)).toEqual(['Attic']);
  });

  it('a supplier keeps its contact details; a category document with them is malformed', () => {
    const supplier = doc('s'.repeat(20), {
      name: 'Acme',
      email: 'a@acme.example',
      phone: '416 555 0100',
    });
    expect(splitEntries('supplier', [supplier]).active[0]).toMatchObject({
      email: 'a@acme.example',
      phone: '416 555 0100',
    });
    expect(splitEntries('category', [supplier]).active).toEqual([]);
  });
});
