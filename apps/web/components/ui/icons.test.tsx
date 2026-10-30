import { render } from '@testing-library/react';
import { Plus } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { Button } from './button';
import { Icon, SECTIONS, SectionTile } from './icons';
import { PageHeader } from './page-header';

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

  it('the Items page header shows its icon in teal; the sidebar tile and other headers keep theirs (D-124)', () => {
    const header = (section: keyof typeof SECTIONS) =>
      render(<PageHeader section={section} title="T" />)
        .container.querySelector('svg')
        ?.getAttribute('class') ?? '';
    expect(header('items')).toContain('text-items-header-icon');
    expect(header('catalog')).not.toContain('text-items-header-icon');
    const { container } = render(<SectionTile section="items" />);
    expect(container.querySelector('svg')?.getAttribute('class')).not.toContain(
      'items-header-icon',
    );
  });
});

/** The add and create buttons (D-124): teal with ink text, once orange. */
describe('the add button', () => {
  it('is teal with ink text, and grey when off', () => {
    const { getByRole } = render(<Button variant="add">Add</Button>);
    const button = getByRole('button', { name: 'Add' });
    expect(button.className).toMatch(/\bbg-go\b.*\btext-on-go\b.*\bhover:enabled:bg-go-hover\b/);
    expect(button.className).toContain('disabled:bg-disabled-bg');
    expect(button.className).not.toContain('attention');
  });
});
