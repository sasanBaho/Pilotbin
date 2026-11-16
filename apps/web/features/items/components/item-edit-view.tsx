'use client';

import { formatQuantity } from '@pilotbin/shared';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { PageHeader } from '../../../components/ui/page-header';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { changesEntitlement } from '../../members/member-errors';
import { updateItem } from '../api/items-client';
import {
  canDo,
  EMPLOYEE_SWITCH_MESSAGES,
  switchesKnown,
  turnedOffMeanwhile,
  useLatest,
} from '../../company/employee-access';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { itemSaveMessage } from '../item-errors';
import { DEFAULT_PARAMS, listParamsQuery } from '../list-params';
import {
  checkDraft,
  draftFromItem,
  hasErrors,
  toItemChanges,
  unitLabelOf,
  type ItemDraft,
  type ItemErrors,
} from '../item-form';
import { useItemCost } from '../queries/use-item-cost';
import { useItemFormData } from '../queries/use-item-form-data';
import { useReferenceNames } from '../queries/reference-names';
import { ItemForm } from './item-form';
import { useReadOnlyText } from '../../company/entitlement-context';
import { readOnlyText } from '../../company/read-only-text';

export const EDIT_MESSAGES = {
  managersOnly: 'Only managers can edit items.',
  readOnly: readOnlyText('trial', 'editing'),
  missing: "This item doesn't exist, or you can't see it.",
  archived: 'This item is archived. Restore it before editing.',
  /** Managers: the Items list filtered to Archived, where it can be restored. */
  showArchived: 'Show archived items',
  loadFailed: "We couldn't load the item. Check your connection and reload the page.",
} as const;

/**
 * /c/items/edit/?item=… (D-080): managers, and employees while the company's "Edit item details"
 * is on (D-135 §3), live. An employee edits details only: the unit and decimals are shown, not
 * offered; the levels only with "Set low-stock levels" on; Add custom field only with "Add custom
 * fields" on. Managers also see the unit cost (D-136); clearing it removes the cost; employees
 * never see or send it. A save refused because a manager turned editing off meanwhile says so. Versioned: a save from a stale copy is refused
 * with a message to reopen it. Changing the unit after stock was recorded in it asks first
 * (FR-INV-09): quantities are not converted.
 */
export function ItemEditView() {
  const readOnly = useReadOnlyText();
  const { companyId, role } = useActiveCompany();
  const id = useSearchParams().get('item');
  const { entitlement, refresh } = useCompanyEntitlement();
  const { data, addField } = useItemFormData(companyId, id);
  const names = useReferenceNames(companyId);
  const router = useRouter();
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  const [errors, setErrors] = useState<ItemErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const saving = useRef(false);
  // The unit cost (D-136): managers only. Their form waits for it, so a save made before it
  // arrived can never clear it.
  const canSetCost = role === 'manager';
  const cost = useItemCost(companyId, id, canSetCost);
  const costMinor = cost.state === 'ready' ? cost.minor : null;
  const stored = useMemo(
    () =>
      data.state === 'ready' && data.item !== undefined
        ? draftFromItem(data.item, data.fields, costMinor)
        : null,
    [data, costMinor],
  );
  const itemPage = companyHref(companyId, 'item', { item: id ?? '' });
  const { switches, currency } = useCompanyHeader(companyId);
  const canEdit = canDo(role, 'edit_item_details', switches);
  const allowedToEdit = useLatest(canEdit);
  const isManager = role === 'manager';
  const canSetLevels = canDo(role, 'configure_stock_levels', switches);

  // Not known yet for an employee (D-138): the loading line, never "Only managers…" first.
  if (!switchesKnown(role, switches) && draft === null) {
    return (
      <Main
        notice={
          <p role="status" className="text-fg-muted">
            Loading the item…
          </p>
        }
      />
    );
  }
  // Off for employees (D-135): no form, unless one is already being filled in; its Save then
  // says a manager turned this off.
  if (!canEdit && draft === null)
    return <Main notice={<FormAlert tone="info">{EDIT_MESSAGES.managersOnly}</FormAlert>} />;
  if (!writesAllowed(entitlement))
    return <Main notice={<FormAlert tone="warning">{readOnly('editing')}</FormAlert>} />;
  if (data.state === 'loading' || (canSetCost && cost.state !== 'ready')) {
    return (
      <Main
        notice={
          <p role="status" className="text-fg-muted">
            Loading the item…
          </p>
        }
      />
    );
  }
  if (data.state === 'missing')
    return <Main notice={<FormAlert tone="info">{EDIT_MESSAGES.missing}</FormAlert>} />;
  if (data.state === 'error' || data.item === undefined || stored === null) {
    return <Main notice={<FormAlert tone="error">{EDIT_MESSAGES.loadFailed}</FormAlert>} />;
  }
  const item = data.item;
  if (item.status === 'archived')
    return (
      <Main notice={<FormAlert tone="info">{EDIT_MESSAGES.archived}</FormAlert>}>
        {isManager ? (
          <Link
            href={companyHref(
              companyId,
              'items',
              listParamsQuery({ ...DEFAULT_PARAMS, show: 'archived' }),
            )}
            className="inline-flex min-h-11 w-fit items-center rounded-full border border-border-strong bg-surface px-4 font-bold text-fg hover:bg-surface-sunken"
          >
            {EDIT_MESSAGES.showArchived}
          </Link>
        ) : null}
      </Main>
    );
  const current = draft ?? stored;
  const options = { fields: data.fields, canSetLevels, canSetCost, previous: stored };

  async function save(confirmUnitChange: boolean) {
    const changes = toItemChanges(
      current,
      stored ?? current,
      data.state === 'ready' ? data.fields : [],
      { canSetCost },
    );
    if (changes === null) {
      router.replace(itemPage);
      return;
    }
    saving.current = true;
    setBusy(true);
    setFailure(null);
    try {
      await updateItem(companyId, id ?? '', item.version, changes, confirmUnitChange);
      router.replace(itemPage);
    } catch (error) {
      saving.current = false;
      setBusy(false);
      if (callableErrorCode(error) === 'UNIT_CHANGE_NEEDS_CONFIRMATION') {
        const unit = unitLabelOf(current.unit);
        const quantity = formatQuantity(item.quantity, item.precision);
        setConfirm({
          title: `Change the unit to “${unit}”?`,
          body: `Stock has been recorded in ${item.unit}. Quantities won’t be converted: ${quantity} ${item.unit} will read ${quantity} ${unit}.`,
          confirmLabel: 'Change the unit',
          busyLabel: 'Saving…',
          run: () => save(true),
        });
        return;
      }
      if (changesEntitlement(error)) refresh();
      setFailure(
        turnedOffMeanwhile(error, allowedToEdit.current)
          ? EMPLOYEE_SWITCH_MESSAGES.justTurnedOff
          : itemSaveMessage(error, { sku: current.sku.trim(), unit: unitLabelOf(current.unit) }),
      );
    }
  }

  function submit() {
    if (saving.current) return;
    const found = checkDraft(current, options);
    setErrors(found);
    if (hasErrors(found)) {
      setTimeout(() => {
        document.querySelector<HTMLElement>('main [aria-invalid="true"]')?.focus();
      });
      return;
    }
    void save(false);
  }

  return (
    <Main>
      <ItemForm
        companyId={companyId}
        creating={false}
        units={data.units}
        fields={data.fields}
        names={names.state === 'ready' ? names.names : null}
        draft={current}
        previous={stored}
        errors={errors}
        canSetLevels={canSetLevels}
        unitLocked={!isManager}
        cost={canSetCost && currency !== undefined ? { currency } : undefined}
        busy={busy}
        failure={failure}
        submitLabel="Save changes"
        cancelHref={itemPage}
        // Managers only, as the server (manage_catalog, D-152).
        newReference={{
          canCreate: canDo(role, 'manage_catalog', switches),
          onEntitlementChange: refresh,
        }}
        addField={{
          read: addField,
          onEntitlementChange: refresh,
          canCreate: switchesKnown(role, switches)
            ? canDo(role, 'create_custom_fields', switches)
            : null,
          canRequire: canDo(role, 'manage_catalog', switches),
        }}
        onEdit={(patch) => {
          const next = { ...current, ...patch };
          setDraft(next);
          if (hasErrors(errors)) setErrors(checkDraft(next, options));
        }}
        onSubmit={submit}
      />
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </Main>
  );
}

function Main({ notice, children }: { notice?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5">
      <PageHeader section="items" title="Edit item" />
      {notice}
      {children}
    </main>
  );
}
