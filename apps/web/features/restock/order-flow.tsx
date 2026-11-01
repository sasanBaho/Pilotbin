'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useState } from 'react';

import { EMPLOYEE_SWITCH_MESSAGES } from '../company/employee-access';
import { ArrivalSheet, type ArrivalTarget } from './components/arrival-sheet';
import { MarkOrderedSheet, type OrderTarget } from './components/mark-ordered-sheet';
import { ReasonSheet, type ReasonTarget } from './components/reason-sheet';
import { ReceiveSheet, type Received, type ReceiveTarget } from './components/receive-sheet';
import { ORDER_MESSAGES } from './restock-messages';
import type { RestockNotice } from './restock-flow';

/**
 * The order sheets in one place (D-128): Mark as ordered, Don't order, Cancel order, Change
 * arrival date and Receive delivery, with one notice for what happened. The item page's restock
 * card and Items → Restock both use it; `onChanged` re-reads what the place shows, and
 * `onReceived` gets a delivery's (or an Add stock's) result, so the item page can show the new
 * quantity without a read.
 */
export function useOrderFlow({
  companyId,
  timeZone,
  canReceive = true,
  onChanged,
  onReceived,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  timeZone: string | null;
  /**
   * This member may receive deliveries (D-135), live. A delivery refused because a manager turned
   * it off meanwhile closes the sheet and says so (§5.3).
   */
  canReceive?: boolean;
  onChanged: () => void;
  onReceived?: (target: ReceiveTarget, received: Received) => void;
  onEntitlementChange: () => void;
}) {
  const [order, setOrder] = useState<OrderTarget | null>(null);
  const [reason, setReason] = useState<ReasonTarget | null>(null);
  const [arrival, setArrival] = useState<ArrivalTarget | null>(null);
  const [receive, setReceive] = useState<ReceiveTarget | null>(null);
  const [notice, setNotice] = useState<RestockNotice | null>(null);

  const open = {
    order: (target: OrderTarget) => {
      setNotice(null);
      setOrder(target);
    },
    reason: (target: ReasonTarget) => {
      setNotice(null);
      setReason(target);
    },
    arrival: (target: ArrivalTarget) => {
      setNotice(null);
      setArrival(target);
    },
    receive: (target: ReceiveTarget) => {
      setNotice(null);
      setReceive(target);
    },
  };

  const sheets = (
    <>
      <MarkOrderedSheet
        companyId={companyId}
        target={order}
        timeZone={timeZone}
        onClose={() => {
          setOrder(null);
        }}
        onDone={(count) => {
          setOrder(null);
          setNotice({ tone: 'success', text: ORDER_MESSAGES.ordered(count) });
          onChanged();
        }}
        onStale={(text) => {
          setOrder(null);
          setNotice({ tone: 'info', text });
          onChanged();
        }}
        onEntitlementChange={onEntitlementChange}
      />
      <ReasonSheet
        companyId={companyId}
        target={reason}
        timeZone={timeZone}
        onClose={() => {
          setReason(null);
        }}
        onDone={(_, text) => {
          setReason(null);
          setNotice({ tone: 'success', text });
          onChanged();
        }}
        onEntitlementChange={onEntitlementChange}
      />
      <ArrivalSheet
        companyId={companyId}
        target={arrival}
        timeZone={timeZone}
        onClose={() => {
          setArrival(null);
        }}
        onDone={(text) => {
          setArrival(null);
          setNotice({ tone: 'success', text });
          onChanged();
        }}
        onEntitlementChange={onEntitlementChange}
      />
      <ReceiveSheet
        companyId={companyId}
        target={receive}
        timeZone={timeZone}
        canReceive={canReceive}
        onClose={() => {
          setReceive(null);
        }}
        onTurnedOff={() => {
          setReceive(null);
          setNotice({ tone: 'info', text: EMPLOYEE_SWITCH_MESSAGES.justTurnedOff });
          onChanged();
        }}
        onDone={(target, received) => {
          setReceive(null);
          setNotice({ tone: 'success', text: received.text });
          onReceived?.(target, received);
          onChanged();
        }}
        onEntitlementChange={onEntitlementChange}
      />
    </>
  );

  return {
    open,
    sheets,
    notice,
    clearNotice: () => {
      setNotice(null);
    },
  };
}
