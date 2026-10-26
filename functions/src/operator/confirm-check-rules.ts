/**
 * cloud-check-items' confirm-request line (D-093, D-109): a pure verdict over what the check saw
 * of one send, answer and cancel flow. Labels and count names come from scripts/lib/
 * check-detail.mjs only.
 */
export interface ConfirmFlow {
  /** A location with 201 active items: must be CONFIRM_TOO_MANY_ITEMS, with nothing written. */
  tooMany: { status: number; code: string | undefined; wroteAnything: boolean };
  /** A category with exactly 200: one request of 200. */
  sent: {
    status: number;
    code: string | undefined;
    itemCount: number;
    requestItems: number;
    flagged: number;
    /** Items whose updatedAt or version changed (must be none, D-093). */
    touched: number;
  };
  /** The employee's confirming count on one of them. */
  answered: {
    status: number;
    code: string | undefined;
    confirmOnMovement: boolean;
    requestItemAnswered: boolean;
    itemCleared: boolean;
    remaining: number;
  };
  /** The manager's cancel of the rest. */
  cancelled: {
    status: number;
    code: string | undefined;
    requestStatus: string | undefined;
    stillFlagged: number;
  };
}

export type ConfirmVerdict =
  | true
  | { label: 'writes-allowed' | 'items-touched' | 'not-answered' | 'not-cancelled' }
  | { count: 'items' | 'documents' | 'remaining'; value: number }
  | { response: keyof ConfirmFlow };

export function confirmFlowVerdict(flow: ConfirmFlow): ConfirmVerdict {
  const { tooMany, sent, answered, cancelled } = flow;
  if (tooMany.status === 200 || tooMany.wroteAnything) return { label: 'writes-allowed' };
  if (tooMany.code !== 'CONFIRM_TOO_MANY_ITEMS') return { response: 'tooMany' };

  if (sent.status !== 200) return { response: 'sent' };
  if (sent.itemCount !== 200) return { count: 'items', value: sent.itemCount };
  if (sent.requestItems !== 200) return { count: 'documents', value: sent.requestItems };
  if (sent.flagged !== 200) return { count: 'items', value: sent.flagged };
  if (sent.touched !== 0) return { label: 'items-touched' };

  if (answered.status !== 200) return { response: 'answered' };
  if (!answered.confirmOnMovement || !answered.requestItemAnswered || !answered.itemCleared) {
    return { label: 'not-answered' };
  }
  if (answered.remaining !== 199) return { count: 'remaining', value: answered.remaining };

  if (cancelled.status !== 200) return { response: 'cancelled' };
  if (cancelled.requestStatus !== 'cancelled') return { label: 'not-cancelled' };
  if (cancelled.stillFlagged !== 0) return { count: 'items', value: cancelled.stillFlagged };
  return true;
}
