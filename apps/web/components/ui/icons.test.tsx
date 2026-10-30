import { render } from '@testing-library/react';
import { Plus } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { Icon, SECTIONS, SectionTile } from './icons';
import { BlockPMark, LogoTile } from './logo';

/** Icons are decorative (D-078): hidden from assistive technology, never focusable. */
describe('icons', () => {
  it('an icon is aria-hidden and not focusable', () => {
    const { container } = render(<Icon icon={Plus} />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('focusable')).toBe('false');
  });

  it.each(Object.keys(SECTIONS) as Array<keyof typeof SECTIONS>)(
    'the %s tile is hidden as a whole and uses the shared neutral tile (D-126)',
    (section) => {
      const { container } = render(<SectionTile section={section} />);
      const tile = container.firstElementChild;
      expect(tile?.getAttribute('aria-hidden')).toBe('true');
      expect(tile?.className).toContain('bg-tile text-tile-fg');
      expect(tile?.textContent).toBe('');
    },
  );

  it.each(Object.keys(SECTIONS) as Array<keyof typeof SECTIONS>)(
    'the current %s tile is filled in tangerine (D-126)',
    (section) => {
      const { container } = render(<SectionTile section={section} current />);
      const className = container.firstElementChild?.className ?? '';
      expect(className).toContain('bg-tile-strong text-on-tile-strong');
      expect(className).not.toContain('bg-primary');
    },
  );
});

describe('the Block P logo (D-126)', () => {
  it('draws nine blocks in currentColor, hidden from assistive technology', () => {
    const { container } = render(<BlockPMark />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('fill')).toBe('currentColor');
    expect(svg?.querySelectorAll('rect')).toHaveLength(9);
  });

  it('sits in the tangerine logo tile', () => {
    const { container } = render(<LogoTile />);
    expect(container.firstElementChild?.className).toContain('bg-brand-tile text-brand-tile-fg');
    expect(container.querySelector('[data-logo="block-p"]')).toBeTruthy();
  });
});
