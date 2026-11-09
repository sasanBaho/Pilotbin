'use client';

import type { AcceptInviteResult } from '@pilotbin/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type RefObject } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { PageFrame } from '../../../components/ui/page-frame';
import { ROUTES } from '../../../lib/routes/app-routes';
import { COMPANY_HOME, companyHref } from '../../../lib/routes/company-href';
import { refreshUser, signOutUser } from '../../auth/api/auth-client';
import { useAuth } from '../../auth/auth-provider';
import { TermsGate } from '../../auth/components/terms-gate';
import { LoadErrorScreen, LoadingScreen } from '../../company/components/access-screens';
import { acceptInvite } from '../api/invite-client';
import { acceptFailure, INVITE_MESSAGES } from '../invite-errors';
import {
  clearPendingInvite,
  parseInviteFragment,
  readPendingInvite,
  savePendingInvite,
  type InviteRef,
} from '../pending-invite';
import { inviteDestination } from '../redirects';

export const INVALID_TITLE = "This invite link can't be used";
export const INVALID_BODY =
  'It may have expired, been replaced by a newer link, been cancelled, or been used already. Ask the person who invited you to send a new link.';

const ROLE = { manager: 'a manager', employee: 'an employee' } as const;

const linkButton =
  'inline-flex min-h-12 w-full items-center justify-center rounded-full px-5 py-3 text-base font-bold';
const primaryLink = `${linkButton} bg-primary text-on-primary hover:bg-primary-hover`;
const secondaryLink = `${linkButton} border border-border-strong bg-surface text-fg hover:bg-surface-sunken`;

type Outcome =
  | { kind: 'idle' }
  | { kind: 'done'; result: AcceptInviteResult }
  | { kind: 'invalid' }
  | { kind: 'mismatch' };

/**
 * /invite/ (D-067, D-068). The token arrives only in the fragment, which browsers never send to a
 * server. On load the fragment is moved into the tab's pending-invite store and removed from the
 * address bar and this history entry, valid or not. A signed-out person is sent through sign-in
 * or sign-up and comes back here; a verified one accepts explicitly. Every unusable invite looks
 * the same, and the page never shows the invited address, the token, or the company before
 * acceptance (no preview, D-067 decision 7).
 */
export function InviteView() {
  const auth = useAuth();
  const router = useRouter();
  const [invite, setInvite] = useState<InviteRef | null | undefined>(undefined);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const headingRef = useRef<HTMLDivElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const take = () => {
      const { hash } = window.location;
      let found: InviteRef | null;
      if (hash === '') {
        found = readPendingInvite();
      } else {
        found = parseInviteFragment(hash);
        // The token leaves the address bar and this history entry at once, whatever it held.
        window.history.replaceState(null, '', ROUTES.invite);
        if (found === null) clearPendingInvite();
        else savePendingInvite(found);
      }
      setInvite(found);
      setOutcome({ kind: 'idle' });
      setMessage(null);
    };
    take();
    // Another link opened in this tab while already on /invite/ changes only the fragment: no
    // reload, so take it the same way (and strip it) instead of keeping the old invite.
    const onHashChange = () => {
      if (window.location.hash !== '') take();
    };
    window.addEventListener('hashchange', onHashChange);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  const destination = inviteDestination(auth);
  useEffect(() => {
    if (destination !== null) router.replace(destination);
  }, [destination, router]);

  useEffect(() => {
    if (outcome.kind !== 'idle') headingRef.current?.focus();
  }, [outcome]);
  useEffect(() => {
    if (message !== null) alertRef.current?.focus();
  }, [message]);

  if (auth.status === 'error') return <LoadErrorScreen />;
  if (invite === undefined || auth.status === 'loading' || destination !== null) {
    return <LoadingScreen label="Opening your invitation…" />;
  }
  if (invite === null || outcome.kind === 'invalid')
    return <InvalidScreen headingRef={headingRef} />;

  if (outcome.kind === 'done') {
    const { companyId, companyName, role, joined } = outcome.result;
    return (
      <PageFrame
        title={
          joined ? `You've joined ${companyName}` : `You're already a member of ${companyName}`
        }
      >
        <div ref={headingRef} tabIndex={-1} className="flex flex-col gap-4 outline-none">
          <p className="text-fg">
            {joined ? `You're ${ROLE[role]} of ${companyName}.` : 'Nothing has changed.'}
          </p>
          <a className={primaryLink} href={companyHref(companyId, COMPANY_HOME)}>
            Open {companyName}
          </a>
        </div>
      </PageFrame>
    );
  }

  if (auth.status === 'signed_out') {
    return (
      <PageFrame title="You've been invited to Pilotbin">
        <p className="text-fg">
          You&apos;ve been invited to join a company on Pilotbin. Create an account or sign in with
          the email address the invite was sent to.
        </p>
        <div className="flex flex-col gap-3">
          <a className={primaryLink} href={ROUTES.signup}>
            Create account
          </a>
          <a className={secondaryLink} href={ROUTES.login}>
            Sign in
          </a>
        </div>
      </PageFrame>
    );
  }

  const { user } = auth;
  const email = user.email ?? '';

  async function switchAccount() {
    // Keep the invite: the person signs in again with the invited address and comes back.
    await signOutUser({ keepPendingInvite: true }).catch(() => undefined);
    setOutcome({ kind: 'idle' });
    setMessage(null);
  }

  function notNow() {
    clearPendingInvite();
    router.replace(ROUTES.onboarding);
  }

  async function onAccept() {
    if (inFlight.current || invite === null || invite === undefined) return;
    inFlight.current = true;
    setPending(true);
    setMessage(null);
    try {
      const result = await acceptInvite(invite);
      clearPendingInvite();
      setOutcome({ kind: 'done', result });
    } catch (error) {
      const failure = acceptFailure(error);
      switch (failure.kind) {
        case 'invalid':
          clearPendingInvite();
          setOutcome({ kind: 'invalid' });
          break;
        case 'mismatch':
          setOutcome({ kind: 'mismatch' });
          break;
        case 'verify_email':
          // The token said "not verified": refresh it; if it is verified now, offer a retry.
          if (await refreshUser(user).catch(() => true)) setMessage(INVITE_MESSAGES.retry);
          else router.replace(ROUTES.checkEmail);
          break;
        case 'sign_in':
          await switchAccount();
          break;
        case 'message':
          setMessage(failure.text);
          break;
      }
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  // The invite stays pending in this tab while a verified user agrees to the Terms (D-171).
  if (outcome.kind === 'mismatch') {
    return (
      <TermsGate>
        <PageFrame title="This invite is for a different email address">
          <div ref={headingRef} tabIndex={-1} className="flex flex-col gap-4 outline-none">
            <p className="text-fg">
              You&apos;re signed in as <strong>{email}</strong>. Sign out, then sign in or create an
              account with the address the invite was sent to.
            </p>
            <Button onClick={() => void switchAccount()}>Sign out and switch account</Button>
            <Button variant="link" onClick={notNow}>
              Not now
            </Button>
          </div>
        </PageFrame>
      </TermsGate>
    );
  }

  return (
    <TermsGate>
      <PageFrame title="Join a company">
        {message ? (
          <FormAlert ref={alertRef} tone="error">
            {message}
          </FormAlert>
        ) : null}
        <p className="text-fg">
          You&apos;re signed in as <strong>{email}</strong>.
        </p>
        <Button busy={pending} onClick={() => void onAccept()}>
          {pending ? 'Joining…' : 'Accept invitation'}
        </Button>
        <Button variant="secondary" disabled={pending} onClick={() => void switchAccount()}>
          Use a different account
        </Button>
        <Button variant="link" disabled={pending} onClick={notNow}>
          Not now
        </Button>
      </PageFrame>
    </TermsGate>
  );
}

function InvalidScreen({ headingRef }: { headingRef: RefObject<HTMLDivElement | null> }) {
  return (
    <PageFrame title={INVALID_TITLE}>
      <div ref={headingRef} tabIndex={-1} className="flex flex-col gap-4 outline-none">
        <p className="text-fg">{INVALID_BODY}</p>
        <a className={primaryLink} href={ROUTES.onboarding}>
          Go to my companies
        </a>
      </div>
    </PageFrame>
  );
}

/**
 * On /login/ and /signup/: a reminder while an invite is pending (D-068). Read after mount, so
 * the static page and the first client render agree.
 */
export function PendingInviteHint() {
  const [pendingInvite, setPendingInvite] = useState(false);
  useEffect(() => {
    setPendingInvite(readPendingInvite() !== null);
  }, []);
  if (!pendingInvite) return null;
  return (
    <FormAlert tone="info">
      You&apos;re joining from an invite. Use the email address the invite was sent to.
    </FormAlert>
  );
}
