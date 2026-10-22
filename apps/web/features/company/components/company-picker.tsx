import { COMPANY_HOME, companyHref } from '../../../lib/routes/company-href';
import type { CompanyChoice } from '../queries/use-memberships';

const ROLE_LABEL = { manager: 'Manager', employee: 'Employee' } as const;

/** One whole-row link per company (64 px tall). The /c gate re-checks access on arrival. */
export function CompanyPicker({ companies }: { companies: CompanyChoice[] }) {
  return (
    <ul className="flex flex-col gap-2" aria-label="Your companies">
      {companies.map((company) => (
        <li key={company.companyId}>
          <a
            href={companyHref(company.companyId, COMPANY_HOME)}
            className="flex min-h-16 items-center gap-3 rounded-control border border-border-strong bg-surface px-4 py-3 text-fg hover:bg-surface-sunken"
          >
            <span
              aria-hidden="true"
              className="grid size-10 flex-none place-items-center rounded-control bg-tint font-bold text-tint-fg"
            >
              {company.companyName.slice(0, 1).toUpperCase()}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-semibold">{company.companyName}</span>
              <span className="text-sm text-fg-muted">{ROLE_LABEL[company.role]}</span>
            </span>
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="ml-auto size-5 flex-none text-fg-muted"
            >
              <path
                fillRule="evenodd"
                d="M7.2 14.8a.75.75 0 0 1 0-1.06L10.94 10 7.2 6.27a.75.75 0 1 1 1.06-1.06l4.25 4.25a.75.75 0 0 1 0 1.06l-4.25 4.25a.75.75 0 0 1-1.06 0Z"
              />
            </svg>
          </a>
        </li>
      ))}
    </ul>
  );
}
