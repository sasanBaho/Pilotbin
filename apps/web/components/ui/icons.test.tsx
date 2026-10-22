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

  it('the current section uses the primary colour', () => {
    const { container } = render(<SectionTile section="catalog" current />);
    expect(container.firstElementChild?.className).toContain('bg-primary text-on-primary');
  });
});
