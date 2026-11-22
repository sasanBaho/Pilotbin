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

/**
 * The account menu on the chrome (D-105): the person's initials (and, from 640 px, their
 * name) open a small menu with **Text alerts** when the company chose them for its low-stock
 * texts (D-202) and **Sign out** (D-121, owner: "My companies" and "Create
 * another company" are gone; the company list stays reachable from the company name when the
 * person has two or more companies, and creating another company from that list).
 */
export function AccountMenu({
  user,
  textAlertsHref,
}: {
  user: Pick<User, 'displayName' | 'email'>;
  /** Text alerts (D-202), when the company chose this person to get its low-stock texts. */
  textAlertsHref?: string | undefined;
}) {
  const router = useRouter();
  const name = user.displayName?.trim() || user.email || 'your account';

  async function signOut() {
    await signOutUser();
    clearReferenceNames();
    router.replace(ROUTES.login);
  }

  return (
    <MenuButton
      label={`Account: ${name}`}
      actions={[
        ...(textAlertsHref === undefined ? [] : [{ label: 'Text alerts', href: textAlertsHref }]),
        {
          label: 'Sign out',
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
