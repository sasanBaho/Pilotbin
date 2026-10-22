'use client';

import { REFERENCE_KINDS, type ReferenceKind } from '@pilotbin/shared';
import { useId, useRef, useState, type KeyboardEvent } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { CATALOG_MESSAGES, NOUNS } from '../catalog-errors';
import { ReferenceList } from './reference-list';

/**
 * /c/catalog/ (D-073), managers only: categories, suppliers and locations, one tab each. The
 * callables decide every change; an employee who reaches this page gets a notice and no list.
 */
export function CatalogView() {
  const { role } = useActiveCompany();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl leading-tight font-bold text-fg sm:text-3xl">Catalog</h1>
        <p className="text-fg-muted">The categories, suppliers and locations your items can use.</p>
      </div>
      {role === 'manager' ? (
        <Catalog />
      ) : (
        <FormAlert tone="info">{CATALOG_MESSAGES.managersOnly}</FormAlert>
      )}
    </main>
  );
}

function Catalog() {
  const { companyId } = useActiveCompany();
  const { entitlement, refresh } = useCompanyEntitlement();
  const canWrite = writesAllowed(entitlement);
  const [kind, setKind] = useState<ReferenceKind>('category');
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const id = useId();

  /** Arrow keys, Home and End move between tabs (WAI-ARIA tabs, automatic activation). */
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = REFERENCE_KINDS.length - 1;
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
    setKind(REFERENCE_KINDS[next] ?? 'category');
    tabs.current[next]?.focus();
  }

  return (
    <>
      {!canWrite ? <FormAlert tone="warning">{CATALOG_MESSAGES.readOnly}</FormAlert> : null}
      <div
        role="tablist"
        aria-label="Catalog lists"
        className="grid grid-cols-3 gap-1 rounded-control border border-border bg-surface-sunken p-1"
      >
        {REFERENCE_KINDS.map((tab, index) => {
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
              className={`min-h-11 min-w-0 truncate rounded-control px-2 font-semibold transition-[background-color,color] ${
                selected
                  ? 'bg-surface text-fg shadow-sm ring-1 ring-border-strong'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              {NOUNS[tab].title}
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
        <ReferenceList
          key={kind}
          companyId={companyId}
          kind={kind}
          canWrite={canWrite}
          onEntitlementChange={refresh}
        />
      </section>
    </>
  );
}
