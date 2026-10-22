'use client';

import { hasCapability } from '@pilotbin/shared';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { PageHeader } from '../../../components/ui/page-header';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { changesEntitlement } from '../../members/member-errors';
import { createItem } from '../api/items-client';
import { itemSaveMessage } from '../item-errors';
import {
  checkDraft,
  emptyDraft,
  hasErrors,
  toCreateItem,
  unitLabelOf,
  type ItemDraft,
  type ItemErrors,
} from '../item-form';
import { useItemFormData } from '../queries/use-item-form-data';
import { useReferenceNames } from '../queries/reference-names';
import { ItemForm } from './item-form';

export const CREATE_MESSAGES = {
  readOnly: 'Your trial has ended, so adding items is turned off.',
  loadFailed: "We couldn't load the form. Check your connection and reload the page.",
} as const;

/**
 * /c/items/new/ (D-080), every member (D-077). One requestId per form: a double tap or a retry
 * after a lost reply finds the item the first save made (D-075). Managers also set the minimum
 * and reorder level. A saved item opens on its own page.
 */
export function ItemCreateView() {
  const { companyId, role } = useActiveCompany();
  const { entitlement, refresh } = useCompanyEntitlement();
  const { data } = useItemFormData(companyId);
  const names = useReferenceNames(companyId);
  const router = useRouter();
  const canSetLevels = hasCapability(role, 'configure_stock_levels');
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  const [errors, setErrors] = useState<ItemErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const saving = useRef(false);

  if (!writesAllowed(entitlement)) {
    return (
      <Main>
        <FormAlert tone="warning">{CREATE_MESSAGES.readOnly}</FormAlert>
      </Main>
    );
  }
  if (data.state === 'loading') {
    return (
      <Main>
        <p role="status" className="text-fg-muted">
          Loading the form…
        </p>
      </Main>
    );
  }
  if (data.state !== 'ready') {
    return (
      <Main>
        <FormAlert tone="error">{CREATE_MESSAGES.loadFailed}</FormAlert>
      </Main>
    );
  }
  const current = draft ?? emptyDraft(data.units[0]);
  const options = { fields: data.fields, canSetLevels };

  async function submit() {
    if (saving.current) return;
    const found = checkDraft(current, options);
    setErrors(found);
    if (hasErrors(found)) {
      setTimeout(() => {
        document.querySelector<HTMLElement>('main [aria-invalid="true"]')?.focus();
      });
      return;
    }
    saving.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const { id } = await createItem(companyId, requestId, toCreateItem(current, options));
      router.replace(companyHref(companyId, 'item', { item: id }));
    } catch (error) {
      if (changesEntitlement(error)) refresh();
      setFailure(
        itemSaveMessage(error, { sku: current.sku.trim(), unit: unitLabelOf(current.unit) }),
      );
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Main>
      <ItemForm
        companyId={companyId}
        creating
        units={data.units}
        fields={data.fields}
        names={names.state === 'ready' ? names.names : null}
        draft={current}
        errors={errors}
        canSetLevels={canSetLevels}
        busy={busy}
        failure={failure}
        submitLabel="Add item"
        cancelHref={companyHref(companyId, 'items')}
        onEdit={(patch) => {
          const next = { ...current, ...patch };
          setDraft(next);
          if (hasErrors(errors)) setErrors(checkDraft(next, options));
        }}
        onSubmit={() => void submit()}
      />
    </Main>
  );
}

function Main({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <PageHeader section="items" title="Add item" />
      {children}
    </main>
  );
}
