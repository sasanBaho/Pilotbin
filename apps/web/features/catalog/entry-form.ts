import {
  contactNameSchema,
  contactPhoneSchema,
  REFERENCE_FIELDS,
  referenceNameSchema,
  referenceNotesSchema,
  supplierEmailSchema,
  type CreateReferenceEntryInput,
  type ReferenceKind,
  type UpdateReferenceEntryInput,
} from '@pilotbin/shared';
import type { z } from 'zod';

import type { ReferenceEntry } from './queries/use-reference-entries';

export type EntryField = 'name' | 'contactName' | 'email' | 'phone' | 'notes';
export type EntryDraft = Record<EntryField, string>;
export type EntryErrors = Partial<Record<EntryField, string>>;
type Values = Partial<Record<EntryField, string>>;

export const FIELD_LABELS: Record<EntryField, string> = {
  name: 'Name',
  contactName: 'Contact name',
  email: 'Email',
  phone: 'Phone',
  notes: 'Notes',
};

/** The same schemas the callables use; the server checks again. */
const SCHEMAS: Record<EntryField, z.ZodType<string, string>> = {
  name: referenceNameSchema,
  contactName: contactNameSchema,
  email: supplierEmailSchema,
  phone: contactPhoneSchema,
  notes: referenceNotesSchema,
};

const MESSAGES: Partial<Record<EntryField, string>> = {
  email: 'Enter an email address, like orders@example.com.',
};

export const fieldsOf = (kind: ReferenceKind) => REFERENCE_FIELDS[kind] as readonly EntryField[];

export function draftFrom(entry?: ReferenceEntry): EntryDraft {
  return {
    name: entry?.name ?? '',
    contactName: entry?.contactName ?? '',
    email: entry?.email ?? '',
    phone: entry?.phone ?? '',
    notes: entry?.notes ?? '',
  };
}

/** One field's error, or undefined. Only the name is required; blank optional fields are unset. */
export function fieldError(field: EntryField, value: string): string | undefined {
  if (field !== 'name' && value.trim() === '') return undefined;
  const parsed = SCHEMAS[field].safeParse(value);
  if (parsed.success) return undefined;
  return MESSAGES[field] ?? parsed.error.issues[0]?.message ?? 'Check this field.';
}

/** The kind's fields, normalized as the server will store them, or the errors to show. */
export function parseDraft(
  kind: ReferenceKind,
  draft: EntryDraft,
): { ok: true; values: Values } | { ok: false; errors: EntryErrors } {
  const values: Values = {};
  const errors: EntryErrors = {};
  for (const field of fieldsOf(kind)) {
    const error = fieldError(field, draft[field]);
    if (error !== undefined) errors[field] = error;
    else if (field === 'name' || draft[field].trim() !== '') {
      values[field] = SCHEMAS[field].parse(draft[field]);
    }
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, values };
}

export function toNewEntry(
  kind: ReferenceKind,
  values: Values,
): CreateReferenceEntryInput['entry'] {
  return { kind, ...values, name: values.name ?? '' };
}

/** What differs from the stored entry: new values, and null for a field that was emptied. */
export function toChanges(
  kind: ReferenceKind,
  entry: ReferenceEntry,
  values: Values,
): UpdateReferenceEntryInput['changes'] | null {
  const changes: Record<string, string | null> = {};
  for (const field of fieldsOf(kind)) {
    const next = values[field];
    if (next === entry[field]) continue;
    changes[field] = next ?? null;
  }
  return Object.keys(changes).length > 0 ? changes : null;
}
