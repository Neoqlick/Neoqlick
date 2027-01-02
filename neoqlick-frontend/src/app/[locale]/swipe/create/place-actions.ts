'use server';

import { cruisingLocaleOrDefault } from '@/i18n/locale';
import type { AppLocale } from '@/i18n/routing';
import { redirectToCompletion } from '@/lib/account-complete';
import { isAccountIncomplete, isApiError } from '@/lib/api/errors';
import { nearbyPlaces, searchPlaces } from '@/lib/api/swipe-places';
import { roundPosition } from '@/lib/position';
import { lookupFailure, searchQuery, type LookupFailure, type PlaceItem } from '@/lib/swipe-places';

/** What a lookup answers: the places, or one of the two things the sheet says. */
export type PlacesResult = { ok: true; items: PlaceItem[] } | { ok: false; why: LookupFailure };

/**
 * The position is an input of a Server Action, so it travels in the body of a POST to this site and
 * nowhere else. It is checked here as the API checks it (a finer one is refused, never rounded on
 * the browser's behalf and sent on), the call is never logged, and nothing is kept.
 */
function position(raw: unknown): { lat: number; lon: number } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { lat, lon } = raw as { lat?: unknown; lon?: unknown };
  if (typeof lat !== 'number' || typeof lon !== 'number') return null;
  const rounded = roundPosition(lat, lon);
  // A value the browser did not round (it has more decimals than that) is not a lookup.
  return rounded && rounded.lat === lat && rounded.lon === lon ? rounded : null;
}

function failed(error: unknown, locale: AppLocale): PlacesResult {
  if (isAccountIncomplete(error)) redirectToCompletion(locale, 'swipe');
  return { ok: false, why: isApiError(error) ? lookupFailure(error.status) : 'unavailable' };
}

/** The places near a position the browser already rounded to three decimals. */
export async function nearbyPlacesAction(locale: AppLocale, raw: unknown): Promise<PlacesResult> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const where = position(raw);
  if (!where) return { ok: false, why: 'unavailable' };
  try {
    return { ok: true, items: await nearbyPlaces(where) };
  } catch (error) {
    return failed(error, safeLocale);
  }
}

/** The places a typed text finds; the position, when there is one, is only a bias. */
export async function searchPlacesAction(
  locale: AppLocale,
  text: unknown,
  raw: unknown,
): Promise<PlacesResult> {
  const safeLocale = cruisingLocaleOrDefault(locale);
  const q = typeof text === 'string' ? searchQuery(text) : null;
  if (q === null) return { ok: false, why: 'unavailable' };
  const bias = raw === null || raw === undefined ? null : position(raw);
  // A position that was sent and is not one is no lookup: it is never dropped quietly.
  if (raw !== null && raw !== undefined && !bias) return { ok: false, why: 'unavailable' };
  try {
    return { ok: true, items: await searchPlaces(q, bias) };
  } catch (error) {
    return failed(error, safeLocale);
  }
}
