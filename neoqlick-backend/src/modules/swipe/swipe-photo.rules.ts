import type { SwipeReportReason } from '../../generated/prisma/client.js';
import { hashDistance, SAME_IMAGE_DISTANCE } from './swipe-image.js';

/** A photo the team keeps after its owner deleted it goes for good this long after (6.2). */
export const KEPT_PHOTO_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The reasons whose photo is hidden with its copies, refuses the same image from anybody while the
 * case is open, and refuses to be published while a copy's case is open (6.2, "what is hidden
 * stays hidden").
 */
export const COPY_REASONS: readonly SwipeReportReason[] = ['MINOR', 'NON_CONSENSUAL'];

export function hidesCopies(reason: SwipeReportReason): boolean {
  return COPY_REASONS.includes(reason);
}

/** Whether two photos show the same image (dHash within `SAME_IMAGE_DISTANCE` bits). */
export function isSameImage(a: string, b: string): boolean {
  return hashDistance(a, b) <= SAME_IMAGE_DISTANCE;
}

/**
 * The hashes an upload is compared with: the uploader's own HIDDEN or REJECTED photos (deleted ones
 * included), the HIDDEN photos of anybody with an open MINOR or NON_CONSENSUAL case, and the
 * blocked images. A STOLEN case only refuses the person who was reported: it is in the first list
 * and never in the second, so the victim's own photo is accepted.
 */
export interface RefusedHashes {
  own: readonly string[];
  openCases: readonly string[];
  blocked: readonly string[];
}

export function isRefusedImage(hash: string, refused: RefusedHashes): boolean {
  return [...refused.own, ...refused.openCases, ...refused.blocked].some((other) =>
    isSameImage(hash, other),
  );
}
