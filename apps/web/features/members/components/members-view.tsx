'use client';

import {
  hasCapability,
  inviteEmailSchema,
  type CompanyId,
  type MemberDoc,
  type MemberRole,
  type UsageDoc,
} from '@pilotbin/shared';
import type { User } from 'firebase/auth';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type SyntheticEvent } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { TextField } from '../../../components/ui/text-field';
import { readPublicEnv } from '../../../lib/env';
import { formatShortDate } from '../../../lib/format/dates';
import { ROUTES } from '../../../lib/routes/app-routes';
import { useAuth } from '../../auth/auth-provider';
import { useActiveCompany } from '../../company/company-context';
import { useCompanyEntitlement, writesAllowed } from '../../company/entitlement-context';
import { useCompanyHeader } from '../../company/queries/use-company-name';
import { buildInviteLink } from '../../invite/pending-invite';
import {
  inviteMember,
  leaveCompany,
  removeMember,
  revokeInvite,
  updateMemberRole,
} from '../api/members-client';
import { COPY_MESSAGES, copyLink, manualCopyMessage, selectField } from '../copy-link';
import { changesEntitlement, MEMBER_MESSAGES, memberActionMessage } from '../member-errors';
import { useInvites, useUsage, type PendingInvite } from '../queries/use-invites';
import { useMembers } from '../queries/use-members';
import { ReauthCancelled, useRecentSignIn } from '../recent-sign-in';
import { ConfirmDialog, type ConfirmRequest } from './confirm-dialog';
import { PageHeader } from '../../../components/ui/page-header';
import { useReadOnlyText } from '../../company/entitlement-context';

const ROLE_LABEL = { manager: 'Manager', employee: 'Employee' } as const;
type Notice = { tone: 'error' | 'success'; text: string };

/** The origin invite links use: NEXT_PUBLIC_APP_URL when set, else this page (D-068 decision 6). */
function inviteOrigin(): string {
  try {
    return readPublicEnv().appUrl ?? window.location.origin;
  } catch {
    return window.location.origin;
  }
}

export const MEMBERS_MANAGERS_ONLY = 'Only managers can manage members.';

/**
 * /c/members/ (D-068, D-096): managers only. A manager sees the team with emails, invites,
 * revokes, changes roles, removes, and can leave. Anyone else gets a notice, and the team is
 * never read: the list below isn't mounted, and Security Rules let an employee read only their
 * own member document. A manager demoted on this page switches to the notice at once (the role
 * comes from their live member document). What a person may do is decided by the callables;
 * this page only offers it. In a read-only or blocked company, invites and role changes are off;
 * remove, revoke and leave stay on (D-067 decision 1).
 */
export function MembersView() {
  const auth = useAuth();
  const { role } = useActiveCompany();
  if (auth.status !== 'signed_in') return null;
  if (!hasCapability(role, 'view_members')) {
    return (
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <PageHeader section="members" title="Members" />
        <FormAlert tone="info">{MEMBERS_MANAGERS_ONLY}</FormAlert>
      </main>
    );
  }
  return <Members user={auth.user} />;
}

function Members({ user }: { user: User }) {
  const { companyId, role } = useActiveCompany();
  const router = useRouter();
  const header = useCompanyHeader(companyId);
  const companyName = header.name ?? 'this company';
  const formatDate = (ms: number) => formatShortDate(ms, header.timeZone);
  const { entitlement, refresh } = useCompanyEntitlement();
  const isManager = role === 'manager';
  const members = useMembers(companyId);
  const invites = useInvites(companyId, isManager);
  const usage = useUsage(companyId, isManager);
  const { run, dialog } = useRecentSignIn(user);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<HTMLDivElement>(null);
  const canWrite = writesAllowed(entitlement);

  useEffect(() => {
    if (notice?.tone === 'error') noticeRef.current?.focus();
  }, [notice]);

  const maxMembers =
    entitlement.state === 'ready' ? entitlement.value.plan?.limits['maxMembers'] : undefined;
  const limitReached =
    usage !== null &&
    maxMembers !== undefined &&
    usage.activeMemberCount + usage.pendingInviteCount >= maxMembers;

  /** Runs an action; failures become a message, a cancelled re-authentication becomes nothing. */
  async function act(action: () => Promise<void>, email?: string): Promise<void> {
    setNotice(null);
    try {
      await action();
    } catch (error) {
      if (error instanceof ReauthCancelled) return;
      if (changesEntitlement(error)) refresh();
      setNotice({ tone: 'error', text: memberActionMessage(error, email) });
    }
  }

  const active = members.state === 'ready' ? members.active : [];
  const managers = active.filter((m) => m.role === 'manager').length;
  const self = active.find((m) => m.uid === user.uid);
  const onlyManager = self?.role === 'manager' && managers <= 1;

  function askRoleChange(member: MemberDoc) {
    const next: MemberRole = member.role === 'manager' ? 'employee' : 'manager';
    const isSelf = member.uid === user.uid;
    const who = isSelf ? 'yourself' : member.displayName;
    setConfirm({
      title: next === 'manager' ? `Make ${who} a manager?` : `Make ${who} an employee?`,
      body:
        next === 'manager'
          ? 'Managers can invite and remove members, change roles and edit company settings.'
          : `${isSelf ? "You'll" : 'They will'} lose manager access right away.`,
      confirmLabel: next === 'manager' ? 'Make manager' : 'Make employee',
      busyLabel: 'Saving…',
      run: () =>
        act(async () => {
          await run(() => updateMemberRole(companyId, member.uid, next));
          setNotice({
            tone: 'success',
            text: `${isSelf ? 'You are' : `${member.displayName} is`} now ${next === 'manager' ? 'a manager' : 'an employee'}.`,
          });
        }),
    });
  }

  function askRemove(member: MemberDoc) {
    setConfirm({
      title: `Remove ${member.displayName}?`,
      body: `They lose access to ${companyName} right away. Their past activity stays in the history.`,
      confirmLabel: 'Remove',
      busyLabel: 'Removing…',
      run: () =>
        act(async () => {
          await run(() => removeMember(companyId, member.uid));
          setNotice({ tone: 'success', text: `${member.displayName} was removed.` });
        }),
    });
  }

  function askLeave() {
    setConfirm({
      title: `Leave ${companyName}?`,
      body: 'You lose access right away. A manager can invite you again.',
      confirmLabel: 'Leave company',
      busyLabel: 'Leaving…',
      run: () =>
        act(async () => {
          await leaveCompany(companyId);
          router.replace(ROUTES.companies);
        }),
    });
  }

  function askRevoke(pending: PendingInvite, expired: boolean) {
    setConfirm({
      title: expired
        ? `Remove the expired invite for ${pending.invite.email}?`
        : `Revoke the invite for ${pending.invite.email}?`,
      body: expired ? 'It no longer works anyway.' : 'The link stops working.',
      confirmLabel: expired ? 'Remove invite' : 'Revoke invite',
      busyLabel: 'Revoking…',
      run: () =>
        act(async () => {
          const { revoked } = await revokeInvite(companyId, pending.inviteId);
          setNotice({
            tone: 'success',
            text: revoked ? 'Invite revoked.' : 'That invite was already used or cancelled.',
          });
        }),
    });
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8">
      <PageHeader section="members" title="Members" />
      {notice ? (
        <FormAlert ref={noticeRef} tone={notice.tone}>
          {notice.text}
        </FormAlert>
      ) : null}

      {isManager ? (
        <InviteSection
          companyId={companyId}
          canWrite={canWrite}
          limitReached={limitReached}
          usage={usage}
          maxMembers={maxMembers}
          run={run}
          onEntitlementChange={refresh}
        />
      ) : null}

      {isManager && invites.state === 'ready' && invites.invites.length > 0 ? (
        <section aria-labelledby="pending-heading" className="flex flex-col gap-3">
          <h2 id="pending-heading" className="text-xl font-bold text-fg">
            Pending invites
          </h2>
          <ul className="flex flex-col gap-2">
            {invites.invites.map((pending) => {
              const expired = pending.invite.expiresAt.toMillis() <= Date.now();
              return (
                <li
                  key={pending.inviteId}
                  className="flex flex-col gap-3 rounded-control border border-border bg-surface p-4 sm:flex-row sm:items-center"
                >
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-semibold text-fg">{pending.invite.email}</span>
                    <span className="text-sm text-fg-muted">
                      {ROLE_LABEL[pending.invite.role]} ·{' '}
                      {expired
                        ? 'Expired'
                        : `Expires ${formatDate(pending.invite.expiresAt.toMillis())}`}
                    </span>
                  </div>
                  <Button
                    variant="secondary"
                    className="sm:w-auto"
                    onClick={() => {
                      askRevoke(pending, expired);
                    }}
                  >
                    {expired ? 'Remove' : 'Revoke'}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="team-heading" className="flex flex-col gap-3">
        <h2 id="team-heading" className="text-xl font-bold text-fg">
          Team
        </h2>
        {isManager && !canWrite ? (
          <p className="text-fg-muted">
            Role changes are off while changes are turned off. You can still remove members.
          </p>
        ) : null}
        {members.state === 'loading' ? (
          <p role="status" className="text-fg-muted">
            Loading members…
          </p>
        ) : null}
        {members.state === 'error' ? (
          <FormAlert tone="error">{MEMBER_MESSAGES.retry}</FormAlert>
        ) : null}
        {members.state === 'ready' ? (
          <ul className="flex flex-col gap-2">
            {members.active.map((member) => {
              const isSelf = member.uid === user.uid;
              return (
                <li
                  key={member.uid}
                  className="flex flex-col gap-3 rounded-control border border-border bg-surface p-4"
                >
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="grid size-10 flex-none place-items-center rounded-control bg-tint font-bold text-tint-fg"
                    >
                      {member.displayName.slice(0, 1).toUpperCase()}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-semibold text-fg">
                        {member.displayName}
                        {isSelf ? <span className="font-normal text-fg-muted"> (you)</span> : null}
                      </span>
                      {isManager ? (
                        <span className="truncate text-sm text-fg-muted">{member.email}</span>
                      ) : null}
                    </span>
                    <span className="flex-none rounded-control bg-surface-sunken px-2 py-1 text-sm font-semibold text-fg">
                      {ROLE_LABEL[member.role]}
                    </span>
                  </div>
                  <MemberActions
                    isManager={isManager}
                    isSelf={isSelf}
                    member={member}
                    canWrite={canWrite}
                    onlyManager={onlyManager}
                    onRoleChange={askRoleChange}
                    onRemove={askRemove}
                    onLeave={askLeave}
                  />
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>

      {isManager && members.state === 'ready' && members.removed.length > 0 ? (
        <details className="rounded-control border border-border bg-surface p-4">
          <summary className="min-h-11 cursor-pointer content-center font-semibold text-fg">
            Former members ({members.removed.length})
          </summary>
          <ul className="mt-3 flex flex-col gap-2">
            {members.removed.map((member) => (
              <li key={member.uid} className="flex flex-col text-fg">
                <span className="font-semibold">{member.displayName}</span>
                <span className="text-sm text-fg-muted">
                  {member.email}
                  {member.removedAt ? ` · Removed ${formatDate(member.removedAt.toMillis())}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <ConfirmDialog
        request={confirm}
        onClose={() => {
          setConfirm(null);
        }}
      />
      {dialog}
    </main>
  );
}

function MemberActions({
  isManager,
  isSelf,
  member,
  canWrite,
  onlyManager,
  onRoleChange,
  onRemove,
  onLeave,
}: {
  isManager: boolean;
  isSelf: boolean;
  member: MemberDoc;
  canWrite: boolean;
  onlyManager: boolean;
  onRoleChange: (member: MemberDoc) => void;
  onRemove: (member: MemberDoc) => void;
  onLeave: () => void;
}) {
  const hintId = useId();
  const blockedBySoleManager = isSelf && onlyManager;
  // Nothing to offer on this row (an employee looking at someone else): no empty block.
  if (!isManager && !isSelf) return null;
  const roleButton =
    isManager && (!isSelf || member.role === 'manager') ? (
      <Button
        variant="secondary"
        className="sm:w-auto"
        disabled={!canWrite || blockedBySoleManager}
        aria-describedby={blockedBySoleManager ? hintId : undefined}
        onClick={() => {
          onRoleChange(member);
        }}
      >
        {member.role === 'manager' ? 'Make employee' : 'Make manager'}
      </Button>
    ) : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        {roleButton}
        {isManager && !isSelf ? (
          <Button
            variant="secondary"
            className="sm:w-auto"
            onClick={() => {
              onRemove(member);
            }}
          >
            Remove
          </Button>
        ) : null}
        {isSelf ? (
          <Button
            variant="secondary"
            className="sm:w-auto"
            disabled={blockedBySoleManager}
            aria-describedby={blockedBySoleManager ? hintId : undefined}
            onClick={onLeave}
          >
            Leave company
          </Button>
        ) : null}
      </div>
      {blockedBySoleManager ? (
        <p id={hintId} className="text-sm text-fg-muted">
          {MEMBER_MESSAGES.lastManager}
        </p>
      ) : null}
    </div>
  );
}

function InviteSection({
  companyId,
  canWrite,
  limitReached,
  usage,
  maxMembers,
  run,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  canWrite: boolean;
  limitReached: boolean;
  usage: UsageDoc | null;
  maxMembers: number | undefined;
  run: ReturnType<typeof useRecentSignIn>['run'];
  onEntitlementChange: () => void;
}) {
  const readOnly = useReadOnlyText();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<MemberRole>('employee');
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ email: string; link: string } | null>(null);
  const inFlight = useRef(false);
  const alertRef = useRef<HTMLDivElement>(null);
  const radioName = useId();

  useEffect(() => {
    if (message !== null) alertRef.current?.focus();
  }, [message]);

  async function onSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const parsed = inviteEmailSchema.safeParse(email);
    if (!parsed.success) {
      setFieldError('Enter an email address, like name@example.com.');
      return;
    }
    setFieldError(undefined);
    setMessage(null);
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await run(() => inviteMember(companyId, parsed.data, role));
      // The token lives only in this component's state, for the panel below (D-068).
      setCreated({
        email: parsed.data,
        link: buildInviteLink(inviteOrigin(), {
          companyId,
          inviteId: result.inviteId,
          token: result.token,
        }),
      });
      setEmail('');
      setRole('employee');
    } catch (error) {
      if (!(error instanceof ReauthCancelled)) {
        if (changesEntitlement(error)) onEntitlementChange();
        setMessage(memberActionMessage(error, parsed.data));
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="invite-heading" className="flex flex-col gap-4">
      <h2 id="invite-heading" className="text-xl font-bold text-fg">
        Invite someone
      </h2>
      {usage !== null && maxMembers !== undefined ? (
        <p className="text-fg-muted">
          {usage.activeMemberCount + usage.pendingInviteCount} of {maxMembers} places used:{' '}
          {usage.activeMemberCount} {usage.activeMemberCount === 1 ? 'member' : 'members'},{' '}
          {usage.pendingInviteCount} pending {usage.pendingInviteCount === 1 ? 'invite' : 'invites'}
          .
        </p>
      ) : null}
      {created ? (
        <InviteLinkPanel
          email={created.email}
          link={created.link}
          onDone={() => {
            setCreated(null);
          }}
        />
      ) : (
        <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
          {!canWrite ? (
            <FormAlert tone="warning">{readOnly('changes')}</FormAlert>
          ) : limitReached ? (
            <FormAlert tone="warning">{MEMBER_MESSAGES.limit}</FormAlert>
          ) : null}
          {message ? (
            <FormAlert ref={alertRef} tone="error">
              {message}
            </FormAlert>
          ) : null}
          <TextField
            label="Email"
            type="email"
            autoComplete="off"
            value={email}
            readOnly={busy}
            disabled={!canWrite || limitReached}
            error={fieldError}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
          <fieldset className="flex flex-col gap-2" disabled={!canWrite || limitReached || busy}>
            <legend className="mb-1 text-sm font-semibold text-fg">Role</legend>
            {(['employee', 'manager'] as const).map((value) => (
              <label key={value} className="flex min-h-11 items-center gap-3 text-fg">
                <input
                  type="radio"
                  name={radioName}
                  value={value}
                  checked={role === value}
                  onChange={() => {
                    setRole(value);
                  }}
                  className="size-5 accent-primary"
                />
                {ROLE_LABEL[value]}
              </label>
            ))}
            {role === 'manager' ? (
              <p className="text-sm text-fg-muted">You may be asked to confirm your password.</p>
            ) : null}
          </fieldset>
          <Button
            type="submit"
            variant="attention"
            busy={busy}
            disabled={!canWrite || limitReached}
          >
            {busy ? 'Creating link…' : 'Create invite link'}
          </Button>
        </form>
      )}
    </section>
  );
}

/** The new invite's link, shown once (D-068 §4). Nothing here is stored anywhere. */
function InviteLinkPanel({
  email,
  link,
  onDone,
}: {
  email: string;
  link: string;
  onDone: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [status, setStatus] = useState('');
  const [confirmClose, setConfirmClose] = useState(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  async function copy() {
    const outcome = await copyLink(link, fieldRef.current);
    if (outcome === 'manual') {
      // Nothing worked: leave the whole link selected, and say how to copy it on this device.
      if (fieldRef.current !== null) selectField(fieldRef.current);
      setStatus(manualCopyMessage());
      return;
    }
    // The copy command had to move focus to the field: bring it back to the button.
    copyRef.current?.focus();
    setCopied(true);
    setStatus(outcome === 'shared' ? COPY_MESSAGES.shared : COPY_MESSAGES.copied);
  }

  return (
    <div className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4">
      <h3 ref={headingRef} tabIndex={-1} className="text-lg font-bold text-fg outline-none">
        Invite link for {email}
      </h3>
      <p className="text-fg">
        Copy it now: this is the only time it&apos;s shown. Pilotbin doesn&apos;t send invite emails
        yet, so send the link to {email} yourself. If you lose it, create the invite again. That
        makes a new link and cancels this one.
      </p>
      <TextField
        ref={fieldRef}
        label="Invite link"
        readOnly
        value={link}
        onFocus={(event) => {
          event.currentTarget.select();
        }}
      />
      <Button ref={copyRef} onClick={() => void copy()}>
        Copy link
      </Button>
      <p role="status" className="text-sm font-semibold text-fg">
        {status}
      </p>
      {confirmClose ? (
        <>
          <FormAlert tone="warning">
            You haven&apos;t copied the link. If you close it now, you&apos;ll need to create the
            invite again.
          </FormAlert>
          <Button variant="secondary" onClick={onDone}>
            Close anyway
          </Button>
          <Button
            variant="link"
            onClick={() => {
              setConfirmClose(false);
            }}
          >
            Back to the link
          </Button>
        </>
      ) : (
        <Button
          variant="secondary"
          onClick={() => {
            if (copied) onDone();
            else setConfirmClose(true);
          }}
        >
          Done
        </Button>
      )}
    </div>
  );
}
