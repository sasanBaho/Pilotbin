'use client';

import type { UpdateCompanyResult } from '@pilotbin/shared';
import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { changesEntitlement } from '../../members/member-errors';
import { SETTINGS_MESSAGES, settingsSaveMessage } from '../settings-errors';
import { saveWithRebase, type Versioned } from '../settings-model';

type Notice = { tone: 'error' | 'success' | 'info'; text: string };

export interface SectionController<V, D> {
  /** What the form shows: the person's edits, or the live values while untouched. */
  draft: D;
  edit: (update: (draft: D) => D) => void;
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

/** A section card: heading, its own form and Save, its notices and its conflict choice. */
export function SectionFrame<V>({
  id,
  title,
  description,
  canWrite,
  controller,
  describe,
  onSubmit,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  canWrite: boolean;
  controller: Pick<
    SectionController<V, unknown>,
    'busy' | 'notice' | 'conflict' | 'takeTheirs' | 'saveMineAnyway'
  >;
  describe: (values: V) => string[];
  onSubmit: () => void;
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
    <section
      aria-labelledby={`${id}-heading`}
      className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4 sm:p-6"
    >
      <div className="flex flex-col gap-1">
        <h2 id={`${id}-heading`} className="text-xl font-bold text-fg">
          {title}
        </h2>
        {description ? <p className="text-fg-muted">{description}</p> : null}
      </div>
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event: SyntheticEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (canWrite) onSubmit();
        }}
      >
        {notice?.tone === 'error' ? (
          <FormAlert ref={alertRef} tone="error">
            {notice.text}
          </FormAlert>
        ) : null}
        <fieldset disabled={!canWrite || busy || conflict !== null} className="flex flex-col gap-4">
          <legend className="sr-only">{title}</legend>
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
        ) : canWrite ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <Button type="submit" className="sm:w-auto" busy={busy}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        ) : null}
        <p role="status" className="text-sm font-semibold text-fg">
          {notice !== null && notice.tone !== 'error' ? notice.text : ''}
        </p>
      </form>
    </section>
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
