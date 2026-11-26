'use client';

import type { User } from 'firebase/auth';
import { ChartColumn, LogOut, MessageSquareText, type LucideIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';

import { MenuButton } from '../../../components/ui/menu-button';
import { analyticsConfigured } from '../../../lib/analytics/analytics';
import { askAgain } from '../../../lib/analytics/consent';
import { ROUTES } from '../../../lib/routes/app-routes';
import { signOutUser } from '../../auth/api/auth-client';
import { clearReferenceNames } from '../../items/queries/reference-names';

/** Up to two letters: the first of the first two words of the name, else of the email. */
export function initialsOf(name: string | null, email: string | null): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length > 0 ? words.slice(0, 2).map((word) => word[0] ?? '') : [(email ?? '?')[0] ?? '?'];
  return letters.join('').toLocaleUpperCase();
}

/** A company page the account menu opens (Settings, Members; Catalog on phones). */
export interface AccountLink {
  label: string;
  href: string;
  current: boolean;
  icon?: LucideIcon;
}

/**
 * The account menu on the chrome (D-105; D-204, owner 2026-11-23): the person's initials (and,
 * from 640 px, their name) open a menu headed by their name and email, then the company pages it
 * holds (a manager's Settings and Members, and Catalog on phones, D-204), **Text alerts** when the
 * company chose them for its low-stock texts (D-202), **Analytics** to change the analytics answer
 * when the build has analytics (D-209), and **Sign out** (D-121). A mouse resting on it opens it;
 * a tap or click does too.
 */
export function AccountMenu({
  user,
  textAlertsHref,
  links = [],
}: {
  user: Pick<User, 'displayName' | 'email'>;
  /** Text alerts (D-202), when the company chose this person to get its low-stock texts. */
  textAlertsHref?: string | undefined;
  /** Company pages (D-204), opened inside the running app like the navigation's own (D-206). */
  links?: readonly AccountLink[];
}) {
  const router = useRouter();
  const displayName = user.displayName?.trim() ?? '';
  const name = displayName || user.email || 'your account';

  async function signOut() {
    await signOutUser();
    clearReferenceNames();
    router.replace(ROUTES.login);
  }

  return (
    <MenuButton
      label={`Account: ${name}`}
      openOnHover
      header={
        // From 640 px the name is beside the initials already: the menu says whose account it is
        // by the email (owner, 2026-11-23); on phones, where only the initials show, the name too.
        <>
          {displayName !== '' ? (
            <p className="max-w-64 truncate font-bold text-fg sm:hidden">{displayName}</p>
          ) : null}
          {user.email ? (
            <>
              <p className="hidden text-xs font-semibold tracking-wide text-fg-muted uppercase sm:block">
                Signed in as
              </p>
              <p
                className={`max-w-64 truncate text-sm ${displayName === '' ? 'font-bold text-fg' : 'text-fg-muted sm:font-semibold sm:text-fg'}`}
              >
                {user.email}
              </p>
            </>
          ) : displayName === '' ? (
            <p className="font-bold text-fg">{name}</p>
          ) : null}
        </>
      }
      actions={[
        ...links,
        ...(textAlertsHref === undefined
          ? []
          : [{ label: 'Text alerts', href: textAlertsHref, icon: MessageSquareText }]),
        ...(analyticsConfigured()
          ? [{ label: 'Analytics', icon: ChartColumn, onSelect: askAgain }]
          : []),
        {
          label: 'Sign out',
          icon: LogOut,
          iconTone: 'danger' as const,
          divider: links.length > 0 || textAlertsHref !== undefined,
          onSelect: () => {
            void signOut();
          },
        },
      ]}
      face={
        <>
          <span
            aria-hidden="true"
            className="grid size-9 flex-none place-items-center rounded-full bg-primary text-sm font-bold text-on-primary"
          >
            {initialsOf(user.displayName, user.email)}
          </span>
          <span aria-hidden="true" className="hidden max-w-48 truncate text-on-chrome sm:inline">
            {name}
          </span>
        </>
      }
      faceClassName="inline-flex min-h-11 min-w-11 items-center gap-2 rounded-full px-1 font-semibold text-on-chrome hover:bg-surface-sunken sm:pr-3"
    />
  );
}
