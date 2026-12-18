import 'server-only';

import { randomInt } from 'node:crypto';

import type { DrawRng } from '@/lib/engine';

const CRYPTO_RANGE = 0x1_0000_0000;

/** A stateless CSPRNG adapter; each draw asks node:crypto for fresh entropy. */
export function cryptoRng(): DrawRng {
  return () => randomInt(CRYPTO_RANGE) / CRYPTO_RANGE;
}
