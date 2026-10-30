import { render } from '@testing-library/react';
import { Plus } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { Button } from './button';
import { Icon, SECTIONS, SectionTile } from './icons';
import { BlockPMark, LogoTile } from './logo';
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
    'the %s tile is hidden as a whole and uses the shared neutral tile (D-127)',
    (section) => {
      const { container } = render(<SectionTile section={section} />);
      const tile = container.firstElementChild;
      expect(tile?.getAttribute('aria-hidden')).toBe('true');
      expect(tile?.className).toContain('bg-tile text-tile-fg');
      expect(tile?.textContent).toBe('');
    },
  );

  it.each(Object.keys(SECTIONS) as Array<keyof typeof SECTIONS>)(
    'the current %s tile is filled in tangerine (D-127)',
    (section) => {
      const { container } = render(<SectionTile section={section} current />);
      const className = container.firstElementChild?.className ?? '';
      expect(className).toContain('bg-tile-strong text-on-tile-strong');
      expect(className).not.toContain('bg-primary');
    },
  );

  it('the Items page header has its own icon colour token; the sidebar tile and other headers keep theirs (D-124, D-127)', () => {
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

/** The add and create buttons (D-124): tangerine since D-127, with graphite text. */
describe('the add button', () => {
  it('uses the go colour with its ink text, and grey when off', () => {
    const { getByRole } = render(<Button variant="add">Add</Button>);
    const button = getByRole('button', { name: 'Add' });
    expect(button.className).toMatch(/\bbg-go\b.*\btext-on-go\b.*\bhover:enabled:bg-go-hover\b/);
    expect(button.className).toContain('disabled:bg-disabled-bg');
    expect(button.className).not.toContain('attention');
  });
});

describe('the Block P logo (D-127)', () => {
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
