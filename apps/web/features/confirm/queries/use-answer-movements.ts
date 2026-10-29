'use client';

import type { CompanyId } from '@pilotbin/shared';
import { useEffect, useRef, useState } from 'react';

import { requestsApi, type AnswerMovement, type RequestItemEntry } from '../api/requests-page';

/**
 * What each answered item on show did (D-121): its movement, read once per page of items (the
 * IDs not read yet). A failed read leaves those answers in their plain words.
 */
export function useAnswerMovements(
  companyId: CompanyId,
  entries: readonly RequestItemEntry[],
): ReadonlyMap<string, AnswerMovement> {
  const [found, setFound] = useState<ReadonlyMap<string, AnswerMovement>>(() => new Map());
  const [asked, setAsked] = useState<ReadonlySet<string>>(() => new Set());
  const wanted = entries
    .map(({ item }) => (item.status === 'answered' ? item.movementId : undefined))
    .filter((id): id is string => id !== undefined && !asked.has(id));
  const key = wanted.join(',');

  // Only leaving the page drops an answer on its way: marking IDs as asked re-renders with a new
  // (empty) key, which must not cancel the read already running.
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  useEffect(() => {
    if (key === '') return;
    const ids = key.split(',');
    setAsked((before) => new Set([...before, ...ids]));
    requestsApi
      .answers(companyId, ids)
      .then((movements) => {
        if (mounted.current) setFound((before) => new Map([...before, ...movements]));
      })
      .catch(() => undefined);
  }, [companyId, key]);

  return found;
}
