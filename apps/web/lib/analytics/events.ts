/**
 * The app's Google Analytics events (D-209). Names are lowercase with underscores (at most 40
 * characters); parameters are counts and fixed words only. Never a name, email, company name,
 * item name, note, ID or token: an event says what kind of thing happened, not to what.
 */
export interface AnalyticsEvents {
  sign_up: { method: 'password' | 'google' };
  login: { method: 'password' | 'google' };
  company_created: Record<string, never>;
  trial_started: Record<string, never>;
  item_created: Record<string, never>;
  import_completed: { row_count: number; status: 'completed' | 'completed_with_errors' };
  member_invited: { role: 'manager' | 'employee' };
  stock_updated: { direction: 'used' | 'added' | 'set' };
  delivery_received: Record<string, never>;
  low_stock_reported: Record<string, never>;
  follow_up_sent: Record<string, never>;
  qr_scanned: Record<string, never>;
  labels_printed: { label_count: number };
  item_ordered: { item_count: number };
  export_excel: Record<string, never>;
  analytics_viewed: Record<string, never>;
  checkout_started: { plan: string; interval: string };
  page_view: { page_location: string; page_title: string };
}

export type AnalyticsEventName = keyof AnalyticsEvents;

export type AnalyticsEvent = {
  [K in AnalyticsEventName]: { name: K; params: AnalyticsEvents[K] };
}[AnalyticsEventName];

const word = (value: unknown): string => (typeof value === 'string' ? value : '');

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/**
 * The event a successful callable stands for, or null. Read from the validated input and result
 * (lib/firebase/invoke.ts), so only calls that worked are counted.
 */
export function callableEvent(
  name: string,
  input: unknown,
  result: unknown,
): AnalyticsEvent | null {
  const data = record(input);
  switch (name) {
    case 'createItem':
      return { name: 'item_created', params: {} };
    case 'adjustStock': {
      if (data['mode'] === 'set') return { name: 'stock_updated', params: { direction: 'set' } };
      const delta = typeof data['delta'] === 'number' ? data['delta'] : 0;
      return { name: 'stock_updated', params: { direction: delta < 0 ? 'used' : 'added' } };
    }
    case 'receiveItem':
      return { name: 'delivery_received', params: {} };
    case 'reportLowStock':
      return { name: 'low_stock_reported', params: {} };
    case 'sendFollowUp':
      return { name: 'follow_up_sent', params: {} };
    case 'markOrdered': {
      const target = record(data['target']);
      const lines = Array.isArray(target['lines']) ? target['lines'].length : 1;
      return { name: 'item_ordered', params: { item_count: lines } };
    }
    case 'inviteMember':
      return {
        name: 'member_invited',
        params: { role: data['role'] === 'manager' ? 'manager' : 'employee' },
      };
    case 'exportData':
      return { name: 'export_excel', params: {} };
    case 'createCheckoutSession':
      return {
        name: 'checkout_started',
        params: { plan: word(data['planId']), interval: word(data['interval']) },
      };
    case 'commitImport': {
      const state = record(result);
      const status = state['status'];
      if (status !== 'completed' && status !== 'completed_with_errors') return null;
      const applied = record(state['progress'])['applied'];
      return {
        name: 'import_completed',
        params: { row_count: typeof applied === 'number' ? applied : 0, status },
      };
    }
    default:
      return null;
  }
}

/** The address a page view reports: origin and path only, never a query or fragment (tokens). */
export function safeLocation(href: string): string {
  const url = new URL(href);
  return `${url.origin}${url.pathname}`;
}
