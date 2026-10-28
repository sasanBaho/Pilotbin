import { render } from '@testing-library/react';
import { Plus } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { Icon, SECTIONS, SectionTile } from './icons';

/** Icons are decorative (D-078): hidden from assistive technology, never focusable. */
describe('icons', () => {
  it('an icon is aria-hidden and not focusable', () => {
    const { container } = render(<Icon icon={Plus} />);
    const svg = container.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('focusable')).toBe('false');
  });

  it.each(Object.keys(SECTIONS) as Array<keyof typeof SECTIONS>)(
    'the %s tile is hidden as a whole and uses its own tint',
    (section) => {
      const { container } = render(<SectionTile section={section} />);
      const tile = container.firstElementChild;
      expect(tile?.getAttribute('aria-hidden')).toBe('true');
      expect(tile?.className).toContain(`bg-tile-${section}`);
      expect(tile?.textContent).toBe('');
    },
  );

  it.each(Object.keys(SECTIONS) as Array<keyof typeof SECTIONS>)(
    'the current %s tile is filled with its own strong hue (D-118)',
    (section) => {
      const { container } = render(<SectionTile section={section} current />);
      const className = container.firstElementChild?.className ?? '';
      expect(className).toContain(`bg-tile-${section}-strong text-on-tile-strong`);
      expect(className).not.toContain('bg-primary');
    },
  );
});
