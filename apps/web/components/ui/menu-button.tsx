'use client';

import { ChevronDown, MoreHorizontal, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';

import { Icon } from './icons';

export type MenuAction =
  /**
   * `current`: the page it opens is the one on show. A link opens its page inside the running
   * app (D-206); `fullLoad`: a plain link that loads the page instead (another company, or the
   * company list).
   */
  (
    | { label: string; href: string; current?: boolean; fullLoad?: boolean }
    | { label: string; onSelect: () => void; tone?: 'danger' }
    /** Shown but off, with why under it (a read-only company, D-109); choosing it does nothing. */
    | { label: string; disabledReason: string }
  ) & {
    /**
     * A heading the item sits under (the phone bar's More, "Tools", D-184): consecutive items with
     * the same group are one `role="group"` named by it, its name shown above them.
     */
    group?: string;
    /** A line above the item, setting it apart (the account menu's Sign out). */
    divider?: boolean;
    /**
     * An icon in a small tile before the label (the account and Tools menus, owner 2026-11-23):
     * tangerine on hover, focus and the current page; `iconTone: 'danger'` reddens it on hover.
     */
    icon?: LucideIcon;
    iconTone?: 'danger';
  };

/**
 * A "⋯" button with a small menu (D-098), following the WAI-ARIA menu button pattern. The button
 * is a 44 px target with its own accessible name ("More actions for …"). Enter, Space or Arrow
 * Down opens the menu on its first item, Arrow Up on its last; in the menu the arrows, Home and
 * End move, Enter chooses, Escape closes and returns focus to the button, Tab closes and moves on.
 * A tap outside closes it. Items are links (`href`) or actions (`onSelect`).
 *
 * With `text`, the button shows that word (a small text button, like the item page's "Photo",
 * D-099) instead of "⋯"; its accessible name still starts with it. `align` puts the menu under
 * the button's start or end edge. With `face`, the button shows that instead (the account menu's
 * initials, D-105), styled by `faceClassName`. `placement="above"` opens the menu over the button
 * (the phone bar's More, D-117); a link item that is `current` carries `aria-current="page"`.
 * `header` is shown at the top of the menu, not an item (the account menu's name and email,
 * owner 2026-11-23). With `openOnHover`, a mouse resting on the button opens the menu without
 * moving focus, and leaving the button and the menu closes it again; a click keeps it open. Touch
 * and keyboard work as before.
 */
export function MenuButton({
  label,
  actions,
  /** Where it sits; it must position the menu (`relative`, or `absolute …` over a row). */
  className = 'relative',
  text,
  align = 'end',
  disabled = false,
  buttonRef,
  face,
  faceClassName,
  buttonClassName,
  placement = 'below',
  header,
  openOnHover = false,
}: {
  label: string;
  actions: readonly MenuAction[];
  className?: string;
  text?: string;
  align?: 'start' | 'end';
  disabled?: boolean;
  /** The button, for a caller that moves focus back to it. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
  /** What the button shows, instead of "⋯" or `text`; its accessible name stays `label`. */
  face?: ReactNode;
  faceClassName?: string;
  /** Restyles the button itself (the "⋯" or text button), e.g. on the dark item card (D-129). */
  buttonClassName?: string;
  placement?: 'below' | 'above';
  header?: ReactNode;
  openOnHover?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Where focus goes on opening; `none` when a mouse's hover opened it.
  const [first, setFirst] = useState<'first' | 'last' | 'none'>('first');
  const [byHover, setByHover] = useState(false);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const own = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? own;
  const menu = useRef<HTMLDivElement>(null);
  const items = useRef<Array<HTMLElement | null>>([]);
  const menuId = useId();

  useEffect(() => {
    if (!open) return undefined;
    if (first !== 'none') {
      (first === 'first' ? items.current[0] : items.current[actions.length - 1])?.focus();
    }
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
    };
  }, [open, first, actions.length]);

  useEffect(
    () => () => {
      clearTimeout(leaveTimer.current);
    },
    [],
  );

  const openAt = (at: 'first' | 'last') => {
    setFirst(at);
    setByHover(false);
    setOpen(true);
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    setByHover(false);
    if (refocus) button.current?.focus();
  };
  const hoverIn = (event: ReactPointerEvent) => {
    if (!openOnHover || event.pointerType !== 'mouse' || disabled) return;
    clearTimeout(leaveTimer.current);
    if (open) return;
    setFirst('none');
    setByHover(true);
    setOpen(true);
  };
  const hoverOut = (event: ReactPointerEvent) => {
    if (!openOnHover || event.pointerType !== 'mouse' || !byHover) return;
    // A short wait: crossing the gap between the button and the menu doesn't close it.
    leaveTimer.current = setTimeout(() => {
      setOpen(false);
      setByHover(false);
    }, 200);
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

  const itemClass = (danger: boolean, divider = false, icon = false) =>
    `group flex min-h-11 w-full items-center rounded-control px-3 text-left font-medium ${
      icon
        ? // No row colour (owner, 2026-11-23): the icon tile shows hover and focus; the keyboard's
          // focus also gets an outline, so it never shows by colour alone.
          'gap-3 pl-1.5 outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-tile-strong'
        : 'hover:bg-surface-sunken focus:bg-surface-sunken'
    } ${danger ? 'text-danger' : 'text-fg'}${divider ? ' mt-1 border-t border-border rounded-t-none' : ''}`;

  /** The item's label, after its icon tile when it has one. */
  const content = (action: MenuAction, current = false) =>
    action.icon === undefined ? (
      action.label
    ) : (
      <>
        <span
          aria-hidden="true"
          className={`grid size-8 flex-none place-items-center rounded-tile transition-colors motion-reduce:transition-none ${
            current
              ? 'bg-tile-strong text-on-tile-strong'
              : action.iconTone === 'danger'
                ? 'bg-tile text-tile-fg group-hover:bg-danger-bg group-hover:text-danger group-focus:bg-danger-bg group-focus:text-danger'
                : 'bg-tile text-tile-fg group-hover:bg-tile-strong group-hover:text-on-tile-strong group-focus:bg-tile-strong group-focus:text-on-tile-strong'
          }`}
        >
          <Icon icon={action.icon} className="size-[18px]" />
        </span>
        {action.label}
      </>
    );
  const currentClass = (action: MenuAction) =>
    action.icon === undefined ? 'bg-tint font-bold text-tint-fg' : 'font-bold';

  const renderItem = (action: MenuAction, index: number) =>
    'disabledReason' in action ? (
      <div
        key={action.label}
        ref={(element) => {
          items.current[index] = element;
        }}
        role="menuitem"
        tabIndex={-1}
        aria-disabled="true"
        aria-describedby={`${menuId}-why-${String(index)}`}
        className="flex min-h-11 w-full cursor-not-allowed flex-col justify-center rounded-control px-3 py-2 text-left focus:bg-surface-sunken"
      >
        <span className="font-medium text-disabled-fg">{action.label}</span>
        {/* contain: the reason wraps within the labels' width instead of widening the menu. */}
        <span
          id={`${menuId}-why-${String(index)}`}
          className="text-sm text-fg-muted [contain:inline-size]"
        >
          {action.disabledReason}
        </span>
      </div>
    ) : 'href' in action ? (
      action.fullLoad === true ? (
        <a
          key={action.label}
          ref={(element) => {
            items.current[index] = element;
          }}
          role="menuitem"
          tabIndex={-1}
          href={action.href}
          aria-current={action.current === true ? 'page' : undefined}
          onClick={() => {
            setOpen(false);
          }}
          className={`${itemClass(false, action.divider, action.icon !== undefined)} ${action.current === true ? currentClass(action) : ''}`}
        >
          {content(action, action.current === true)}
        </a>
      ) : (
        <Link
          key={action.label}
          ref={(element) => {
            items.current[index] = element;
          }}
          role="menuitem"
          tabIndex={-1}
          href={action.href}
          aria-current={action.current === true ? 'page' : undefined}
          onClick={() => {
            setOpen(false);
          }}
          className={`${itemClass(false, action.divider, action.icon !== undefined)} ${action.current === true ? currentClass(action) : ''}`}
        >
          {content(action, action.current === true)}
        </Link>
      )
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
        className={itemClass(action.tone === 'danger', action.divider, action.icon !== undefined)}
      >
        {content(action)}
      </button>
    );

  return (
    // Open, it rises above the rows after it (a positioned, transformed wrapper is its own
    // stacking context, so the menu's own z-index alone wouldn't).
    <div
      className={`${open ? 'z-30' : ''} ${className}`}
      onPointerEnter={hoverIn}
      onPointerLeave={hoverOut}
    >
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => {
          // Opened by hovering: a click keeps it open (and Escape or a click outside closes it).
          if (open && byHover) setByHover(false);
          else if (open) close(false);
          else openAt('first');
        }}
        onKeyDown={onButtonKey}
        className={
          face !== undefined
            ? (faceClassName ?? 'inline-flex min-h-11 items-center gap-2 rounded-control px-1')
            : buttonClassName !== undefined
              ? buttonClassName
              : text === undefined
                ? 'grid size-11 place-items-center rounded-control text-fg-muted hover:bg-surface-sunken hover:text-fg'
                : 'inline-flex min-h-11 items-center gap-1 rounded-control px-3 text-sm font-semibold text-link hover:bg-surface-sunken disabled:text-disabled-fg'
        }
      >
        {face !== undefined ? (
          face
        ) : text === undefined ? (
          <Icon icon={MoreHorizontal} className="size-6" />
        ) : (
          <>
            {text}
            <Icon icon={ChevronDown} className="size-4" />
          </>
        )}
      </button>
      {open ? (
        <div
          ref={menu}
          id={menuId}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          className={`absolute ${placement === 'above' ? 'bottom-full mb-1' : 'top-full mt-1'} ${align === 'end' ? 'right-0' : 'left-0'} z-20 flex w-max max-w-[calc(100vw-2rem)] min-w-44 flex-col rounded-control border border-border bg-surface p-1 shadow-lg`}
        >
          {header !== undefined ? (
            <div className="mb-1 border-b border-border px-3 pt-2 pb-2.5">{header}</div>
          ) : null}
          {segments(actions).map((segment) =>
            segment.group === undefined ? (
              segment.items.map(({ action, index }) => renderItem(action, index))
            ) : (
              <div
                key={`group-${segment.group}`}
                role="group"
                aria-labelledby={`${menuId}-group-${String(segment.items[0]?.index ?? 0)}`}
                className="flex flex-col border-t border-border pt-1 first:border-t-0 first:pt-0"
              >
                <span
                  id={`${menuId}-group-${String(segment.items[0]?.index ?? 0)}`}
                  className="px-3 pt-1.5 pb-0.5 text-xs font-bold tracking-wide text-fg-muted uppercase"
                >
                  {segment.group}
                </span>
                {segment.items.map(({ action, index }) => renderItem(action, index))}
              </div>
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

/** Consecutive actions with the same `group`, in order; ungrouped ones stand alone. */
function segments(
  actions: readonly MenuAction[],
): Array<{ group: string | undefined; items: Array<{ action: MenuAction; index: number }> }> {
  const out: Array<{
    group: string | undefined;
    items: Array<{ action: MenuAction; index: number }>;
  }> = [];
  actions.forEach((action, index) => {
    const last = out[out.length - 1];
    if (last !== undefined && last.group !== undefined && last.group === action.group) {
      last.items.push({ action, index });
    } else {
      out.push({ group: action.group, items: [{ action, index }] });
    }
  });
  return out;
}
