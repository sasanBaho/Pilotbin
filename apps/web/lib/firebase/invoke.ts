import { httpsCallable } from 'firebase/functions';
import type { z } from 'zod';

import { trackEvent } from '../analytics/analytics';
import { callableEvent } from '../analytics/events';
import { getFunctionsClient } from './client';

/**
 * Validates the input, calls the callable, validates the result (D-067). `timeoutMs` replaces the
 * SDK's 70 s wait for a callable that may run longer (exportData: its own 300 s, D-173). A call
 * that worked is counted in Google Analytics when the person allowed it (D-209).
 */
export async function invoke<I extends z.ZodType, O extends z.ZodType>(
  name: string,
  input: I,
  output: O,
  data: z.input<I>,
  options: { timeoutMs?: number } = {},
): Promise<z.output<O>> {
  const payload = input.parse(data);
  const callable = httpsCallable<z.output<I>>(
    getFunctionsClient(),
    name,
    options.timeoutMs === undefined ? undefined : { timeout: options.timeoutMs },
  );
  const result = output.parse((await callable(payload)).data);
  trackEvent(callableEvent(name, payload, result));
  return result;
}
