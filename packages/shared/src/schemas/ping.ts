import { z } from 'zod';

export const PING_ECHO_MAX_LENGTH = 64;

export const pingInputSchema = z.strictObject({
  echo: z.string().trim().max(PING_ECHO_MAX_LENGTH).optional(),
});

export type PingInput = z.infer<typeof pingInputSchema>;

export const pingResultSchema = z.strictObject({
  message: z.literal('pong'),
  echo: z.string().nullable(),
  sharedVersion: z.string(),
});

export type PingResult = z.infer<typeof pingResultSchema>;
