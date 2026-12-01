import type { MyPhoto } from '@/lib/api/swipe';

/**
 * Whether a person has a photo others can see on their card: LIVE and public (the private album
 * never shows as a card). "Share yours" and the "no photos" lead go by this, not by `canUpload`,
 * which no longer says anything about having photos.
 */
export function hasLivePhoto(photos: ReadonlyArray<Pick<MyPhoto, 'status' | 'inAlbum'>>): boolean {
  return photos.some((photo) => photo.status === 'LIVE' && !photo.inAlbum);
}
