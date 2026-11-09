'use client';

import type { CompanyId, MemberRole } from '@pilotbin/shared';
import { useState } from 'react';

import { FormAlert } from '../../../components/ui/form-alert';
import { readPublicEnv } from '../../../lib/env';
import { ExportButton } from '../../exports/components/export-button';
import { EXPORT_TEXT } from '../../exports/export-text';
import { companyHref } from '../../../lib/routes/company-href';

/**
 * A suspended (blocked) company (D-068 §6, decision 5): no workspace, and member management
 * (remove and revoke only) and "Export to Excel" (D-173, U-006: the data can still leave) for
 * managers. Nobody leaves from here (D-102): employees don't leave a
 * company themselves, and a manager removes members from "Manage members". "Switch company" in
 * the header still leads anywhere else.
 */
export function BlockedScreen({
  companyId,
  companyName,
  role,
}: {
  companyId: CompanyId;
  companyName: string | null;
  role: MemberRole;
}) {
  let email: string | undefined;
  try {
    email = readPublicEnv().supportEmail;
  } catch {
    email = undefined;
  }
  const name = companyName ?? 'this company';
  const [saved, setSaved] = useState<string | null>(null);

  return (
    <main className="mx-auto flex w-full max-w-[440px] flex-col gap-4">
      <h1 className="text-2xl leading-tight font-extrabold tracking-tight text-fg sm:text-3xl">
        Access to {name} is suspended
      </h1>
      <p className="text-fg">
        Contact support to restore access.
        {email ? (
          <>
            {' '}
            Write to{' '}
            <a className="text-link underline underline-offset-2" href={`mailto:${email}`}>
              {email}
            </a>
            .
          </>
        ) : null}
      </p>
      {saved === null ? null : <FormAlert tone="success">{EXPORT_TEXT.saved(saved)}</FormAlert>}
      {role === 'manager' ? (
        <ExportButton
          companyId={companyId}
          label={EXPORT_TEXT.title}
          variant="primary"
          onSaved={setSaved}
        />
      ) : null}
      {role === 'manager' ? (
        <a
          className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-primary px-4 py-3 font-semibold text-on-primary hover:bg-primary-hover"
          href={companyHref(companyId, 'members')}
        >
          Manage members
        </a>
      ) : null}
    </main>
  );
}
