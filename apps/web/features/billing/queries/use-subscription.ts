'use client';

import { subscriptionDocSchema, type CompanyId, type SubscriptionDoc } from '@pilotbin/shared';
import { doc, onSnapshot } from 'firebase/firestore';
import { useEffect, useState } from 'react';

import { getDb } from '../../../lib/firebase/client';

export type SubscriptionState =
  { state: 'loading' } | { state: 'error' } | { state: 'ready'; subscription: SubscriptionDoc };

/**
 * The company's subscription, live (managers may read it, D-178 §15): after Checkout the page
 * changes by itself when the webhook has written the new plan. Off for anyone else.
 */
export function useSubscription(companyId: CompanyId, enabled: boolean): SubscriptionState {
  const [state, setState] = useState<SubscriptionState>({ state: 'loading' });
  useEffect(() => {
    if (!enabled) return undefined;
    setState({ state: 'loading' });
    return onSnapshot(
      doc(getDb(), 'companies', companyId, 'billing', 'subscription'),
      (snapshot) => {
        const parsed = subscriptionDocSchema.safeParse(snapshot.data());
        setState(
          parsed.success ? { state: 'ready', subscription: parsed.data } : { state: 'error' },
        );
      },
      () => {
        setState({ state: 'error' });
      },
    );
  }, [companyId, enabled]);
  return state;
}
