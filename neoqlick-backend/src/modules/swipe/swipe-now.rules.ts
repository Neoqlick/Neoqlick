/** Pure rules of Now. */
import type { ProfileChanges } from '../auth/profile-lock.js';

export const NOW_INTENTIONS = ['CHAT', 'DRINK', 'WALK', 'DATE', 'FUN'] as const;
export type NowIntention = (typeof NOW_INTENTIONS)[number];

export const NOW_MINUTES = [60, 120] as const;

/** At least this many other people who fit the viewer both ways must be on before a card shows. */
export const NOW_MIN_PEOPLE = 5;
/** Cards returned at most, with no paging. */
export const NOW_LIST_MAX = 30;
/** Starts a person can make in a day. */
export const NOW_STARTS_PER_DAY = 3;
/** Choices (interested or not) a person can record per availability. */
export const NOW_CHOICES_MAX = 30;
/** How long the Now safety advice card stays visible on a match created from Now. */
export const NOW_SAFETY_MS = 48 * 60 * 60 * 1000;
/** How long a reported Now card snapshot stays after the report is decided. */
export const NOW_SNAPSHOT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const NOW_LINE_MAX = 80;
/**
 * People read per city and per request, by id: in a city with more on, the rest are not
 * read, so they are neither counted nor listed. The list shows the cards of the people it read.
 */
export const NOW_CITY_READ_MAX = 5000;

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_AGE_FILTER = 18;
const MAX_AGE_FILTER = 99;

/** What the filters of a person say; the same fields the deck reads. */
export interface NowFilters {
  gender: string | null;
  seeking: readonly string[];
  ageMin: number;
  ageMax: number;
  sameCountry: boolean;
  country: string | null;
  birthYear: number | null;
}

/** Whether `viewer`'s own filters let them see `other`. */
export function filtersAccept(viewer: NowFilters, other: NowFilters, now: Date): boolean {
  if (viewer.seeking.length > 0 && (!other.gender || !viewer.seeking.includes(other.gender))) {
    return false;
  }
  const fullRange = viewer.ageMin <= MIN_AGE_FILTER && viewer.ageMax >= MAX_AGE_FILTER;
  if (!fullRange) {
    if (other.birthYear === null) return false;
    const age = now.getUTCFullYear() - other.birthYear;
    if (age < viewer.ageMin || age > viewer.ageMax) return false;
  }
  if (viewer.sameCountry && (!viewer.country || viewer.country !== other.country)) return false;
  return true;
}

/** Both ways: each one's gender, age and country fit the other's filters. */
export function fitsBothWays(a: NowFilters, b: NowFilters, now: Date): boolean {
  return filtersAccept(a, b, now) && filtersAccept(b, a, now);
}

/** Starts counted today: a count older than 24 hours is as good as none. */
export function startsToday(
  count: number | null,
  since: Date | null,
  now: Date,
): { count: number; since: Date | null } {
  if (count === null || since === null || now.getTime() - since.getTime() >= DAY_MS) {
    return { count: 0, since: null };
  }
  return { count, since };
}

/** What a person's account and Swipe profile say now, read under the lock of the filters. */
export interface LockedFilters {
  user: { gender: string | null; country: string | null; birthYear: number | null } | null;
  profile: {
    gender: string | null;
    country: string | null;
    birthYear: number | null;
    seeking: readonly string[];
    ageMin: number;
    ageMax: number;
    sameCountry: boolean;
  } | null;
}

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((item) => b.includes(item));

/**
 * Whether a request changes the value of a filter. The account's gender, country and
 * year are compared with the account **and** with Swipe's mirror, which is what the list reads: the
 * same value passes only when both already hold it, so sending the account's value never changes
 * what the list sees while the person is on.
 */
export function changesFilters(changes: ProfileChanges, current: LockedFilters): boolean {
  const { user, profile } = current;
  const shared = <T>(value: T | undefined, account: T | undefined, mirror: T | undefined) =>
    value !== undefined &&
    (value !== (account ?? null) || (profile !== null && value !== (mirror ?? null)));
  return (
    shared(changes.gender, user?.gender, profile?.gender) ||
    shared(changes.country, user?.country, profile?.country) ||
    shared(changes.birthYear, user?.birthYear, profile?.birthYear) ||
    (changes.seeking !== undefined && !sameSet(changes.seeking, profile?.seeking ?? [])) ||
    (changes.ageMin !== undefined && changes.ageMin !== profile?.ageMin) ||
    (changes.ageMax !== undefined && changes.ageMax !== profile?.ageMax) ||
    (changes.sameCountry !== undefined && changes.sameCountry !== profile?.sameCountry)
  );
}
