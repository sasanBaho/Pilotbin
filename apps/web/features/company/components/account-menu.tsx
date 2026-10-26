'use client';

import { mayCreateCompany } from '@pilotbin/shared';
import type { User } from 'firebase/auth';
import { useRouter } from 'next/navigation';

import { MenuButton, type MenuAction } from '../../../components/ui/menu-button';
import { ROUTES } from '../../../lib/routes/app-routes';
import { signOutUser } from '../../auth/api/auth-client';
import { clearReferenceNames } from '../../items/queries/reference-names';
import type { CompanyChoice } from '../queries/use-memberships';

/** Opens the "Create another company" section of the company list (D-105). */
export const CREATE_COMPANY_HREF = `${ROUTES.companies}?create=1`;

/** Up to two letters: the first of the first two words of the name, else of the email. */
export function initialsOf(name: string | null, email: string | null): string {
  const words = (name ?? '').trim().split(/\s+/).filter(Boolean);
  const letters =
    words.length > 0 ? words.slice(0, 2).map((word) => word[0] ?? '') : [(email ?? '?')[0] ?? '?'];
  return letters.join('').toLocaleUpperCase();
}

/**
 * The account menu on the navy header (D-105): the person's initials (and, from 640 px, their
 * name) open a small menu with "My companies" and "Create another company" (with at least one
 * company, and only for someone who manages one, D-106; with none, the create form is the page
 * itself) and "Sign out". `companies` is null
 * while the list is loading or couldn't be read: then only Sign out is offered.
 */
export function AccountMenu({
  user,
  companies,
}: {
  user: Pick<User, 'displayName' | 'email'>;
  companies: readonly CompanyChoice[] | null;
}) {
  const router = useRouter();
  const name = user.displayName?.trim() || user.email || 'your account';

  async function signOut() {
    await signOutUser();
    clearReferenceNames();
    router.replace(ROUTES.login);
  }

  const actions: MenuAction[] = [];
  if (companies !== null && companies.length > 0) {
    actions.push({ label: 'My companies', href: ROUTES.companies });
    // D-106: only someone who manages a company may create another.
    if (mayCreateCompany(companies.map((company) => company.role))) {
      actions.push({ label: 'Create another company', href: CREATE_COMPANY_HREF });
    }
  }
  actions.push({
    label: 'Sign out',
    onSelect: () => {
      void signOut();
    },
  });

  return (
    <MenuButton
      label={`Account: ${name}`}
      actions={actions}
      face={
        <>
          <span
            aria-hidden="true"
            className="grid size-9 flex-none place-items-center rounded-full bg-brand-tile text-sm font-bold text-brand-tile-fg"
          >
            {initialsOf(user.displayName, user.email)}
          </span>
          <span aria-hidden="true" className="hidden max-w-48 truncate text-on-navy sm:inline">
            {name}
          </span>
        </>
      }
      faceClassName="inline-flex min-h-11 min-w-11 items-center gap-2 rounded-full px-1 font-medium text-on-navy hover:bg-white/10 sm:pr-3"
    />
  );
}
