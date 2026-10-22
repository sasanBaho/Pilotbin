import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Dialog } from './dialog';

/**
 * A dialog opened from inside a form (the item form's "New category", D-080) must not nest a
 * form in a form, and its own submit must not submit the outer form.
 */
describe('Dialog inside a form', () => {
  it('renders outside the form, and its submit stays inside the dialog', () => {
    const outer = vi.fn((event: { preventDefault: () => void }) => {
      event.preventDefault();
    });
    const inner = vi.fn((event: { preventDefault: () => void }) => {
      event.preventDefault();
    });
    render(
      <form aria-label="Outer" onSubmit={outer}>
        <Dialog open title="Inner" onCancel={vi.fn()}>
          <form onSubmit={inner}>
            <button type="submit">Add</button>
          </form>
        </Dialog>
      </form>,
    );
    const dialog = screen.getByRole('dialog');
    expect(screen.getByRole('form', { name: 'Outer' }).contains(dialog)).toBe(false);
    fireEvent.submit(within(dialog).getByRole('button', { name: 'Add' }));
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });
});
