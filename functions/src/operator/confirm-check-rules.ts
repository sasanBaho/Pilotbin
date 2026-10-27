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

/** A member's query or sum over REST (firestore-rest.ts), reduced to what the verdict needs. */
export type AudienceRead =
  | { kind: 'ok'; ids: readonly string[] }
  | { kind: 'sum'; value: number }
  | { kind: 'index-building' }
  | { kind: 'index-missing' }
  | { kind: 'refused'; status: number };

/**
 * cloud-check-items' audience line (D-111): one request to the manager only and one to everyone,
 * each about one item; a send naming a removed account; then the employee's reads, as the app
 * makes them, under the real rules and indexes.
 */
export interface AudienceFlow {
  toManager: { status: number; code: string | undefined; id: string };
  toEveryone: { status: number; code: string | undefined; id: string };
  /** The fields on the manager-only request: audience, keys and its own ID, as sent. */
  stored: boolean;
  /** A send naming a removed member: MEMBER_NOT_FOUND, with nothing written. */
  removed: { status: number; code: string | undefined; wroteAnything: boolean };
  /** The employee's get of the manager-only request: must be refused (403). */
  employeeGet: number;
  /** The employee's two open-request lists: 'everyone', then their own uid. */
  listEveryone: AudienceRead;
  listMine: AudienceRead;
  /** The banner: the sum of `remaining` over each. */
  sumEveryone: AudienceRead;
  sumMine: AudienceRead;
  /** The item page's query for the manager-only request, with the 'everyone' key: empty. */
  itemPage: AudienceRead;
}

export type AudienceVerdict =
  | true
  | {
      label:
        | 'index-building'
        | 'index-missing'
        | 'reads-allowed'
        | 'wrong-results'
        | 'wrong-audience'
        | 'writes-allowed';
    }
  | { count: 'remaining'; value: number }
  | { httpStatus: number }
  | { response: 'toManager' | 'toEveryone' | 'removed' };

export function audienceFlowVerdict(flow: AudienceFlow): AudienceVerdict {
  const { toManager, toEveryone, removed } = flow;
  if (toManager.status !== 200 || toManager.id === '') return { response: 'toManager' };
  if (toEveryone.status !== 200 || toEveryone.id === '') return { response: 'toEveryone' };
  if (!flow.stored) return { label: 'wrong-audience' };
  if (removed.status === 200 || removed.wroteAnything) return { label: 'writes-allowed' };
  if (removed.code !== 'MEMBER_NOT_FOUND') return { response: 'removed' };

  if (flow.employeeGet === 200) return { label: 'reads-allowed' };
  if (flow.employeeGet !== 403) return { httpStatus: flow.employeeGet };

  const reads = [flow.listEveryone, flow.listMine, flow.sumEveryone, flow.sumMine, flow.itemPage];
  for (const kind of ['index-building', 'index-missing'] as const) {
    if (reads.some((read) => read.kind === kind)) return { label: kind };
  }
  for (const read of reads) if (read.kind === 'refused') return { httpStatus: read.status };

  const ids = (read: AudienceRead) => (read.kind === 'ok' ? read.ids : []);
  const listed = [...ids(flow.listEveryone), ...ids(flow.listMine)];
  if (listed.includes(toManager.id)) return { label: 'reads-allowed' };
  if (!ids(flow.listEveryone).includes(toEveryone.id)) return { label: 'wrong-results' };
  if (flow.itemPage.kind !== 'ok' || flow.itemPage.ids.length !== 0) {
    return { label: 'reads-allowed' };
  }
  // The banner: the everyone request's one item, and nothing addressed to the employee alone.
  const sum = (read: AudienceRead) => (read.kind === 'sum' ? read.value : -1);
  if (sum(flow.sumEveryone) !== 1) return { count: 'remaining', value: sum(flow.sumEveryone) };
  if (sum(flow.sumMine) !== 0) return { count: 'remaining', value: sum(flow.sumMine) };
  return true;
}
