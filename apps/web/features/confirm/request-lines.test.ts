import type { ConfirmRequestDoc, ConfirmRequestItemDoc } from '@pilotbin/shared';
import { describe, expect, it } from 'vitest';

import {
  audienceLine,
  dueLine,
  itemLine,
  progressLine,
  requestStatus,
  sentLine,
} from './request-lines';

const ts = (ms: number) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000), nanoseconds: 0 });
const NOW = Date.UTC(2026, 9, 26, 16, 0);
const DAY = 86_400_000;
const TZ = 'America/Toronto';
const request = (fields: Record<string, unknown> = {}) =>
  ({
    message: 'Please confirm quantity. Thanks!',
    scope: { kind: 'category', id: 'catAAAAAAAAAAAAAAAA1' },
    itemCount: 20,
    remaining: 8,
    status: 'open',
    dueAt: ts(NOW + 7 * DAY),
    createdBy: 'alice',
    createdByName: 'Alice Manager',
    createdAt: ts(NOW - DAY),
    updatedAt: ts(NOW - DAY),
    ...fields,
  }) as unknown as ConfirmRequestDoc;

describe('the request lines (D-109)', () => {
  it('open, overdue (never closed by time), done, cancelled', () => {
    expect(requestStatus(request(), NOW)).toBe('open');
    expect(requestStatus(request({ dueAt: ts(NOW - 1) }), NOW)).toBe('overdue');
    expect(requestStatus(request({ status: 'done', remaining: 0 }), NOW)).toBe('done');
    expect(
      requestStatus(request({ status: 'done', remaining: 0, dueAt: ts(NOW - DAY) }), NOW),
    ).toBe('done');
    expect(requestStatus(request({ status: 'cancelled' }), NOW)).toBe('cancelled');
  });

  it('the due line in the company time zone', () => {
    expect(dueLine(request(), NOW, TZ)).toBe('Due Mon 2 Nov');
    expect(dueLine(request({ dueAt: ts(NOW - DAY) }), NOW, TZ)).toBe('Was due Sun 25 Oct');
    expect(dueLine(request({ status: 'done', remaining: 0, doneAt: ts(NOW) }), NOW, TZ)).toBe(
      'Done Mon 26 Oct',
    );
    expect(
      dueLine(
        request({ status: 'cancelled', cancelledAt: ts(NOW), cancelledByName: 'Morgan' }),
        NOW,
        TZ,
      ),
    ).toBe('Cancelled Mon 26 Oct by Morgan');
  });

  it('answered and remaining; who sent it and when', () => {
    expect(progressLine(request())).toBe('12 answered · 8 remaining');
    expect(progressLine(request({ status: 'cancelled' }))).toBe('12 answered · 8 not answered');
    expect(sentLine(request(), TZ)).toBe('Sent by Alice Manager, Sun 25 Oct');
    expect(sentLine(request({ createdByName: '' }), TZ)).toBe('Sent by a manager, Sun 25 Oct');
  });

  it('an item: its answer, Waiting, Not answered once cancelled, or Archived', () => {
    const item = (fields: Record<string, unknown>) =>
      ({ itemName: 'Ink', unit: 'box', status: 'open', ...fields }) as ConfirmRequestItemDoc;
    expect(itemLine(item({}), false, TZ)).toBe('Waiting');
    expect(itemLine(item({}), true, TZ)).toBe('Not answered');
    expect(itemLine(item({ status: 'archived' }), false, TZ)).toBe('Archived');
    expect(
      itemLine(
        item({
          status: 'answered',
          answeredQuantity: 12.5,
          answeredByName: 'Bob Employee',
          answeredAt: ts(NOW),
          movementId: 'mv_x',
          answeredBy: 'bob',
        }),
        false,
        TZ,
      ),
    ).toMatch(/^12\.5 box · Bob Employee, Mon 26 Oct/);
  });
});

describe('the "To:" line (D-111)', () => {
  const people = (...uids: string[]) => request({ audience: { kind: 'people', uids } });
  const names = new Map([
    ['bob', 'Bob Employee'],
    ['erin', 'Erin Lee'],
    ['mo', 'Mo Manager'],
    ['gone', 'Gina Removed'],
  ]);

  it('Everyone, also for a request from before D-111 (no audience)', () => {
    expect(audienceLine(request({ audience: { kind: 'everyone' } }), names)).toBe('To: Everyone');
    expect(audienceLine(request(), names)).toBe('To: Everyone');
  });

  it('two names, then "+N", in the order chosen; removed members by name too', () => {
    expect(audienceLine(people('bob'), names)).toBe('To: Bob Employee');
    expect(audienceLine(people('bob', 'erin'), names)).toBe('To: Bob Employee, Erin Lee');
    expect(audienceLine(people('bob', 'erin', 'mo', 'gone', 'x'), names)).toBe(
      'To: Bob Employee, Erin Lee +3',
    );
    expect(audienceLine(people('gone', 'mo'), names)).toBe('To: Gina Removed, Mo Manager');
  });

  it('while the names load, or for someone not in the list: a count', () => {
    expect(audienceLine(people('bob', 'erin', 'mo'), null)).toBe('To: 3 people');
    expect(audienceLine(people('bob'), null)).toBe('To: 1 person');
    expect(audienceLine(people('unknown', 'bob'), names)).toBe('To: Bob Employee +1');
  });
});
