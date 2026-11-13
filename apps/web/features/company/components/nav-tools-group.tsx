import type { CompanyId } from '@pilotbin/shared';
import { useId } from 'react';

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
 * The navigation's Tools group from 1024 px (D-184): its name, then each item tool as an entry
 * (Export a button that opens its dialog). On phones the same tools are in More.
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
  const toolsHeading = useId();
  return (
    <li className="hidden lg:block lg:pt-2">
      <span
        id={toolsHeading}
        className="block px-2 pb-1 text-xs font-bold tracking-wide text-on-chrome-muted uppercase"
      >
        {TOOLS_GROUP}
      </span>
      <ul aria-labelledby={toolsHeading} className="flex flex-col gap-1">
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
                <a
                  href={companyHref(companyId, tool.page)}
                  aria-current={current ? 'page' : undefined}
                  className={entryClass(current)}
                >
                  {face}
                </a>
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
