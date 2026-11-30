/** Pure rules of Now (architecture 6.2.1.1, Now rules 1 to 10, and 6.2.1.7). */

export const NOW_INTENTIONS = ['CHAT', 'DRINK', 'WALK', 'DATE', 'FUN'] as const;
export type NowIntention = (typeof NOW_INTENTIONS)[number];

export const NOW_MINUTES = [60, 120] as const;

/** At least this many other people who fit the viewer both ways must be on before a card shows. */
export const NOW_MIN_PEOPLE = 5;
/** Cards returned at most, with no paging. */
export const NOW_LIST_MAX = 30;
/** Starts a person can make in a day. */
export const NOW_STARTS_PER_DAY = 3;
export const NOW_LINE_MAX = 80;
/** More than this many people on in one city and the rest are not read (the list shows nothing). */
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

/** Whether `viewer`'s own filters let them see `other` (the deck's rules: 6.2.1.1 rule 4). */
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
