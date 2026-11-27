'use client';

import { ChevronDown, MapPin, Tag, TextCursorInput, Truck, type LucideIcon } from 'lucide-react';
import { createContext, use, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icons';
import { MenuButton, type MenuAction } from '../../../components/ui/menu-button';

export type CatalogKind = 'category' | 'supplier' | 'location' | 'customField';

/** Each list's icon, in the row's tile (D-157). Decorative: the list's name says what it is. */
const KIND_ICON: Record<CatalogKind, LucideIcon> = {
  category: Tag,
  supplier: Truck,
  location: MapPin,
  customField: TextCursorInput,
};

/** The desktop columns' heading over the detail line (D-157). */
const DETAIL_HEADING: Record<CatalogKind, string> = {
  category: 'Notes',
  supplier: 'Contact',
  location: 'Notes',
  customField: 'Type',
};

/** Name, detail, actions: the desktop columns of the list's heading. */
const ROW_GRID = 'sm:grid sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] sm:gap-4';

/**
 * Where the page puts the list's Add button (D-157): the Catalog header, beside the title from
 * 640 px and under the tabs on a phone. Without one (a list on its own) the button stays inline.
 */
export const AddSlotContext = createContext<HTMLElement | null>(null);

/** The list's Add button, in the page's header slot when there is one. */
export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  const slot = use(AddSlotContext);
  const button = (
    <Button variant="add" className="sm:w-auto sm:self-start" onClick={onClick}>
      {label}
    </Button>
  );
  return slot === null ? button : createPortal(button, slot);
}

/** "7 categories": how many active entries the list holds. */
export function CountLine({ count, one, many }: { count: number; one: string; many: string }) {
  return (
    <p className="px-1 text-sm font-semibold text-fg-muted">
      {count} {count === 1 ? one : many}
    </p>
  );
}

/** A list of active entries (D-157): one white card, rows split by lines, columns from 640 px. */
export function CatalogList({
  kind,
  label,
  nameHeading,
  children,
}: {
  kind: CatalogKind;
  label: string;
  /** The first column's heading on desktop: "Category", "Supplier"… */
  nameHeading: string;
  children: ReactNode;
}) {
  return (
    // Not overflow-hidden: a row's "⋯" menu may open below the last row.
    <div className="rounded-card border border-border bg-surface">
      <div
        aria-hidden="true"
        className={`hidden border-b border-border bg-surface-sunken px-5 py-3 text-xs font-extrabold text-fg-muted sm:rounded-t-card ${ROW_GRID}`}
      >
        <span>{nameHeading}</span>
        <span>{DETAIL_HEADING[kind]}</span>
        <span />
      </div>
      <ul aria-label={label} className="flex flex-col">
        {children}
      </ul>
    </div>
  );
}

/** One entry of a catalog list: its icon, name, detail line, and its actions. */
export function CatalogRow({
  kind,
  name,
  line,
  archived = false,
  children,
}: {
  kind: CatalogKind;
  name: string;
  line?: string | undefined;
  archived?: boolean;
  children: ReactNode;
}) {
  return (
    <li
      className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-t px-3.5 py-3 first:border-t-0 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto] sm:gap-x-4 sm:px-5 ${
        archived ? 'border-dashed border-border-strong' : 'border-border'
      }`}
    >
      <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-3 sm:gap-3.5">
        {archived ? null : (
          <span
            aria-hidden="true"
            className="grid size-10 flex-none place-items-center rounded-control bg-tint text-tint-fg"
          >
            <Icon icon={KIND_ICON[kind]} className="size-[18px]" />
          </span>
        )}
        <span className={`min-w-0 font-bold break-words ${archived ? 'text-fg-muted' : 'text-fg'}`}>
          {name}
        </span>
      </span>
      {/* Under the name on a phone (lined up with it), its own column from 640 px. */}
      {line !== undefined ? (
        <span
          className={`col-start-1 row-start-2 text-sm break-words whitespace-pre-line text-fg-muted sm:col-start-2 sm:row-start-1 sm:pl-0 ${
            archived ? '' : 'pl-[3.25rem]'
          }`}
        >
          {line}
        </span>
      ) : null}
      <div className="col-start-2 row-span-2 row-start-1 flex items-center justify-end gap-1.5 sm:col-start-3 sm:row-span-1">
        {children}
      </div>
    </li>
  );
}

/**
 * A row's actions (D-157): Edit as a small outlined pill, then "⋯" with the rest (Archive, and
 * Ask to confirm for categories and locations). Nothing when there is nothing to offer.
 */
export function RowActions({
  name,
  onEdit,
  menu,
}: {
  name: string;
  onEdit?: (() => void) | undefined;
  menu: MenuAction[];
}) {
  return (
    <>
      {onEdit !== undefined ? (
        <button
          type="button"
          aria-label={`Edit ${name}`}
          onClick={onEdit}
          className="inline-flex min-h-11 items-center rounded-full border border-control-border bg-surface px-4 text-sm font-bold text-fg hover:bg-surface-sunken"
        >
          Edit
        </button>
      ) : null}
      {menu.length > 0 ? <MenuButton label={`More actions for ${name}`} actions={menu} /> : null}
    </>
  );
}

/** Restore, on an archived row. */
export function RestoreButton({ name, onRestore }: { name: string; onRestore: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Restore ${name}`}
      onClick={onRestore}
      className="inline-flex min-h-11 items-center rounded-full border border-control-border bg-surface px-4 text-sm font-bold text-fg hover:bg-surface-sunken"
    >
      Restore
    </button>
  );
}

/** Deletes an archived entry for good (custom fields, D-210); asks first. */
export function DeleteButton({ name, onDelete }: { name: string; onDelete: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Delete ${name}`}
      onClick={onDelete}
      className="inline-flex min-h-11 items-center rounded-full border border-control-border bg-surface px-4 text-sm font-bold text-danger hover:bg-surface-sunken"
    >
      Delete
    </button>
  );
}

/** The folded archived list under a catalog list, in a dashed panel (D-157). */
export function ArchivedSection({
  count,
  title,
  listLabel,
  children,
}: {
  count: number;
  /** "Archived categories". */
  title: string;
  listLabel: string;
  children: ReactNode;
}) {
  return (
    <details className="group rounded-card border border-dashed border-border-strong">
      <summary className="flex min-h-13 cursor-pointer list-none items-center justify-between gap-3 px-4 font-bold text-fg sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          {title}
          <span className="rounded-full bg-border px-2 text-xs leading-5 font-extrabold text-fg">
            {count}
          </span>
        </span>
        <Icon
          icon={ChevronDown}
          className="size-[18px] flex-none text-fg-muted group-open:rotate-180"
        />
      </summary>
      <ul
        aria-label={listLabel}
        className="flex flex-col border-t border-dashed border-border-strong"
      >
        {children}
      </ul>
    </details>
  );
}
