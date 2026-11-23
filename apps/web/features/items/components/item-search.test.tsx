import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ItemSearch } from './item-search';

describe('ItemSearch', () => {
  it('no focus ring on the pill or the box inside it; focused, a white fill and a darker edge (owner, 2026-11-23)', () => {
    render(<ItemSearch value="" onSearch={vi.fn()} />);
    const input = screen.getByRole('searchbox', { name: 'Search items by name or SKU' });
    // Beats the page-wide :focus-visible ring (globals.css), as the text field's inner input does.
    expect(input.className).toContain('outline-none!');
    expect(input.className).toContain('shadow-none!');
    const pill = input.closest('label') as HTMLElement;
    expect(pill.className).not.toMatch(/focus-within:outline/);
    expect(pill.className).toContain('focus-within:border-fg-muted');
    expect(pill.className).toContain('lg:focus-within:bg-surface');
  });
});
