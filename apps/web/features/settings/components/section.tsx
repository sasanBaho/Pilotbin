'use client';

import type { UpdateCompanyResult } from '@pilotbin/shared';
import { Check } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { Icon } from '../../../components/ui/icons';
import { changesEntitlement } from '../../members/member-errors';
import { SETTINGS_MESSAGES, settingsSaveMessage } from '../settings-errors';
import { saveWithRebase, type Versioned } from '../settings-model';

type Notice = { tone: 'error' | 'success' | 'info'; text: string };

export interface SectionController<V, D> {
  /** What the form shows: the person's edits, or the live values while untouched. */
  draft: D;
  edit: (update: (draft: D) => D) => void;
  /** The person has edits not yet saved (D-158). */
  dirty: boolean;
  /** Drops the edits and follows the live values again (Undo, D-158). */
  discard: () => void;
  busy: boolean;
  notice: Notice | null;
  conflict: { theirs: V; mine: V } | null;
  save: (next: V) => Promise<void>;
  takeTheirs: () => void;
  saveMineAnyway: () => Promise<void>;
}

/**
 * One settings section's editing state (D-068 §5):
 * - **Untouched**, it follows the live company document.
 * - **First edit** records the base: the live version and this section's values at that moment.
 *   Later live changes don't move the base, and the save sends the base version (saveWithRebase).
 * - **After a save** the base becomes the new version with the saved values; once the live
 *   document reaches that version and nothing was edited since, the section follows it again.
 * - **A conflict** keeps the person's values until they choose.
 */
export function useSection<V, D, C>({
  live,
  toDraft,
  diff,
  send,
  readServer,
  onEntitlementChange,
}: {
  live: Versioned<V>;
  toDraft: (values: V) => D;
  diff: (from: V, to: V) => C | null;
  send: (expectedVersion: number, changes: C) => Promise<UpdateCompanyResult>;
  readServer: () => Promise<Versioned<V>>;
  onEntitlementChange: () => void;
}): SectionController<V, D> {
  const [base, setBase] = useState<Versioned<V> | null>(null);
  const [draft, setDraft] = useState<D | null>(null);
  const [settleAt, setSettleAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [conflict, setConflict] = useState<{ theirs: Versioned<V>; mine: V } | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    if (settleAt !== null && live.version >= settleAt) {
      setBase(null);
      setDraft(null);
      setSettleAt(null);
    }
  }, [live.version, settleAt]);

  const reset = () => {
    setBase(null);
    setDraft(null);
    setSettleAt(null);
    setConflict(null);
  };

  const edit = (update: (draft: D) => D) => {
    if (base === null) setBase(live);
    setDraft((current) => update(current ?? toDraft(live.values)));
    setSettleAt(null);
    if (notice?.tone !== 'error') setNotice(null);
  };

  async function run(next: V, from: Versioned<V>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const outcome = await saveWithRebase({ base: from, next, diff, send, readServer });
      if (outcome.kind === 'saved') {
        setBase({ version: outcome.version, values: next });
        setSettleAt(outcome.version);
        setConflict(null);
        setNotice({ tone: 'success', text: SETTINGS_MESSAGES.saved });
      } else if (outcome.kind === 'unchanged') {
        reset();
        setNotice({ tone: 'info', text: SETTINGS_MESSAGES.unchanged });
      } else {
        setConflict({ theirs: outcome.server, mine: next });
      }
    } catch (error) {
      if (changesEntitlement(error)) onEntitlementChange();
      setNotice({ tone: 'error', text: settingsSaveMessage(error) });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return {
    draft: draft ?? toDraft(live.values),
    edit,
    dirty: draft !== null && settleAt === null,
    discard: () => {
      reset();
      setNotice(null);
    },
    busy,
    notice,
    conflict: conflict === null ? null : { theirs: conflict.theirs.values, mine: conflict.mine },
    save: (next) => run(next, base ?? live),
    takeTheirs: () => {
      reset();
      setNotice(null);
    },
    saveMineAnyway: async () => {
      if (conflict === null) return;
      setBase(conflict.theirs);
      setDraft(toDraft(conflict.mine));
      await run(conflict.mine, conflict.theirs);
    },
  };
}

type PartController = Pick<
  SectionController<unknown, unknown>,
  'busy' | 'notice' | 'conflict' | 'dirty' | 'discard' | 'takeTheirs' | 'saveMineAnyway'
>;

/** One saved part of a card: its controller and what Save runs for it. */
export interface CardPart {
  controller: PartController;
  /** Checks the part's fields and saves it; runs only while the part has edits. */
  submit: () => void;
}

/**
 * Which cards hold unsaved edits (owner, 2026-11-16): each card reports itself, so the Settings
 * tabs can mark one with edits and Settings can ask before it's left. Null outside Settings.
 */
export const UnsavedContext = createContext<((cardId: string, dirty: boolean) => void) | null>(
  null,
);

/**
 * A settings card (D-158): heading, description, its fields, and one bar at the bottom with
 * "Unsaved changes", Undo and Save, or "All saved". A card may hold several parts, each saved by
 * its own callable with its own version (D-068 §5): Save saves every part with edits, and each
 * part shows its own error or conflict choice (`Part`). In a read-only company there is no bar.
 */
export function CardFrame({
  id,
  title,
  description,
  canWrite,
  parts,
  onDiscard,
  action,
  children,
}: {
  /** Another action in the bar, before Undo and Save (D-200: the Company card's "Create a company"). */
  action?: ReactNode;
  id: string;
  title: string;
  description?: ReactNode;
  canWrite: boolean;
  parts: CardPart[];
  /** Clears the card's own field errors on Undo. */
  onDiscard?: () => void;
  children: ReactNode;
}) {
  const busy = parts.some((part) => part.controller.busy);
  const dirty = parts.some((part) => part.controller.dirty);
  const report = useContext(UnsavedContext);
  useEffect(() => {
    report?.(id, dirty);
  }, [report, id, dirty]);
  useEffect(
    () => () => {
      report?.(id, false);
    },
    [report, id],
  );
  const conflict = parts.some((part) => part.controller.conflict !== null);
  // The parts the latest Save sent: the line speaks for them only, never for an earlier save of
  // another part (whose "Saved." would otherwise show while this one runs or waits for a choice).
  const [sent, setSent] = useState<number[]>([]);
  // A save outranks "No changes to save." from a part whose edit came to nothing.
  const notices = sent.map((index) => parts[index]?.controller.notice);
  const said = conflict
    ? ''
    : (notices.find((notice) => notice?.tone === 'success')?.text ??
      notices.find((notice) => notice?.tone === 'info')?.text ??
      '');
  return (
    <section
      id={`settings-${id}`}
      aria-labelledby={`${id}-heading`}
      className="scroll-mt-6 rounded-card border border-border bg-surface"
    >
      <div className="flex flex-col gap-1 px-4.5 pt-5 pb-1.5 sm:px-6 sm:pt-6">
        <h2 id={`${id}-heading`} className="text-xl font-extrabold text-fg">
          {title}
        </h2>
        {description ? <p className="text-fg-muted">{description}</p> : null}
      </div>
      <form
        noValidate
        className="flex flex-col"
        onSubmit={(event: SyntheticEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (!canWrite) return;
          setSent(parts.flatMap((part, index) => (part.controller.dirty ? [index] : [])));
          for (const part of parts) if (part.controller.dirty) part.submit();
        }}
      >
        {children}
        {canWrite ? (
          <div
            className={`flex flex-wrap items-center justify-between gap-3 rounded-b-card border-t border-border px-4.5 py-3 sm:px-6 ${
              dirty && !conflict ? 'bg-attention-tint/40' : ''
            }`}
          >
            <p role="status" className="flex items-center gap-2 text-sm font-bold text-fg">
              {busy ? (
                SETTINGS_MESSAGES.saving
              ) : dirty && !conflict ? (
                <>
                  <span aria-hidden="true" className="size-2 flex-none rounded-full bg-attention" />
                  {SETTINGS_MESSAGES.unsaved}
                </>
              ) : said !== '' || conflict ? (
                said
              ) : (
                <span className="flex items-center gap-1.5 font-normal text-fg-muted">
                  <Icon icon={Check} className="size-4 text-success-fg" strokeWidth={2.6} />
                  {SETTINGS_MESSAGES.allSaved}
                </span>
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {action}
              {dirty && !busy && !conflict ? (
                <button
                  type="button"
                  onClick={() => {
                    for (const part of parts) if (part.controller.dirty) part.controller.discard();
                    onDiscard?.();
                  }}
                  className="inline-flex min-h-11 items-center rounded-full px-4 text-sm font-bold text-fg hover:bg-surface-sunken"
                >
                  Undo
                </button>
              ) : null}
              <Button
                type="submit"
                className="w-auto px-6"
                busy={busy}
                disabled={!dirty || conflict}
              >
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        ) : null}
      </form>
    </section>
  );
}

/**
 * One part's fields (D-158): off while it saves, while the company is read-only, and while its
 * conflict waits for a choice; then its own error (focused) and its conflict choice.
 */
export function Part<V>({
  legend,
  canWrite,
  controller,
  describe,
  className = '',
  children,
}: {
  legend: string;
  canWrite: boolean;
  controller: Pick<
    SectionController<V, unknown>,
    'busy' | 'notice' | 'conflict' | 'takeTheirs' | 'saveMineAnyway'
  >;
  describe: (values: V) => string[];
  className?: string;
  children: ReactNode;
}) {
  const alertRef = useRef<HTMLDivElement>(null);
  const conflictRef = useRef<HTMLHeadingElement>(null);
  const { busy, notice, conflict } = controller;

  useEffect(() => {
    if (notice?.tone === 'error') alertRef.current?.focus();
  }, [notice]);
  useEffect(() => {
    if (conflict !== null) conflictRef.current?.focus();
  }, [conflict]);

  return (
    <div className={`flex flex-col gap-4 px-4.5 py-4 sm:px-6 ${className}`}>
      {notice?.tone === 'error' ? (
        <FormAlert ref={alertRef} tone="error">
          {notice.text}
        </FormAlert>
      ) : null}
      <fieldset disabled={!canWrite || busy || conflict !== null} className="flex flex-col gap-4">
        <legend className="sr-only">{legend}</legend>
        {children}
      </fieldset>
      {conflict !== null ? (
        <div className="flex flex-col gap-3 rounded-control border-l-4 border-warning-fg bg-warning-bg p-4 text-warning-fg">
          <h3 ref={conflictRef} tabIndex={-1} className="font-semibold outline-none">
            {SETTINGS_MESSAGES.conflict}
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Version heading="Their version" lines={describe(conflict.theirs)} />
            <Version heading="Your version" lines={describe(conflict.mine)} />
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button variant="secondary" className="sm:w-auto" onClick={controller.takeTheirs}>
              Use their version
            </Button>
            <Button
              className="sm:w-auto"
              busy={busy}
              onClick={() => void controller.saveMineAnyway()}
            >
              {busy ? 'Saving…' : 'Save mine anyway'}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Version({ heading, lines }: { heading: string; lines: string[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-control bg-surface p-3 text-fg">
      <h4 className="text-sm font-semibold text-fg-muted">{heading}</h4>
      <ul className="flex flex-col gap-0.5">
        {lines.map((line) => (
          <li key={line} className="break-words">
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}
