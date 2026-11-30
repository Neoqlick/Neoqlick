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
 * the overview moves people with a script and links to every section as the fallback. Anchors
 * the overview has itself (`timer` while one runs) are not moved.
 */
export const ME_FRAGMENTS: Record<string, { section: MeSection; anchor?: string }> = {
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
  privacy: { section: 'privacy' },
  'me-privacy': { section: 'privacy' },
  health: { section: 'privacy', anchor: 'health' },
  'me-blocks': { section: 'privacy', anchor: 'me-blocks' },
  'me-data': { section: 'privacy', anchor: 'me-data' },
};

/**
 * The page of `/me` an old fragment leads to, as a path under `/me` (`/safety#timer`), or null
 * when the fragment is unknown, the page already has that element (`onPage`) or the member
 * cannot open that section (`available`: no username yet, which would bounce them back here).
 */
export function meFragmentTarget(
  hash: string,
  onPage: (id: string) => boolean,
  available: readonly MeSection[] = ME_SECTIONS,
): string | null {
  let id: string;
  try {
    id = decodeURIComponent(hash.replace(/^#/, ''));
  } catch {
    return null;
  }
  if (!id || onPage(id)) return null;
  const target = Object.hasOwn(ME_FRAGMENTS, id) ? ME_FRAGMENTS[id] : undefined;
  // A section the member cannot open (no username yet) would send them straight back here.
  if (!target || !available.includes(target.section)) return null;
  return `/${target.section}${target.anchor ? `#${target.anchor}` : ''}`;
}

/**
 * Where the browser goes from the overview (`/es/me` on Cruising's host, `/es/cruising/me` on any
 * other) for the fragment it carries, or null to stay.
 */
export function meFragmentUrl(
  place: { pathname: string; hash: string },
  onPage: (id: string) => boolean,
  available: readonly MeSection[] = ME_SECTIONS,
): string | null {
  const target = meFragmentTarget(place.hash, onPage, available);
  return target ? `${place.pathname.replace(/\/+$/, '')}${target}` : null;
}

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

/** Something my profile misses, and the section of `/me` where it is added. */
export const PROFILE_GAPS = {
  nickname: 'profile',
  photo: 'media',
  bio: 'profile',
  lookingFor: 'profile',
  country: 'profile',
  verification: 'verification',
} as const satisfies Record<string, MeSection>;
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
 * How complete my profile is: a nickname, a photo, a bio, what I'm looking for, my country and
 * verification (a pending verification counts as done: there's nothing left for me to do).
 */
export function profileCompleteness(input: {
  profile: {
    /** Null or empty: the account has no name in Cruising yet. */
    nickname?: string | null;
    bio: string;
    country: string | null;
    lookingFor: readonly string[];
  } | null;
  hasPhoto: boolean;
  verification: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED' | string;
  verified: boolean;
}): Completeness {
  const { profile } = input;
  const steps: [ProfileGap, boolean][] = [
    ['nickname', profile !== null && (profile.nickname === undefined || Boolean(profile.nickname))],
    ['photo', input.hasPhoto],
    ['bio', Boolean(profile?.bio.trim())],
    ['lookingFor', (profile?.lookingFor.length ?? 0) > 0],
    ['country', Boolean(profile?.country)],
    ['verification', input.verified || input.verification === 'PENDING'],
  ];
  const missing = steps.filter(([, ok]) => !ok).map(([gap]) => gap);
  const total = steps.length;
  const done = total - missing.length;
  return { done, total, percent: Math.round((done / total) * 100), missing };
}
