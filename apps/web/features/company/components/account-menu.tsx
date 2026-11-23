'use client';

import type { User } from 'firebase/auth';
import { useRouter } from 'next/navigation';

import { MenuButton } from '../../../components/ui/menu-button';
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
}

/**
 * The account menu on the chrome (D-105; D-204, owner 2026-11-23): the person's initials (and,
 * from 640 px, their name) open a menu headed by their name and email, then the company pages it
 * holds (a manager's Settings and Members, and Catalog on phones, D-204), **Text alerts** when the
 * company chose them for its low-stock texts (D-202), and **Sign out** (D-121). A mouse resting on
 * it opens it; a tap or click does too.
 */
export function AccountMenu({
  user,
  textAlertsHref,
  links = [],
}: {
  user: Pick<User, 'displayName' | 'email'>;
  /** Text alerts (D-202), when the company chose this person to get its low-stock texts. */
  textAlertsHref?: string | undefined;
  /** Company pages (D-204): plain links that load the page, as the navigation's own. */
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
        <>
          <p className="max-w-64 truncate font-bold text-fg">{name}</p>
          {displayName !== '' && user.email ? (
            <p className="max-w-64 truncate text-sm text-fg-muted">{user.email}</p>
          ) : null}
        </>
      }
      actions={[
        ...links.map((link) => ({ ...link, fullLoad: true })),
        ...(textAlertsHref === undefined ? [] : [{ label: 'Text alerts', href: textAlertsHref }]),
        {
          label: 'Sign out',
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
