'use client';

import { type CompanyId, type ItemDoc } from '@pilotbin/shared';
import Link from 'next/link';
import { useCallback, useRef, useState, type ReactNode, type Ref } from 'react';

import type { MenuAction } from '../../components/ui/menu-button';
import { FormAlert } from '../../components/ui/form-alert';
import { newRequestId } from '../../lib/ids';
import { companyHref } from '../../lib/routes/company-href';
import type { ReadOnlyEffect } from '../company/read-only-text';
import { changesEntitlement } from '../members/member-errors';
import { restockApi } from './api/restock-client';
import { ReportSheet, type ReportTarget } from './components/report-sheet';
import { RESTOCK_MESSAGES, restockErrorText, suggestedQuantity } from './restock-messages';

export interface RestockNotice {
  tone: 'success' | 'info' | 'error';
  text: string;
  /** Points to the item, where its report is shown (a second report refused, D-126). */
  itemId?: string;
}

/** The item fields a place passes to report it or follow it up. */
export interface RestockItem {
  id: string;
  item: Pick<
    ItemDoc,
    'name' | 'unit' | 'precision' | 'quantity' | 'reorderTarget' | 'status' | 'procurement'
  >;
}

export function reportTargetOf({ id, item }: RestockItem): ReportTarget {
  return {
    id,
    name: item.name,
    unit: item.unit,
    precision: item.precision,
    suggested: suggestedQuantity(item),
  };
}

/**
 * What an item's "⋯" menu offers for restocking (D-126), for every member: Report low stock when
 * nothing is open, Follow up while it is reported (the server says when it's too soon); nothing
 * on an order (the badge shows it) or an archived item. Off, with why, in a read-only company.
 */
export function restockMenuAction({
  listed,
  canWrite,
  readOnly,
  onReport,
  onFollowUp,
}: {
  listed: RestockItem;
  canWrite: boolean;
  readOnly: (effect: ReadOnlyEffect) => string;
  onReport: () => void;
  onFollowUp: () => void;
}): MenuAction | null {
  const { item } = listed;
  if (item.status !== 'active') return null;
  const state = item.procurement.state;
  if (state === 'ordered') return null;
  const label = state === 'reported' ? RESTOCK_MESSAGES.followUp : RESTOCK_MESSAGES.report;
  if (!canWrite) return { label, disabledReason: readOnly('restock') };
  return { label, onSelect: state === 'reported' ? onFollowUp : onReport };
}

/**
 * Report low stock and Follow up from a list (Items, the dashboard): the sheet, the follow-up
 * call, and one notice for what happened. `onChanged` re-reads the place's items so its badges
 * and menus show the new state.
 */
export function useRestockFlow({
  companyId,
  timeZone,
  onChanged,
  onEntitlementChange,
}: {
  companyId: CompanyId;
  timeZone: string | null;
  onChanged: () => void;
  onEntitlementChange: () => void;
}) {
  const [target, setTarget] = useState<ReportTarget | null>(null);
  const [notice, setNotice] = useState<RestockNotice | null>(null);
  const busy = useRef(false);

  const report = useCallback((listed: RestockItem) => {
    setNotice(null);
    setTarget(reportTargetOf(listed));
  }, []);

  const followUp = useCallback(
    async (listed: RestockItem) => {
      const rid = listed.item.procurement.requestId;
      if (rid === undefined || busy.current) return;
      busy.current = true;
      setNotice(null);
      try {
        await restockApi.sendFollowUp(companyId, newRequestId(), rid);
        setNotice({ tone: 'success', text: RESTOCK_MESSAGES.followedUp });
      } catch (error) {
        if (changesEntitlement(error)) onEntitlementChange();
        setNotice({ tone: 'error', text: restockErrorText(error, listed.item.name, timeZone) });
      } finally {
        busy.current = false;
      }
    },
    [companyId, timeZone, onEntitlementChange],
  );

  const sheet = (
    <ReportSheet
      companyId={companyId}
      target={target}
      timeZone={timeZone}
      onClose={() => {
        setTarget(null);
      }}
      onDone={(item, outcome) => {
        setTarget(null);
        setNotice(
          outcome.kind === 'reported'
            ? { tone: 'success', text: RESTOCK_MESSAGES.reported(item.name) }
            : { tone: 'info', text: RESTOCK_MESSAGES.alreadyReported(item.name), itemId: item.id },
        );
        onChanged();
      }}
      onEntitlementChange={onEntitlementChange}
    />
  );

  const clearNotice = () => {
    setNotice(null);
  };
  return { report, followUp, notice, clearNotice, sheet };
}

/** A restock notice, with "See the report" under it when it points to an item. */
export function RestockNoticeView({
  companyId,
  notice,
  noticeRef,
}: {
  companyId: CompanyId;
  notice: RestockNotice;
  noticeRef?: Ref<HTMLDivElement>;
}): ReactNode {
  const alert =
    noticeRef === undefined ? (
      <FormAlert tone={notice.tone}>{notice.text}</FormAlert>
    ) : (
      <FormAlert ref={noticeRef} tone={notice.tone}>
        {notice.text}
      </FormAlert>
    );
  if (notice.itemId === undefined) return alert;
  return (
    <div className="flex flex-col gap-1">
      {alert}
      <Link
        href={`${companyHref(companyId, 'item', { item: notice.itemId })}#restock`}
        className="inline-flex min-h-11 items-center self-start font-semibold text-link underline underline-offset-2"
      >
        {RESTOCK_MESSAGES.seeReport}
      </Link>
    </div>
  );
}
