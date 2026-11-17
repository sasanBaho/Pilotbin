'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { companyNameSchema } from '@pilotbin/shared';
import type { User } from 'firebase/auth';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { TextField } from '../../../components/ui/text-field';
import { ROUTES } from '../../../lib/routes/app-routes';
import { COMPANY_HOME, companyHref } from '../../../lib/routes/company-href';
import { refreshUser, signOutUser } from '../../auth/api/auth-client';
import { createCompany, deviceTimeZone } from '../api/company-client';
import { clearPendingRequestId, pendingRequestId } from '../api/pending-request';
import { CREATE_COMPANY_MESSAGES, createCompanyFailure } from '../create-company-errors';

const formSchema = z.object({ name: companyNameSchema });
type FormInput = z.input<typeof formSchema>;
type FormOutput = z.output<typeof formSchema>;

export const LIMIT_TITLE = "You've reached the limit for new companies.";
export const PRIVATE_BETA_TITLE = 'Pilotbin is in private beta';
/** The marketing site's waitlist (D-169); the same page for every environment. */
export const WAITLIST_URL = 'https://www.pilotbin.com/#waitlist';

/**
 * Create-company form (D-035: name only). One requestId per company name, kept across retries
 * and reloads (pendingRequestId), so retrying the same company can never create a second one. A ref guards against
 * double submits that arrive before the button re-renders as disabled.
 */
export function CreateCompanyForm({ user, hasCompanies }: { user: User; hasCompanies: boolean }) {
  const router = useRouter();
  const inFlight = useRef(false);
  const alertRef = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [limitReached, setLimitReached] = useState(false);
  const [closed, setClosed] = useState(false);
  // Own flag, not RHF's isSubmitting: an ignored second submit would reset that one early.
  const [pending, setPending] = useState(false);
  const timeZone = deviceTimeZone();
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(formSchema),
    defaultValues: { name: '' },
  });

  useEffect(() => {
    if (message !== null) alertRef.current?.focus();
  }, [message]);

  const onSubmit = handleSubmit(async ({ name }) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setMessage(null);
    try {
      const { companyId } = await createCompany({
        name,
        timezone: timeZone,
        requestId: pendingRequestId(user.uid, name),
      });
      clearPendingRequestId(user.uid);
      router.replace(companyHref(companyId, COMPANY_HOME));
    } catch (error) {
      const failure = createCompanyFailure(error);
      switch (failure.kind) {
        case 'limit':
          setLimitReached(true);
          break;
        case 'closed':
          setClosed(true);
          break;
        case 'verify_email':
          // The token said "not verified": refresh it, then let the check-email screen take over.
          if (await refreshUser(user).catch(() => true)) {
            setMessage(CREATE_COMPANY_MESSAGES.retry);
          } else {
            router.replace(ROUTES.checkEmail);
          }
          break;
        case 'sign_in':
          await signOutUser().catch(() => undefined);
          router.replace(ROUTES.login);
          break;
        case 'message':
          setMessage(failure.text);
          break;
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  });

  if (closed) {
    return (
      <div className="flex flex-col gap-4">
        <FormAlert tone="info" title={PRIVATE_BETA_TITLE}>
          New companies are open to invited businesses for now. Join the waitlist and we&apos;ll
          email you when there&apos;s a place for you. If someone invited you to their company, open
          the link in their invitation instead.
        </FormAlert>
        <a
          className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-primary px-4 py-3 font-semibold text-on-primary hover:bg-primary-hover"
          href={WAITLIST_URL}
        >
          Join the waitlist
        </a>
        {hasCompanies ? (
          <a
            className="inline-flex min-h-11 items-center justify-center text-link underline underline-offset-2"
            href={ROUTES.companies}
          >
            Go to your companies
          </a>
        ) : null}
      </div>
    );
  }

  if (limitReached) {
    return (
      <div className="flex flex-col gap-4">
        <FormAlert tone="warning" title={LIMIT_TITLE}>
          Your plan includes one company. With Premium, a manager can create up to 3 companies on
          one subscription. You can still open the companies you belong to.
        </FormAlert>
        {hasCompanies ? (
          <a
            className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-primary px-4 py-3 font-semibold text-on-primary hover:bg-primary-hover"
            href={ROUTES.companies}
          >
            Go to your companies
          </a>
        ) : null}
      </div>
    );
  }

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      {message ? (
        <FormAlert ref={alertRef} tone="error">
          {message}
        </FormAlert>
      ) : null}
      <TextField
        label="Company name"
        hint="The name your team will see. You can change it later."
        autoComplete="organization"
        maxLength={120}
        readOnly={pending}
        error={errors.name?.message}
        {...register('name')}
      />
      <p className="text-sm text-fg-muted">Time zone: {timeZone} (from this device)</p>
      <Button type="submit" variant="add" busy={pending}>
        {pending ? 'Creating your company…' : 'Create company'}
      </Button>
    </form>
  );
}
