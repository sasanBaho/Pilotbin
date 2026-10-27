import { describe, expect, it } from 'vitest';

import { subscriptionDocSchema } from './documents';
import {
  EVENT_MAX_AGE_HOURS,
  eventDocSchema,
  operatorAuditEntryDocSchema,
  operatorReasonSchema,
  trialExpiredEventId,
} from './jobs';
import { ts, validDocs } from './test-fixtures';

describe('subscription suspension fields (D-069)', () => {
  const sub = validDocs['companies/{cid}/billing/{docId}'];
  it('accepts a suspension that remembers the previous status', () => {
    expect(
      subscriptionDocSchema.safeParse({
        ...sub,
        status: 'suspended',
        suspendedAt: ts(),
        suspendedFromStatus: 'trialing',
      }).success,
    ).toBe(true);
  });
  it('never remembers `suspended` as the status to restore', () => {
    expect(
      subscriptionDocSchema.safeParse({ ...sub, suspendedFromStatus: 'suspended' }).success,
    ).toBe(false);
  });
});

describe('events', () => {
  it('one deterministic ID per trial end', () => {
    expect(trialExpiredEventId(1792540800000)).toBe('trial_expired_1792540800000');
    expect(trialExpiredEventId(1)).not.toBe(trialExpiredEventId(2));
  });
  it('the dispatcher age limit is 24 hours', () => {
    expect(EVENT_MAX_AGE_HOURS).toBe(24);
  });
  it('only known types', () => {
    const event = validDocs['companies/{cid}/events/{eventId}'];
    expect(eventDocSchema.safeParse({ ...event, type: 'trial.ending' }).success).toBe(false);
  });
  it('only a confirm request event names an audience (D-111), and a valid one', () => {
    const event = validDocs['companies/{cid}/events/{eventId}'];
    const confirm = {
      ...event,
      type: 'stock.confirm_requested',
      dedupeKey: 'confirm_requested_x',
      payload: { confirmRequestId: 'reqAAAAAAAAAAAAAAAA1', itemCount: 1, dueAtMs: 1 },
    };
    const ok = (value: unknown) => eventDocSchema.safeParse(value).success;
    expect(ok({ ...confirm, audience: { kind: 'everyone' } })).toBe(true);
    expect(
      ok({ ...confirm, audience: { kind: 'people', uids: ['bobUidAAAAAAAAAAAAAAAAAAAAA'] } }),
    ).toBe(true);
    expect(ok(confirm)).toBe(true); // before D-111
    expect(ok({ ...confirm, audience: { kind: 'people', uids: [] } })).toBe(false);
    expect(ok({ ...event, audience: { kind: 'everyone' } })).toBe(false);
  });
});

describe('operator audit entries', () => {
  const entry = validDocs['operatorAuditLog/{auditId}'];
  it('reasons are 1–300 characters of single-line text', () => {
    expect(operatorReasonSchema.safeParse('  Beta   extension ').data).toBe('Beta extension');
    expect(operatorReasonSchema.safeParse('').success).toBe(false);
    expect(operatorReasonSchema.safeParse('x'.repeat(301)).success).toBe(false);
    expect(operatorReasonSchema.safeParse('a\u0000b').success).toBe(false);
  });
  it('only the three operator actions, and a real email', () => {
    expect(
      operatorAuditEntryDocSchema.safeParse({ ...entry, action: 'operator.plan_changed' }).success,
    ).toBe(false);
    expect(
      operatorAuditEntryDocSchema.safeParse({ ...entry, operatorEmail: 'not-an-email' }).success,
    ).toBe(false);
  });
});
