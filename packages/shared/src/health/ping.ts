import { SHARED_CONTRACT_VERSION } from '../constants/index';
import type { PingInput, PingResult } from '../schemas/ping';

/**
 * Pure response builder for the `ping` callable. It lives here (not in functions) so the
 * Phase 0 spike proves code from packages/shared is bundled into the deployed function.
 */
export function buildPong(input: PingInput): PingResult {
  const echo = input.echo?.normalize('NFKC');
  return {
    message: 'pong',
    echo: echo === undefined || echo === '' ? null : echo,
    sharedVersion: SHARED_CONTRACT_VERSION,
  };
}
