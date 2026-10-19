import { buildPong, pingInputSchema } from '@pilotbin/shared';

import { defineCallable } from '../../../core/callable';

/** Phase 0 Spike A health check; public, touches no data (operation manifest: `ping`). */
export const ping = defineCallable({
  name: 'ping',
  input: pingInputSchema,
  handler: ({ input }) => buildPong(input),
});
