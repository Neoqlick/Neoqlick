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

export type PhotoConflict = 'deleted' | 'case' | 'changed';

/** Which of the API's 409s on a photo decision this is, by its `code` (an old API sends none). */
export function photoConflict(code: string | undefined): PhotoConflict {
  if (code === 'PHOTO_DELETED') return 'deleted';
  if (code === 'PHOTO_CASE_OPEN') return 'case';
  return 'changed';
}
