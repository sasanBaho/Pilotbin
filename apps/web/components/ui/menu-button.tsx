'use client';

import { MoreHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

import { Icon } from './icons';

export type MenuAction =
  { label: string; href: string } | { label: string; onSelect: () => void; tone?: 'danger' };

/**
 * A "⋯" button with a small menu (D-098), following the WAI-ARIA menu button pattern. The button
 * is a 44 px target with its own accessible name ("More actions for …"). Enter, Space or Arrow
 * Down opens the menu on its first item, Arrow Up on its last; in the menu the arrows, Home and
 * End move, Enter chooses, Escape closes and returns focus to the button, Tab closes and moves on.
 * A tap outside closes it. Items are links (`href`) or actions (`onSelect`).
 */
export function MenuButton({
  label,
  actions,
  /** Where it sits; it must position the menu (`relative`, or `absolute …` over a row). */
  className = 'relative',
}: {
  label: string;
  actions: readonly MenuAction[];
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [first, setFirst] = useState<'first' | 'last'>('first');
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const items = useRef<Array<HTMLElement | null>>([]);
  const menuId = useId();

  useEffect(() => {
    if (!open) return undefined;
    (first === 'first' ? items.current[0] : items.current[actions.length - 1])?.focus();
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
    };
  }, [open, first, actions.length]);

  const openAt = (at: 'first' | 'last') => {
    setFirst(at);
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  function onButtonKey(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      openAt(event.key === 'ArrowDown' ? 'first' : 'last');
    }
  }

  function onMenuKey(event: KeyboardEvent) {
    const count = actions.length;
    const index = items.current.findIndex((item) => item === document.activeElement);
    const focusAt = (next: number) => {
      event.preventDefault();
      items.current[(next + count) % count]?.focus();
    };
    if (event.key === 'ArrowDown') focusAt(index + 1);
    else if (event.key === 'ArrowUp') focusAt(index - 1);
    else if (event.key === 'Home') focusAt(0);
    else if (event.key === 'End') focusAt(count - 1);
    else if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'Tab') close(false);
  }

  const itemClass = (danger: boolean) =>
    `flex min-h-11 w-full items-center rounded-control px-3 text-left font-medium hover:bg-surface-sunken focus:bg-surface-sunken ${
      danger ? 'text-danger' : 'text-fg'
    }`;

  return (
    // Open, it rises above the rows after it (a positioned, transformed wrapper is its own
    // stacking context, so the menu's own z-index alone wouldn't).
    <div className={`${open ? 'z-30' : ''} ${className}`}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          if (open) close(false);
          else openAt('first');
        }}
        onKeyDown={onButtonKey}
        className="grid size-11 place-items-center rounded-control text-fg-muted hover:bg-surface-sunken hover:text-fg"
      >
        <Icon icon={MoreHorizontal} className="size-6" />
      </button>
      {open ? (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          className="absolute top-full right-0 z-20 mt-1 flex min-w-44 flex-col rounded-control border border-border bg-surface p-1 shadow-lg"
        >
          {actions.map((action, index) =>
            'href' in action ? (
              <Link
                key={action.label}
                ref={(element) => {
                  items.current[index] = element;
                }}
                role="menuitem"
                tabIndex={-1}
                href={action.href}
                onClick={() => {
                  setOpen(false);
                }}
                className={itemClass(false)}
              >
                {action.label}
              </Link>
            ) : (
              <button
                key={action.label}
                ref={(element) => {
                  items.current[index] = element;
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  close(true);
                  action.onSelect();
                }}
                className={itemClass(action.tone === 'danger')}
              >
                {action.label}
              </button>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
