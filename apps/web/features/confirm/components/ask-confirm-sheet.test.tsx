import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({ sendConfirmRequest: vi.fn(), countActiveItems: vi.fn() }));
vi.mock('../api/confirm-client', () => api);
const people = vi.hoisted(() => ({
  members: { state: 'loading' },
  enabled: [] as boolean[],
}));
vi.mock('../../members/queries/use-members', () => ({
  useMembers: (_c: string, enabled: boolean) => {
    people.enabled.push(enabled);
    return people.members;
  },
}));
vi.mock('../../auth/auth-provider', () => ({
  useAuth: () => ({
    status: 'signed_in',
    user: { uid: 'aliceUidAAAAAAAAAAAAAAAAAAAA' },
    emailVerified: true,
  }),
}));

import { rememberedAudienceKey } from '../remembered-audience';
import { AskConfirmSheet, type AskTarget } from './ask-confirm-sheet';

const C = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' as Parameters<typeof AskConfirmSheet>[0]['companyId'];
const CATEGORY: AskTarget = { kind: 'category', id: 'catAAAAAAAAAAAAAAAA1', name: 'Inks' };
const ITEM: AskTarget = { kind: 'item', id: 'itemAAAAAAAAAAAAAAA1', name: 'Black ink' };
const failure = (code: string) =>
  Object.assign(new Error(`${code} [400]`), { code: 'functions/x' });

function renderSheet(target: AskTarget | null = CATEGORY) {
  const onDone = vi.fn();
  const onClose = vi.fn();
  const onEntitlementChange = vi.fn();
  const view = render(
    <AskConfirmSheet
      companyId={C}
      target={target}
      timeZone="America/Toronto"
      onClose={onClose}
      onDone={onDone}
      onEntitlementChange={onEntitlementChange}
    />,
  );
  return { ...view, onDone, onClose, onEntitlementChange };
}

const message = () => screen.getByLabelText<HTMLTextAreaElement>('Message');
const days = () => screen.getByLabelText<HTMLInputElement>('Due in (days)');
const send = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await Promise.resolve();
  });
};

const ALICE = 'aliceUidAAAAAAAAAAAAAAAAAAAA';
const member = (n: number, name: string, role: 'manager' | 'employee' = 'employee') => ({
  uid: `user${String(n).padStart(24, '0')}`,
  email: `${name.split(' ')[0]?.toLowerCase() ?? 'x'}@example.com`,
  displayName: name,
  role,
  status: 'active',
});
const BOB = member(1, 'Bob Employee');
const ERIN = member(2, 'Erin Lee');
const MO = member(3, 'Mo Manager', 'manager');
const readyMembers = (active: unknown[], removed: unknown[] = []) => ({
  state: 'ready',
  active,
  removed,
});
const storageKey = rememberedAudienceKey(C, ALICE);

beforeEach(() => {
  api.sendConfirmRequest.mockReset();
  api.countActiveItems.mockReset();
  people.members = readyMembers([BOB, ERIN, MO]);
  people.enabled = [];
  localStorage.clear();
});

describe('AskConfirmSheet (D-093, D-109)', () => {
  it('opens prefilled: the message with its counter, 7 days with the date it lands on', async () => {
    const { baseElement } = renderSheet();
    expect(screen.getByRole('dialog', { name: 'Stock count request for “Inks”' })).toBeTruthy();
    expect(message().value).toBe('Please confirm quantity. Thanks!');
    expect(message().maxLength).toBe(300);
    expect(screen.getByText('32/300')).toBeTruthy();
    expect(message().getAttribute('aria-describedby')).toMatch(/-count/);
    expect(days().value).toBe('7');
    expect(screen.getByText(/^Due \w{3} \d{1,2} \w{3}\.$/)).toBeTruthy();
    expect(screen.getByText('Every active item in this category, as it is now.')).toBeTruthy();
    fireEvent.change(message(), { target: { value: 'Count the inks' } });
    expect(screen.getByText('14/300')).toBeTruthy();
    await expectNoAxeViolations(baseElement);
  });

  it('refuses an empty message and days outside 1–30 in the form; nothing is sent', async () => {
    renderSheet();
    fireEvent.change(message(), { target: { value: '   ' } });
    for (const value of ['0', '31', '1.5', '']) {
      fireEvent.change(days(), { target: { value } });
      await send();
      expect(screen.getByText('Choose 1 to 30 days.')).toBeTruthy();
    }
    expect(screen.getByText('Write a message.')).toBeTruthy();
    expect(message().getAttribute('aria-invalid')).toBe('true');
    expect(api.sendConfirmRequest).not.toHaveBeenCalled();
  });

  it('sends a category as its scope, with the days; the result goes to the page', async () => {
    api.sendConfirmRequest.mockResolvedValue({
      confirmRequestId: 'reqAAAAAAAAAAAAAAAA1',
      created: true,
      itemCount: 9,
      skipped: 3,
    });
    const { onDone } = renderSheet();
    fireEvent.change(days(), { target: { value: '14' } });
    await send();
    expect(api.sendConfirmRequest).toHaveBeenCalledWith(
      C,
      expect.any(String),
      { kind: 'category', id: CATEGORY.id },
      { kind: 'everyone' },
      'Please confirm quantity. Thanks!',
      14,
    );
    expect(onDone).toHaveBeenCalledWith(
      'Stock count request sent to the team for 9 items. 3 items were already in an open stock count request and were skipped.',
      'success',
    );
  });

  it('an item is sent as itself; nothing to send is an info, not an error', async () => {
    api.sendConfirmRequest.mockResolvedValue({
      confirmRequestId: null,
      created: false,
      itemCount: 0,
      skipped: 1,
    });
    const { onDone } = renderSheet(ITEM);
    expect(screen.getByText('This item.')).toBeTruthy();
    await send();
    expect(api.sendConfirmRequest.mock.calls[0]?.[2]).toEqual({
      kind: 'items',
      itemIds: [ITEM.id],
    });
    expect(onDone).toHaveBeenCalledWith(
      'Nothing to send: every item here is already in an open stock count request.',
      'info',
    );
  });

  it('more than 200: counts them and says how many, in the sheet, focused', async () => {
    api.sendConfirmRequest.mockRejectedValue(failure('CONFIRM_TOO_MANY_ITEMS'));
    api.countActiveItems.mockResolvedValue(230);
    const { onDone } = renderSheet();
    await send();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      '“Inks” has 230 active items. A request can ask about at most 200: split them across smaller categories or locations, or ask about a narrower group.',
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(alert);
    });
    expect(api.countActiveItems).toHaveBeenCalledWith(C, 'category', CATEGORY.id);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('a count that fails still explains the limit', async () => {
    api.sendConfirmRequest.mockRejectedValue(failure('CONFIRM_TOO_MANY_ITEMS'));
    api.countActiveItems.mockRejectedValue(new Error('offline'));
    renderSheet();
    await send();
    expect((await screen.findByRole('alert')).textContent).toMatch(/more than 200 active items/);
  });

  it('the 100-open limit; a retry keeps its request ID; a read-only refusal re-reads the access', async () => {
    api.sendConfirmRequest
      .mockRejectedValueOnce(failure('CONFIRM_LIMIT_REACHED'))
      .mockRejectedValueOnce(failure('ENTITLEMENT_READ_ONLY'));
    const { onEntitlementChange } = renderSheet();
    await send();
    expect((await screen.findByRole('alert')).textContent).toMatch(/already 100 open requests/);
    await send();
    // A refusal names no cause (D-120): the banner does.
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Changes are turned off for this company right now.',
    );
    expect(onEntitlementChange).toHaveBeenCalledTimes(1);
    const [first, second] = api.sendConfirmRequest.mock.calls;
    expect(first?.[1]).toBe(second?.[1]);
  });

  it('a new sheet gets a new request ID and fresh fields', async () => {
    api.sendConfirmRequest.mockRejectedValue(failure('INTERNAL'));
    const { rerender, onClose, onDone, onEntitlementChange } = renderSheet();
    fireEvent.change(message(), { target: { value: 'Edited' } });
    await send();
    const props = {
      companyId: C,
      timeZone: 'America/Toronto',
      onClose,
      onDone,
      onEntitlementChange,
    };
    rerender(<AskConfirmSheet {...props} target={null} />);
    rerender(<AskConfirmSheet {...props} target={{ ...CATEGORY }} />);
    expect(message().value).toBe('Please confirm quantity. Thanks!');
    expect(screen.queryByRole('alert')).toBeNull();
    await send();
    const [first, second] = api.sendConfirmRequest.mock.calls;
    expect(first?.[1]).not.toBe(second?.[1]);
  });

  it('a double tap sends once', async () => {
    let finish: (value: unknown) => void = () => undefined;
    api.sendConfirmRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderSheet();
    const button = screen.getByRole('button', { name: 'Send' });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(api.sendConfirmRequest).toHaveBeenCalledTimes(1);
    finish({ confirmRequestId: 'reqAAAAAAAAAAAAAAAA1', created: true, itemCount: 1, skipped: 0 });
  });
});

describe('who is asked (D-111)', () => {
  const choose = () => {
    fireEvent.click(screen.getByRole('radio', { name: 'Choose people' }));
  };
  const box = (name: string) => screen.getByRole('checkbox', { name: new RegExp(`^${name}`) });
  const sent = () => api.sendConfirmRequest.mock.calls[0]?.[3] as unknown;
  const ok = { confirmRequestId: 'reqAAAAAAAAAAAAAAAA1', created: true, itemCount: 1, skipped: 0 };

  it('opens on Everyone, says who sees it, sends to everyone; the member list is read only while open', async () => {
    api.sendConfirmRequest.mockResolvedValue(ok);
    const { onDone, rerender, onClose, onEntitlementChange } = renderSheet(ITEM);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Everyone' }).checked).toBe(true);
    expect(screen.getByRole('group', { name: 'Send to' })).toBeTruthy();
    expect(screen.getByText('Everyone in the company sees it.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'People to ask' })).toBeNull();
    await send();
    expect(sent()).toEqual({ kind: 'everyone' });
    expect(onDone).toHaveBeenCalledWith(
      'Stock count request sent to the team for 1 item.',
      'success',
    );
    rerender(
      <AskConfirmSheet
        companyId={C}
        target={null}
        timeZone="America/Toronto"
        onClose={onClose}
        onDone={onDone}
        onEntitlementChange={onEntitlementChange}
      />,
    );
    expect(people.enabled.at(-1)).toBe(false);
    expect(people.enabled).toContain(true);
  });

  it('Choose people: every active member with role and email, nobody ticked, a live count', async () => {
    const { baseElement } = renderSheet(ITEM);
    choose();
    const list = screen.getByRole('list', { name: 'People to ask' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Bob Employee · Employeebob@example.com',
      'Erin Lee · Employeeerin@example.com',
      'Mo Manager · Managermo@example.com',
    ]);
    expect(
      within(list)
        .getAllByRole('checkbox')
        .filter((c) => (c as HTMLInputElement).checked),
    ).toEqual([]);
    const counter = screen.getByRole('status');
    expect(counter.textContent).toBe('0 selected');
    expect(screen.getByText('Only the people you choose see it.')).toBeTruthy();
    fireEvent.click(box('Bob Employee'));
    fireEvent.click(box('Mo Manager'));
    expect(counter.textContent).toBe('2 selected');
    // The whole row is the box's label, at least 44 px tall, and the box sits in a 44 px target.
    expect(rows[0]?.querySelector('label')?.className).toMatch(/min-h-11/);
    expect(box('Bob Employee').parentElement?.className).toMatch(/size-11/);
    await expectNoAxeViolations(baseElement);
  });

  it('search by name or email, ignoring case; ticks survive the filter', () => {
    renderSheet(ITEM);
    choose();
    fireEvent.click(box('Bob Employee'));
    const search = screen.getByRole('searchbox', { name: 'Find people' });
    fireEvent.change(search, { target: { value: 'ERIN' } });
    expect(
      within(screen.getByRole('list', { name: 'People to ask' })).getAllByRole('listitem'),
    ).toHaveLength(1);
    fireEvent.change(search, { target: { value: 'mo@ex' } });
    expect(screen.getByRole('checkbox', { name: /^Mo Manager/ })).toBeTruthy();
    fireEvent.change(search, { target: { value: 'zed' } });
    expect(screen.getByText('No one matches “zed”.')).toBeTruthy();
    fireEvent.change(search, { target: { value: '' } });
    expect((box('Bob Employee') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('1 selected');
  });

  it('nobody ticked is refused before sending; ticking someone clears it', async () => {
    renderSheet(ITEM);
    choose();
    await send();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Choose at least one person, or send to everyone.',
    );
    expect(api.sendConfirmRequest).not.toHaveBeenCalled();
    fireEvent.click(box('Erin Lee'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends the chosen people in the order ticked, says how many, and remembers them on this device', async () => {
    api.sendConfirmRequest.mockResolvedValue({ ...ok, itemCount: 4 });
    const { onDone } = renderSheet(CATEGORY);
    choose();
    fireEvent.click(box('Mo Manager'));
    fireEvent.click(box('Bob Employee'));
    await send();
    expect(sent()).toEqual({ kind: 'people', uids: [MO.uid, BOB.uid] });
    expect(onDone).toHaveBeenCalledWith(
      'Stock count request sent to 2 people for 4 items.',
      'success',
    );
    expect(JSON.parse(localStorage.getItem(storageKey) ?? 'null')).toEqual({
      mode: 'people',
      uids: [MO.uid, BOB.uid],
    });
  });

  it('20 at most: the other boxes turn off and say why', () => {
    people.members = readyMembers(
      Array.from({ length: 21 }, (_, n) => member(n + 10, `Person ${String(n).padStart(2, '0')}`)),
    );
    renderSheet(ITEM);
    choose();
    const boxes = within(
      screen.getByRole('list', { name: 'People to ask' }),
    ).getAllByRole<HTMLInputElement>('checkbox');
    for (const b of boxes.slice(0, 20)) fireEvent.click(b);
    expect(screen.getByRole('status').textContent).toBe('20 selected');
    const last = boxes[20] as HTMLInputElement;
    expect(last.disabled).toBe(true);
    const why = document.getElementById(last.getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toBe('You can choose up to 20 people.');
    fireEvent.click(boxes[0] as HTMLInputElement);
    expect(last.disabled).toBe(false);
    expect(screen.queryByText('You can choose up to 20 people.')).toBeNull();
  });

  it('opens on the mode used last, ticking nobody; "Same people as last time" ticks those still active', () => {
    localStorage.setItem(
      storageKey,
      JSON.stringify({ mode: 'people', uids: [ERIN.uid, 'goneUidAAAAAAAAAAAAAAAAAAAA', BOB.uid] }),
    );
    renderSheet(ITEM);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Choose people' }).checked).toBe(
      true,
    );
    expect(screen.getByRole('status').textContent).toBe('0 selected');
    fireEvent.click(screen.getByRole('button', { name: 'Same people as last time (2)' }));
    expect((box('Erin Lee') as HTMLInputElement).checked).toBe(true);
    expect((box('Bob Employee') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('2 selected');
  });

  it('another manager, another company, nothing stored, or nothing readable: Everyone, no shortcut', () => {
    localStorage.setItem(
      rememberedAudienceKey(C, 'otherManagerUidAAAAAAAAAAAA'),
      JSON.stringify({ mode: 'people', uids: [BOB.uid] }),
    );
    localStorage.setItem(
      rememberedAudienceKey('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', ALICE),
      JSON.stringify({ mode: 'people', uids: [BOB.uid] }),
    );
    const first = renderSheet(ITEM);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Everyone' }).checked).toBe(true);
    first.unmount();
    localStorage.setItem(storageKey, '{not json');
    const second = renderSheet(ITEM);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Everyone' }).checked).toBe(true);
    second.unmount();
    const blocked = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    renderSheet(ITEM);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Everyone' }).checked).toBe(true);
    choose();
    expect(screen.queryByRole('button', { name: /Same people as last time/ })).toBeNull();
    blocked.mockRestore();
  });

  it('storage that refuses to save does not stop the send', async () => {
    api.sendConfirmRequest.mockResolvedValue(ok);
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const { onDone } = renderSheet(ITEM);
    await send();
    expect(onDone).toHaveBeenCalled();
    full.mockRestore();
  });

  it('a chosen person no longer a member, and a member list that fails, say so', async () => {
    api.sendConfirmRequest.mockRejectedValue(failure('MEMBER_NOT_FOUND'));
    renderSheet(ITEM);
    choose();
    fireEvent.click(box('Bob Employee'));
    await send();
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Someone you chose is no longer a member. Choose again, or send to everyone.',
    );
    cleanup();
    people.members = { state: 'error' };
    renderSheet(ITEM);
    choose();
    expect(
      screen.getByText("We couldn't load the people. Try again, or send to everyone."),
    ).toBeTruthy();
  });
});
