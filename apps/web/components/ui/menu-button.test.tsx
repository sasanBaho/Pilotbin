import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../test-support/axe';
import { MenuButton } from './menu-button';

/** The "⋯" menu (D-098): the WAI-ARIA menu button pattern. */
const ACTIONS = (onArchive = vi.fn()) =>
  [
    { label: 'Duplicate', href: '/c/items/new/?from=x' },
    { label: 'Archive', onSelect: onArchive, tone: 'danger' },
  ] as const;

function setup(onArchive = vi.fn()) {
  const view = render(
    <div>
      <MenuButton label="More actions for Black ink" actions={ACTIONS(onArchive)} />
      <button type="button">After</button>
    </div>,
  );
  const button = screen.getByRole('button', { name: 'More actions for Black ink' });
  return { ...view, button };
}
const flush = () =>
  act(async () => {
    await Promise.resolve();
  });
const items = () => screen.getAllByRole('menuitem');

describe('MenuButton', () => {
  it('a named, 44 px button that says it opens a menu, closed at first', async () => {
    const { button, container } = setup();
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(button.className).toContain('size-11');
    expect(screen.queryByRole('menu')).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('a tap opens the menu on its first item; items are links or buttons, by name', async () => {
    const { button, container } = setup();
    fireEvent.click(button);
    await flush();
    const menu = screen.getByRole('menu', { name: 'More actions for Black ink' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(button.getAttribute('aria-controls')).toBe(menu.id);
    expect(items().map((item) => item.textContent)).toEqual(['Duplicate', 'Archive']);
    expect(items()[0]?.getAttribute('href')).toMatch(/^\/c\/items\/new\/?\?from=x$/);
    expect(document.activeElement).toBe(items()[0]);
    await expectNoAxeViolations(container);
  });

  it('Arrow keys move and wrap, Home and End jump; Arrow Up on the button opens on the last', async () => {
    const { button } = setup();
    fireEvent.keyDown(button, { key: 'ArrowUp' });
    await flush();
    expect(document.activeElement).toBe(items()[1]);
    const menu = screen.getByRole('menu');
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items()[0]);
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items()[1]);
    fireEvent.keyDown(menu, { key: 'Home' });
    expect(document.activeElement).toBe(items()[0]);
    fireEvent.keyDown(menu, { key: 'End' });
    expect(document.activeElement).toBe(items()[1]);
  });

  it('Arrow Down on the button opens on the first; Escape closes and returns focus', async () => {
    const { button } = setup();
    button.focus();
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    await flush();
    expect(document.activeElement).toBe(items()[0]);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('Tab closes without taking focus back', async () => {
    const { button } = setup();
    fireEvent.click(button);
    await flush();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('choosing an action closes the menu, returns focus, and runs it once', async () => {
    const onArchive = vi.fn();
    const { button } = setup(onArchive);
    fireEvent.click(button);
    await flush();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(onArchive).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('a tap outside closes it; a second tap on the button closes it too', async () => {
    const { button } = setup();
    fireEvent.click(button);
    await flush();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'After' }));
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(button);
    await flush();
    fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'Duplicate' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(button);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('MenuButton options (D-099)', () => {
  it('a text button ("Photo"): its name starts with the visible word; the menu opens under its start', async () => {
    render(
      <MenuButton
        text="Photo"
        align="start"
        label="Photo options for Black ink"
        actions={ACTIONS()}
      />,
    );
    const button = screen.getByRole('button', { name: 'Photo options for Black ink' });
    expect(button.textContent).toBe('Photo');
    expect(button.className).toContain('min-h-11');
    fireEvent.click(button);
    await flush();
    expect(screen.getByRole('menu').className).toContain('left-0');
    expect(screen.getByRole('menu').className).not.toContain('right-0');
  });

  it('by default the menu opens under the end edge', async () => {
    const { button } = setup();
    fireEvent.click(button);
    await flush();
    expect(screen.getByRole('menu').className).toContain('right-0');
  });

  it('disabled: it does not open', async () => {
    render(<MenuButton label="More" actions={ACTIONS()} disabled />);
    const button = screen.getByRole('button', { name: 'More' });
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(button);
    await flush();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('an item off, with why (D-109): reachable by the arrows, described, and choosing it does nothing', async () => {
    const onArchive = vi.fn();
    const view = render(
      <MenuButton
        label="More actions for Inks"
        actions={[
          {
            label: 'Stock count request',
            disabledReason: 'Your trial has ended, so requests are turned off.',
          },
          { label: 'Archive', onSelect: onArchive },
        ]}
      />,
    );
    const button = screen.getByRole('button', { name: 'More actions for Inks' });
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    await flush();
    const [ask] = items();
    expect(document.activeElement).toBe(ask);
    expect(ask?.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(ask?.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Your trial has ended, so requests are turned off.',
    );
    fireEvent.click(ask as HTMLElement);
    fireEvent.keyDown(ask as HTMLElement, { key: 'Enter' });
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(onArchive).not.toHaveBeenCalled();
    await expectNoAxeViolations(view.container);
  });

  it('as wide as its longest label, never past the screen; a reason wraps instead of widening it (D-150)', async () => {
    render(
      <MenuButton
        label="More actions for Inks"
        actions={[
          { label: 'Stock count request', disabledReason: 'A long reason that should wrap.' },
          { label: 'Archive', onSelect: vi.fn() },
        ]}
      />,
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Inks' }), {
      key: 'ArrowDown',
    });
    await flush();
    const menu = screen.getByRole('menu');
    expect(menu.className).toMatch(/\bw-max\b/);
    expect(menu.className).toContain('max-w-[calc(100vw-2rem)]');
    const reason = screen.getByText('A long reason that should wrap.');
    expect(reason.className).toContain('[contain:inline-size]');
  });

  it('buttonRef reaches the button, so a caller can move focus back to it', () => {
    const ref = createRef<HTMLButtonElement>();
    render(<MenuButton label="More" actions={ACTIONS()} buttonRef={ref} />);
    expect(ref.current).toBe(screen.getByRole('button', { name: 'More' }));
  });
});

describe('MenuButton groups (D-184)', () => {
  it('consecutive items of a group sit under its name, as a named group; the arrows run through all', async () => {
    const onSelect = vi.fn();
    const { container } = render(
      <MenuButton
        label="More"
        actions={[
          { label: 'Members', href: '/c/members/' },
          { label: 'Restock', href: '/c/items/restock/', group: 'Tools' },
          { label: 'Export', onSelect, group: 'Tools' },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const menu = screen.getByRole('menu', { name: 'More' });
    const group = within(menu).getByRole('group', { name: 'Tools' });
    expect(
      within(group)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Restock', 'Export']);
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Members', 'Restock', 'Export']);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[2]);
    fireEvent.click(items[2] as HTMLElement);
    expect(onSelect).toHaveBeenCalledOnce();
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    await expectNoAxeViolations(container);
  });
});
