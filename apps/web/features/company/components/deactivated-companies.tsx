'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useId, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { COMPANY_HOME, companyHref } from '../../../lib/routes/company-href';
import { reactivateCompany } from '../api/lifecycle-client';
import { LIFECYCLE_MESSAGES, lifecycleErrorText } from '../lifecycle-messages';
import type { CompanyChoice } from '../queries/use-memberships';

/**
 * "Show deactivated companies (N)" on the company list (D-120): only for someone who manages at
 * least one deactivated company. It opens a list of those companies, each with **Reactivate**
 * and **Open** (read-only). Reactivating moves it back to the list above as soon as the person's
 * company list updates; the result is said in a status region that takes focus.
 */
export function DeactivatedCompanies({
  companies,
  startOpen,
}: {
  companies: readonly CompanyChoice[];
  startOpen: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const [busy, setBusy] = useState<CompanyId | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const sectionId = useId();

  async function reactivate(company: CompanyChoice) {
    setBusy(company.companyId);
    setNotice(null);
    try {
      await reactivateCompany(company.companyId);
      setNotice({ tone: 'success', text: LIFECYCLE_MESSAGES.reactivated(company.companyName) });
    } catch (error) {
      setNotice({ tone: 'error', text: lifecycleErrorText(error) });
    } finally {
      setBusy(null);
      setTimeout(() => noticeRef.current?.focus());
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {notice !== null ? (
        <FormAlert ref={noticeRef} tone={notice.tone}>
          {notice.text}
        </FormAlert>
      ) : null}
      {companies.length > 0 ? (
        <Button
          variant="link"
          className="self-start"
          aria-expanded={open}
          aria-controls={sectionId}
          onClick={() => {
            setOpen((now) => !now);
          }}
        >
          {open
            ? LIFECYCLE_MESSAGES.hideDeactivated
            : LIFECYCLE_MESSAGES.showDeactivated(companies.length)}
        </Button>
      ) : null}
      <section id={sectionId} hidden={!open} aria-label="Deactivated companies">
        {open && companies.length > 0 ? (
          <ul className="flex flex-col gap-2" aria-label="Deactivated companies">
            {companies.map((company) => (
              <li
                key={company.companyId}
                className="flex flex-col gap-3 rounded-control border border-dashed border-border-strong bg-surface px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-semibold text-fg">{company.companyName}</span>
                  <span className="text-sm text-fg-muted">Deactivated · Manager</span>
                </span>
                <span className="flex flex-wrap gap-2">
                  <Button
                    className="sm:w-auto"
                    busy={busy === company.companyId}
                    disabled={busy !== null}
                    onClick={() => void reactivate(company)}
                  >
                    {LIFECYCLE_MESSAGES.reactivate}{' '}
                    <span className="sr-only">{company.companyName}</span>
                  </Button>
                  <a
                    href={companyHref(company.companyId, COMPANY_HOME)}
                    className="inline-flex min-h-12 items-center justify-center rounded-control border border-border-strong bg-surface px-4 font-semibold text-fg hover:bg-surface-sunken"
                  >
                    Open <span className="sr-only">{company.companyName}, read-only</span>
                  </a>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}
