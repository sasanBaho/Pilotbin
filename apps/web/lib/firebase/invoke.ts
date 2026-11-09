import { httpsCallable } from 'firebase/functions';
import type { z } from 'zod';

import { getFunctionsClient } from './client';

/**
 * Validates the input, calls the callable, validates the result (D-067). `timeoutMs` replaces the
 * SDK's 70 s wait for a callable that may run longer (exportData: its own 300 s, D-173).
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
  return output.parse((await callable(payload)).data);
}
