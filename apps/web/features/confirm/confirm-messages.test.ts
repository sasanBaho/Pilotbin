import { describe, expect, it } from 'vitest';

import { CONFIRM_MESSAGES, sendErrorText, sendResultText } from './confirm-messages';

const failure = (code: string) =>
  Object.assign(new Error(`${code} [400]`), { code: 'functions/x' });
const result = (fields: Partial<Parameters<typeof sendResultText>[0]>) => ({
  confirmRequestId: 'reqAAAAAAAAAAAAAAAA1',
  created: true,
  itemCount: 12,
  skipped: 0,
  ...fields,
});

describe('sendResultText (D-109)', () => {
  it.each([
    [result({}), 'Stock count request sent to the team for 12 items.'],
    [result({ itemCount: 1 }), 'Stock count request sent to the team for 1 item.'],
    [
      result({ itemCount: 9, skipped: 3 }),
      'Stock count request sent to the team for 9 items. 3 items were already in an open stock count request and were skipped.',
    ],
    [
      result({ itemCount: 2, skipped: 1 }),
      'Stock count request sent to the team for 2 items. 1 item was already in an open stock count request and was skipped.',
    ],
    // Nothing sent: everything already waiting, or nothing active at all.
    [
      result({ confirmRequestId: null, created: false, itemCount: 0, skipped: 4 }),
      CONFIRM_MESSAGES.nothingWaiting,
    ],
    [
      result({ confirmRequestId: null, created: false, itemCount: 0, skipped: 0 }),
      'Nothing to send: “Inks” has no active items.',
    ],
  ])('%j → %s', (r, text) => {
    expect(sendResultText(r, 'Inks')).toBe(text);
  });
});

describe('sendErrorText (D-109)', () => {
  it('more than 200: says how many there are, and what to do', () => {
    expect(sendErrorText(failure('CONFIRM_TOO_MANY_ITEMS'), 'Inks', 230)).toBe(
      '“Inks” has 230 active items. A request can ask about at most 200: split them across smaller categories or locations, or ask about a narrower group.',
    );
    expect(sendErrorText(failure('CONFIRM_TOO_MANY_ITEMS'), 'Inks', null)).toBe(
      CONFIRM_MESSAGES.tooManyUnknown,
    );
  });

  it.each([
    ['CONFIRM_LIMIT_REACHED', CONFIRM_MESSAGES.limit],
    ['ENTRY_NOT_FOUND', CONFIRM_MESSAGES.notFound],
    ['ITEM_ARCHIVED', CONFIRM_MESSAGES.archived],
    ['MEMBER_NOT_FOUND', CONFIRM_MESSAGES.memberGone],
    ['ENTITLEMENT_READ_ONLY', 'Changes are turned off for this company right now.'],
    ['INTERNAL', CONFIRM_MESSAGES.failed],
  ])('%s → its message, never the code', (code, text) => {
    expect(sendErrorText(failure(code), 'Inks', null)).toBe(text);
  });

  it('the 20-open limit says so in words', () => {
    expect(CONFIRM_MESSAGES.limit).toBe(
      'There are already 100 open requests. Cancel one, or wait until some are answered, before sending another.',
    );
  });
});

describe('who was asked, in the result (D-111)', () => {
  it('"the team" for everyone; "1 person" or "N people" when chosen', () => {
    const r = result({ itemCount: 12, skipped: 0 });
    expect(sendResultText(r, 'Inks')).toBe('Stock count request sent to the team for 12 items.');
    expect(sendResultText(r, 'Inks', 1)).toBe('Stock count request sent to 1 person for 12 items.');
    expect(sendResultText(result({ itemCount: 1, skipped: 0 }), 'Ink', 3)).toBe(
      'Stock count request sent to 3 people for 1 item.',
    );
  });

  it('the picker says its limit and its refusal in words', () => {
    expect(CONFIRM_MESSAGES.audienceLimit).toBe('You can choose up to 20 people.');
    expect(CONFIRM_MESSAGES.nobodyChosen).toBe('Choose at least one person, or send to everyone.');
  });
});
