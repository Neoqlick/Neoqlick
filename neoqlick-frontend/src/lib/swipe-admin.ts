import type { AdminPhoto } from '@/lib/api/swipe';

type Publishable = Pick<AdminPhoto, 'status'> & { deletedAt?: string | null };

/**
 * Whether the panel offers "Publish": only a HIDDEN photo (photos are LIVE from the start, so
 * there is nothing else to approve; the API answers 409 to anything but HIDDEN). The API also
 * refuses a photo its owner deleted (the team keeps it only until it decides), so no button is
 * shown for it. An open case it cannot know here: that is the 409 of `photoConflict`. An old API
 * sends no `deletedAt`: the button stays.
 */
export function canPublishPhoto(photo: Publishable): boolean {
  return photo.status === 'HIDDEN' && !photo.deletedAt;
}

/** Reports where seeing whether it is the same person helps; not SPAM, HARASSMENT and the like. */
export function comparesWithVerification(reason: string): boolean {
  return reason === 'MINOR' || reason === 'NON_CONSENSUAL' || reason === 'STOLEN';
}

/** The archive is "near" its cap from this share of it. */
export const ARCHIVE_NEAR_SHARE = 0.9;

export type ArchiveLevel = 'normal' | 'near' | 'paused';

/** What the overview's disk banner says: paused wins, then near the cap, else normal. */
export function archiveLevel(usage: {
  usedBytes: number;
  maxBytes: number;
  paused: boolean;
}): ArchiveLevel {
  if (usage.paused) return 'paused';
  return usage.maxBytes > 0 && usage.usedBytes / usage.maxBytes >= ARCHIVE_NEAR_SHARE
    ? 'near'
    : 'normal';
}

/** The bar's fill, 0 to 100. */
export function archivePercent(usage: { usedBytes: number; maxBytes: number }): number {
  if (usage.maxBytes <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((usage.usedBytes / usage.maxBytes) * 100)));
}

export type PhotoConflict = 'deleted' | 'case' | 'changed';

/** Which of the API's 409s on a photo decision this is, by its `code` (an old API sends none). */
export function photoConflict(code: string | undefined): PhotoConflict {
  if (code === 'PHOTO_DELETED') return 'deleted';
  if (code === 'PHOTO_CASE_OPEN') return 'case';
  return 'changed';
}
