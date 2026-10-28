import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PasswordField } from './password-field';
import { SelectField } from './select-field';
import { TextArea } from './text-area';
import { TextField } from './text-field';

/**
 * Every field component (D-114): red only on a field marked invalid, and then always with its
 * words. Pristine, no aria-invalid and no red; the red classes apply only through aria-invalid.
 */
const FIELDS: Array<[string, (error?: string) => React.ReactElement]> = [
  ['TextField', (error) => <TextField label="Name" error={error} />],
  ['TextArea', (error) => <TextArea label="Name" error={error} />],
  [
    'SelectField',
    (error) => (
      <SelectField label="Name" error={error}>
        <option value="">None</option>
      </SelectField>
    ),
  ],
  [
    'PasswordField',
    (error) => <PasswordField label="Name" autoComplete="current-password" error={error} />,
  ],
];

describe.each(FIELDS)('%s', (_name, field) => {
  it('pristine: not invalid, and nothing red', () => {
    render(field());
    const control = screen.getByLabelText('Name');
    expect(control.getAttribute('aria-invalid')).toBeNull();
    // Red only behind aria-invalid: no unconditional danger border or text on the control.
    expect(control.className).not.toMatch(/(^|\s)(border|text|ring|outline)-danger/);
    expect(control.className).toMatch(/aria-invalid:border-danger/);
  });

  it('with an error: invalid, red, and described by the words', () => {
    render(field('Give it a name.'));
    const control = screen.getByLabelText('Name');
    expect(control.getAttribute('aria-invalid')).toBe('true');
    const ids = (control.getAttribute('aria-describedby') ?? '').split(' ');
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toContain('Give it a name.');
  });
});
