'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, type ReactNode } from 'react';

import { focusHeading } from '../../../lib/focus/quiet-focus';
import { companyHref } from '../../../lib/routes/company-href';
import { useActiveCompany } from '../../company/company-context';
import { stepNumberOf, stepTitleOf, type ImportStepKey } from '../import-steps';
import { IMPORT_TEXT } from '../import-text';

/**
 * One step of an import (D-159 §4): "Import · stock.xlsx", "Step 3 of 5 · Columns" with a thin
 * bar, and the step's heading, which takes focus whenever the step changes. Before the commit, a
 * visible Cancel import (owner, 6a review; was a "⋯" menu with this one action) opens the confirm
 * sheet; when the company can't write it is off, with why under it.
 */
export function StepFrame({
  step,
  heading,
  fileName,
  onCancel,
  cancelOffReason,
  children,
}: {
  step: ImportStepKey | null;
  heading: string;
  fileName?: string | undefined;
  onCancel?: (() => void) | undefined;
  cancelOffReason?: string | null | undefined;
  children: ReactNode;
}) {
  const { companyId } = useActiveCompany();
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Focus moves to the heading every time; its ring shows only after keyboard use.
    if (ref.current !== null) focusHeading(ref.current);
  }, [heading]);
  const number = step === null ? null : stepNumberOf(step);
  const reasonId = useId();
  const cancelOff = cancelOffReason !== null && cancelOffReason !== undefined;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="min-w-0 truncate text-sm font-semibold text-fg-muted">
            <Link
              href={companyHref(companyId, 'imports')}
              className="text-link underline underline-offset-2"
            >
              {IMPORT_TEXT.title}
            </Link>
            {fileName === undefined ? '' : ` · ${fileName}`}
          </p>
          <h1
            ref={ref}
            tabIndex={-1}
            className="text-3xl leading-tight font-extrabold tracking-tight text-fg outline-none sm:text-4xl"
          >
            {heading}
          </h1>
        </div>
        {onCancel === undefined ? null : (
          <button
            type="button"
            onClick={onCancel}
            disabled={cancelOff}
            aria-describedby={cancelOff ? reasonId : undefined}
            className="min-h-11 flex-none font-semibold text-link underline underline-offset-2 disabled:cursor-not-allowed disabled:text-disabled-fg disabled:no-underline"
          >
            {IMPORT_TEXT.cancel.action}
          </button>
        )}
      </div>
      {onCancel !== undefined && cancelOff ? (
        <p id={reasonId} className="-mt-3 text-right text-sm text-fg-muted">
          {cancelOffReason}
        </p>
      ) : null}
      {number === null || step === null ? null : (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-bold text-fg">
            {IMPORT_TEXT.stepOf(number, stepTitleOf(step) ?? '')}
          </p>
          <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-border">
            <div
              className="h-full rounded-full bg-attention"
              style={{ width: `${String(number * 20)}%` }}
            />
          </div>
        </div>
      )}
      {children}
    </main>
  );
}
