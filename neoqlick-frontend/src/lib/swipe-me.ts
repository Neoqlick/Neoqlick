import type { MeFragmentMap } from './me-fragments';
import { profileHref } from './profile-address';

/**
 * Swipe's "My profile" (design "My profile", version 3): the pages, where the old anchors of
 * `/photos` lead, what is still missing and how the photos are told apart. Pure: the pages, the
 * actions and the tests share it.
 */

/** The sections of "My profile", in the order of the sub-navigation; each is a page of its own. */
export const SWIPE_ME_SECTIONS = [
  'profile',
  'search',
  'privacy',
  'notifications',
  'verification',
  'blocked',
] as const;
export type SwipeMeSection = (typeof SWIPE_ME_SECTIONS)[number];

/** A page of "My profile" as a link inside Swipe (the home without a section). */
export function swipeMeHref(section?: SwipeMeSection, anchor?: string): string {
  return `/swipe/me${section ? `/${section}` : ''}${anchor ? `#${anchor}` : ''}`;
}

/** The home's photo tabs: the public photos and the private album. */
export const SWIPE_ME_TABS = ['photos', 'album'] as const;
export type SwipeMeTab = (typeof SWIPE_ME_TABS)[number];

/** The tab a `?tab=` asks for: anything but `album` is the public photos. */
export function swipeMeTab(value: string | string[] | undefined): SwipeMeTab {
  return (Array.isArray(value) ? value[0] : value) === 'album' ? 'album' : 'photos';
}

/**
 * Where the anchors of the old `/photos` page lead (the ids its sections had). `swipe-photos` is
 * the id the home keeps on its public photos, so it is never moved (the page has it).
 */
export const SWIPE_ME_FRAGMENTS: MeFragmentMap = {
  'swipe-album': { section: '', search: 'tab=album', anchor: 'swipe-album' },
  album: { section: '', search: 'tab=album', anchor: 'swipe-album' },
  photos: { section: '', anchor: 'swipe-photos' },
  'swipe-profile': { section: 'profile' },
  profile: { section: 'profile' },
  'swipe-search': { section: 'search' },
  'swipe-privacy': { section: 'privacy' },
  'swipe-push': { section: 'notifications', anchor: 'swipe-push' },
  push: { section: 'notifications', anchor: 'swipe-push' },
  notifications: { section: 'notifications' },
  'swipe-verification': { section: 'verification' },
  verification: { section: 'verification' },
  'swipe-blocks': { section: 'blocked' },
  blocks: { section: 'blocked' },
  blocked: { section: 'blocked' },
};

/** Something my profile misses, and where it is added. */
export const SWIPE_GAPS = {
  photo: { section: undefined, anchor: 'swipe-photos' },
  bio: { section: 'profile', anchor: 'swipe-bio' },
  interests: { section: 'profile', anchor: 'swipe-interests' },
  /** The account's (gender is shared by the three apps): the page links there, not here. */
  gender: { section: undefined, anchor: undefined },
} as const satisfies Record<string, { section: SwipeMeSection | undefined; anchor?: string }>;
export type SwipeGap = keyof typeof SWIPE_GAPS;

export type SwipeCompleteness = {
  done: number;
  total: number;
  /** What is left, in the order to do it. */
  missing: SwipeGap[];
};

/**
 * How complete my profile is: a live public photo, a sentence, interests and a gender. The badge
 * is offered apart and never counts. `hasPhoto` is null when the photos could not be read: the
 * step is then left out instead of guessed.
 */
export function swipeCompleteness(input: {
  hasPhoto: boolean | null;
  bio: string | null;
  interests: readonly string[];
  gender: string | null;
}): SwipeCompleteness {
  const steps: [SwipeGap, boolean][] = [];
  if (input.hasPhoto !== null) steps.push(['photo', input.hasPhoto]);
  steps.push(
    ['bio', Boolean(input.bio?.trim())],
    ['interests', input.interests.length > 0],
    ['gender', Boolean(input.gender)],
  );
  const missing = steps.filter(([, ok]) => !ok).map(([gap]) => gap);
  return { done: steps.length - missing.length, total: steps.length, missing };
}

/**
 * The link to "See it as others do": the short address of the username. None for a name the
 * short address cannot hold (a dot) or that equals a page of the host (reserved).
 */
export function seeItHref(username: string | null | undefined): string | null {
  if (!username) return null;
  const { href, short } = profileHref('swipe', username);
  return short ? href : null;
}

type PhotoLike = { status: string; inAlbum: boolean };

/** The photos of one tab, in the order they come. */
export function photosOfTab<T extends PhotoLike>(photos: readonly T[], tab: SwipeMeTab): T[] {
  return photos.filter((photo) => photo.inAlbum === (tab === 'album'));
}

/** PENDING and LIVE count against the limits; rejected and hidden ones do not. */
export const isActivePhoto = (photo: Pick<PhotoLike, 'status'>) =>
  photo.status === 'PENDING' || photo.status === 'LIVE';

/**
 * Whether the notice and the Replace action apply to a photo: it is live (so it has a file) and
 * the file still carries the mark an earlier version burned in. Hidden, rejected and in-review
 * photos are ignored.
 */
export const hasOldMark = (photo: { status: string; watermarked?: boolean }) =>
  photo.status === 'LIVE' && photo.watermarked === true;

/**
 * Whether a photo is the first one of the card: the newest live public photo (a card shows
 * photos newest first). Replacing it changes the card's first photo.
 */
export function isCardFirst(
  photo: { id: string; status: string; inAlbum: boolean; createdAt: string },
  photos: readonly { id: string; status: string; inAlbum: boolean; createdAt: string }[],
): boolean {
  if (photo.status !== 'LIVE' || photo.inAlbum) return false;
  return !photos.some(
    (other) =>
      other.id !== photo.id &&
      other.status === 'LIVE' &&
      !other.inAlbum &&
      Date.parse(other.createdAt) > Date.parse(photo.createdAt),
  );
}

/** Only a photo the owner can see shows its image; the others show their state. */
export const showsImage = isActivePhoto;

/** The API's own reason for a removed image (the team writes the rest): said in our words. */
export const REFUSED_IMAGE = 'This image was removed from Swipe and cannot be uploaded';

/**
 * Where focus goes once a photo has left the grid (deleted or moved): the photo that took its
 * place, else the one before it, else null (the add tile, or the heading).
 */
export function focusAfterRemoval(index: number, remaining: number): number | null {
  if (remaining <= 0) return null;
  return Math.min(index, remaining - 1);
}
