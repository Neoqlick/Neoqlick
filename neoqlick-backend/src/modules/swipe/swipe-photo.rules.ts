import type { SwipeReportReason } from '../../generated/prisma/client.js';
import { isSameImage } from './swipe-image.js';

export { isSameImage };

/** A photo the team keeps after its owner deleted it goes for good this long after. */
export const KEPT_PHOTO_MS = 30 * 24 * 60 * 60 * 1000;

/** What a team rejection leaves in a row its owner had deleted, once its 30 days are over. */
export const KEPT_REJECT_REASON = 'Kept 30 days after its owner deleted it';

/**
 * The reasons whose photo is hidden with its copies, refuses the same image from anybody while the
 * case is open, and refuses to be published while a copy's case is open ("what is hidden
 * stays hidden").
 */
export const COPY_REASONS: readonly SwipeReportReason[] = ['MINOR', 'NON_CONSENSUAL'];

export function hidesCopies(reason: SwipeReportReason): boolean {
  return COPY_REASONS.includes(reason);
}

/** What the old PENDING photos are told when the job rejects one whose image is refused. */
export const REFUSED_PENDING_REASON = 'This image was removed from Swipe and cannot be uploaded';

/**
 * The files a photo row holds: its file and, for a video, its cover. A video still in processing
 * or failed has no file, and the cover is made at the end.
 */
export function photoFiles(photo: {
  storageKey: string | null;
  posterKey: string | null;
}): string[] {
  return [photo.storageKey, photo.posterKey].filter((key): key is string => key !== null);
}
