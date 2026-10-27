import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { expectNoAxeViolations } from '../../../test-support/axe';

const api = vi.hoisted(() => ({ sendConfirmRequest: vi.fn(), countActiveItems: vi.fn() }));
vi.mock('../api/confirm-client', () => api);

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

beforeEach(() => {
  api.sendConfirmRequest.mockReset();
  api.countActiveItems.mockReset();
});

describe('AskConfirmSheet (D-093, D-109)', () => {
  it('opens prefilled: the message with its counter, 7 days with the date it lands on', async () => {
    const { baseElement } = renderSheet();
    expect(screen.getByRole('dialog', { name: 'Ask to confirm “Inks”' })).toBeTruthy();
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
      'Asked the team to confirm 9 items. 3 items were already waiting for a confirmation and were skipped.',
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
      'Nothing to send: every item here is already waiting for a confirmation.',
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
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Your trial has ended, so requests are turned off.',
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
