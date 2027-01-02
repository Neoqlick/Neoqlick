/**
 * The Flash location sticker's pure rules: the shapes the API sends, what a lookup may carry, the
 * label, the part of the publish form, the invisible target's numbers and the page's tile maths.
 * No network and no DOM: the sheet, the actions, the viewer and the page share it.
 */

import { roundPosition } from './position';

// ---- The API's shapes ----------------------------------------------------------------------------

/** A result of the sheet: what to show, and the signed token that picks it (valid 30 minutes). */
export type PlaceItem = { token: string; name: string; kind: string | null; area: string | null };

/** The place of a Flash as a viewer, a Destacado, the archive and the author's own look get it. */
export type FlashPlace = {
  /** Null for a plain label: it has no page. */
  key: string | null;
  name: string;
  kind: string | null;
  /** The label's box: the centre, the size as fractions of the frame, the turn in [0, 1]. */
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
};

/** What the place page is made from (`GET /swipe/places/:key`). */
export type PlacePageData = {
  place: { key: string; name: string; kind: string | null; lat: number; lon: number };
  mapToken: string | null;
  satellite: boolean;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** An OSM key as the API issues it: `N`, `W` or `R` and the id. */
export const PLACE_KEY = /^[NWR][1-9]\d{0,18}$/;

/**
 * The `place` of a view, read defensively: anything that does not fit is no place (a page loaded
 * before the deploy, an older API and a malformed answer all draw nothing).
 */
export function parseFlashPlace(value: unknown): FlashPlace | null {
  if (!isRecord(value) || !isText(value.name)) return null;
  const { x, y, w, h, rot } = value;
  if (!finite(x) || !finite(y) || !finite(w) || !finite(h) || !finite(rot)) return null;
  if (
    x < 0 ||
    x > 1 ||
    y < 0 ||
    y > 1 ||
    rot < 0 ||
    rot > 1 ||
    w <= 0 ||
    w > 1 ||
    h <= 0 ||
    h > 1
  ) {
    return null;
  }
  const key = typeof value.key === 'string' && PLACE_KEY.test(value.key) ? value.key : null;
  return {
    key,
    name: value.name,
    kind: isText(value.kind) ? value.kind : null,
    x,
    y,
    w,
    h,
    rot,
  };
}

/** The results of a lookup, read defensively: items that do not fit are left out. */
export function parsePlaceItems(value: unknown): PlaceItem[] {
  const items = isRecord(value) && Array.isArray(value.items) ? value.items : [];
  const out: PlaceItem[] = [];
  for (const entry of items) {
    if (!isRecord(entry) || !isText(entry.token) || !isText(entry.name)) continue;
    out.push({
      token: entry.token,
      name: entry.name,
      kind: isText(entry.kind) ? entry.kind : null,
      area: isText(entry.area) ? entry.area : null,
    });
  }
  return out.slice(0, 10);
}

// ---- What a lookup may carry ---------------------------------------------------------------------

export const PLACE_QUERY_MIN = 3;
export const PLACE_QUERY_MAX = 100;
export const PLACE_LABEL_MAX = 40;
/** The search is sent this long after the last key. */
export const SEARCH_PAUSE_MS = 400;
/** The sheet says "looking" this long, then says the position is off (an answer may still come). */
export const POSITION_TIMEOUT_MS = 8000;
/** The browser gets this long to give a position: it may count the time spent on its prompt. */
export const POSITION_WAIT_MS = 120_000;
/** A token lives 30 minutes; the composer stops sending one a minute before. */
export const TOKEN_FRESH_MS = 29 * 60 * 1000;

// oxlint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/** A line as it is kept while typing: one line, nothing invisible, at most `max` code points. */
export function cleanPlaceText(raw: string, max: number): string {
  return Array.from(raw.replace(INVISIBLE, ' ')).slice(0, max).join('');
}

/** The search text as it is sent (trimmed), or null when it is too short to send. */
export function searchQuery(raw: string): string | null {
  const text = cleanPlaceText(raw, PLACE_QUERY_MAX).trim();
  return Array.from(text).length >= PLACE_QUERY_MIN ? text : null;
}

/** A plain label as it is sent (trimmed, 1 to 40 characters), or null when there is nothing to send. */
export function placeLabel(raw: string): string | null {
  const text = cleanPlaceText(raw, PLACE_LABEL_MAX).trim();
  return text === '' ? null : text;
}

export type Position = { lat: number; lon: number };

/**
 * What the lookups send, checked once more where it leaves the browser: the position is rounded
 * again (a value already rounded is unchanged) and one that is not a position is dropped, so a
 * finer or malformed one can never go out. `lat` and `lon` always come together.
 */
export function nearbyBody(position: Position | null): Position | null {
  return position ? roundPosition(position.lat, position.lon) : null;
}

export function searchBody(
  raw: string,
  position: Position | null,
): ({ q: string } & Partial<Position>) | null {
  const q = searchQuery(raw);
  if (q === null) return null;
  const rounded = nearbyBody(position);
  return rounded ? { q, ...rounded } : { q };
}

// ---- The refusal of a lookup ---------------------------------------------------------------------

/** What a failed lookup comes to: the person is told one of two things. */
export type LookupFailure = 'unavailable' | 'gate';

export function lookupFailure(status: number): LookupFailure {
  return status === 401 || status === 403 || status === 409 ? 'gate' : 'unavailable';
}

// ---- The publish form ----------------------------------------------------------------------------

/** What the person chose for the Flash's place: a picked result or a plain label, never both. */
export type PlaceChoice =
  { kind: 'token'; token: string; issuedAt: number } | { kind: 'label'; text: string };

/** The label's box: the centre and the size as fractions of the frame, the turn in [0, 1). */
export type PlaceBox = { x: number; y: number; w: number; h: number; rot: number };

const unit = (value: number) => Math.min(1, Math.max(0, value));

/** A decimal the API reads: plain digits, never an exponent or a sign. */
export function boxNumber(value: number): string {
  return unit(Number.isFinite(value) ? value : 0).toFixed(6);
}

/** The box of an element: its block at its scale as fractions of the 1080 by 1920 frame. */
export function boxOf(
  element: { x: number; y: number; scale: number; rotation: number },
  block: { width: number; height: number },
  frame: { width: number; height: number },
): PlaceBox {
  const turn = element.rotation - Math.floor(element.rotation);
  return {
    x: unit(element.x),
    y: unit(element.y),
    // Above zero: the API refuses an empty box.
    w: Math.max(0.000001, unit((block.width * element.scale) / frame.width)),
    h: Math.max(0.000001, unit((block.height * element.scale) / frame.height)),
    rot: Number.isFinite(turn) ? turn : 0,
  };
}

/** Whether a picked token is old enough that the API will refuse it: it is not sent. */
export const tokenExpired = (choice: PlaceChoice, now: number): boolean =>
  choice.kind === 'token' && now - choice.issuedAt >= TOKEN_FRESH_MS;

/**
 * The multipart fields of a Flash's place: exactly `placeToken` or `placeText` and the five of the
 * box. The API ignores every other `place…` field; none is ever sent.
 */
export function placeParts(choice: PlaceChoice, box: PlaceBox): Record<string, string> {
  return {
    ...(choice.kind === 'token' ? { placeToken: choice.token } : { placeText: choice.text }),
    placeX: boxNumber(box.x),
    placeY: boxNumber(box.y),
    placeW: boxNumber(box.w),
    placeH: boxNumber(box.h),
    placeRot: boxNumber(box.rot),
  };
}

// ---- Where the place page is, and what its link says -----------------------------------------------

/** How a viewer reached the Flash: the page asks the API with the matching context. */
export type PlaceContext =
  | { kind: 'live'; flashId: string }
  | { kind: 'highlight'; flashId: string; highlightId: string }
  | { kind: 'archive'; flashId: string };

/** The address of a place's page from a Flash, or null for a label (it has none). */
export function placeHref(base: string, place: FlashPlace, context: PlaceContext): string | null {
  if (!place.key) return null;
  const query = new URLSearchParams({ flash: context.flashId });
  if (context.kind === 'highlight') query.set('highlight', context.highlightId);
  if (context.kind === 'archive') query.set('archive', '1');
  return `${base}/place/${place.key}?${query.toString()}`;
}

/** Where "Back" goes from a place page: to the Flash it came from. */
export function placeBackHref(
  base: string,
  context: { flash: string; highlight: string | null; archive: boolean },
): string {
  if (context.highlight) return `${base}/highlight/${encodeURIComponent(context.highlight)}`;
  if (context.archive) return `${base}/archive/${encodeURIComponent(context.flash)}`;
  return `${base}/flash/${encodeURIComponent(context.flash)}`;
}

// ---- The kinds the page names --------------------------------------------------------------------

/** The OSM kinds that have a name in every language; any other is not shown. */
export const KNOWN_KINDS = [
  'bar',
  'pub',
  'restaurant',
  'cafe',
  'nightclub',
  'hotel',
  'park',
  'beach',
  'museum',
  'cinema',
  'theatre',
  'stadium',
  'city',
  'town',
  'village',
  'suburb',
  'neighbourhood',
] as const;

export function knownKind(kind: string | null): (typeof KNOWN_KINDS)[number] | null {
  return (KNOWN_KINDS as readonly string[]).includes(kind ?? '')
    ? (kind as (typeof KNOWN_KINDS)[number])
    : null;
}

// ---- The map of the page: nine tiles at one zoom -------------------------------------------------

export const PLACE_ZOOM = 15;

export type PlaceTile = { x: number; y: number } | null;

export type PlaceGrid = {
  /** Row by row, the nine tiles (null outside the world: the API serves none there). */
  tiles: PlaceTile[];
  /** Where the place is inside the whole grid, 0 to 1 each way. */
  marker: { x: number; y: number };
};

/** The tile of a position and the place's own spot inside it, by the API's own Web Mercator maths. */
export function placeGrid(lat: number, lon: number, zoom = PLACE_ZOOM): PlaceGrid {
  const size = 2 ** zoom;
  const clamped = Math.max(-85.0511287798, Math.min(85.0511287798, lat));
  const rad = (clamped * Math.PI) / 180;
  const fx = ((lon + 180) / 360) * size;
  const fy = ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * size;
  const x = Math.min(size - 1, Math.max(0, Math.floor(fx)));
  const y = Math.min(size - 1, Math.max(0, Math.floor(fy)));
  const tiles: PlaceTile[] = [];
  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      const tx = x + dx;
      const ty = y + dy;
      tiles.push(tx < 0 || ty < 0 || tx >= size || ty >= size ? null : { x: tx, y: ty });
    }
  }
  return {
    tiles,
    marker: { x: (1 + (fx - x)) / 3, y: (1 + (fy - y)) / 3 },
  };
}

export type TileLayerName = 'osm' | 'sat';

/**
 * The address of one tile through the website's own route; the token is the page's, in the query.
 * No `.png`: the proxy's matcher leaves out every path with a dot, so on an app's own host such an
 * address would never be rewritten to its folder (the route adds `.png` towards the API).
 */
export function tileSrc(
  base: string,
  layer: TileLayerName,
  tile: { x: number; y: number },
  token: string,
): string {
  return `${base}/place-tile/${layer}/${PLACE_ZOOM}/${tile.x}/${tile.y}?t=${encodeURIComponent(token)}`;
}
