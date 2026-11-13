'use client';

import { MoreHorizontal } from 'lucide-react';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { LegalFooter } from '../../../components/legal-links';
import { Icon, SECTIONS, SectionTile, type Section } from '../../../components/ui/icons';
import { MenuButton } from '../../../components/ui/menu-button';
import { BrandMark } from '../../../components/ui/page-frame';
import { ROUTES } from '../../../lib/routes/app-routes';
import {
  companyHref,
  isCompanyPage,
  isWithinCompanyPage,
  type CompanyPage,
} from '../../../lib/routes/company-href';
import { useAuth } from '../../auth/auth-provider';
import { PastDueBanner } from '../../billing/components/past-due-banner';
import { NotificationBell } from '../../notifications/components/notification-bell';
import { NotificationsProvider } from '../../notifications/notifications-context';
import { useActiveCompany } from '../company-context';
import { EntitlementContext, useEntitlementLoader } from '../entitlement-context';
import { useCompanyHeader } from '../queries/use-company-name';
import { useMemberships } from '../queries/use-memberships';
import { AccountMenu } from './account-menu';
import { BlockedScreen } from './blocked-screen';
import { DeactivatedBanner } from './deactivated-banner';
import { TrialBanner } from './trial-banner';

/**
 * Home (the dashboard) first and the landing page for every role (D-117, superseding D-079's Items
 * first), then Items and Scan (every member, D-179 §9); Catalog, Activity, Members and Settings
 * for managers only (D-068 decision 11, D-069 decision 10, D-073, D-096); the pages and the server
 * check again. On phones the bar holds at most five: a manager's Catalog, Members and Settings
 * move into More (`inMore`); from 1024 px every entry is in the sidebar.
 */
const NAV: Array<{
  page: CompanyPage;
  label: string;
  section: Section;
  managersOnly?: true;
  inMore?: true;
}> = [
  { page: 'dashboard', label: 'Home', section: 'home' },
  { page: 'items', label: 'Items', section: 'items' },
  { page: 'scan', label: 'Scan', section: 'scan' },
  { page: 'catalog', label: 'Catalog', section: 'catalog', managersOnly: true, inMore: true },
  { page: 'activity', label: 'Activity', section: 'activity', managersOnly: true },
  { page: 'members', label: 'Members', section: 'members', managersOnly: true, inMore: true },
  { page: 'settings', label: 'Settings', section: 'settings', managersOnly: true, inMore: true },
];

/** Items is current on the list and on every item page. */
const isCurrent = (pathname: string | null, page: CompanyPage) =>
  page === 'items' ? isWithinCompanyPage(pathname, page) : isCompanyPage(pathname, page);

/**
 * The navigation (D-127): quiet grey icons on the white chrome; the current page's icon sits in a
 * tangerine pill. It never shows by colour alone: its label is bold, an edge bar marks it (above
 * on phones, at the left from 1024 px), and it carries aria-current.
 */
const entryClass = (current: boolean) =>
  `relative flex min-h-14 flex-col items-center justify-center gap-1 rounded-card px-1 text-xs lg:min-h-12 lg:flex-row lg:justify-start lg:gap-3 lg:rounded-full lg:px-2 lg:text-[15px] ${
    current
      ? 'font-extrabold text-on-chrome lg:bg-surface-sunken'
      : 'font-semibold text-on-chrome-muted hover:bg-surface-sunken hover:text-on-chrome'
  }`;

/** The current entry's edge bar, in tangerine. */
function EdgeBar({ section }: { section: Section }) {
  return (
    <span
      aria-hidden="true"
      data-edge-bar=""
      className={`absolute inset-x-5 -top-2 h-1 rounded-b-full lg:inset-x-auto lg:inset-y-3 lg:-left-3.5 lg:h-auto lg:w-1 lg:rounded-r-full lg:rounded-b-none ${SECTIONS[section].bar}`}
    />
  );
}

/**
 * Every /c page (inside CompanyGate): the company name (the switcher with two or more companies,
 * D-105) and the account menu, the company navigation,
 * the trial banner, and the company's entitlement for the pages below (D-068). A blocked company
 * shows the suspended screen instead of the page, except a manager's members page, where they
 * may still remove members, revoke invites and leave (D-067 decision 1); everyone may leave from
 * the suspended screen itself.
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
  const entitlement = useEntitlementLoader(companyId);
  const blocked = entitlement.entitlement.state === 'blocked';
  // Managers keep the members page while blocked; an employee gets the suspended screen there too.
  const onMembers = role === 'manager' && isCompanyPage(pathname, 'members');

  const items = NAV.filter((item) => role === 'manager' || item.managersOnly !== true);
  const more = items.filter((item) => item.inMore === true);
  const moreCurrent = more.find((item) => isCurrent(pathname, item.page));

  return (
    <EntitlementContext value={entitlement}>
      <NotificationsProvider
        companyId={companyId}
        role={role}
        // Home lists the open requests itself and passes their number on (D-118).
        openRequestsFromPage={isCompanyPage(pathname, 'dashboard')}
        restockFromPage={isCompanyPage(pathname, 'restock')}
      >
        <div className="flex min-h-screen flex-col">
          <header className="flex min-h-16 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border bg-chrome px-4 py-3 lg:px-7">
            <BrandMark
              company={header.name}
              switchHref={companies !== null && companies.length > 1 ? ROUTES.companies : undefined}
            />
            {user === null ? null : (
              <div className="flex items-center gap-1">
                <NotificationBell companyId={companyId} />
                <AccountMenu user={user} />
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
            {/* One navigation: a bottom bar on phones, a sidebar from 1024 px (D-078). */}
            <nav
              aria-label="Company"
              className="fixed inset-x-0 bottom-0 z-10 border-t border-border bg-chrome px-1.5 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:static lg:w-60 lg:flex-none lg:border-t-0 lg:border-r lg:px-3.5 lg:py-5"
            >
              <ul className="flex justify-around lg:flex-col lg:justify-start lg:gap-1">
                {items.map(({ page, label, section, inMore }) => {
                  const current = isCurrent(pathname, page);
                  return (
                    // In More on phones; inline from 1024 px.
                    <li
                      key={page}
                      className={inMore ? 'hidden lg:block' : 'min-w-0 flex-1 lg:flex-none'}
                    >
                      <a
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
                      </a>
                    </li>
                  );
                })}
                {more.length > 0 ? (
                  <li className="min-w-0 flex-1 lg:hidden">
                    <MenuButton
                      label={moreCurrent === undefined ? 'More' : `More, ${moreCurrent.label} open`}
                      placement="above"
                      className="relative flex"
                      faceClassName={`w-full ${entryClass(moreCurrent !== undefined)}`}
                      face={
                        <>
                          {/* Marked like any current entry when the page it holds is open (D-127). */}
                          {moreCurrent !== undefined ? (
                            <EdgeBar section={moreCurrent.section} />
                          ) : null}
                          <span
                            className={`grid h-8 w-13 place-items-center rounded-full ${
                              moreCurrent !== undefined
                                ? SECTIONS[moreCurrent.section].strong
                                : 'text-on-chrome-muted'
                            }`}
                          >
                            <Icon icon={MoreHorizontal} className="size-5" />
                          </span>
                          More
                        </>
                      }
                      actions={more.map(({ page, label }) => ({
                        label,
                        href: companyHref(companyId, page),
                        current: isCurrent(pathname, page),
                        // Like the inline entries: the page loads (and reads the entitlement).
                        fullLoad: true,
                      }))}
                    />
                  </li>
                ) : null}
              </ul>
            </nav>
            {/* Phones: room under the last card for the fixed bar and the home indicator (D-099). */}
            <div className="min-w-0 flex-1 px-4 pt-6 pb-[calc(8rem+env(safe-area-inset-bottom))] lg:px-8 lg:pb-10">
              {blocked && !onMembers ? (
                <BlockedScreen companyId={companyId} companyName={header.name} role={role} />
              ) : (
                children
              )}
              <LegalFooter />
            </div>
          </div>
        </div>
      </NotificationsProvider>
    </EntitlementContext>
  );
}
