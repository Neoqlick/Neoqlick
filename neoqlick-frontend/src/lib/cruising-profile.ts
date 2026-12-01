import type { MeFragmentMap } from './me-fragments';

/**
 * Cruising's profile pages (architecture 4.15, "Profile pages"): the sections of a member's
 * profile and of `/me`, the initials shown without a cover photo and what my profile still misses.
 */

/** The sections of a member's profile, in the sub-nav's order (each is an anchor on the page). */
export const MEMBER_SECTIONS = ['photos', 'reviews', 'spots', 'meetups'] as const;
export type MemberSection = (typeof MEMBER_SECTIONS)[number];

/** The sections of `/me`, in the sub-nav's order: each is a page of its own (`/me/<section>`). */
export const ME_SECTIONS = [
  'profile',
  'media',
  'verification',
  'notifications',
  'safety',
  'privacy',
] as const;
export type MeSection = (typeof ME_SECTIONS)[number];

/** A page of `/me` (the overview without a section), as a link inside Cruising. */
export function meHref(section?: MeSection, anchor?: string): string {
  return `/cruising/me${section ? `/${section}` : ''}${anchor ? `#${anchor}` : ''}`;
}

/**
 * Where the anchors of the old single `/me` page lead now. Fragments never reach the server, so
 * the overview moves people with a script (`MeFragmentRedirect`, with this map) and links to every
 * section as the fallback. Anchors the overview has itself (`timer` while one runs) are not moved.
 */
export const ME_FRAGMENTS = {
  // What the old page's list of gaps was called: the overview's own (a stay when it has none).
  'me-missing': { section: '', anchor: 'me-complete' },
  profile: { section: 'profile' },
  'me-profile': { section: 'profile' },
  'me-language': { section: 'profile', anchor: 'me-language' },
  'me-tour': { section: 'profile', anchor: 'me-tour' },
  photos: { section: 'media' },
  'me-photos': { section: 'media' },
  'me-media': { section: 'media', anchor: 'me-media' },
  'me-album': { section: 'media', anchor: 'me-album' },
  verification: { section: 'verification' },
  'me-verify': { section: 'verification' },
  'me-verification': { section: 'verification', anchor: 'me-verification' },
  notifications: { section: 'notifications' },
  'me-notifications': { section: 'notifications' },
  'me-push': { section: 'notifications', anchor: 'me-push' },
  'me-favorites': { section: 'notifications', anchor: 'me-favorites' },
  'me-alerts': { section: 'notifications', anchor: 'me-alerts' },
  'me-visits': { section: 'notifications', anchor: 'me-visits' },
  safety: { section: 'safety' },
  'me-safety': { section: 'safety' },
  'me-checkin': { section: 'safety', anchor: 'me-checkin' },
  timer: { section: 'safety', anchor: 'timer' },
  'safety-contacts': { section: 'safety', anchor: 'safety-contacts' },
  'me-contacts': { section: 'safety', anchor: 'me-contacts' },
  privacy: { section: 'privacy' },
  'me-privacy': { section: 'privacy' },
  health: { section: 'privacy', anchor: 'health' },
  'me-health': { section: 'privacy', anchor: 'me-health' },
  'me-blocks': { section: 'privacy', anchor: 'me-blocks' },
  'me-data': { section: 'privacy', anchor: 'me-data' },
} as const satisfies MeFragmentMap;

/** The sections of `/me` that need a nickname first (the API refuses them without one). */
const NEED_NICKNAME: readonly MeSection[] = ['media', 'verification'];

/** The sections `/me` shows: before a nickname, only those that don't need one. */
export function meSections(hasNickname: boolean): MeSection[] {
  return ME_SECTIONS.filter((section) => hasNickname || !NEED_NICKNAME.includes(section));
}

/**
 * Up to two letters for an avatar without a cover photo: the first letters of the nickname's first
 * two words (split at `_` and digits), else its first two letters.
 */
export function initials(nickname: string): string {
  const words = nickname.split(/[_\d]+/).filter(Boolean);
  const letters =
    words.length >= 2 ? `${words[0]![0]}${words[1]![0]}` : (words[0] ?? nickname).slice(0, 2);
  return letters.toUpperCase() || '?';
}

/**
 * Something my profile misses, and where it is added: a section of `/me`, or the account (the
 * username and the country are the account's, shared with Swipe and Videochat).
 */
export const PROFILE_GAPS = {
  nickname: 'account',
  photo: 'media',
  bio: 'profile',
  lookingFor: 'profile',
  country: 'account',
} as const satisfies Record<string, MeSection | 'account'>;
export type ProfileGap = keyof typeof PROFILE_GAPS;

export type Completeness = {
  /** How many of the steps are done, out of `total`. */
  done: number;
  total: number;
  /** 0 to 100, rounded. */
  percent: number;
  /** What is left, in the order to do it. */
  missing: ProfileGap[];
};

/**
 * How complete my profile is: a username, a photo, a bio, what I'm looking for and my country.
 * The Verified badge is optional, so it never counts here (see `offersVerification`).
 */
export function profileCompleteness(input: {
  /** Null: the account has no name in Cruising yet (the API gives no profile at all). */
  profile: {
    bio: string;
    country: string | null;
    lookingFor: readonly string[];
  } | null;
  hasPhoto: boolean;
}): Completeness {
  const { profile } = input;
  const steps: [ProfileGap, boolean][] = [
    ['nickname', profile !== null],
    ['photo', input.hasPhoto],
    ['bio', Boolean(profile?.bio.trim())],
    ['lookingFor', (profile?.lookingFor.length ?? 0) > 0],
    ['country', Boolean(profile?.country)],
  ];
  const missing = steps.filter(([, ok]) => !ok).map(([gap]) => gap);
  const total = steps.length;
  const done = total - missing.length;
  return { done, total, percent: Math.round((done / total) * 100), missing };
}

/**
 * Whether to offer the Verified badge, apart from the completeness: only to someone who has no
 * badge and nothing waiting for review (a pending request has nothing left for them to do).
 */
export function offersVerification(input: { verified: boolean; status: string }): boolean {
  return !input.verified && input.status !== 'PENDING';
}
