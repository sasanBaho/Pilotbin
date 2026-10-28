import type { GetEntitlementResult, InviteDoc, MemberDoc, UsageDoc } from '@pilotbin/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';
import { CompanyContext } from '../../company/company-context';
import { EntitlementContext, type EntitlementState } from '../../company/entitlement-context';

const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const NOW = Date.now();
const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN = 'Secr3t_' + 'k'.repeat(36);

const member = (uid: string, name: string, role: 'manager' | 'employee', status = 'active') =>
  ({
    uid,
    email: `${uid}@example.com`,
    displayName: name,
    role,
    status,
    joinedAt: ts(NOW),
    invitedBy: null,
    ...(status === 'removed' ? { removedAt: ts(NOW - 86_400_000), removedBy: 'alice' } : {}),
  }) as unknown as MemberDoc;

interface TestState {
  uid: string;
  members: unknown;
  invites: unknown;
  invitesEnabled: boolean[];
  /** Times the member list hook ran (it must never run for an employee, D-096). */
  membersReads: number;
  usage: unknown;
  replace: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn<() => void>>;
  api: Record<
    'inviteMember' | 'revokeInvite' | 'updateMemberRole' | 'removeMember' | 'leaveCompany',
    ReturnType<typeof vi.fn>
  >;
  appUrl: string | undefined;
}
const state: TestState = vi.hoisted(() => ({
  uid: 'alice',
  members: { state: 'loading' },
  invites: { state: 'off' },
  invitesEnabled: [],
  membersReads: 0,
  usage: null,
  replace: vi.fn(),
  refresh: vi.fn(),
  api: {
    inviteMember: vi.fn(),
    revokeInvite: vi.fn(),
    updateMemberRole: vi.fn(),
    removeMember: vi.fn(),
    leaveCompany: vi.fn(),
  },
  appUrl: undefined,
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: state.replace }) }));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({
    status: 'signed_in',
    emailVerified: true,
    user: { uid: state.uid, email: `${state.uid}@example.com`, providerData: [] },
  }),
}));
vi.mock('../../company/queries/use-company-name', () => ({
  useCompanyHeader: () => ({ name: 'Acme Signs', timeZone: 'America/Toronto' }),
}));
vi.mock('../queries/use-members', () => ({
  useMembers: () => {
    state.membersReads += 1;
    return state.members;
  },
}));
vi.mock('../queries/use-invites', () => ({
  useInvites: (_c: string, enabled: boolean) => {
    state.invitesEnabled.push(enabled);
    return state.invites;
  },
  useUsage: () => state.usage,
}));
vi.mock('../api/members-client', () => state.api);
vi.mock('../../../lib/env', () => ({ readPublicEnv: () => ({ appUrl: state.appUrl }) }));
vi.mock('../../auth/api/auth-client', () => ({
  signInMethods: () => ({ password: true, google: false }),
  reauthenticateWithPassword: vi.fn(() => Promise.resolve()),
  reauthenticateWithGoogle: vi.fn(),
  refreshIdToken: vi.fn(() => Promise.resolve()),
}));

import { MembersView } from './members-view';

const alice = member('alice', 'Alice Manager', 'manager');
const bob = member('bob', 'Bob Employee', 'employee');
const eve = member('eve', 'Eve Former', 'manager', 'removed');
const plan = (accessMode: 'full' | 'read_only', maxMembers = 10): EntitlementState => ({
  state: 'ready',
  value: {
    accessMode,
    readOnlyReason: accessMode === 'read_only' ? ('trial' as const) : null,
    subscriptionStatus: accessMode === 'full' ? 'trialing' : 'trial_expired',
    trialEndsAt: NOW + 86_400_000,
    showTrialBanner: false,
    plan: {
      planId: 'trial',
      limits: { maxMembers },
      usage: { activeMembers: 2, pendingInvites: 1 },
    },
  } satisfies GetEntitlementResult,
});
const usage = (active: number, pending: number): UsageDoc => ({
  activeMemberCount: active,
  pendingInviteCount: pending,
  itemCount: 0,
  storageBytes: 0,
});
const pendingInvite = (email: string, expiresAt: number) => ({
  inviteId: 'invite00000000000001',
  invite: {
    email,
    role: 'employee',
    status: 'pending',
    expiresAt: ts(expiresAt),
  } as unknown as InviteDoc,
});
const callableError = (code: string) => new Error(code);

const consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
  vi.spyOn(console, method as 'log').mockImplementation(() => undefined),
);

function renderView(role: 'manager' | 'employee', entitlement: EntitlementState = plan('full')) {
  return render(
    <CompanyContext value={{ companyId: C, role }}>
      <EntitlementContext value={{ entitlement, refresh: state.refresh }}>
        <MembersView />
      </EntitlementContext>
    </CompanyContext>,
  );
}

beforeEach(() => {
  state.uid = 'alice';
  state.members = { state: 'ready', active: [alice, bob], removed: [eve] };
  state.invites = {
    state: 'ready',
    invites: [pendingInvite('pat@example.com', NOW + 6 * 86_400_000)],
  };
  state.invitesEnabled = [];
  state.membersReads = 0;
  state.usage = usage(2, 1);
  state.appUrl = undefined;
  state.replace.mockReset();
  state.refresh.mockReset();
  for (const fn of Object.values(state.api)) fn.mockReset();
  for (const spy of consoleSpies) spy.mockClear();
  sessionStorage.clear();
  localStorage.clear();
});

describe('what each role sees (D-068 §4, decision 3)', () => {
  it('a manager: usage, invite form, pending invites, the team with emails, former members', async () => {
    const { container } = renderView('manager');
    expect(screen.getByText('3 of 10 places used: 2 members, 1 pending invite.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create invite link' })).toBeTruthy();
    const pending = screen.getByRole('region', { name: 'Pending invites' });
    expect(within(pending).getByText('pat@example.com')).toBeTruthy();
    expect(within(pending).getByText(/Employee · Expires \w{3} \d{1,2} \w{3}/)).toBeTruthy();
    const team = screen.getByRole('region', { name: 'Team' });
    expect(within(team).getByText('bob@example.com')).toBeTruthy();
    expect(within(team).getByRole('button', { name: 'Make manager' })).toBeTruthy();
    expect(within(team).getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(screen.getByText('Former members (1)')).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it('an employee: only the notice; no member, invite or usage data is read or shown (D-096)', async () => {
    state.uid = 'bob';
    const { container } = renderView('employee');
    expect(screen.getByRole('heading', { level: 1, name: 'Members' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Only managers can manage members.');
    expect(container.textContent).not.toMatch(/Alice|Bob|Eve|@example\.com|Team|Invite/);
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(state.membersReads).toBe(0);
    expect(state.invitesEnabled).toEqual([]);
    await expectNoAxeViolations(container);
  });

  it('a manager demoted on the page switches to the notice and stops reading', () => {
    const view = renderView('manager');
    expect(screen.getByRole('region', { name: 'Team' })).toBeTruthy();
    const reads = state.membersReads;
    view.rerender(
      <CompanyContext value={{ companyId: C, role: 'employee' }}>
        <EntitlementContext value={{ entitlement: plan('full'), refresh: state.refresh }}>
          <MembersView />
        </EntitlementContext>
      </CompanyContext>,
    );
    expect(screen.getByRole('status').textContent).toBe('Only managers can manage members.');
    expect(screen.queryByRole('region', { name: 'Team' })).toBeNull();
    expect(state.membersReads).toBe(reads);
  });

  it('an expired pending invite reads "Expired" and offers Remove', () => {
    state.invites = { state: 'ready', invites: [pendingInvite('old@example.com', NOW - 1000)] };
    renderView('manager');
    const pending = screen.getByRole('region', { name: 'Pending invites' });
    expect(within(pending).getByText('Employee · Expired')).toBeTruthy();
    expect(within(pending).getByRole('button', { name: 'Remove' })).toBeTruthy();
  });
});

describe('the invite link is shown once (D-068 §4)', () => {
  const invitedResult = { inviteId: 'abcdefghij0123456789', token: TOKEN, expiresAt: NOW };

  async function createInvite(
    email = '  Pat@Example.com ',
    role: 'Employee' | 'Manager' = 'Employee',
  ) {
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
    fireEvent.click(screen.getByLabelText(role));
    fireEvent.click(screen.getByRole('button', { name: 'Create invite link' }));
    const heading = await screen.findByRole('heading', { name: 'Invite link for pat@example.com' });
    // The panel focuses its heading in an effect that runs after the paint. A copy made before
    // that lands would lose focus to it under load (as in 7e28dff), so every caller starts here.
    await waitFor(
      () => {
        expect(document.activeElement).toBe(heading);
      },
      { timeout: 10_000 },
    );
    return heading;
  }

  it('builds the link from this origin, shows it in a labelled field, and stores it nowhere', async () => {
    state.api.inviteMember.mockResolvedValue(invitedResult);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const { container } = renderView('manager');
    await createInvite();
    expect(state.api.inviteMember).toHaveBeenCalledWith(C, 'pat@example.com', 'employee');
    const field = screen.getByLabelText<HTMLInputElement>('Invite link');
    expect(field.value).toBe(
      `${window.location.origin}/invite/#c=${C}&i=abcdefghij0123456789&t=${TOKEN}`,
    );
    expect(field.readOnly).toBe(true);
    expect(setItem).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(TOKEN);
    expect(window.location.href).not.toContain(TOKEN);
    for (const spy of consoleSpies) expect(JSON.stringify(spy.mock.calls)).not.toContain(TOKEN);
    await expectNoAxeViolations(container);
    setItem.mockRestore();
  });

  it('uses NEXT_PUBLIC_APP_URL when set', async () => {
    state.appUrl = 'https://app.example.com';
    state.api.inviteMember.mockResolvedValue(invitedResult);
    renderView('manager');
    await createInvite();
    expect(screen.getByLabelText<HTMLInputElement>('Invite link').value).toMatch(
      /^https:\/\/app\.example\.com\/invite\/#c=/,
    );
  });

  it('Copy link puts it on the clipboard and says so; Done removes it from the page for good', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    state.api.inviteMember.mockResolvedValue(invitedResult);
    const { container } = renderView('manager');
    await createInvite();
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    await waitFor(() => {
      expect(screen.getByText('Link copied.')).toBeTruthy();
    });
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(TOKEN));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(container.innerHTML).not.toContain(TOKEN);
    expect(screen.getByRole('button', { name: 'Create invite link' })).toBeTruthy();
  });

  it.each([
    [false, 'Press Ctrl+C or ⌘C to copy the selected link.'],
    [true, 'Touch and hold the link, then tap Copy.'],
  ])(
    'when nothing can copy (touch screen: %s), the field is selected and says how',
    async (coarse, message) => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: () => Promise.reject(new Error('denied')) },
        configurable: true,
      });
      Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
      Object.defineProperty(window, 'matchMedia', {
        value: (query: string) => ({ matches: coarse && query === '(pointer: coarse)' }),
        configurable: true,
      });
      state.api.inviteMember.mockResolvedValue(invitedResult);
      renderView('manager');
      const heading = await createInvite();
      // The panel focuses its heading when it appears, in a useEffect that React runs after the
      // paint. If that is still pending when the copy fails, it lands after the copy's own focus
      // move and takes focus back to the heading (the flaky failure). So first wait for the
      // heading to have focus: the precondition, not a time.
      await waitFor(
        () => {
          expect(document.activeElement).toBe(heading);
        },
        { timeout: 10_000 },
      );
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
      expect(await screen.findByText(message, undefined, { timeout: 10_000 })).toBeTruthy();
      expect(screen.getByRole('status').textContent).toBe(message);
      // Then focus must end on the selected link field. Nothing can take it back to the heading
      // now (its focus already happened), so this waits on the outcome, not on a time.
      await waitFor(
        () => {
          expect(document.activeElement).toBe(screen.getByLabelText('Invite link'));
        },
        { timeout: 10_000 },
      );
    },
  );

  it('over http (no Clipboard API) the copy command copies; focus comes back to Copy link', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
    state.api.inviteMember.mockResolvedValue(invitedResult);
    const { container } = renderView('manager');
    await createInvite();
    const button = screen.getByRole('button', { name: 'Copy link' });
    fireEvent.click(button);
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('Link copied.');
    });
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.activeElement).toBe(button);
    // Copied: Done closes without asking.
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it('when only the share sheet works, it shares the link and says so', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
    const share = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    try {
      state.api.inviteMember.mockResolvedValue(invitedResult);
      const { container } = renderView('manager');
      await createInvite();
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toBe('Link shared.');
      });
      expect(share).toHaveBeenCalledWith({ url: expect.stringContaining(TOKEN) as unknown });
      fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(container.innerHTML).not.toContain(TOKEN);
    } finally {
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    }
  });

  it('a cancelled share sheet: the link is selected again, with focus, and the manual wording', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    Object.defineProperty(document, 'execCommand', { value: () => false, configurable: true });
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({ matches: query === '(pointer: coarse)' }),
      configurable: true,
    });
    // The sheet takes focus and the selection with it, then is dismissed.
    const share = () => {
      const field = screen.getByLabelText<HTMLInputElement>('Invite link');
      field.setSelectionRange(0, 0);
      field.blur();
      return Promise.reject(new DOMException('cancelled', 'AbortError'));
    };
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    try {
      state.api.inviteMember.mockResolvedValue(invitedResult);
      renderView('manager');
      await createInvite();
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
      await waitFor(() => {
        expect(screen.getByRole('status').textContent).toBe(
          'Touch and hold the link, then tap Copy.',
        );
      });
      const field = screen.getByLabelText<HTMLInputElement>('Invite link');
      expect(document.activeElement).toBe(field);
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length]);
    } finally {
      Object.defineProperty(navigator, 'share', { value: undefined, configurable: true });
    }
  });

  it('closing without copying asks first', async () => {
    state.api.inviteMember.mockResolvedValue(invitedResult);
    const { container } = renderView('manager');
    await createInvite();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('alert').textContent).toMatch(/haven't copied the link/);
    fireEvent.click(screen.getByRole('button', { name: 'Back to the link' }));
    expect(screen.getByLabelText('Invite link')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close anyway' }));
    expect(container.innerHTML).not.toContain(TOKEN);
  });

  it('an invalid email is caught here; nothing is sent', () => {
    renderView('manager');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'not an email' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite link' }));
    expect(screen.getByText('Enter an email address, like name@example.com.')).toBeTruthy();
    expect(state.api.inviteMember).not.toHaveBeenCalled();
  });

  it.each([
    ['MEMBER_EXISTS', 'pat@example.com is already a member.'],
    [
      'PLAN_LIMIT_EXCEEDED',
      "Your plan's member limit is reached. Revoke a pending invite or remove a member to free a place.",
    ],
    ['RATE_LIMITED', 'Too many attempts. Wait a minute and try again.'],
    ['INTERNAL', "That didn't work. Check your connection and try again."],
  ])('%s → its own message', async (code, text) => {
    state.api.inviteMember.mockRejectedValue(callableError(code));
    renderView('manager');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'pat@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create invite link' }));
    expect((await screen.findByRole('alert')).textContent).toBe(text);
  });

  it('inviting a manager can ask to confirm the sign-in, then retries with a fresh token', async () => {
    state.api.inviteMember
      .mockRejectedValueOnce(callableError('RECENT_SIGN_IN_REQUIRED'))
      .mockResolvedValueOnce(invitedResult);
    renderView('manager');
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'pat@example.com' } });
    fireEvent.click(screen.getByLabelText('Manager'));
    expect(screen.getByText('You may be asked to confirm your password.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Create invite link' }));
    fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(
      await screen.findByRole('heading', { name: 'Invite link for pat@example.com' }),
    ).toBeTruthy();
    expect(state.api.inviteMember).toHaveBeenCalledTimes(2);
  });
});

describe('limits and access modes', () => {
  it('at the member limit the form is off, with the reason', () => {
    state.usage = usage(9, 1);
    renderView('manager');
    expect(screen.getByRole('alert').textContent).toMatch(/member limit is reached/);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Create invite link' }).disabled,
    ).toBe(true);
  });

  it('read-only: inviting and role changes are off; remove, revoke and leave stay on', () => {
    renderView('manager', plan('read_only'));
    expect(screen.getByRole('alert').textContent).toBe(
      'Your trial has ended, so changes are turned off.',
    );
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Create invite link' }).disabled,
    ).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Make manager' }).disabled).toBe(
      true,
    );
    const team = screen.getByRole('region', { name: 'Team' });
    expect(within(team).getByRole<HTMLButtonElement>('button', { name: 'Remove' }).disabled).toBe(
      false,
    );
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Revoke' }).disabled).toBe(false);
  });

  it('the only manager cannot demote themselves or leave, and is told why', () => {
    renderView('manager');
    const team = screen.getByRole('region', { name: 'Team' });
    const self = within(team).getByText('Alice Manager').closest('li') as HTMLElement;
    expect(
      within(self).getByRole<HTMLButtonElement>('button', { name: 'Make employee' }).disabled,
    ).toBe(true);
    expect(
      within(self).getByRole<HTMLButtonElement>('button', { name: 'Leave company' }).disabled,
    ).toBe(true);
    expect(within(self).getByText(/needs at least one manager/)).toBeTruthy();
  });

  it('with a second manager, the manager may step down', () => {
    state.members = {
      state: 'ready',
      active: [alice, member('frank', 'Frank', 'manager')],
      removed: [],
    };
    renderView('manager');
    const self = screen.getByText('Alice Manager').closest('li') as HTMLElement;
    expect(
      within(self).getByRole<HTMLButtonElement>('button', { name: 'Make employee' }).disabled,
    ).toBe(false);
  });
});

describe('member actions ask first, then report', () => {
  it('make manager: confirm, call, success notice', async () => {
    state.api.updateMemberRole.mockResolvedValue({ changed: true });
    renderView('manager');
    fireEvent.click(screen.getByRole('button', { name: 'Make manager' }));
    const dialog = await screen.findByRole('dialog', { name: 'Make Bob Employee a manager?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Make manager' }));
    expect(await screen.findByText('Bob Employee is now a manager.')).toBeTruthy();
    expect(state.api.updateMemberRole).toHaveBeenCalledWith(C, 'bob', 'manager');
  });

  it('remove: confirm, call, success notice', async () => {
    state.api.removeMember.mockResolvedValue({ changed: true });
    renderView('manager');
    const team = screen.getByRole('region', { name: 'Team' });
    fireEvent.click(within(team).getByRole('button', { name: 'Remove' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove Bob Employee?' });
    expect(within(dialog).getByText(/lose access to Acme Signs right away/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Bob Employee was removed.')).toBeTruthy();
    expect(state.api.removeMember).toHaveBeenCalledWith(C, 'bob');
  });

  it('Cancel changes nothing', async () => {
    renderView('manager');
    const team = screen.getByRole('region', { name: 'Team' });
    fireEvent.click(within(team).getByRole('button', { name: 'Remove' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    expect(state.api.removeMember).not.toHaveBeenCalled();
  });

  it('LAST_MANAGER from the server is explained; a read-only answer refreshes the entitlement', async () => {
    state.api.updateMemberRole.mockRejectedValueOnce(callableError('LAST_MANAGER'));
    renderView('manager');
    fireEvent.click(screen.getByRole('button', { name: 'Make manager' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make manager' }),
    );
    expect((await screen.findByRole('alert')).textContent).toBe(
      'A company needs at least one manager. Make someone else a manager first.',
    );
    state.api.updateMemberRole.mockRejectedValueOnce(callableError('ENTITLEMENT_READ_ONLY'));
    fireEvent.click(screen.getByRole('button', { name: 'Make manager' }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Make manager' }),
    );
    await waitFor(() => {
      expect(state.refresh).toHaveBeenCalled();
    });
  });

  it('a manager (with another manager) leaves and lands on the company list', async () => {
    state.members = {
      state: 'ready',
      active: [alice, member('carl', 'Carl Manager', 'manager'), bob],
      removed: [],
    };
    state.api.leaveCompany.mockResolvedValue({ left: true });
    renderView('manager');
    fireEvent.click(screen.getByRole('button', { name: 'Leave company' }));
    fireEvent.click(
      within(await screen.findByRole('dialog', { name: 'Leave Acme Signs?' })).getByRole('button', {
        name: 'Leave company',
      }),
    );
    await waitFor(() => {
      expect(state.replace).toHaveBeenCalledWith('/companies/');
    });
  });

  it('revoke: confirm, call; an invite already gone says so', async () => {
    state.api.revokeInvite.mockResolvedValue({ revoked: false });
    renderView('manager');
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Revoke the invite for pat@example.com?',
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke invite' }));
    expect(await screen.findByText('That invite was already used or cancelled.')).toBeTruthy();
    expect(state.api.revokeInvite).toHaveBeenCalledWith(C, 'invite00000000000001');
  });
});
