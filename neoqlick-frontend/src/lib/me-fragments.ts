/**
 * The anchors of an app's old long profile page, moved to the pages of "My profile" (design
 * "My profile", version 3). Fragments never reach the server, so the page moves the browser with a
 * script; `MeFragmentRedirect` does it and this file decides where. Pure, and the map is a
 * parameter: each app brings its own anchors (`swipe-photos`, `videochat-*`…).
 */

/**
 * Where an old anchor leads: a page under the profile's home (`section`, empty for the home
 * itself), a query (`?tab=album`) and an anchor on that page.
 */
export type MeFragmentTarget = { section: string; search?: string; anchor?: string };
export type MeFragmentMap = Readonly<Record<string, MeFragmentTarget>>;

/**
 * The part of the address an old fragment leads to, as `/section?search#anchor` under the home
 * (`/privacy`, `?tab=album`), or null to stay: the fragment is unknown or empty, the page has that
 * element itself (`onPage`) or the person cannot open that section (`available`), which would only
 * send them back here with the same fragment.
 */
export function meFragmentTarget(
  map: MeFragmentMap,
  hash: string,
  onPage: (id: string) => boolean,
  available: readonly string[],
): string | null {
  let id: string;
  try {
    id = decodeURIComponent(hash.replace(/^#/, ''));
  } catch {
    return null;
  }
  if (!id || onPage(id)) return null;
  const target = Object.hasOwn(map, id) ? map[id] : undefined;
  if (!target) return null;
  if (target.section !== '' && !available.includes(target.section)) return null;
  const path = target.section ? `/${target.section}` : '';
  return `${path}${target.search ? `?${target.search}` : ''}${target.anchor ? `#${target.anchor}` : ''}`;
}

/**
 * Where the browser goes from the home (`/es/me` on an app's host, `/es/swipe/me` on any other)
 * for the fragment it carries, or null to stay. A target with only a query keeps the home's path.
 */
export function meFragmentUrl(
  map: MeFragmentMap,
  place: { pathname: string; hash: string },
  onPage: (id: string) => boolean,
  available: readonly string[],
): string | null {
  const target = meFragmentTarget(map, place.hash, onPage, available);
  return target === null ? null : `${place.pathname.replace(/\/+$/, '')}${target}`;
}
