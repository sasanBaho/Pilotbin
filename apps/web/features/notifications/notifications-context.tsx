'use client';

import type { CompanyId, MemberRole } from '@pilotbin/shared';
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';

import { useAuth } from '../auth/auth-provider';
import { useCardValue, type CardState } from '../dashboard/queries/use-card-value';
import { notificationsApi } from './queries/notification-queries';

export interface Notifications {
  /** Items left for this person to confirm: the banner's two sums, read once for the page. */
  toConfirm: ReturnType<typeof useCardValue<number>>;
  /** A manager's open requests (null for an employee). */
  openRequests: CardState<number> | null;
  /** On Home: the dashboard passes on the number its own list of open requests read. */
  reportOpenRequests: Dispatch<SetStateAction<CardState<number>>>;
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
 */
export function NotificationsProvider({
  companyId,
  role,
  openRequestsFromPage,
  children,
}: {
  companyId: CompanyId;
  role: MemberRole;
  openRequestsFromPage: boolean;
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

  const value = useMemo(
    () => ({ toConfirm, openRequests, reportOpenRequests }),
    [toConfirm, openRequests],
  );
  return <NotificationsContext value={value}>{children}</NotificationsContext>;
}
