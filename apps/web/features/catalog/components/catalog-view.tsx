'use client';

import { REFERENCE_KINDS } from '@pilotbin/shared';
import { useId, useRef, useState, type KeyboardEvent } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { PageHeader } from '../../../components/ui/page-header';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { CATALOG_MESSAGES, FIELD_NOUN, NOUNS } from '../catalog-errors';
import { CustomFieldList } from './custom-field-list';
import { ReferenceList } from './reference-list';
import { useReadOnlyText } from '../../company/entitlement-context';

/**
 * /c/catalog/ (D-073, D-074), managers only: categories, suppliers, locations and custom fields,
 * one tab each. The callables decide every change; an employee who reaches this page gets a
 * notice and no list.
 */
export function CatalogView() {
  const { role } = useActiveCompany();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <PageHeader
        section="catalog"
        title="Catalog"
        description="The categories, suppliers, locations and custom fields your items can use."
      />
      {role === 'manager' ? (
        <Catalog />
      ) : (
        <FormAlert tone="info">{CATALOG_MESSAGES.managersOnly}</FormAlert>
      )}
    </main>
  );
}

const TABS = [...REFERENCE_KINDS, 'customField'] as const;
type Tab = (typeof TABS)[number];
const tabTitle = (tab: Tab) => (tab === 'customField' ? FIELD_NOUN.title : NOUNS[tab].title);

function Catalog() {
  const readOnly = useReadOnlyText();
  const { companyId } = useActiveCompany();
  const { entitlement, refresh } = useCompanyEntitlement();
  const canWrite = writesAllowed(entitlement);
  const [kind, setKind] = useState<Tab>('category');
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const id = useId();

  /** Arrow keys, Home and End move between tabs (WAI-ARIA tabs, automatic activation). */
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = TABS.length - 1;
    const next =
      event.key === 'ArrowRight'
        ? index === last
          ? 0
          : index + 1
        : event.key === 'ArrowLeft'
          ? index === 0
            ? last
            : index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setKind(TABS[next] ?? 'category');
    tabs.current[next]?.focus();
  }

  return (
    <>
      {!canWrite ? <FormAlert tone="warning">{readOnly('catalog')}</FormAlert> : null}
      <div
        role="tablist"
        aria-label="Catalog lists"
        className="grid grid-cols-2 gap-1 sm:grid-cols-4 rounded-control border border-border bg-surface-sunken p-1"
      >
        {TABS.map((tab, index) => {
          const selected = tab === kind;
          return (
            <button
              key={tab}
              ref={(element) => {
                tabs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`${id}-${tab}-tab`}
              aria-selected={selected}
              aria-controls={`${id}-panel`}
              tabIndex={selected ? 0 : -1}
              onClick={() => {
                setKind(tab);
              }}
              onKeyDown={(event) => {
                onKeyDown(event, index);
              }}
              className={`min-h-11 min-w-0 truncate rounded-control px-2 font-semibold ${
                selected
                  ? 'bg-surface text-fg shadow-sm ring-1 ring-border-strong'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              {tabTitle(tab)}
            </button>
          );
        })}
      </div>
      <section
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${kind}-tab`}
        className="flex flex-col gap-4"
      >
        {kind === 'customField' ? (
          <CustomFieldList
            companyId={companyId}
            canWrite={canWrite}
            onEntitlementChange={refresh}
          />
        ) : (
          <ReferenceList
            key={kind}
            companyId={companyId}
            kind={kind}
            canWrite={canWrite}
            onEntitlementChange={refresh}
          />
        )}
      </section>
    </>
  );
}
