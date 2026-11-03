'use client';

import { REFERENCE_KINDS } from '@pilotbin/shared';
import { useId, useRef, useState, type KeyboardEvent } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { CATALOG_MESSAGES, FIELD_NOUN, NOUNS } from '../catalog-errors';
import { CustomFieldList } from './custom-field-list';
import { AddSlotContext } from './catalog-rows';
import { ReferenceList } from './reference-list';
import { useReadOnlyText } from '../../company/entitlement-context';

/**
 * /c/catalog/ (D-073, D-074, D-151), managers only: categories, suppliers, locations and custom
 * fields, one tab each, under a large title with the list's Add button. The callables decide every change; an employee who reaches this page gets a
 * notice and no list.
 */
export function CatalogView() {
  const { role } = useActiveCompany();
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5">
      {role === 'manager' ? (
        <Catalog />
      ) : (
        <>
          <CatalogTitle />
          <FormAlert tone="info">{CATALOG_MESSAGES.managersOnly}</FormAlert>
        </>
      )}
    </main>
  );
}

export const CATALOG_INTRO = 'The lists your items pick from';

function CatalogTitle() {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
        Catalog
      </h1>
      <p className="text-fg-muted">{CATALOG_INTRO}</p>
    </div>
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
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);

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
    <AddSlotContext value={slot}>
      {/* The title; the list's Add button beside it from 640 px, under the tabs on a phone (D-151). */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
        <CatalogTitle />
        <div
          ref={setSlot}
          className="row-start-3 flex flex-col empty:hidden sm:col-start-2 sm:row-start-1"
        />
        <div
          role="tablist"
          aria-label="Catalog lists"
          className="row-start-2 grid grid-cols-2 gap-1 rounded-[1.375rem] bg-border p-1 sm:col-span-2 sm:inline-flex sm:justify-self-start sm:rounded-full"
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
                className={`min-h-11 min-w-0 truncate rounded-full px-2 text-sm sm:px-5 ${
                  selected
                    ? 'bg-primary font-extrabold text-on-primary'
                    : 'font-bold text-fg hover:bg-surface'
                }`}
              >
                {tabTitle(tab)}
              </button>
            );
          })}
        </div>
      </div>
      {!canWrite ? <FormAlert tone="warning">{readOnly('catalog')}</FormAlert> : null}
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
    </AddSlotContext>
  );
}
