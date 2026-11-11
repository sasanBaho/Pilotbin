'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useRef, useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { deactivateCompany, reactivateCompany } from '../../company/api/lifecycle-client';
import { LIFECYCLE_MESSAGES, lifecycleErrorText } from '../../company/lifecycle-messages';
import { ConfirmDialog, type ConfirmRequest } from '../../members/components/confirm-dialog';

/**
 * Settings → "Deactivate company" (D-120), managers only: a plain confirm dialog naming the
 * company and what happens (no typed name, no recent sign-in: it is undone in two taps). While
 * deactivated, **Reactivate** instead. The result re-reads the access mode, so the banner and
 * every read-only notice follow; a refusal (suspended by Pilotbin) is said in words.
 */
export function LifecycleSection({
  companyId,
  name,
  deactivated,
  paid = false,
  onChanged,
}: {
  companyId: CompanyId;
  name: string;
  deactivated: boolean;
  /** The company pays through Stripe now (D-178): the dialog says billing goes on. */
  paid?: boolean;
  onChanged: () => void;
}) {
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);

  const done = (tone: 'success' | 'error', text: string) => {
    setNotice({ tone, text });
    setTimeout(() => noticeRef.current?.focus());
  };

  async function reactivate() {
    setBusy(true);
    setNotice(null);
    try {
      await reactivateCompany(companyId);
      onChanged();
      done('success', LIFECYCLE_MESSAGES.reactivated(name));
    } catch (error) {
      done('error', lifecycleErrorText(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      id="settings-status"
      aria-labelledby="settings-lifecycle"
      className="flex scroll-mt-6 flex-col gap-3 rounded-card border border-border bg-surface px-4.5 py-5 sm:px-6 sm:py-6"
    >
      {/* One heading in both states (D-158); the line says which. */}
      <h2 id="settings-lifecycle" className="text-xl font-extrabold text-fg">
        Company status
      </h2>
      <p className="text-fg-muted">
        {deactivated
          ? `${name} is deactivated. Everyone can view it; nobody can make changes. Reactivate it to use it again.`
          : `Deactivating makes ${name} read-only for everyone and takes it off the company list. Nothing is deleted; any manager can reactivate it.`}
      </p>
      {notice !== null ? (
        <FormAlert ref={noticeRef} tone={notice.tone}>
          {notice.text}
        </FormAlert>
      ) : null}
      {deactivated ? (
        <Button className="sm:w-auto sm:self-start" busy={busy} onClick={() => void reactivate()}>
          {LIFECYCLE_MESSAGES.reactivate}
        </Button>
      ) : (
        <Button
          variant="secondary"
          className="border-attention-tint-fg text-attention-tint-fg sm:w-auto sm:self-start"
          onClick={() => {
            setNotice(null);
            setConfirm({
              title: LIFECYCLE_MESSAGES.confirmTitle(name),
              body: paid
                ? `${LIFECYCLE_MESSAGES.confirmBody} ${LIFECYCLE_MESSAGES.paidNote}`
                : LIFECYCLE_MESSAGES.confirmBody,
              confirmLabel: 'Deactivate',
              busyLabel: 'Deactivating…',
              run: async () => {
                try {
                  await deactivateCompany(companyId);
                  onChanged();
                  done('success', LIFECYCLE_MESSAGES.deactivated(name));
                } catch (error) {
                  done('error', lifecycleErrorText(error));
                }
              },
            });
          }}
        >
          {LIFECYCLE_MESSAGES.deactivate}
        </Button>
      )}
      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
    </section>
  );
}
