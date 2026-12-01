import type { AdminPhoto } from '@/lib/api/swipe';

type Publishable = Pick<AdminPhoto, 'status'> & { deletedAt?: string | null };

/**
 * Whether the panel offers "Publish". The API refuses a photo its owner deleted (the team keeps it
 * only until it decides), so no button is shown for it. An open case it cannot know here: that is
 * the 409 of `publishConflict`. An old API sends no `deletedAt`: the button stays.
 */
export function canPublishPhoto(photo: Publishable): boolean {
  return (photo.status === 'HIDDEN' || photo.status === 'PENDING') && !photo.deletedAt;
}

export type PhotoConflict = 'deleted' | 'case' | 'changed';

/** Which of the API's 409s on a photo decision this is (the API's own text is English). */
export function photoConflict(detail: string | undefined): PhotoConflict {
  if (detail && /deleted/i.test(detail)) return 'deleted';
  if (detail && /\b(report|removal request)s?\b/i.test(detail)) return 'case';
  return 'changed';
}
