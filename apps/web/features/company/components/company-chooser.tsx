'use client';

import { mayCreateCompany } from '@pilotbin/shared';
import type { User } from 'firebase/auth';
import { useEffect, useId, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { PageFrame } from '../../../components/ui/page-frame';
import { CREATE_COMPANY_MESSAGES } from '../create-company-errors';
import type { CompanyChoice } from '../queries/use-memberships';
import { AccountMenu } from './account-menu';
import { LIFECYCLE_MESSAGES } from '../lifecycle-messages';
import { CompanyPicker } from './company-picker';
import { DeactivatedCompanies } from './deactivated-companies';
import { CreateCompanyForm } from './create-company-form';

// Neutral: a creator who already used a trial gets a shorter one or none (D-057).
export const TRIAL_NOTE = 'New companies include a free trial for first-time users.';
/**
 * For someone invited who verified in another browser or tab: the invite was kept only in the
 * first tab (D-068), so they land here instead (D-104).
 */
export const INVITE_AGAIN_NOTE = 'Joining an existing company? Open your invite link again.';

/** No companies yet: the create form is the whole page. */
export function CreateFirstCompany({ user }: { user: User }) {
  return (
    <PageFrame title="Create your company" headerEnd={<AccountMenu user={user} />}>
      <p className="text-fg">{INVITE_AGAIN_NOTE}</p>
      <p className="text-fg-muted">{TRIAL_NOTE}</p>
      <CreateCompanyForm user={user} hasCompanies={false} />
    </PageFrame>
  );
}

/**
 * One or more companies: the picker, with "Create another company" behind a disclosure, for
 * someone who manages a company (D-106). Someone who is only an employee gets no disclosure, and
 * if they open it anyway (`?create=1`), "Only managers can create a company." instead.
 *
 * Deactivated companies (D-120) are left off the picker. Someone who manages any of them gets
 * "Show deactivated companies (N)", with Reactivate; an employee whose only companies are
 * deactivated is told so instead.
 */
export function CompanyChooser({ user, companies }: { user: User; companies: CompanyChoice[] }) {
  const allowed = mayCreateCompany(companies.map((company) => company.role));
  const asked =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('create') === '1';
  // `?create=1` opens this page with the section open (D-105; the account menu's link is gone,
  // D-121, but the address still works).
  const [creating, setCreating] = useState(() => asked && allowed);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sectionId = useId();

  useEffect(() => {
    if (creating) headingRef.current?.focus();
  }, [creating]);

  const active = companies.filter((company) => !company.deactivated);
  const managedOff = companies.filter(
    (company) => company.deactivated && company.role === 'manager',
  );
  const onlyOff = active.length === 0 && companies.some((company) => company.deactivated);

  return (
    <PageFrame title="Choose a company" headerEnd={<AccountMenu user={user} />}>
      {active.length > 0 ? <CompanyPicker companies={active} /> : null}
      {onlyOff && managedOff.length === 0 ? (
        <FormAlert tone="info">{LIFECYCLE_MESSAGES.employeeOnly}</FormAlert>
      ) : null}
      {onlyOff && managedOff.length > 0 ? (
        <p className="text-fg-muted">{LIFECYCLE_MESSAGES.noActive}</p>
      ) : null}
      <DeactivatedCompanies companies={managedOff} startOpen={active.length === 0} />
      {allowed ? (
        <>
          <Button
            variant="secondary"
            aria-expanded={creating}
            aria-controls={sectionId}
            onClick={() => {
              setCreating((open) => !open);
            }}
          >
            {creating ? 'Cancel' : 'Create another company'}
          </Button>
          <section id={sectionId} hidden={!creating} aria-label="Create another company">
            {creating ? (
              <div className="flex flex-col gap-4">
                <h2 ref={headingRef} tabIndex={-1} className="text-xl font-semibold text-fg">
                  Create another company
                </h2>
                <p className="text-fg-muted">{TRIAL_NOTE}</p>
                <CreateCompanyForm user={user} hasCompanies />
              </div>
            ) : null}
          </section>
        </>
      ) : asked ? (
        <FormAlert tone="info">{CREATE_COMPANY_MESSAGES.managersOnly}</FormAlert>
      ) : null}
    </PageFrame>
  );
}
