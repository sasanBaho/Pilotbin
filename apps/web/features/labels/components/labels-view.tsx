'use client';

import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { TextField } from '../../../components/ui/text-field';
import { track } from '../../../lib/analytics/analytics';
import { companyHref } from '../../../lib/routes/company-href';
import { saveFile } from '../../../lib/save-file';
import { useActiveCompany } from '../../company/company-context';
import { useReferenceNames } from '../../items/queries/reference-names';
import { isItemId, scanOrigin } from '../../scan/item-link';
import { LABEL_FORMATS, type LabelFormatId } from '../label-formats';
import { buildLabelsPdf, labelsFileName } from '../label-pdf';
import { LABELS_MESSAGES as M } from '../labels-messages';
import { useLabelItems } from '../queries/use-label-items';
import { ItemChecklist, type ChecklistFilter } from './item-checklist';

type Status =
  | { kind: 'idle' }
  | { kind: 'making'; done: number; total: number }
  | { kind: 'saved'; fileName: string }
  | { kind: 'error'; text: string };

/** "Start at label": a whole number from 1 to the sheet's 30, or null. */
export function readStartAt(value: string): number | null {
  if (!/^\d{1,2}$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return n >= 1 && n <= 30 ? n : null;
}

/**
 * /c/items/labels/ (D-179 §5), managers: QR labels for every active item, chosen items, or the
 * one item the page was opened for (`?item=…`), as a PDF made here in the browser. Printing is
 * a read, so it works in a read-only company too.
 */
export function LabelsView() {
  const { companyId, role } = useActiveCompany();
  const isManager = role === 'manager';
  const preselected = useSearchParams().get('item');
  const { result, retry } = useLabelItems(companyId, isManager);
  const names = useReferenceNames(companyId);
  const [mode, setMode] = useState<'all' | 'chosen'>(isItemId(preselected) ? 'chosen' : 'all');
  const [chosen, setChosen] = useState<Set<string>>(
    () => new Set(isItemId(preselected) ? [preselected] : []),
  );
  const [filter, setFilter] = useState<ChecklistFilter>({ search: '', categoryId: '' });
  const [formatId, setFormatId] = useState<LabelFormatId>('avery5160');
  const [startAt, setStartAt] = useState('1');
  const [startError, setStartError] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const abort = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );

  const categories = useMemo(
    () =>
      names.state === 'ready'
        ? Object.entries(names.names.category)
            .filter(([, entry]) => entry.status === 'active')
            .map(([id, entry]) => ({ id, name: entry.name }))
            .sort((a, b) => a.name.localeCompare(b.name))
        : [],
    [names],
  );

  const back = (
    <Link
      href={companyHref(companyId, 'items')}
      className="inline-flex min-h-11 items-center gap-1 self-start rounded-full border border-border bg-surface pr-4 pl-2 font-bold text-fg hover:bg-surface-sunken"
    >
      <Icon icon={ChevronLeft} strokeWidth={2.4} />
      {M.back}
    </Link>
  );
  const heading = (
    <h1 className="text-3xl leading-tight font-extrabold tracking-tight text-fg sm:text-4xl">
      {M.title}
    </h1>
  );

  if (!isManager) {
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        {back}
        {heading}
        <p className="text-fg">{M.managersOnly}</p>
      </main>
    );
  }

  async function make() {
    if (result.state !== 'ready') return;
    const format = LABEL_FORMATS[formatId];
    const start = format.id === 'avery5160' ? readStartAt(startAt) : 1;
    setStartError(start === null ? M.startAtError : undefined);
    const items =
      mode === 'all' ? result.items : result.items.filter((item) => chosen.has(item.id));
    if (start === null) return;
    if (items.length === 0) {
      setStatus({ kind: 'error', text: M.noneChosen });
      return;
    }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setStatus({ kind: 'making', done: 0, total: items.length });
    try {
      const pdf = await buildLabelsPdf(items, {
        format,
        origin: scanOrigin(),
        startAt: start,
        signal: controller.signal,
        onProgress: (done, total) => {
          setStatus({ kind: 'making', done, total });
        },
      });
      const fileName = labelsFileName(new Date());
      saveFile(new Blob([pdf as BlobPart], { type: 'application/pdf' }), fileName);
      track('labels_printed', { label_count: items.length });
      setStatus({ kind: 'saved', fileName });
    } catch {
      if (!controller.signal.aborted) setStatus({ kind: 'error', text: M.failed });
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 pb-24 lg:pb-0">
      {back}
      {heading}
      <p className="text-fg">{M.intro}</p>
      {/* Not a live region: it's guidance for the page, not news. */}
      <p className="rounded-control border-l-4 border-border-strong bg-surface px-4 py-3 font-semibold text-fg">
        {M.printTip}
      </p>

      {result.state === 'loading' ? (
        <p role="status" className="text-fg-muted">
          {M.loading(result.loaded)}
        </p>
      ) : result.state === 'error' ? (
        <div className="flex flex-col gap-3">
          <FormAlert tone="error">{M.loadFailed}</FormAlert>
          <Button variant="secondary" className="sm:w-auto" onClick={retry}>
            {M.tryAgain}
          </Button>
        </div>
      ) : result.items.length === 0 ? (
        <p className="text-fg">{M.noItems}</p>
      ) : (
        <form
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void make();
          }}
        >
          {result.capped ? <p className="text-fg-muted">{M.capped(result.items.length)}</p> : null}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-lg font-bold text-fg">{M.whichItems}</legend>
            <Choice
              name="mode"
              checked={mode === 'all'}
              onSelect={() => {
                setMode('all');
              }}
            >
              {M.all(result.items.length)}
            </Choice>
            <Choice
              name="mode"
              checked={mode === 'chosen'}
              onSelect={() => {
                setMode('chosen');
              }}
            >
              {M.chosen}
            </Choice>
          </fieldset>
          {mode === 'chosen' ? (
            <ItemChecklist
              items={result.items}
              categories={categories}
              filter={filter}
              onFilter={setFilter}
              chosen={chosen}
              onChosen={setChosen}
            />
          ) : null}

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-lg font-bold text-fg">{M.format}</legend>
            <Choice
              name="format"
              checked={formatId === 'avery5160'}
              onSelect={() => {
                setFormatId('avery5160');
              }}
            >
              {M.sheet}
            </Choice>
            <Choice
              name="format"
              checked={formatId === 'single2x1'}
              onSelect={() => {
                setFormatId('single2x1');
              }}
            >
              {M.single}
            </Choice>
          </fieldset>
          {formatId === 'avery5160' ? (
            <div className="max-w-xs">
              <TextField
                label={M.startAt}
                hint={M.startAtHint}
                inputMode="numeric"
                value={startAt}
                error={startError}
                onChange={(event) => {
                  setStartAt(event.target.value);
                }}
              />
            </div>
          ) : null}

          <p className="text-sm text-fg-muted">{M.latinOnly}</p>
          {status.kind === 'error' ? <FormAlert tone="error">{status.text}</FormAlert> : null}
          {status.kind === 'saved' ? (
            <FormAlert tone="success">{M.saved(status.fileName)}</FormAlert>
          ) : null}
          <div role="status" aria-live="polite" className="text-fg-muted">
            {status.kind === 'making' ? M.making(status.done, status.total) : null}
          </div>
          <Button type="submit" busy={status.kind === 'making'} className="sm:w-auto sm:self-start">
            {M.make}
          </Button>
        </form>
      )}
    </main>
  );
}

function Choice({
  name,
  checked,
  onSelect,
  children,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  children: string;
}) {
  return (
    <label className="flex min-h-12 items-center gap-3 rounded-control border border-control-border bg-surface px-4 py-2">
      <input
        type="radio"
        name={name}
        className="size-5 flex-none"
        checked={checked}
        onChange={onSelect}
      />
      <span className="text-fg">{children}</span>
    </label>
  );
}
