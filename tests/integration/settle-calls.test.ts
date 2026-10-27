import { describe, expect, it } from 'vitest';

import { call, settleCalls } from '../support/callables';

/**
 * The after-each wait (support/settle-calls.setup.ts): a call a test leaves running has answered
 * before the next test starts, so no transaction runs on into it (the CI failure of fe13b4b).
 * The two tests run in order; the first one does not await its call, as a timed-out test can't.
 */
const state = { answered: false };

describe('a call left running by one test has answered before the next one starts', () => {
  it('starts a call and ends without awaiting it', () => {
    void call('ping', {}).then(() => {
      state.answered = true;
    });
    expect(state.answered).toBe(false);
  });

  it('finds it answered', () => {
    expect(state.answered).toBe(true);
  });

  it('settleCalls reports what it waited for, and returns at once with nothing running', async () => {
    const pending = call('ping', {});
    expect(await settleCalls()).toBe(1);
    expect((await pending).status).toBe(200);
    expect(await settleCalls()).toBe(0);
  });
});
