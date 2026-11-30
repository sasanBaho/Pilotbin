import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ItemSearch, SEARCH_DELAY_MS } from './item-search';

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

  describe('typing', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('keeps letters typed while the address catches up to an earlier search (regression)', () => {
      const onSearch = vi.fn();
      const { rerender } = render(<ItemSearch value="" onSearch={onSearch} />);
      const input = screen.getByRole('searchbox');
      fireEvent.change(input, { target: { value: 'blu' } });
      act(() => {
        vi.advanceTimersByTime(SEARCH_DELAY_MS);
      });
      expect(onSearch).toHaveBeenLastCalledWith('blu');
      // Fast typing goes on before the address holds "blu".
      fireEvent.change(input, { target: { value: 'blue ink' } });
      rerender(<ItemSearch value="blu" onSearch={onSearch} />);
      expect((input as HTMLInputElement).value).toBe('blue ink');
      act(() => {
        vi.advanceTimersByTime(SEARCH_DELAY_MS);
      });
      expect(onSearch).toHaveBeenLastCalledWith('blue ink');
      expect((input as HTMLInputElement).value).toBe('blue ink');
    });

    it('takes a search changed elsewhere (Back, a cleared filter)', () => {
      const onSearch = vi.fn();
      const { rerender } = render(<ItemSearch value="pens" onSearch={onSearch} />);
      const input = screen.getByRole('searchbox');
      rerender(<ItemSearch value="" onSearch={onSearch} />);
      expect((input as HTMLInputElement).value).toBe('');
      rerender(<ItemSearch value="gloves" onSearch={onSearch} />);
      expect((input as HTMLInputElement).value).toBe('gloves');
      act(() => {
        vi.advanceTimersByTime(SEARCH_DELAY_MS);
      });
      expect(onSearch).not.toHaveBeenCalled();
    });
  });
});
