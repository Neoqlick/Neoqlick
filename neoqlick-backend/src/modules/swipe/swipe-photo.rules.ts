import type { SwipeReportReason } from '../../generated/prisma/client.js';
import { isSameImage } from './swipe-image.js';

export { isSameImage };

const DAY_MS = 24 * 60 * 60 * 1000;

/** A photo the team keeps after its owner deleted it goes for good this long after (6.2). */
export const KEPT_PHOTO_MS = 30 * 24 * 60 * 60 * 1000;

/** What a team rejection leaves in a row its owner had deleted, once its 30 days are over. */
export const KEPT_REJECT_REASON = 'Kept 30 days after its owner deleted it';

/**
 * The reasons whose photo is hidden with its copies, refuses the same image from anybody while the
 * case is open, and refuses to be published while a copy's case is open (6.2, "what is hidden
 * stays hidden").
 */
export const COPY_REASONS: readonly SwipeReportReason[] = ['MINOR', 'NON_CONSENSUAL'];

export function hidesCopies(reason: SwipeReportReason): boolean {
  return COPY_REASONS.includes(reason);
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

/** What the old PENDING photos are told when the job rejects one whose image is refused. */
export const REFUSED_PENDING_REASON = 'This image was removed from Swipe and cannot be uploaded';

/** Uploads counted today: a count older than 24 hours is as good as none (the counter of 6.2). */
export function uploadsToday(
  count: number | null,
  since: Date | null,
  now: Date,
): { count: number; since: Date | null } {
  if (count === null || since === null || now.getTime() - since.getTime() >= DAY_MS) {
    return { count: 0, since: null };
  }
  return { count, since };
}
