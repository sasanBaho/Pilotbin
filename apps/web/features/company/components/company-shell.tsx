'use client';

import { isChosenForTexts } from '@pilotbin/shared';

import { Wrench } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';

import { LegalFooter } from '../../../components/legal-links';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon, SECTIONS, SectionTile, type Section } from '../../../components/ui/icons';
import { MenuButton, type MenuAction } from '../../../components/ui/menu-button';
import { BrandMark } from '../../../components/ui/page-frame';
import { identify } from '../../../lib/analytics/analytics';
import { ROUTES } from '../../../lib/routes/app-routes';
import { useMinWidth } from '../../../lib/use-min-width';
import {
  COMPANY_HOME,
  companyHref,
  isCompanyPage,
  isWithinCompanyPage,
  type CompanyPage,
} from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { PastDueBanner } from '../../billing/components/past-due-banner';
import { ExportDialog } from '../../exports/components/export-dialog';
import { EXPORT_TEXT } from '../../exports/export-text';
import { itemTools, TOOLS_GROUP } from '../../items/item-tools';
import { NotificationBell } from '../../notifications/components/notification-bell';
import { NotificationsProvider } from '../../notifications/notifications-context';
import { useActiveCompany } from '../company-context';
import {
  EntitlementContext,
  useEntitlementLoader,
  type EntitlementState,
} from '../entitlement-context';
import { useCompanyHeader } from '../queries/use-company-name';
import { useMemberships, type CompanyChoice } from '../queries/use-memberships';
import { AccountMenu, type AccountLink } from './account-menu';
import { BlockedScreen } from './blocked-screen';
import { DeactivatedBanner } from './deactivated-banner';
import { EdgeBar, entryClass } from './nav-parts';
import { isToolCurrent, NavToolsGroup, onToolPage } from './nav-tools-group';
import { TrialBanner } from './trial-banner';

/**
 * Home (the dashboard) first and the landing page for every role (D-117, superseding D-079's Items
 * first), then Items and Scan (every member, D-179 §9); Catalog and Activity for managers only
 * (D-068 decision 11, D-069 decision 10, D-073, D-096); the pages and the server check again.
 * D-204 (owner, 2026-11-23): Settings and Members live in the account menu, not here; on phones
 * the bar ends with Tools, and a manager's Catalog moves into the account menu (`desktopOnly`).
 */
const NAV: Array<{
  page: CompanyPage;
  label: string;
  section: Section;
  managersOnly?: true;
  desktopOnly?: true;
}> = [
  { page: 'dashboard', label: 'Home', section: 'home' },
  { page: 'items', label: 'Items', section: 'items' },
  { page: 'scan', label: 'Scan', section: 'scan' },
  { page: 'catalog', label: 'Catalog', section: 'catalog', managersOnly: true, desktopOnly: true },
  { page: 'activity', label: 'Activity', section: 'activity', managersOnly: true },
];

/** The sidebar's width: from here the navigation is a sidebar, below it a bottom bar (D-078). */
const SIDEBAR_FROM = 1024;

/** Items is current on the list and on every item page (not on a tool's page). */
const isCurrent = (pathname: string | null, page: CompanyPage) =>
  page === 'items'
    ? isWithinCompanyPage(pathname, page) && !onToolPage(pathname)
    : isCompanyPage(pathname, page);
/** Premium includes up to 3 companies (D-200). */
const PREMIUM_COMPANIES = 3;

/**
 * The company name's menu for a manager of a Premium company (owner, 2026-11-16): the companies,
 * when there's more than one (the open one marked), then "Create a company" while they have fewer
 * than 3. Undefined for everyone else, who keep the plain name or the link to the list (D-105).
 * The server decides again when a company is created.
 */
export function premiumCompanyMenu(
  companies: readonly CompanyChoice[] | null,
  companyId: string,
  role: string,
  entitlement: EntitlementState,
): MenuAction[] | undefined {
  if (companies === null || role !== 'manager' || entitlement.state !== 'ready') return undefined;
  if (entitlement.value.plan?.planId !== 'premium') return undefined;
  const active = companies.filter((company) => !company.deactivated);
  // Another company opens with a page load of its own (D-206 keeps that for switching companies).
  const menu: MenuAction[] =
    active.length > 1
      ? active.map((company) => ({
          label: company.companyName,
          href: companyHref(company.companyId, COMPANY_HOME),
          current: company.companyId === companyId,
          fullLoad: true,
        }))
      : [];
  if (active.length < PREMIUM_COMPANIES) {
    menu.push({ label: 'Create a company', href: `${ROUTES.companies}?create=1`, fullLoad: true });
  }
  return menu;
}

/**
 * Every /c page (inside CompanyGate): the company name (the switcher with two or more companies,
 * D-105) and the account menu, the company navigation,
 * the trial banner, and the company's entitlement for the pages below (D-068). A blocked company
 * shows the suspended screen instead of the page, except a manager's members page, where they
 * may still remove members, revoke invites and leave (D-067 decision 1); everyone may leave from
 * the suspended screen itself.
 *
 * The navigation, the Tools menu, the account menu and the bell open their pages inside the
 * running app (D-206): this frame, the sign-in and the Firestore connection stay, so a tab switch
 * never waits for a page load's sign-in check or new connection, nor shows the full-screen
 * "Loading…". A page opened from here reads the entitlement and the bell again, as the page load
 * it replaces did; links inside the pages still don't (they never were page loads), so a quick
 * run of item pages spends none of the per-person call budget it shares with stock changes.
 */
export function CompanyShell({ children }: { children: ReactNode }) {
  const { companyId, role } = useActiveCompany();
  const header = useCompanyHeader(companyId);
  const auth = useAuth();
  const user = auth.status === 'signed_in' ? auth.user : null;
  // The person's companies: the header's switcher and the account menu (D-105).
  const memberships = useMemberships(user?.uid ?? null);
  const companies = memberships.state === 'ready' ? memberships.companies : null;
  const pathname = usePathname();
  // Pages opened from this frame's header and navigation (D-206): a plain click on one of their
  // links. Not a new tab (a modifier key), nor a click Settings' unsaved-changes question stopped.
  const [visit, setVisit] = useState(0);
  const onFrameClick = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    if (event.target instanceof Element && event.target.closest('a[href]') !== null) {
      setVisit((n) => n + 1);
    }
  };
  const entitlement = useEntitlementLoader(companyId, visit);
  // Who is using the app, for Google Analytics' reports by role and plan (D-209): no name, email
  // or company name. Nothing is sent once the person turned analytics off.
  const ready = entitlement.entitlement.state === 'ready' ? entitlement.entitlement.value : null;
  const planId = ready === null ? undefined : (ready.plan?.planId ?? 'unknown');
  const teamSize = ready?.plan?.usage.activeMembers ?? 0;
  const uid = user?.uid;
  useEffect(() => {
    if (uid === undefined || planId === undefined) return;
    identify(uid, {
      role: role === 'manager' ? 'manager' : 'employee',
      plan: planId,
      team_size: teamSize,
    });
  }, [uid, role, planId, teamSize]);
  const blocked = entitlement.entitlement.state === 'blocked';
  // Managers keep the members page while blocked; an employee gets the suspended screen there too.
  const onMembers = role === 'manager' && isCompanyPage(pathname, 'members');

  const items = NAV.filter((item) => role === 'manager' || item.managersOnly !== true);
  // The account menu's company pages (D-204): a manager's Settings and Members, and Catalog on
  // phones, where the bar has no room for it.
  const wide = useMinWidth(SIDEBAR_FROM);
  const accountLinks: AccountLink[] =
    role === 'manager'
      ? (
          [
            ['settings', 'Settings'],
            ['members', 'Members'],
            ...(wide ? [] : [['catalog', 'Catalog']]),
          ] as Array<[CompanyPage & Section, string]>
        ).map(([page, label]) => ({
          label,
          href: companyHref(companyId, page),
          current: isCurrent(pathname, page),
          icon: SECTIONS[page].icon,
        }))
      : [];
  // The item tools (D-184, D-191): the sidebar's last entry, "Tools", which opens to show them;
  // on phones the bar's last entry, a menu (D-204). The same list, and rules, as the Items page's.
  const tools = itemTools(role);
  const toolCurrent = tools.find((tool) => isToolCurrent(pathname, tool));
  const [exporting, setExporting] = useState(false);
  // The saved file's note belongs to the page it was saved from: this frame outlives pages
  // (D-206), so the note goes once another page shows, as a page load used to clear it.
  const [exported, setExported] = useState<{ fileName: string; page: string | null } | null>(null);
  if (exported !== null && exported.page !== pathname) setExported(null);
  const entry = ({ page, label, section, desktopOnly }: (typeof NAV)[number]) => {
    const current = isCurrent(pathname, page);
    return (
      // Catalog: in the sidebar only (on phones it's in the account menu, D-204).
      <li key={page} className={desktopOnly ? 'hidden lg:block' : 'min-w-0 flex-1 lg:flex-none'}>
        <Link
          href={companyHref(companyId, page)}
          aria-current={current ? 'page' : undefined}
          className={entryClass(current)}
        >
          {current ? <EdgeBar section={section} /> : null}
          <SectionTile
            section={section}
            current={current}
            quiet
            className="h-8 w-13 rounded-full lg:size-9"
          />
          {label}
        </Link>
      </li>
    );
  };

  return (
    <EntitlementContext value={entitlement}>
      <NotificationsProvider
        companyId={companyId}
        role={role}
        restockFromPage={isCompanyPage(pathname, 'restock')}
        visit={visit}
      >
        <div className="flex min-h-screen flex-col">
          <header
            onClickCapture={onFrameClick}
            className="flex min-h-16 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-chrome px-4 py-3 lg:px-7"
          >
            <BrandMark
              company={header.name}
              switchHref={companies !== null && companies.length > 1 ? ROUTES.companies : undefined}
              menu={premiumCompanyMenu(companies, companyId, role, entitlement.entitlement)}
            />
            {user === null ? null : (
              <div className="flex items-center gap-1">
                <NotificationBell companyId={companyId} />
                <AccountMenu
                  user={user}
                  links={accountLinks}
                  textAlertsHref={
                    isChosenForTexts(header.smsAlerts ?? undefined, user.uid)
                      ? companyHref(companyId, 'textAlerts')
                      : undefined
                  }
                />
              </div>
            )}
          </header>
          <TrialBanner
            entitlement={entitlement.entitlement}
            role={role}
            timeZone={header.timeZone}
            billingHref={companyHref(companyId, 'billing')}
          />
          <PastDueBanner
            companyId={companyId}
            entitlement={entitlement.entitlement}
            role={role}
            timeZone={header.timeZone}
            billingHref={companyHref(companyId, 'billing')}
          />
          <DeactivatedBanner
            companyId={companyId}
            role={role}
            entitlement={entitlement.entitlement}
            header={header}
            onReactivated={entitlement.refresh}
          />
          <div className="flex flex-1">
            {/* One navigation: a bottom bar on phones, a sidebar from 1024 px (D-078). Above the
                Items page's + button (z-20), so the Tools menu opens over it (D-204). */}
            <nav
              aria-label="Company"
              onClickCapture={onFrameClick}
              className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-chrome px-1.5 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:static lg:w-60 lg:flex-none lg:border-t-0 lg:border-r lg:px-3.5 lg:py-5"
            >
              <ul className="flex justify-around lg:flex-col lg:justify-start lg:gap-1">
                {items.map(entry)}
                {/* Tools (D-191), from 1024 px: the last entry; it opens to show the item tools.
                    Keyed by the page, so each page starts closed unless it is a tool's own. */}
                <NavToolsGroup
                  key={pathname}
                  companyId={companyId}
                  pathname={pathname}
                  tools={tools}
                  onExport={() => {
                    setExporting(true);
                  }}
                />
                {/* Phones: Tools, the bar's last entry, opens the item tools (D-204). */}
                {tools.length > 0 ? (
                  <li className="min-w-0 flex-1 lg:hidden">
                    <MenuButton
                      label={
                        toolCurrent === undefined
                          ? TOOLS_GROUP
                          : `${TOOLS_GROUP}, ${toolCurrent.label} open`
                      }
                      placement="above"
                      className="relative flex"
                      faceClassName={`w-full ${entryClass(toolCurrent !== undefined)}`}
                      face={
                        <>
                          {/* Marked like any current entry on a tool's page (D-127). */}
                          {toolCurrent !== undefined ? <EdgeBar section="items" /> : null}
                          <span
                            className={`grid h-8 w-13 place-items-center rounded-full ${
                              toolCurrent !== undefined
                                ? SECTIONS.items.strong
                                : 'text-on-chrome-muted'
                            }`}
                          >
                            <Icon icon={Wrench} className="size-5" />
                          </span>
                          {TOOLS_GROUP}
                        </>
                      }
                      actions={tools.map((tool) =>
                        tool.page !== undefined
                          ? {
                              icon: tool.icon,
                              label: tool.label,
                              href: companyHref(companyId, tool.page),
                              current: isToolCurrent(pathname, tool),
                            }
                          : {
                              icon: tool.icon,
                              label: tool.label,
                              onSelect: () => {
                                setExporting(true);
                              },
                            },
                      )}
                    />
                  </li>
                ) : null}
              </ul>
            </nav>
            {/* Phones: room under the last card for the fixed bar and the home indicator (D-099). */}
            <div className="min-w-0 flex-1 px-4 pt-6 pb-[calc(8rem+env(safe-area-inset-bottom))] lg:px-8 lg:pb-10">
              {exported !== null && exported.page === pathname ? (
                <FormAlert tone="success">{EXPORT_TEXT.saved(exported.fileName)}</FormAlert>
              ) : null}
              {blocked && !onMembers ? (
                <BlockedScreen companyId={companyId} companyName={header.name} role={role} />
              ) : (
                children
              )}
              <LegalFooter />
            </div>
            {/* The navigation's Export (D-184): the same dialog as the Items page's. */}
            <ExportDialog
              companyId={companyId}
              open={exporting}
              onClose={() => {
                setExporting(false);
              }}
              onSaved={(fileName) => {
                setExporting(false);
                setExported({ fileName, page: pathname });
              }}
            />
          </div>
        </div>
      </NotificationsProvider>
    </EntitlementContext>
  );
}
