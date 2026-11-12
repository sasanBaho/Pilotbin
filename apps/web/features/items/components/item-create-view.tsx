'use client';

import type { CompanyId } from '@pilotbin/shared';
import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';

import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { newRequestId } from '../../../lib/ids';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { changesEntitlement } from '../../members/member-errors';
import { createItem } from '../api/items-client';
import { duplicateDraft, leftOutText, type LeftOut } from '../duplicate';
import {
  canDo,
  EMPLOYEE_SWITCH_MESSAGES,
  switchesKnown,
  turnedOffMeanwhile,
  useLatest,
} from '../../company/employee-access';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { itemSaveMessage } from '../item-errors';
import {
  blankHidden,
  checkDraft,
  emptyDraft,
  filledKeys,
  hasErrors,
  hiddenFields,
  toCreateItem,
  unitLabelOf,
  type ItemDraft,
  type ItemErrors,
} from '../item-form';
import { useDuplicateSource } from '../queries/use-duplicate-source';
import { useRemovedFields } from '../queries/use-removed-fields';
import { useItemFormData } from '../queries/use-item-form-data';
import { useReferenceNames } from '../queries/reference-names';
import type { EncodedPhoto } from '../photos/encode-photo';
import { photoMessage, PHOTO_MESSAGES } from '../photos/photo-messages';
import { newUploadSession, type UploadSession } from '../photos/upload-photo';
import { phaseText, usePhotoUpload } from '../photos/use-photo-upload';
import { ItemForm } from './item-form';
import { PhotoChooser, type ChosenPhoto } from './photo-chooser';
import { useReadOnlyText } from '../../company/entitlement-context';
import { readOnlyText } from '../../company/read-only-text';

/** Under the title (D-130). */
export const CREATE_INTRO = 'Only the name and unit are needed. You can add the rest later.';

export const CREATE_MESSAGES = {
  readOnly: readOnlyText('trial', 'adding'),
  loadFailed: "We couldn't load the form. Check your connection and reload the page.",
  copyArchived: 'Only active items can be duplicated, so the form is empty.',
  copyMissing: "We couldn't open the item to copy, so the form is empty.",
  copyNothingSaved: 'Nothing is saved until you tap Add item.',
} as const;

/** The notice above a copy's form (D-098). */
export function copyNotice(name: string, leftOut: readonly LeftOut[]): string {
  const parts = leftOut.map(leftOutText);
  const last = parts.pop();
  const notCopied =
    last === undefined
      ? ''
      : ` Not copied: ${parts.length === 0 ? last : `${parts.join('; ')}; and ${last}`}.`;
  return `A copy of “${name}”, with no SKU, no photo and a starting quantity of 0. ${CREATE_MESSAGES.copyNothingSaved}${notCopied}`;
}

/**
 * /c/items/new/ (D-080), every member (D-077). One requestId per form: a double tap or a retry
 * after a lost reply finds the item the first save made (D-075). Managers also set the minimum
 * (employees with "Set the minimum", D-135), and only managers the unit cost (D-136). A saved
 * item opens on its own page.
 *
 * Duplicate (D-098): with `from=<itemId>`, the form opens pre-filled from that active item (see
 * duplicateDraft), focus on the name, and a notice saying what wasn't copied. Nothing is saved
 * until Add item, and the normal create rules apply.
 *
 * D-119: fields taken off here (×) stay off for this person and company on this device, and are
 * never sent; a copy shows what it copied even so. No item form asks for decimals (D-146): a new
 * item and a copy both take their unit's precision.
 *
 * An optional photo (D-094) is prepared when it is picked and sent after the item is saved. If
 * sending it fails, the item stays saved: "Item saved, photo failed, try again", with the same
 * photo kept for the retry, and a way to the item without it.
 */
export function ItemCreateView() {
  const readOnly = useReadOnlyText();
  const { companyId, role } = useActiveCompany();
  const { entitlement, refresh } = useCompanyEntitlement();
  const { data, addField } = useItemFormData(companyId);
  const names = useReferenceNames(companyId);
  const router = useRouter();
  const from = useSearchParams().get('from');
  // A manager's copy carries the unit cost (D-136); an employee's never reads it.
  const canSetCost = role === 'manager';
  const source = useDuplicateSource(companyId, from, canSetCost);
  const [copied, setCopied] = useState<{ name: string; leftOut: LeftOut[] } | null>(null);
  // The company's switches (D-135), live: a manager's change shows without a reload.
  const { switches, currency } = useCompanyHeader(companyId);
  const canAdd = canDo(role, 'create_items', switches);
  const allowedToAdd = useLatest(canAdd);
  const canSetLevels = canDo(role, 'configure_stock_levels', switches);
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  const [errors, setErrors] = useState<ItemErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestId] = useState(() => newRequestId());
  const saving = useRef(false);
  const [chosen, setChosen] = useState<ChosenPhoto>({ state: 'none' });
  /** The item was saved but its photo wasn't: the retry screen. */
  const [photoFailed, setPhotoFailed] = useState<{
    id: string;
    name: string;
    message: string;
  } | null>(null);
  const photos = usePhotoUpload(companyId);
  const removable = useRemovedFields(companyId);
  /** A copy's filled fields: shown even when this person removed them (D-119). */
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());

  // A copy: fill the form once, when the item, the form data and the names are in.
  useEffect(() => {
    if (draft !== null || source.state !== 'ready' || data.state !== 'ready') return;
    if (names.state === 'loading') return;
    const copy = duplicateDraft(source.item, {
      fields: data.fields,
      units: data.units,
      names: names.state === 'ready' ? names.names : null,
      taken: source.taken,
      canSetLevels,
      cost: source.cost,
    });
    setDraft(copy.draft);
    setKept(filledKeys(copy.draft));
    setCopied({ name: source.item.name, leftOut: copy.leftOut });
    // The form's first field is the name (after the photo tile's hidden file input, D-119).
    setTimeout(() => {
      document.querySelector<HTMLInputElement>('main form input:not([type="file"])')?.focus();
    });
  }, [draft, source, data, names, canSetLevels]);

  if (photoFailed !== null) {
    return (
      <Main>
        <PhotoFailed
          companyId={companyId}
          failed={photoFailed}
          prepared={chosen.state === 'ready' ? chosen : null}
          photos={photos}
          onDone={(id) => {
            router.replace(companyHref(companyId, 'item', { item: id }));
          }}
          onFailed={(message) => {
            setPhotoFailed({ ...photoFailed, message });
          }}
          onEntitlementChange={refresh}
        />
      </Main>
    );
  }
  if (!writesAllowed(entitlement)) {
    return (
      <Main>
        <FormAlert tone="warning">{readOnly('adding')}</FormAlert>
      </Main>
    );
  }
  // Not known yet for an employee (D-138): the loading line, never the "off" notice first.
  if (!switchesKnown(role, switches) && draft === null) {
    return (
      <Main>
        <p role="status" className="text-fg-muted">
          Loading the form…
        </p>
      </Main>
    );
  }
  // "Add items" off (D-135): no form, unless one is already being filled in; its Save then says
  // a manager turned this off (§8.2).
  if (!canAdd && draft === null) {
    return (
      <Main>
        <FormAlert tone="info">{EMPLOYEE_SWITCH_MESSAGES.askToAdd}</FormAlert>
      </Main>
    );
  }
  if (data.state === 'loading' || (draft === null && source.state === 'loading')) {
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
  const hidden = hiddenFields(removable.removed, kept, data.fields);
  // A removed field is never sent, nor checked (D-119).
  const current = blankHidden(draft ?? emptyDraft(data.units[0]), hidden);
  const options = { fields: data.fields, canSetLevels, canSetCost };

  async function pickPhoto(file: File) {
    await photos.exclusive(async () => {
      setChosen({ state: 'preparing' });
      try {
        setChosen({
          state: 'ready',
          encoded: await photos.encode(file),
          session: newUploadSession(),
        });
      } catch (error) {
        setChosen({ state: 'error', message: photoMessage(error) });
      }
    });
  }

  async function submit() {
    if (saving.current || chosen.state === 'preparing') return;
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
      if (chosen.state === 'ready') {
        const prepared = chosen;
        const sent = await photos.exclusive(async () => {
          try {
            await photos.upload(id, prepared.encoded, prepared.session);
            return true;
          } catch (error) {
            if (changesEntitlement(error)) refresh();
            setPhotoFailed({ id, name: current.name.trim(), message: photoMessage(error) });
            return false;
          }
        });
        if (sent !== true) return;
      }
      router.replace(companyHref(companyId, 'item', { item: id }));
    } catch (error) {
      if (changesEntitlement(error)) refresh();
      setFailure(
        turnedOffMeanwhile(error, allowedToAdd.current)
          ? EMPLOYEE_SWITCH_MESSAGES.justTurnedOff
          : itemSaveMessage(error, { sku: current.sku.trim(), unit: unitLabelOf(current.unit) }),
      );
      saving.current = false;
      setBusy(false);
    }
  }

  return (
    <Main>
      {copied !== null ? (
        <FormAlert tone="info">{copyNotice(copied.name, copied.leftOut)}</FormAlert>
      ) : null}
      {source.state === 'archived' || source.state === 'missing' ? (
        <FormAlert tone="info">
          {source.state === 'archived' ? CREATE_MESSAGES.copyArchived : CREATE_MESSAGES.copyMissing}
        </FormAlert>
      ) : null}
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
        // Managers only, as the server (manage_catalog, D-152).
        newReference={{
          canCreate: canDo(role, 'manage_catalog', switches),
          onEntitlementChange: refresh,
        }}
        addField={{
          read: addField,
          onEntitlementChange: refresh,
          // Managers, and employees while "Add custom fields" is on (D-131, D-135), live.
          canCreate: switchesKnown(role, switches)
            ? canDo(role, 'create_custom_fields', switches)
            : null,
          canRequire: canDo(role, 'manage_catalog', switches),
        }}
        removable={{ hidden, onRemove: removable.remove, onRestore: removable.restore }}
        cost={canSetCost && currency !== undefined ? { currency } : undefined}
        photo={
          <PhotoChooser
            chosen={chosen}
            status={phaseText(photos.phase)}
            disabled={busy || photos.busy}
            onPick={(file) => void pickPhoto(file)}
            onClear={() => {
              setChosen({ state: 'none' });
            }}
          />
        }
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

/** D-130: as the item page: "All items", then the title and what's needed. */
function Main({ children }: { children: React.ReactNode }) {
  const { companyId } = useActiveCompany();
  return (
    <main className="mx-auto flex w-full max-w-[920px] flex-col gap-5">
      <Link
        href={companyHref(companyId, 'items')}
        className="inline-flex min-h-11 items-center gap-1 self-start rounded-full border border-border bg-surface pr-4 pl-2 font-bold text-fg hover:bg-surface-sunken"
      >
        <Icon icon={ChevronLeft} strokeWidth={2.4} />
        All items
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-[28px] leading-tight font-extrabold tracking-tight text-fg sm:text-3xl">
          Add item
        </h1>
        <p className="text-fg-muted">{CREATE_INTRO}</p>
      </header>
      {children}
    </main>
  );
}

/** After the item was saved and its photo wasn't (owner, D-094). */
function PhotoFailed({
  companyId,
  failed,
  prepared,
  photos,
  onDone,
  onFailed,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  failed: { id: string; name: string; message: string };
  /** The chosen photo and its session: the retry reuses both (never a second photo). */
  prepared: { encoded: EncodedPhoto; session: UploadSession } | null;
  photos: ReturnType<typeof usePhotoUpload>;
  onDone: (id: string) => void;
  onFailed: (message: string) => void;
  onEntitlementChange: () => void;
}) {
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    alertRef.current?.focus();
  }, [failed.message]);

  async function retry() {
    if (prepared === null) return;
    await photos.exclusive(async () => {
      try {
        await photos.upload(failed.id, prepared.encoded, prepared.session);
        onDone(failed.id);
      } catch (error) {
        if (changesEntitlement(error)) onEntitlementChange();
        onFailed(photoMessage(error));
      }
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <FormAlert ref={alertRef} tone="error" title={PHOTO_MESSAGES.itemSavedPhotoFailed}>
        {failed.message}
      </FormAlert>
      <p className="text-fg">
        “{failed.name}” is saved. Try the photo again now, or add it later from the item’s page.
      </p>
      <p role="status" aria-live="polite" className="text-sm text-fg-muted empty:hidden">
        {phaseText(photos.phase)}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          className="sm:w-auto"
          busy={photos.busy}
          disabled={prepared === null}
          onClick={() => void retry()}
        >
          {photos.busy ? 'Trying again…' : 'Try again'}
        </Button>
        <Link
          href={companyHref(companyId, 'item', { item: failed.id })}
          className="inline-flex min-h-12 items-center justify-center rounded-full border border-border-strong bg-surface px-4 font-semibold text-fg hover:bg-surface-sunken sm:w-auto"
        >
          Open the item without a photo
        </Link>
      </div>
    </div>
  );
}
