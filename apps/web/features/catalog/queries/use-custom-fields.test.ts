import { Timestamp } from 'firebase/firestore';
import { describe, expect, it } from 'vitest';

import { splitFields } from './use-custom-fields';

const doc = (id: string, data: Record<string, unknown>) => ({
  id,
  data: {
    type: 'text',
    required: false,
    status: 'active',
    createdAt: Timestamp.fromMillis(0),
    createdBy: 'aliceUid01',
    updatedAt: Timestamp.fromMillis(0),
    version: 1,
    ...data,
  },
});

describe('splitFields', () => {
  it('splits active from archived, sorts in form order, and skips malformed documents', () => {
    const { active, archived } = splitFields([
      doc('b'.repeat(20), { label: 'Width', order: 2 }),
      doc('a'.repeat(20), { label: 'Colour', order: 1 }),
      doc('c'.repeat(20), { label: 'Old', order: 0, status: 'archived' }),
      doc('d'.repeat(20), { label: 'Bad', order: 3, type: 'select' }),
      { id: 'e'.repeat(20), data: { label: 'No fields' } },
    ]);
    expect(active.map((f) => f.field.label)).toEqual(['Colour', 'Width']);
    expect(archived.map((f) => f.id)).toEqual(['c'.repeat(20)]);
  });
});
