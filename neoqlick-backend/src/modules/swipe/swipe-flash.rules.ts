/** Rules of Flash's publishing (architecture 6.2.1.1 and 6.2.1.7). */
import { randomBytes } from 'node:crypto';
import { REF_ALPHABET } from './swipe-ref.js';

const HOUR_MS = 60 * 60 * 1000;

/** A Flash ends this long after it is published. */
export const FLASH_LIFETIME_MS = 24 * HOUR_MS;
/** Publishing pauses when the oldest unreviewed LIVE Flash is older than this (O5). */
export const FLASH_QUEUE_PAUSE_MS = 12 * HOUR_MS;
/**
 * An open MINOR report blocks publishing for this long (O7). The team's confirmation (`confirmedAt`,
 * built with B4) must extend the check in `publishingProblem` and `authorStateWith`: a confirmed
 * report keeps blocking after these hours.
 */
export const MINOR_BLOCK_MS = 24 * HOUR_MS;

export interface FlashLimits {
  /** Live Flashes per author. */
  live: number;
  /** Flashes per author in the last 24 hours, whatever became of them. */
  perDay: number;
  /** Live Flashes on the whole server. */
  serverCap: number;
}

export const DEFAULT_FLASH_LIMITS: Readonly<FlashLimits> = {
  live: 3,
  perDay: 5,
  serverCap: 10_000,
};

export const FLASH_LIMITS = Symbol('FLASH_LIMITS');

/** `F` and 9 characters: 10 long, so it never equals a photo's reference of 8. */
export function newFlashRef(): string {
  const bytes = randomBytes(9);
  return `F${Array.from(bytes, (byte) => REF_ALPHABET[byte % REF_ALPHABET.length]).join('')}`;
}

/** Which limit a publish ran into. */
export type FlashLimitReached = 'LIVE' | 'DAY' | 'SERVER';

/** The stages at which a stale review queue pauses publishing (O5). */
export function queuePauses(stage: string): boolean {
  return stage === 'INVITED' || stage === 'EVERYONE';
}
