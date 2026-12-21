import { profileHref } from './profile-address';

/**
 * A link to a person's profile, for a plain `<a>`: the short address
 * `/ana_88` (it has no language), or, for a name that is a page address, the app's own route with
 * the language. A plain `<a>` is never prefetched: opening a profile is the person's own act, and
 * a prefetch would look a name up. On the app host (`ownHost` false) it is always the route.
 */
export function swipeProfileHref(locale: string, nickname: string, ownHost = true): string {
  const { href, short } = profileHref('swipe', nickname, ownHost);
  return short ? href : `/${locale}${href}`;
}

/** The parts of the line under a name (age, gender, country), in that order, the empty ones left out. */
export function profileFacts(parts: {
  age: string | null;
  gender: string | null;
  country: string | null;
}): string[] {
  return [parts.age, parts.gender, parts.country].filter((part): part is string => Boolean(part));
}
