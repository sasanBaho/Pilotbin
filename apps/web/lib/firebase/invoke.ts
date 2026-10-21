import { httpsCallable } from 'firebase/functions';
import type { z } from 'zod';

import { getFunctionsClient } from './client';

/** Validates the input, calls the callable, validates the result (D-067). */
export async function invoke<I extends z.ZodType, O extends z.ZodType>(
  name: string,
  input: I,
  output: O,
  data: z.input<I>,
): Promise<z.output<O>> {
  const payload = input.parse(data);
  const callable = httpsCallable<z.output<I>>(getFunctionsClient(), name);
  return output.parse((await callable(payload)).data);
}
