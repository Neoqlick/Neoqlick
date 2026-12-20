import sharp from 'sharp';
import { dHash, hashDistance, SAME_IMAGE_DISTANCE, setBits } from '../swipe/swipe-image.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A decision hold: a photo the team opened and the person withdrew keeps this long. */
export const HOLD_MS = DAY_MS;
/** A possible minor's file is kept this long for the authorities. */
export const QUARANTINE_MS = 90 * DAY_MS;
/** The team lets a member see their approved photo again for this long. */
export const COPY_GRANT_MS = 7 * DAY_MS;

/**
 * Bits of 64 within which a verification photo is taken as another account's verification photo.
 * Stricter than `SAME_IMAGE_DISTANCE` because verification photos look alike (same pose, plain
 * background). To be tuned once real data exists.
 */
export const OTHER_VERIFICATION_DISTANCE = 4;

/** A hash with almost no bits set, or almost all, has no structure to say which image it is. */
const MIN_BITS = 12;
const MAX_BITS = 52;
const informative = (hash: string): boolean => {
  const bits = setBits(hash);
  return bits >= MIN_BITS && bits <= MAX_BITS;
};

/** The photo's fingerprint and its mirror's, computed in memory from the re-encoded image. */
export async function verificationFingerprints(image: Buffer): Promise<[string, string]> {
  const [plain, mirror] = await Promise.all([dHash(image), mirrorHash(image)]);
  return [plain, mirror];
}

async function mirrorHash(image: Buffer): Promise<string> {
  return dHash(await sharp(image).flop().toBuffer());
}

/** Why a photo is refused, or null. */
export type PhotoRefusal = 'REFUSED' | 'ALREADY_USED' | null;

const within = (
  fingerprints: readonly string[],
  stored: readonly (string | null)[],
  distance: number,
  onlyInformative: boolean,
): boolean =>
  fingerprints.some((fingerprint) => {
    if (onlyInformative && !informative(fingerprint)) return false;
    return stored.some(
      (other) =>
        other !== null &&
        (!onlyInformative || informative(other)) &&
        hashDistance(fingerprint, other) <= distance,
    );
  });

/**
 * The checks of an upload, in order: a blocked image (any structure counts: it is the cautious
 * side), a copy of one of the person's own images, and a copy of another account's verification
 * photo (a stricter distance). A match is either of the two fingerprints.
 */
export function refusalOf(
  fingerprints: readonly string[],
  lists: { blocked: readonly string[]; own: readonly string[]; others: readonly string[] },
): PhotoRefusal {
  if (within(fingerprints, lists.blocked, SAME_IMAGE_DISTANCE, false)) return 'REFUSED';
  if (within(fingerprints, lists.own, SAME_IMAGE_DISTANCE, true)) return 'ALREADY_USED';
  if (within(fingerprints, lists.others, OTHER_VERIFICATION_DISTANCE, true)) return 'REFUSED';
  return null;
}
