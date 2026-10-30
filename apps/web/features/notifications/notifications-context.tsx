'use client';

import type { CompanyId, MemberRole } from '@pilotbin/shared';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';

import { useAuth } from '../auth/auth-provider';
import { useCardValue, type CardState } from '../dashboard/queries/use-card-value';
import { notificationsApi } from './queries/notification-queries';
import { readRequestsSeen, writeRequestsSeen } from './requests-seen';

export interface Notifications {
  /** Items left for this person to confirm: the banner's two sums, read once for the page. */
  toConfirm: ReturnType<typeof useCardValue<number>>;
  /** A manager's open requests (null for an employee). */
  openRequests: CardState<number> | null;
  /** On Home: the dashboard passes on the number its own list of open requests read. */
  reportOpenRequests: Dispatch<SetStateAction<CardState<number>>>;
  /** A manager's requests with new answers since they last looked (D-121; null for employees). */
  requestAnswers: CardState<number> | null;
  /** Activity → Requests is on show: answers so far are seen, on this device. */
  markRequestsSeen: () => void;
  /** A manager's pending low-stock reports and overdue orders (D-126; null for employees). */
  lowStockReports: CardState<number> | null;
  ordersOverdue: CardState<number> | null;
  /** On Items → Restock: the page passes on the counts its tabs read (D-128). */
  reportRestock: Dispatch<SetStateAction<RestockShared>>;
}

/** The two restock counts a page shares with the bell. */
export interface RestockShared {
  pending: CardState<number>;
  overdue: CardState<number>;
}

const NotificationsContext = createContext<Notifications | null>(null);

/** The shell's shared counts; null outside the shell (a page rendered alone reads its own). */
export function useNotifications(): Notifications | null {
  return useContext(NotificationsContext);
}

/**
 * What the bell counts (D-118), read once per page load by the shell and again when the page
 * comes back into view: the to-confirm sums for every member (the banner and the dashboard use
 * these, never reading their own), and for managers one `count()` of the open requests, except
 * where the page already lists them (`openRequestsFromPage`, Home), which reports its number.
 * Managers' restock lines (D-126): the pending reports' and the overdue orders' `count()`s, on
 * every page except Items → Restock (`restockFromPage`, D-128), whose tabs count them and report
 * them, so the bell follows every action there without a read of its own.
 */
export function NotificationsProvider({
  companyId,
  role,
  openRequestsFromPage,
  restockFromPage,
  children,
}: {
  companyId: CompanyId;
  role: MemberRole;
  openRequestsFromPage: boolean;
  restockFromPage: boolean;
  children: ReactNode;
}) {
  const auth = useAuth();
  const uid = auth.status === 'signed_in' ? auth.user.uid : null;
  const isManager = role === 'manager';
  const toConfirm = useCardValue(
    useCallback(() => notificationsApi.itemsToConfirm(companyId, uid ?? ''), [companyId, uid]),
    uid !== null,
  );
  const counted = useCardValue(
    useCallback(() => notificationsApi.openRequestCount(companyId), [companyId]),
    isManager && !openRequestsFromPage,
  );
  const [reported, reportOpenRequests] = useState<CardState<number>>({ status: 'loading' });
  const openRequests = !isManager ? null : openRequestsFromPage ? reported : counted.state;

  // Requests with new answers (D-121): since this manager last looked, on this device. The first
  // time, "now" is recorded and nothing is counted (no read).
  const answers = useCardValue(
    useCallback(() => {
      if (uid === null) return Promise.resolve(0);
      const since = readRequestsSeen(uid, companyId);
      if (since === null) {
        writeRequestsSeen(uid, companyId, Date.now());
        return Promise.resolve(0);
      }
      return notificationsApi.requestAnswersCount(companyId, since);
    }, [companyId, uid]),
    isManager && uid !== null,
  );
  /** Looked at Requests: shown as 0 until the next read (which counts from now). */
  const [answersSeen, setAnswersSeen] = useState(false);
  useEffect(() => {
    setAnswersSeen(false);
  }, [answers.state]);
  const markRequestsSeen = useCallback(() => {
    if (uid === null) return;
    writeRequestsSeen(uid, companyId, Date.now());
    setAnswersSeen(true);
  }, [companyId, uid]);
  const requestAnswers: CardState<number> | null = !isManager
    ? null
    : answersSeen
      ? { status: 'ready', value: 0 }
      : answers.state;

  // Restock (D-126): managers only, on every page but Items → Restock, which reports its own.
  const reports = useCardValue(
    useCallback(() => notificationsApi.restockCount(companyId, 'pending'), [companyId]),
    isManager && !restockFromPage,
  );
  const overdue = useCardValue(
    useCallback(() => notificationsApi.restockCount(companyId, 'overdue'), [companyId]),
    isManager && !restockFromPage,
  );
  const [restockShared, reportRestock] = useState<RestockShared>({
    pending: { status: 'loading' },
    overdue: { status: 'loading' },
  });
  const lowStockReports = !isManager
    ? null
    : restockFromPage
      ? restockShared.pending
      : reports.state;
  const ordersOverdue = !isManager ? null : restockFromPage ? restockShared.overdue : overdue.state;

  const value = useMemo(
    () => ({
      toConfirm,
      openRequests,
      reportOpenRequests,
      requestAnswers,
      markRequestsSeen,
      lowStockReports,
      ordersOverdue,
      reportRestock,
    }),
    [toConfirm, openRequests, requestAnswers, markRequestsSeen, lowStockReports, ordersOverdue],
  );
  return <NotificationsContext value={value}>{children}</NotificationsContext>;
}
