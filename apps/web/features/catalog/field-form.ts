import {
  customFieldLabelSchema,
  nameKey,
  optionInputSchema,
  type CreateCustomFieldInput,
  type CustomFieldDoc,
  type CustomFieldType,
  type FieldAppliesTo,
  type FieldWithId,
  type UpdateCustomFieldInput,
} from '@pilotbin/shared';

/** One option row in the editor. `saved` options can be archived, never removed (D-072). */
export interface OptionDraft {
  id: string;
  label: string;
  status: 'active' | 'archived';
  saved: boolean;
}

export interface FieldDraft {
  label: string;
  type: CustomFieldType;
  required: boolean;
  options: OptionDraft[];
  /** D-115: on every item, or only where an item has a value. Required only with 'all'. */
  appliesTo: FieldAppliesTo;
}

export interface FieldErrors {
  label?: string | undefined;
  /** By option ID. */
  options?: Record<string, string>;
  /** About the list as a whole. */
  optionList?: string;
}

export const TYPE_LABELS: Record<CustomFieldType, string> = {
  text: 'Text',
  number: 'Number',
  date: 'Date',
  select: 'Choice list',
  boolean: 'Yes or no',
};

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A new option's ID: 8 random letters and digits, made here so a retried save is the same save. */
export function newOptionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => BASE62[byte % 62]).join('');
}

export function newOption(): OptionDraft {
  return { id: newOptionId(), label: '', status: 'active', saved: false };
}

export function draftFrom(field?: CustomFieldDoc): FieldDraft {
  if (field === undefined) {
    return { label: '', type: 'text', required: false, options: [], appliesTo: 'all' };
  }
  return {
    label: field.label,
    type: field.type,
    required: field.required,
    options: (field.options ?? []).map((o) => ({ ...o, saved: true })),
    appliesTo: field.appliesTo ?? 'all',
  };
}

const firstIssue = (result: {
  success: boolean;
  error?: { issues: Array<{ message: string }> };
}) => (result.success ? undefined : (result.error?.issues[0]?.message ?? 'Check this field.'));

export const labelError = (label: string) => firstIssue(customFieldLabelSchema.safeParse(label));

/**
 * Checks the draft with the shared schemas. Option names must be unique ignoring case, archived
 * ones included (D-072): the second of two clashing rows gets the error.
 */
export function checkDraft(draft: FieldDraft): FieldErrors {
  const errors: FieldErrors = {};
  const label = labelError(draft.label);
  if (label !== undefined) errors.label = label;
  if (draft.type !== 'select') return errors;
  const options: Record<string, string> = {};
  const seen = new Set<string>();
  for (const option of draft.options) {
    const { id, label, status } = option;
    const problem = firstIssue(optionInputSchema.safeParse({ id, label, status }));
    const key = nameKey(option.label);
    if (problem !== undefined)
      options[option.id] = problem === 'Required.' ? 'Name this option.' : problem;
    else if (seen.has(key)) options[option.id] = 'Another option has this name.';
    seen.add(key);
  }
  if (Object.keys(options).length > 0) errors.options = options;
  if (draft.options.length === 0) errors.optionList = 'Add at least one option.';
  return errors;
}

export const hasErrors = (errors: FieldErrors) =>
  errors.label !== undefined || errors.options !== undefined || errors.optionList !== undefined;

const optionsOut = (draft: FieldDraft) =>
  draft.options.map(({ id, label, status }) => ({
    id,
    label: optionInputSchema.shape.label.parse(label),
    status,
  }));

export function toNewField(draft: FieldDraft): CreateCustomFieldInput['field'] {
  return {
    label: customFieldLabelSchema.parse(draft.label),
    type: draft.type,
    // Required only on all items (D-115): a "some" field is never sent as required.
    required: draft.appliesTo === 'all' && draft.required,
    appliesTo: draft.appliesTo,
    ...(draft.type === 'select' ? { options: optionsOut(draft) } : {}),
  };
}

/** What differs from the stored field; null when nothing does. The type is never sent. */
export function toChanges(
  stored: FieldWithId,
  draft: FieldDraft,
): UpdateCustomFieldInput['changes'] | null {
  const changes: {
    label?: string;
    required?: boolean;
    options?: ReturnType<typeof optionsOut>;
    appliesTo?: FieldAppliesTo;
  } = {};
  const label = customFieldLabelSchema.parse(draft.label);
  if (label !== stored.field.label) changes.label = label;
  const required = draft.appliesTo === 'all' && draft.required;
  if (required !== stored.field.required) changes.required = required;
  if (draft.appliesTo !== (stored.field.appliesTo ?? 'all')) changes.appliesTo = draft.appliesTo;
  if (stored.field.type === 'select') {
    const options = optionsOut(draft);
    const same = (o: { id: string; label: string; status: string }) => [o.id, o.label, o.status];
    if (
      JSON.stringify(options.map(same)) !== JSON.stringify((stored.field.options ?? []).map(same))
    ) {
      changes.options = options;
    }
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

/** "Choice list · 3 options, 1 archived · Required for new items". */
export function fieldSummary(field: CustomFieldDoc): string {
  const parts: string[] = [TYPE_LABELS[field.type]];
  if (field.options !== undefined) {
    const archived = field.options.filter((o) => o.status === 'archived').length;
    const n = field.options.length;
    parts.push(
      `${String(n)} option${n === 1 ? '' : 's'}${archived > 0 ? `, ${String(archived)} archived` : ''}`,
    );
  }
  if (field.appliesTo === 'some') parts.push('Only on items that have it');
  if (field.required) parts.push('Required for new items');
  return parts.join(' · ');
}
