'use client';

import type { CompanyId, MemberRole } from '@pilotbin/shared';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { readPublicEnv } from '../../../lib/env';
import { ROUTES } from '../../../lib/routes/app-routes';
import { companyHref } from '../../../lib/routes/company-href';
import { leaveCompany } from '../../members/api/members-client';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';
import { memberActionMessage } from '../../members/member-errors';

/**
 * A suspended (blocked) company (D-068 §6, decision 5): no workspace, a way to leave for
 * everyone, and member management (remove and revoke only) for managers.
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
  const router = useRouter();
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  let email: string | undefined;
  try {
    email = readPublicEnv().supportEmail;
  } catch {
    email = undefined;
  }
  const name = companyName ?? 'this company';

  return (
    <main className="mx-auto flex w-full max-w-[440px] flex-col gap-4">
      <h1 className="text-2xl leading-tight font-bold text-fg sm:text-3xl">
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
      {message ? <FormAlert tone="error">{message}</FormAlert> : null}
      {role === 'manager' ? (
        <a
          className="inline-flex min-h-12 w-full items-center justify-center rounded-control bg-primary px-4 py-3 font-semibold text-on-primary hover:bg-primary-hover"
          href={companyHref(companyId, 'members')}
        >
          Manage members
        </a>
      ) : null}
      <Button
        variant="secondary"
        onClick={() => {
          setMessage(null);
          setConfirm({
            title: `Leave ${name}?`,
            body: 'You lose access right away. A manager can invite you again.',
            confirmLabel: 'Leave company',
            busyLabel: 'Leaving…',
            run: async () => {
              try {
                await leaveCompany(companyId);
                router.replace(ROUTES.companies);
              } catch (error) {
                setMessage(memberActionMessage(error));
              }
            },
          });
        }}
      >
        Leave this company
      </Button>
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </main>
  );
}
