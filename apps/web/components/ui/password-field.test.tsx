import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../test-support/axe';
import { PASSWORD_TOGGLE, PasswordField } from './password-field';

/** Show password (D-114): masked by default, again on submit and when the page is hidden. */
function renderField(
  onSubmit = vi.fn((event: { preventDefault: () => void }) => {
    event.preventDefault();
  }),
) {
  const view = render(
    <form onSubmit={onSubmit}>
      <PasswordField label="Password" name="password" autoComplete="current-password" />
      <button type="submit">Sign in</button>
    </form>,
  );
  const field = () => screen.getByLabelText<HTMLInputElement>('Password');
  const toggle = () => screen.getByRole('button', { name: /password$/ });
  return { ...view, field, toggle, onSubmit };
}

afterEach(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

describe('PasswordField', () => {
  it('masked to begin with; a 44 px toggle, not pressed, says "Show password"', async () => {
    const { container, field, toggle } = renderField();
    expect(field().type).toBe('password');
    expect(field().autocomplete).toBe('current-password');
    expect(field().name).toBe('password');
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(toggle().getAttribute('aria-label')).toBe(PASSWORD_TOGGLE.show);
    expect(toggle().getAttribute('type')).toBe('button');
    expect(toggle().className).toMatch(/size-11/);
    await expectNoAxeViolations(container);
  });

  it('the toggle shows it, pressed, as "Hide password"; again masks it; the same input stays', () => {
    const { field, toggle } = renderField();
    const input = field();
    fireEvent.change(input, { target: { value: 'correct horse' } });
    fireEvent.click(toggle());
    expect(field()).toBe(input);
    expect(input.type).toBe('text');
    expect(input.value).toBe('correct horse');
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(toggle().getAttribute('aria-label')).toBe(PASSWORD_TOGGLE.hide);
    fireEvent.click(toggle());
    expect(input.type).toBe('password');
  });

  it('the toggle never submits the form', () => {
    const { toggle, onSubmit } = renderField();
    fireEvent.click(toggle());
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('masked again when the form is submitted', () => {
    const { field, toggle, onSubmit } = renderField();
    fireEvent.click(toggle());
    fireEvent.submit(field().form as HTMLFormElement);
    expect(onSubmit).toHaveBeenCalled();
    expect(field().type).toBe('password');
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
  });

  it('masked again when the page is hidden, or left', () => {
    const { field, toggle } = renderField();
    fireEvent.click(toggle());
    act(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(field().type).toBe('password');
    fireEvent.click(toggle());
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    expect(field().type).toBe('password');
  });

  it('the choice is stored nowhere: a new field is masked, and no storage is written', () => {
    const local = vi.spyOn(Storage.prototype, 'setItem');
    const first = renderField();
    fireEvent.click(first.toggle());
    first.unmount();
    const { field } = renderField();
    expect(field().type).toBe('password');
    expect(local).not.toHaveBeenCalled();
    local.mockRestore();
  });

  it('red only with an error, and always with its words', () => {
    const { rerender } = render(<PasswordField label="New password" autoComplete="new-password" />);
    const input = screen.getByLabelText<HTMLInputElement>('New password');
    expect(input.getAttribute('aria-invalid')).toBeNull();
    rerender(<PasswordField label="New password" autoComplete="new-password" error="Too short." />);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.className).toMatch(/aria-invalid:border-danger/);
    expect(input.className).not.toMatch(/(?<!aria-invalid:)border-danger/);
    const error = document.getElementById(input.getAttribute('aria-describedby') ?? '');
    expect(error?.textContent).toBe('Too short.');
  });
});
