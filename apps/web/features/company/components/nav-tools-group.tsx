import type { CompanyId } from '@pilotbin/shared';
import { ChevronDown, Wrench } from 'lucide-react';
import Link from 'next/link';
import { useId, useState } from 'react';

import { Icon, SECTIONS } from '../../../components/ui/icons';
import { companyHref, isCompanyPage, type CompanyPage } from '../../../lib/routes/company-href';
import { TOOLS_GROUP, type ItemTool } from '../../items/item-tools';
import { EdgeBar, entryClass } from './nav-parts';

/** The Tools group's pages (D-184): current there, not Items, though they sit under /c/items/. */
const TOOL_PAGES: CompanyPage[] = ['restock', 'imports', 'importJob', 'labels'];
export const onToolPage = (pathname: string | null) =>
  TOOL_PAGES.some((page) => isCompanyPage(pathname, page));

/** A tool's entry is current on its page (Import also on one import). */
export const isToolCurrent = (pathname: string | null, tool: ItemTool) =>
  tool.page !== undefined &&
  (isCompanyPage(pathname, tool.page) ||
    (tool.page === 'imports' && isCompanyPage(pathname, 'importJob')));

/**
 * The sidebar's last entry from 1024 px (D-191, amending D-184): "Tools", a button that opens and
 * closes the item tools under it (Export a button that opens its dialog). Closed by default; open,
 * and marked like a current entry, on a tool's own page, so the current tool shows. A native
 * button with aria-expanded: Enter and Space toggle it. The shell remounts it on every page, so a
 * new page starts closed again unless it is a tool's. On phones the same tools are in More.
 */
export function NavToolsGroup({
  companyId,
  pathname,
  tools,
  onExport,
}: {
  companyId: CompanyId;
  pathname: string | null;
  tools: readonly ItemTool[];
  onExport: () => void;
}) {
  const listId = useId();
  const active = tools.some((tool) => isToolCurrent(pathname, tool));
  const [open, setOpen] = useState(active);
  return (
    <li className="hidden lg:block">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          setOpen((was) => !was);
        }}
        className={`w-full ${entryClass(active)}`}
      >
        <span
          aria-hidden="true"
          className={`grid size-9 flex-none place-items-center rounded-full ${
            active ? SECTIONS.items.strong : 'text-on-chrome-muted'
          }`}
        >
          <Icon icon={Wrench} className="size-5" />
        </span>
        {TOOLS_GROUP}
        <Icon
          icon={ChevronDown}
          className={`ml-auto size-4 transition-transform motion-reduce:transition-none ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>
      <ul id={listId} hidden={!open} className="mt-1 flex flex-col gap-1 pl-4">
        {tools.map((tool) => {
          const current = isToolCurrent(pathname, tool);
          const face = (
            <>
              {current ? <EdgeBar section="items" /> : null}
              <span
                aria-hidden="true"
                className={`grid size-9 flex-none place-items-center rounded-full ${
                  current ? SECTIONS.items.strong : 'text-on-chrome-muted'
                }`}
              >
                <Icon icon={tool.icon} className="size-5" />
              </span>
              {tool.label}
            </>
          );
          return (
            <li key={tool.id}>
              {tool.page !== undefined ? (
                // Inside the running app, like the other entries (D-206).
                <Link
                  href={companyHref(companyId, tool.page)}
                  aria-current={current ? 'page' : undefined}
                  className={entryClass(current)}
                >
                  {face}
                </Link>
              ) : (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={() => {
                    onExport();
                  }}
                  className={`w-full ${entryClass(false)}`}
                >
                  {face}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </li>
  );
}
